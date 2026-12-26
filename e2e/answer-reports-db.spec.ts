import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { ApiActor } from "../src/lib/api-actor";
import type { AnswerReportInput, ReportDocumentInput } from "../src/lib/answer-report-input";
import { clearReport, handleReport } from "../src/lib/answer-report-handle";
import { listReports, visibleReportWhere, type ReportPage, type ReportStatus } from "../src/lib/answer-report-read";
import { saveAnswerReport } from "../src/lib/answer-report-write";
import { prisma } from "../src/lib/db";
import type { SessionInfo } from "../src/lib/permissions";

// DB만 쓰는 테스트다. 서버와 로그인이 필요 없다.
test.afterAll(() => prisma.$disconnect());

const NOW = new Date("2026-12-24T03:00:00Z");
const HOUR = 60 * 60 * 1000;
const NOT_FOUND = "문서를 찾을 수 없습니다.";

async function setup() {
  const mark = randomUUID();
  const spaces: string[] = [];
  const users: string[] = [];
  async function space(name: string) {
    const row = await prisma.space.create({ data: { key: `reports-${name}-${mark}`, name: `기록 ${name}`, visibility: "restricted" } });
    spaces.push(row.id);
    return row;
  }
  async function grant(userId: string, spaceId: string, role: "viewer" | "editor" | "admin") {
    await prisma.spacePermission.create({ data: { spaceId, subjectType: "user", subjectRef: userId, role } });
  }
  async function user(label: string, ...roles: [string, "viewer" | "editor" | "admin"][]) {
    const id = `${label}-${mark}`;
    await prisma.user.create({ data: { id, name: `이름-${label}-${mark}`, username: `아이디-${label}-${mark}` } });
    users.push(id);
    for (const [spaceId, role] of roles) await grant(id, spaceId, role);
    return id;
  }
  async function page(spaceId: string, slug: string, versions = 1, kind: "document" | "wiki" = "document") {
    return prisma.page.create({ data: {
      spaceId, slug, title: `제목 ${slug}`, kind, version: versions,
      createdById: mark, updatedById: mark,
      revisions: { create: Array.from({ length: versions }, (_, i) => ({
        version: i + 1, title: `제목 ${slug}`, content: "", authorId: mark, createdAt: new Date(NOW.getTime() - 48 * HOUR),
      })) },
    } });
  }
  const a = await space("a");
  const b = await space("b");
  const asker = await user("asker", [a.id, "viewer"], [b.id, "viewer"]);
  const aViewer = await user("a-viewer", [a.id, "viewer"]);
  const aEditor = await user("a-editor", [a.id, "editor"]);
  const aAdmin = await user("a-admin", [a.id, "admin"]);
  const docA = await page(a.id, "doc-a", 2);
  const docB = await page(b.id, "doc-b", 1);
  return {
    a, b, asker, aViewer, aEditor, aAdmin, docA, docB, page, grant,
    rows: () => prisma.answerReport.findMany({
      where: { askerId: { in: users } }, include: { documents: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    cleanup: async () => {
      // 스페이스를 모르는 기록은 스페이스를 지워도 남으므로 먼저 지운다.
      await prisma.answerReport.deleteMany({ where: { OR: [{ askerId: { in: users } }, { spaceId: { in: spaces } }] } });
      await prisma.space.deleteMany({ where: { id: { in: spaces } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    },
  };
}
type Env = Awaited<ReturnType<typeof setup>>;

function withEnv(name: string, run: (env: Env) => Promise<void>) {
  test(name, async () => {
    const env = await setup();
    try {
      await run(env);
    } finally {
      await env.cleanup();
    }
  });
}

function actor(userId: string, over: Partial<ApiActor> = {}): ApiActor {
  return {
    userId, groups: [], isWikiAdmin: false, via: "token", tokenName: "t", tokenId: "t",
    tokenScope: { readOnly: true, spaceId: null }, ...over,
  };
}
function doc(space: { key: string }, slug: string, version: number | null = 1, kind: "document" | "wiki" = "document"): ReportDocumentInput {
  return { space: space.key, slug, version, kind };
}
function input(env: Env, over: Partial<AnswerReportInput> = {}): AnswerReportInput {
  return {
    kind: "wrong", question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.", space: env.a.key, correction: null,
    documents: [doc(env.a, "doc-a")], ...over,
  };
}
async function saved(result: ReturnType<typeof saveAnswerReport>) {
  const r = await result;
  if (!r.ok) throw new Error(`저장되지 않음: ${JSON.stringify(r)}`);
  return r;
}
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

test.describe("저장", () => {
  withEnv("읽기 전용 토큰의 읽기 권한자도 남기고 질문한 사람은 토큰의 사용자다", async (env) => {
    expect(await saveAnswerReport(actor(env.asker), input(env), NOW)).toMatchObject({ ok: true, status: "recorded" });
    const [row, ...rest] = await env.rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      kind: "wrong", spaceId: env.a.id, askerId: env.asker, question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.",
      correction: null, readSpaceIds: [env.a.id], status: "open", handledById: null, clearedAt: null, createdAt: NOW,
    });
    expect(row.documents.map((d) => [d.pageId, d.version])).toEqual([[env.docA.id, 1]]);
  });

  withEnv("읽을 수 없거나 없는 스페이스는 404이고 저장되지 않는다", async (env) => {
    const hidden = await saveAnswerReport(actor(env.aViewer), input(env, { space: env.b.key }), NOW);
    const missing = await saveAnswerReport(actor(env.aViewer), input(env, { space: `none-${randomUUID()}` }), NOW);
    expect(hidden).toEqual({ ok: false, status: 404, error: "스페이스가 없습니다." });
    expect(missing).toEqual(hidden);
    const outOfScope = actor(env.asker, { tokenScope: { readOnly: true, spaceId: env.b.id } });
    expect(await saveAnswerReport(outOfScope, input(env), NOW)).toEqual(hidden);
    expect(await env.rows()).toEqual([]);
  });

  withEnv("없는 문서, 읽을 수 없는 문서, 휴지통 문서는 이유가 같다", async (env) => {
    const trashed = await env.page(env.a.id, "trashed");
    await prisma.page.update({ where: { id: trashed.id }, data: { deletedAt: NOW } });
    const documents = [doc(env.a, "none"), doc(env.b, "doc-b"), doc(env.a, "trashed", null), doc(env.a, "doc-a")];
    expect(await saveAnswerReport(actor(env.aViewer), input(env, { documents }), NOW)).toEqual({
      ok: false, status: 400, error: expect.stringContaining("목록에서 빼지 말고"),
      invalidDocuments: documents.slice(0, 3).map(({ space, slug, version }) => ({ space, slug, version, reason: NOT_FOUND })),
    });
    expect(await env.rows()).toEqual([]);
  });

  withEnv("읽을 수 있는 문서의 없는 버전은 그렇다고 알린다", async (env) => {
    expect(await saveAnswerReport(actor(env.asker), input(env, { documents: [doc(env.a, "doc-a", 9)] }), NOW)).toMatchObject({
      ok: false, status: 400,
      invalidDocuments: [{ space: env.a.key, slug: "doc-a", version: 9, reason: "그 버전이 없습니다." }],
    });
    expect(await env.rows()).toEqual([]);
  });

  withEnv("version이 없으면 지금 버전으로 적는다", async (env) => {
    await saved(saveAnswerReport(actor(env.asker), input(env, { documents: [doc(env.a, "doc-a", null)] }), NOW));
    expect((await env.rows())[0].documents.map((d) => [d.pageId, d.version])).toEqual([[env.docA.id, 2]]);
  });

  withEnv("스페이스로 한정된 토큰은 스페이스가 채워지고, 아니면 모름으로 남는다", async (env) => {
    const scoped = actor(env.asker, { tokenScope: { readOnly: true, spaceId: env.a.id } });
    await saved(saveAnswerReport(scoped, input(env, { space: null }), NOW));
    await saved(saveAnswerReport(actor(env.asker), input(env, { space: null, question: "다른 질문" }), later(1)));
    expect((await env.rows()).map((r) => r.spaceId)).toEqual([env.a.id, null]);
  });

  withEnv("LLM Wiki 페이지는 뗀 slug와 붙은 slug를 모두 받고 문서와 헷갈리지 않는다", async (env) => {
    const wiki = await env.page(env.a.id, "wiki-운영", 1, "wiki");
    const guide = await env.page(env.a.id, "wiki-안내");
    // 제목이 "wiki 배포"인 LLM Wiki 페이지. 뗀 slug가 "wiki-배포"라서 붙은 slug처럼 보인다.
    const nested = await env.page(env.a.id, "wiki-wiki-배포", 1, "wiki");
    const plain = await env.page(env.a.id, "wiki-배포", 1, "wiki");
    const pick = async (slug: string, kind: "document" | "wiki", question: string) => {
      const r = await saved(saveAnswerReport(actor(env.asker), input(env, { question, documents: [doc(env.a, slug, 1, kind)] }), NOW));
      return (await prisma.answerReportDocument.findMany({ where: { reportId: r.id } })).map((d) => d.pageId);
    };
    expect(await pick("운영", "wiki", "1")).toEqual([wiki.id]);
    expect(await pick("wiki-운영", "wiki", "2")).toEqual([wiki.id]);
    expect(await pick("wiki-운영", "document", "3")).toEqual([wiki.id]);
    expect(await pick("wiki-안내", "document", "4")).toEqual([guide.id]);
    expect(await pick("wiki-배포", "wiki", "5")).toEqual([nested.id]);
    expect(await pick("배포", "wiki", "6")).toEqual([plain.id]);
    expect(await saveAnswerReport(actor(env.asker), input(env, { question: "7", documents: [doc(env.a, "안내", 1, "wiki")] }), NOW))
      .toMatchObject({ ok: false, status: 400, invalidDocuments: [{ slug: "안내", reason: NOT_FOUND }] });
  });

  withEnv("답에 쓴 문서가 없어도 남는다", async (env) => {
    expect(await saveAnswerReport(actor(env.asker), input(env, { kind: "not_found", documents: [] }), NOW)).toMatchObject({ status: "recorded" });
    const [row] = await env.rows();
    expect([row.kind, row.readSpaceIds, row.documents]).toEqual(["not_found", [], []]);
  });

  withEnv("같은 문서와 버전을 두 번 보내면 하나로 남는다", async (env) => {
    await saved(saveAnswerReport(actor(env.asker), input(env, { documents: [doc(env.a, "doc-a", 2), doc(env.a, "doc-a", null)] }), NOW));
    expect((await env.rows())[0].documents).toHaveLength(1);
  });

  withEnv("24시간 안의 같은 질문과 답은 한 줄로 남고 맞다고 한 내용이 더해진다", async (env) => {
    const first = await saved(saveAnswerReport(actor(env.asker), input(env), NOW));
    const second = await saved(saveAnswerReport(actor(env.asker), input(env, { question: " 숙박비  한도가 얼마야?", correction: "12만 원" }), later(1)));
    const third = await saved(saveAnswerReport(actor(env.asker), input(env), later(2)));
    expect([second, third]).toEqual([{ ok: true, id: first.id, status: "updated" }, { ok: true, id: first.id, status: "updated" }]);
    const rows = await env.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ correction: "12만 원", createdAt: NOW });
  });

  withEnv("다시 보낼 때 빠진 비공개 스페이스도 남는다", async (env) => {
    await saved(saveAnswerReport(actor(env.asker), input(env, { documents: [doc(env.b, "doc-b")] }), NOW));
    await saved(saveAnswerReport(actor(env.asker), input(env), later(1)));
    const [row, ...rest] = await env.rows();
    expect(rest).toEqual([]);
    expect([...row.readSpaceIds].sort()).toEqual([env.a.id, env.b.id].sort());
    expect(row.documents.map((d) => d.pageId).sort()).toEqual([env.docA.id, env.docB.id].sort());
  });

  withEnv("답이 다르거나, 처리했거나, 24시간이 지났거나, 다른 사람이면 새로 남는다", async (env) => {
    const statuses: string[] = [];
    const send = async (who: string, over: Partial<AnswerReportInput>, now: Date) => {
      const r = await saved(saveAnswerReport(actor(who), input(env, over), now));
      statuses.push(r.status);
      return r.id;
    };
    const first = await send(env.asker, {}, NOW);
    await send(env.asker, { answer: "11만 원입니다." }, later(1));
    await send(env.aViewer, {}, later(1));
    await prisma.answerReport.update({ where: { id: first }, data: { status: "done" } });
    await send(env.asker, {}, later(2));
    await send(env.asker, {}, later(27));
    expect(statuses).toEqual(["recorded", "recorded", "recorded", "recorded", "recorded"]);
    expect(await env.rows()).toHaveLength(5);
  });

  withEnv("동시에 두 번 보내도 한 줄이다", async (env) => {
    const results = await Promise.all([1, 2].map(() => saved(saveAnswerReport(actor(env.asker), input(env), NOW))));
    expect(results.map((r) => r.status).sort()).toEqual(["recorded", "updated"]);
    expect(await env.rows()).toHaveLength(1);
  });

  withEnv("하루 100개를 넘으면 429이고, 앞 기록에 더하는 것은 된다", async (env) => {
    const first = await saved(saveAnswerReport(actor(env.asker), input(env), NOW));
    await prisma.answerReport.createMany({ data: Array.from({ length: 99 }, (_, i) => ({
      kind: "wrong" as const, spaceId: env.a.id, askerId: env.asker, question: `q${i}`, answer: "a", fingerprint: `f${i}`, createdAt: NOW,
    })) });
    expect(await saveAnswerReport(actor(env.asker), input(env, { question: "새 질문" }), later(1)))
      .toEqual({ ok: false, status: 429, error: "하루에 남길 수 있는 기록(100개)을 넘었습니다." });
    expect(await saveAnswerReport(actor(env.asker), input(env), later(1))).toEqual({ ok: true, id: first.id, status: "updated" });
    expect(await saveAnswerReport(actor(env.asker), input(env, { question: "새 질문" }), later(25))).toMatchObject({ status: "recorded" });
  });
});

function session(userId: string, isWikiAdmin = false): SessionInfo {
  return { userId, groups: [], isWikiAdmin };
}
async function list(
  who: SessionInfo, spaceId: string, over: { status?: ReportStatus; page?: number; showAsker?: boolean } = {},
): Promise<ReportPage> {
  return listReports({ session: who, spaceId, status: "open", page: 1, showAsker: false, ...over });
}
const questions = (page: ReportPage) => page.rows.map((r) => r.question);

// R1(스페이스 a, 문서 a), R2(스페이스 a, 문서 a와 b), R3(스페이스 모름)
async function threeReports(env: Env) {
  const r1 = await saved(saveAnswerReport(actor(env.asker), input(env, { question: "R1" }), NOW));
  const r2 = await saved(saveAnswerReport(actor(env.asker), input(env, {
    question: "R2", documents: [doc(env.a, "doc-a"), doc(env.b, "doc-b")],
  }), later(1)));
  const r3 = await saved(saveAnswerReport(actor(env.asker), input(env, { question: "R3", space: null }), later(2)));
  return { r1: r1.id, r2: r2.id, r3: r3.id };
}

test.describe("보기", () => {
  withEnv("답에 쓴 문서의 스페이스를 하나라도 못 읽으면 목록과 개수에서 빠진다", async (env) => {
    await threeReports(env);
    for (const [who, expected] of [
      [env.aViewer, ["R1"]], [env.asker, ["R2", "R1"]], [env.aAdmin, ["R1"]],
    ] as const) {
      const page = await list(session(who), env.a.id);
      expect(questions(page)).toEqual(expected);
      expect(page.counts).toEqual({ open: expected.length, done: 0 });
    }
  });

  withEnv("답에 쓴 문서가 없는 기록은 그 스페이스를 읽을 수 있으면 보인다", async (env) => {
    await threeReports(env);
    await saved(saveAnswerReport(actor(env.asker), input(env, { kind: "not_found", question: "R4", documents: [] }), later(3)));
    const page = await list(session(env.aViewer), env.a.id);
    expect(questions(page)).toEqual(["R4", "R1"]);
    expect(page.counts.open).toBe(2);
    expect(page.rows[0]).toMatchObject({ kind: "not_found", documents: [] });
  });

  withEnv("권한이 바뀌면 바로 바뀐다", async (env) => {
    await threeReports(env);
    await env.grant(env.aViewer, env.b.id, "viewer");
    expect(questions(await list(session(env.aViewer), env.a.id))).toEqual(["R2", "R1"]);
  });

  withEnv("지워진 스페이스의 문서를 답에 쓴 기록은 운영자만 본다", async (env) => {
    await threeReports(env);
    await prisma.space.delete({ where: { id: env.b.id } });
    expect(questions(await list(session(env.asker), env.a.id))).toEqual(["R1"]);
    expect(questions(await list(session(env.aAdmin, true), env.a.id))).toEqual(["R2", "R1"]);
  });

  withEnv("showAsker가 아니면 결과에 질문한 사람이 없다", async (env) => {
    await threeReports(env);
    const hidden = await list(session(env.asker), env.a.id);
    expect(hidden.rows).toHaveLength(2);
    expect(hidden.rows.some((r) => "askerName" in r)).toBe(false);
    const asker = await prisma.user.findUniqueOrThrow({ where: { id: env.asker } });
    for (const secret of [asker.id, asker.name, asker.username!]) expect(JSON.stringify(hidden)).not.toContain(secret);
    const shown = await list(session(env.aAdmin), env.a.id, { showAsker: true });
    expect(shown.rows.map((r) => r.askerName)).toEqual([asker.name]);
  });

  withEnv("답에 쓴 문서는 그때 버전으로 가는 링크와 지금 버전을 준다", async (env) => {
    await threeReports(env);
    const documents = async () => (await list(session(env.aViewer), env.a.id)).rows[0].documents;
    expect(await documents()).toEqual([
      { title: "제목 doc-a", version: 1, currentVersion: 2, href: `/s/${env.a.key}/doc-a/history/1` },
    ]);
    await prisma.page.update({ where: { id: env.docA.id }, data: { deletedAt: NOW } });
    expect(await documents()).toEqual([{ title: "제목 doc-a", version: 1, currentVersion: 2, href: null }]);
  });

  withEnv("목록을 여는 사이에 저장된 비공개 기록이 그 한 번에도 새지 않는다", async (env) => {
    await saved(saveAnswerReport(actor(env.asker), input(env), NOW));
    // 권한 표를 잠가, 목록이 "못 읽는 스페이스"를 고른 뒤 기록을 읽기 전에 멈추게 한다.
    let opening: ReturnType<typeof list> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "SpacePermission" IN ACCESS EXCLUSIVE MODE`;
      opening = list(session(env.aViewer), env.a.id);
      await expect.poll(async () => {
        const [row] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = '"SpacePermission"'::regclass`;
        return row.n;
      }).toBeGreaterThan(0);
      await prisma.answerReport.create({ data: {
        kind: "wrong", spaceId: env.a.id, askerId: env.asker, question: "비공개 내용", answer: "비공개 답",
        readSpaceIds: [env.b.id], fingerprint: randomUUID(), createdAt: later(1),
      } });
    }, { timeout: 20_000 });
    const page = await opening!;
    expect(questions(page)).toEqual(["숙박비 한도가 얼마야?"]);
    expect(page.counts.open).toBe(1);
    expect(questions(await list(session(env.aViewer), env.a.id))).toEqual(["숙박비 한도가 얼마야?"]);
  });

  withEnv("답에 쓴 문서는 제목 가나다순, 같은 문서는 버전순으로 준다", async (env) => {
    for (const slug of ["출장", "국내-출장비-규정", "복리후생"]) await env.page(env.a.id, slug);
    const documents = [doc(env.a, "출장"), doc(env.a, "doc-a", 2), doc(env.a, "국내-출장비-규정"), doc(env.a, "복리후생"), doc(env.a, "doc-a", 1)];
    await saved(saveAnswerReport(actor(env.asker), input(env, { documents }), NOW));
    const [row] = (await list(session(env.aViewer), env.a.id)).rows;
    expect(row.documents.map((d) => `${d.title.replace("제목 ", "")} v${d.version}`))
      .toEqual(["국내-출장비-규정 v1", "복리후생 v1", "출장 v1", "doc-a v1", "doc-a v2"]);
  });

  withEnv("없는 쪽은 마지막 쪽으로 맞춘다", async (env) => {
    expect(await list(session(env.aViewer), env.a.id, { page: 999 }))
      .toEqual({ rows: [], page: 1, totalPages: 1, counts: { open: 0, done: 0 } });
    await prisma.answerReport.createMany({ data: Array.from({ length: 51 }, (_, i) => ({
      kind: "wrong" as const, spaceId: env.a.id, askerId: env.asker, question: `q${i}`, answer: "a", readSpaceIds: [],
      fingerprint: `f${i}`, createdAt: new Date(NOW.getTime() + i * 1000),
    })) });
    const last = await list(session(env.aViewer), env.a.id, { page: 999 });
    expect([last.page, last.totalPages, last.counts.open, questions(last)]).toEqual([2, 2, 51, ["q0"]]);
    expect((await list(session(env.aViewer), env.a.id)).rows).toHaveLength(50);
  });

  withEnv("스페이스를 모르는 기록은 목록에 없다", async (env) => {
    await threeReports(env);
    const operator = session(env.aAdmin, true);
    const inA = await list(operator, env.a.id);
    const inB = await list(operator, env.b.id);
    expect([questions(inA), inA.counts.open, questions(inB), inB.counts.open]).toEqual([["R2", "R1"], 2, [], 0]);
  });

  withEnv("최신이 먼저 온다", async (env) => {
    const same = { kind: "wrong" as const, spaceId: env.a.id, answer: "a", readSpaceIds: [], fingerprint: "f" };
    const mark = randomUUID();
    await prisma.answerReport.createMany({ data: [
      { ...same, id: `${mark}-1`, question: "같은 때 1", createdAt: NOW },
      { ...same, id: `${mark}-2`, question: "같은 때 2", createdAt: NOW },
      { ...same, id: `${mark}-0`, question: "나중", createdAt: later(1) },
    ] });
    expect(questions(await list(session(env.aViewer), env.a.id))).toEqual(["나중", "같은 때 2", "같은 때 1"]);
  });
});

