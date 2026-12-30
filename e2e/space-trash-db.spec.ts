import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { listReports } from "../src/lib/answer-report-read";
import { prisma } from "../src/lib/db";
import { getRunDetail, listEvalSpaces } from "../src/lib/eval-history";
import { loadPlan } from "../src/lib/eval-next";
import { getEvalOverview } from "../src/lib/eval-overview";
import { getQuestionSet, listSchedules, saveEvalSettings, saveQuestionSet, saveSchedule } from "../src/lib/eval-settings";
import { listSpaceTrash, purgeSpace, restoreSpace, trashSpace } from "../src/lib/space-trash";
import { storage } from "../src/lib/storage";

// DB와 첨부 폴더만 쓰는 테스트다. 서버와 로그인이 필요 없다.
const attachments = mkdtempSync(path.join(tmpdir(), "space-trash-"));
process.env.ATTACHMENTS_DIR = attachments;
test.afterAll(async () => {
  rmSync(attachments, { recursive: true, force: true });
  await prisma.$disconnect();
});

async function setup() {
  const mark = randomUUID();
  const key = `trash-${mark.slice(0, 8)}`;
  const user = await prisma.user.create({ data: { id: `admin-${mark}`, name: "지운 사람", isWikiAdmin: true } });
  const space = await prisma.space.create({ data: {
    key, name: `지울 스페이스 ${mark}`, visibility: "restricted",
    permissions: { create: { subjectType: "user", subjectRef: user.id, role: "editor" } },
  } });
  const page = (slug: string, extra = {}) => prisma.page.create({ data: {
    spaceId: space.id, slug, title: `제목 ${slug}`, content: `본문 ${slug}`, createdById: user.id, updatedById: user.id,
    revisions: { create: { version: 1, title: `제목 ${slug}`, content: `본문 ${slug}`, authorId: user.id } }, ...extra,
  } });
  const doc = await page("doc");
  await page("already-trashed", { deletedAt: new Date(), deletedSlug: "old", deletedById: user.id });
  await page("wiki-overview", { kind: "wiki" });
  const storageKey = `${space.id}/${randomUUID()}`;
  await storage.put(storageKey, Buffer.from("첨부 내용"));
  await prisma.attachment.create({ data: {
    spaceId: space.id, filename: "a.txt", mime: "text/plain", size: 13, storageKey, uploaderId: user.id,
  } });
  return {
    user, space, doc, file: path.join(attachments, storageKey),
    row: async () => (await listSpaceTrash()).find(s => s.id === space.id),
    cleanup: async () => {
      await prisma.space.deleteMany({ where: { id: space.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    },
  };
}

test("휴지통에 넣은 스페이스는 내용과 첨부를 잃지 않고 그대로 복원된다", async () => {
  const t = await setup();
  try {
    expect(await t.row()).toBeUndefined();
    expect(await trashSpace(t.space.key, t.user.id)).toBe(true);
    expect(await t.row()).toMatchObject({
      key: t.space.key, name: t.space.name, deletedBy: "지운 사람", documentCount: 1, deletedAt: expect.any(Date),
    });
    // 두 번 눌러도 처음 지운 사람과 시각이 남는다.
    const first = (await t.row())!.deletedAt;
    expect(await trashSpace(t.space.key, "someone-else")).toBe(false);
    expect(await t.row()).toMatchObject({ deletedBy: "지운 사람", deletedAt: first });

    expect(await restoreSpace(t.space.id)).toBe(t.space.key);
    expect(await restoreSpace(t.space.id)).toBeNull();
    expect(await t.row()).toBeUndefined();
    const back = await prisma.space.findUniqueOrThrow({
      where: { id: t.space.id }, include: { permissions: true, attachments: true, pages: { include: { revisions: true } } },
    });
    expect(back).toMatchObject({ key: t.space.key, visibility: "restricted", deletedAt: null, deletedById: null });
    expect(back.permissions).toHaveLength(1);
    expect(back.attachments).toHaveLength(1);
    expect(back.pages.map(p => p.revisions.length)).toEqual([1, 1, 1]);
    expect(readFileSync(t.file, "utf8")).toBe("첨부 내용");
  } finally {
    await t.cleanup();
  }
});

test("휴지통에 없는 스페이스는 완전히 삭제할 수 없고, 있는 것은 문서와 첨부까지 지운다", async () => {
  const t = await setup();
  try {
    expect(await purgeSpace(t.space.id)).toBe(false);
    expect(await prisma.page.count({ where: { spaceId: t.space.id } })).toBe(3);
    expect(existsSync(t.file)).toBe(true);

    await trashSpace(t.space.key, t.user.id);
    expect(await purgeSpace(t.space.id)).toBe(true);
    expect(await prisma.space.count({ where: { id: t.space.id } })).toBe(0);
    expect(await prisma.page.count({ where: { spaceId: t.space.id } })).toBe(0);
    expect(existsSync(t.file)).toBe(false);
    expect(await purgeSpace(t.space.id)).toBe(false);
  } finally {
    await t.cleanup();
  }
});

test("휴지통에 있는 스페이스는 답변 측정의 목록과 할 일에서 빠지고 복원하면 돌아온다", async () => {
  const t = await setup();
  const now = new Date("2026-12-31T03:00:00Z");
  const settings = await prisma.evalSettings.findUnique({ where: { id: "default" } });
  const questions = JSON.parse(readFileSync(path.join(__dirname, "../scripts/wiki-eval/examples/release-lab.questions.json"), "utf8"));
  questions.space = t.space.key;
  const text = JSON.stringify(questions);
  try {
    expect(await saveQuestionSet({ spaceKey: t.space.key, text, byUserId: t.user.id })).toMatchObject({ ok: true });
    await saveEvalSettings({
      autoRun: true, windowStart: "00:00", windowEnd: "23:59", weekdays: [0, 1, 2, 3, 4, 5, 6], models: ["m2"], judgeModel: null, concurrency: 1,
    });
    await saveSchedule(t.space.id, { enabled: true, cadence: "daily", weekday: null });
    const run = await prisma.evalRun.create({ data: {
      spaceId: t.space.id, clientKey: `k-${randomUUID()}`, clientRunId: "r", model: "m", judgeModel: "j", arms: "wiki", trigger: "auto",
      status: "done", questionCount: 1, total: 1, done: 1, questionSha256: "0".repeat(64),
      startedAt: new Date("2099-01-01T00:00:00Z"), heartbeatAt: now, // 다른 실행보다 늦게 시작한 것으로 둔다.
    } });
    const unfinished = await prisma.evalRun.create({ data: {
      spaceId: t.space.id, clientKey: `k-${randomUUID()}`, clientRunId: "r2", model: "m3", judgeModel: "j", arms: "wiki", trigger: "manual",
      status: "running", questionCount: 1, total: 9, done: 4, questionSha256: "0".repeat(64), startedAt: now, heartbeatAt: now,
    } });
    const set = await prisma.evalQuestionSet.findFirstOrThrow({ where: { spaceId: t.space.id } });
    const seen = async () => ({
      questions: (await getQuestionSet(set.id)) !== null,
      schedule: (await listSchedules()).some(s => s.spaceId === t.space.id),
      plan: (await loadPlan(now, t.space.id)).reason === "job",
      history: (await listEvalSpaces()).some(s => s.id === t.space.id),
      detail: (await getRunDetail(run.id)) !== null,
      last: (await getEvalOverview(now)).lastAuto?.id === run.id,
    });

    const before = await seen();
    expect(before).toEqual({ questions: true, schedule: true, plan: true, history: true, detail: true, last: true });
    await trashSpace(t.space.key, t.user.id);
    expect(await seen()).toEqual({ questions: false, schedule: false, plan: false, history: false, detail: false, last: false });
    expect(await saveQuestionSet({ spaceKey: t.space.key, text: `${text}\n`, byUserId: t.user.id }))
      .toEqual({ ok: false, errors: [`스페이스가 없습니다: ${t.space.key}`] });
    await restoreSpace(t.space.id);
    expect(await seen()).toEqual(before);
    // 휴지통에 있는 동안은 문서를 읽지 못해 점수가 틀리므로, 돌던 실행은 이어 돌리지 않고 끝난 실행은 그대로 둔다.
    expect(await prisma.evalRun.findUnique({ where: { id: unfinished.id } })).toMatchObject({
      status: "abandoned", failure: "스페이스가 휴지통에 들어가 중단했습니다.", finishedAt: expect.any(Date), done: 4,
    });
    expect(await prisma.evalRun.findUnique({ where: { id: run.id } })).toMatchObject({ status: "done", failure: null });
  } finally {
    await prisma.evalSettings.deleteMany({ where: { id: "default" } });
    if (settings) await prisma.evalSettings.create({ data: settings });
    await t.cleanup();
  }
});

test("답변 기록에 남은 문서는 그 스페이스가 휴지통에 있으면 링크하지 않는다", async () => {
  const t = await setup();
  const other = await prisma.space.create({ data: { key: `keep-${randomUUID().slice(0, 8)}`, name: "남는 스페이스" } });
  try {
    await prisma.answerReport.create({ data: {
      spaceId: other.id, askerId: t.user.id, kind: "wrong", question: "질문", answer: "답", fingerprint: randomUUID(),
      readSpaceIds: [t.space.id], documents: { create: { pageId: t.doc.id, version: 1 } },
    } });
    const session = { userId: t.user.id, groups: [], isWikiAdmin: true };
    const href = async () => (await listReports({ session, spaceId: other.id, status: "open", page: 1, showAsker: false }))
      .rows[0].documents[0].href;
    expect(await href()).toBe(`/s/${t.space.key}/doc/history/1`);
    await trashSpace(t.space.key, t.user.id);
    expect(await href()).toBeNull();
  } finally {
    await prisma.space.deleteMany({ where: { id: other.id } });
    await t.cleanup();
  }
});