const row = (id: string) => prisma.answerReport.findUniqueOrThrow({ where: { id }, include: { documents: true } });

test.describe("처리", () => {
  withEnv("먼저 처리한 것이 남는다", async (env) => {
    const { r1 } = await threeReports(env);
    const where = await visibleReportWhere(session(env.aEditor), env.a.id);
    expect(await handleReport(where, r1, env.aEditor, later(3))).toBe("ok");
    expect(await handleReport(where, r1, env.aAdmin, later(4))).toBe("already");
    // 단추를 두 번 누른 같은 사람에게는 "다른 사람이 처리했다"고 알리지 않는다.
    expect(await handleReport(where, r1, env.aEditor, later(4))).toBe("ok");
    expect(await row(r1)).toMatchObject({ status: "done", handledById: env.aEditor, handledAt: later(3), clearedAt: null });
    const page = await list(session(env.aViewer), env.a.id, { status: "done" });
    expect(page.counts).toEqual({ open: 0, done: 1 });
    expect(page.rows[0]).toMatchObject({ status: "done", handledByName: expect.stringContaining("이름-a-editor"), handledAt: later(3) });
  });

  withEnv("볼 수 없는 기록과 다른 스페이스의 기록은 바뀌지 않는다", async (env) => {
    const { r1, r2, r3 } = await threeReports(env);
    const before = await env.rows();
    const inA = await visibleReportWhere(session(env.aAdmin), env.a.id);
    const inB = await visibleReportWhere(session(env.aAdmin, true), env.b.id);
    for (const change of [handleReport, clearReport]) {
      expect(await change(inA, r2, env.aAdmin, later(3))).toBe("gone");
      expect(await change(inA, r3, env.aAdmin, later(3))).toBe("gone");
      expect(await change(inA, randomUUID(), env.aAdmin, later(3))).toBe("gone");
      expect(await change(inB, r1, env.aAdmin, later(3))).toBe("gone");
    }
    expect(await env.rows()).toEqual(before);
  });

  withEnv("내용을 지우면 글과 문서 목록이 비고 줄은 남는다", async (env) => {
    const { r1, r2 } = await threeReports(env);
    await prisma.answerReport.updateMany({ where: { id: { in: [r1, r2] } }, data: { correction: "12만 원" } });
    const where = await visibleReportWhere(session(env.aAdmin, true), env.a.id);
    await handleReport(where, r2, env.aEditor, later(3));
    expect(await clearReport(where, r1, env.aAdmin, later(4))).toBe("ok");
    expect(await clearReport(where, r2, env.aAdmin, later(4))).toBe("ok");
    const empty = { question: "", answer: "", correction: null, fingerprint: "", documents: [], status: "done", askerId: env.asker, clearedAt: later(4) };
    expect(await row(r1)).toMatchObject({ ...empty, readSpaceIds: [env.a.id], handledById: env.aAdmin, handledAt: later(4) });
    expect(await row(r2)).toMatchObject({ ...empty, handledById: env.aEditor, handledAt: later(3) });
    expect((await row(r2)).readSpaceIds.sort()).toEqual([env.a.id, env.b.id].sort());
    // 비공개 스페이스를 본 기록은 내용을 지운 뒤에도 같은 사람에게만 보인다.
    const seen = await list(session(env.aViewer), env.a.id, { status: "done" });
    expect(seen.rows.map((r) => [r.id, r.cleared])).toEqual([[r1, true]]);
  });

  withEnv("id 자리에 조건을 넣어도 다른 기록이 바뀌지 않는다", async (env) => {
    await threeReports(env);
    const before = await env.rows();
    const where = await visibleReportWhere(session(env.aAdmin), env.a.id);
    for (const change of [handleReport, clearReport]) {
      await expect(change(where, { not: "" } as never, env.aAdmin, later(3))).rejects.toThrow();
    }
    expect(await env.rows()).toEqual(before);
  });

  withEnv("내용을 지운 기록은 같은 것을 다시 보내도 채워지지 않는다", async (env) => {
    const { r1 } = await threeReports(env);
    const where = await visibleReportWhere(session(env.aAdmin), env.a.id);
    expect(await clearReport(where, r1, env.aAdmin, later(3))).toBe("ok");
    const again = await saved(saveAnswerReport(actor(env.asker), input(env, { question: "R1" }), later(4)));
    expect(again.status).toBe("recorded");
    expect(again.id).not.toBe(r1);
    expect((await row(r1)).question).toBe("");
    expect(await clearReport(where, r1, env.aAdmin, later(5))).toBe("already");
    expect(await handleReport(where, r1, env.aAdmin, later(5))).toBe("already");
    expect((await row(r1)).clearedAt).toEqual(later(3));
  });

  withEnv("집계의 수가 맞고 글과 이름이 없다", async (env) => {
    const { r1, r2 } = await threeReports(env);
    await saved(saveAnswerReport(actor(env.aViewer), input(env, { kind: "not_found", question: "R4", documents: [] }), later(2)));
    const cleared = await saved(saveAnswerReport(actor(env.asker), input(env, { question: "R5" }), later(2)));
    const where = await visibleReportWhere(session(env.aAdmin, true), env.a.id);
    // R1: 처리하기 전에 처리한 사람이 그 스페이스의 문서를 저장했다. R2: 처리한 뒤에 저장했다.
    const edit = (authorId: string, version: number, createdAt: Date) => prisma.pageRevision.create({
      data: { pageId: env.docA.id, version, title: "t", content: "", authorId, createdAt },
    });
    await edit(env.aEditor, 3, later(3));
    await handleReport(where, r1, env.aEditor, later(4));
    await handleReport(where, r2, env.aAdmin, later(4));
    await edit(env.aAdmin, 4, later(5));
    await clearReport(where, cleared.id, env.aAdmin, later(6));

    const sql = readFileSync("scripts/answer-reports-summary.sql", "utf8");
    const summary = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(sql);
    const mine = summary.find((r) => r.space_key === env.a.key);
    expect(mine).toEqual({ space_key: env.a.key, total: 3, wrong: 2, not_found: 1, askers: 2, done: 2, done_after_edit: 1 });
    expect(summary.find((r) => r.space_key === "(스페이스 모름)")!.total).toBeGreaterThanOrEqual(1);
    const totals = summary.map((r) => r.total as number);
    expect(totals).toEqual([...totals].sort((x, y) => y - x));
  });
});
