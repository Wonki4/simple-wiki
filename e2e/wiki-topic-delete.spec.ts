import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const CANARY = "카나리 첫 구간은 오류율이 1% 아래일 때만 확대한다.";
const ONCALL = "야간 장애는 당번 책임자에게 먼저 전화한다.";

async function issue(db: PrismaClient, userId: string, spaceId: string, readOnly: boolean) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: readOnly ? "읽기" : "쓰기", readOnly, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

const patch = (key: string, title: string, evidence: string, extra: object = {}) => ({
  key, title, expectedVersion: 0, ...extra, changes: [{ key: "rule", kind: "current", text: evidence, evidence }],
});

test("주제 삭제는 읽은 버전이 맞을 때만 주제와 항목·본문을 지우고 원문은 남긴다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `delete-${randomUUID()}`, name: "주제 삭제", visibility: "restricted" } });
  const api = `/api/spaces/${space.key}`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const write = await issue(db, userId, space.id, false);
    const read = await issue(db, userId, space.id, true);
    const source = await (await request.post(`${api}/pages`, { headers: write, data: { title: "배포 회의록", content: `${CANARY}\n\n${ONCALL}` } })).json();
    const save = (...topics: object[]) => request.put(`${api}/pages/${source.slug}/llm-wiki`, { headers: write, data: { pageId: source.pageId, version: 1, topics } });
    expect((await save(patch("meeting-notes", "배포 회의록", CANARY), patch("oncall", "야간 장애 연락", ONCALL))).status()).toBe(200);
    const junk = `${api}/llm-wiki/meeting-notes`;
    expect((await request.put(`${junk}/article`, { headers: write, data: {
      expectedVersion: 1, expectedArticleVersion: 0, sections: [{ heading: null, paragraphs: [{ text: "첫 구간 기준을 설명한다.", refs: ["rule"] }] }],
    } })).ok()).toBe(true);
    const remove = (url: string, headers: Record<string, string>, expectedVersion?: number | string) =>
      request.delete(url, { headers, ...(expectedVersion !== undefined && { params: { expectedVersion: String(expectedVersion) } }) });

    expect((await remove(junk, write)).status()).toBe(400);
    expect((await remove(junk, write, "최신")).status()).toBe(400);
    expect((await remove(junk, read, 1)).status()).toBe(403);
    expect((await request.delete(junk, { params: { expectedVersion: "1" } })).status()).toBe(401);
    const stale = await remove(junk, write, 2);
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ topicKey: "meeting-notes", currentVersion: 1 });
    expect((await remove(`${api}/llm-wiki/없는-주제`, write, 1)).status()).toBe(404);
    expect((await request.get(junk, { headers: read })).status()).toBe(200);

    const removed = await remove(junk, write, 1);
    expect(removed.status()).toBe(200);
    expect(await removed.json()).toEqual({ key: "meeting-notes", version: 1 });
    expect((await request.get(junk, { headers: read })).status()).toBe(404);
    expect((await remove(junk, write, 1)).status()).toBe(404);
    const topics = await db.wikiTopic.findMany({ where: { spaceId: space.id }, select: { key: true, _count: { select: { items: true } } } });
    expect(topics).toEqual([{ key: "oncall", _count: { items: 1 } }]);
    expect(await db.wikiTopicArticle.count({ where: { topic: { spaceId: space.id } } })).toBe(0);
    expect((await request.get(`${api}/pages/${source.slug}`, { headers: read })).status()).toBe(200);

    // The key is free again, and making a topic beside the remaining one still asks for the list first.
    const again = await save(patch("meeting-notes", "단계적 배포", CANARY));
    expect(again.status()).toBe(409);
    const { createToken } = await again.json();
    expect(await (await save(patch("meeting-notes", "단계적 배포", CANARY, { createToken }))).json())
      .toEqual({ version: 1, topics: [{ key: "meeting-notes", version: 1 }] });
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});

test("편집 권한이 있으면 주제 화면에서 확인을 거쳐 주제를 삭제하고, 열람자에게는 삭제가 보이지 않는다", async ({ page, browser, request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `delete-ui-${randomUUID()}`, name: "주제 삭제 화면" } });
  const api = `/api/spaces/${space.key}`;
  const topicPage = `/s/${space.key}/-/llm-wiki/meeting-notes`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const write = await issue(db, userId, space.id, false);
    const source = await (await request.post(`${api}/pages`, { headers: write, data: { title: "배포 회의록", content: CANARY } })).json();
    const saved = await request.put(`${api}/pages/${source.slug}/llm-wiki`, { headers: write, data: {
      pageId: source.pageId, version: 1, topics: [patch("meeting-notes", "배포 회의록 주제", CANARY)],
    } });
    expect(saved.status()).toBe(200);

    // Everyone in the organization can read the space, but only editors may remove a topic.
    await login(page, "alice", "alice1234");
    await page.goto(topicPage);
    await expect(page.getByRole("heading", { name: "배포 회의록 주제" })).toBeVisible();
    await expect(page.getByRole("button", { name: "주제 더보기" })).toHaveCount(0);

    const admin = await browser.newContext();
    try {
      const adminPage = await admin.newPage();
      await login(adminPage, "wiki-admin", "admin1234");
      await adminPage.goto(topicPage);
      const messages: string[] = [];
      adminPage.once("dialog", dialog => { messages.push(dialog.message()); void dialog.dismiss(); });
      await adminPage.getByRole("button", { name: "주제 더보기" }).click();
      await adminPage.getByRole("button", { name: "주제 삭제", exact: true }).click();
      expect(messages[0]).toContain("원문 문서는 그대로");
      expect(await db.wikiTopic.count({ where: { spaceId: space.id } })).toBe(1);

      // A topic that changed after the page was opened is kept, and the reader is told why.
      await db.wikiTopic.updateMany({ where: { spaceId: space.id }, data: { version: 2 } });
      adminPage.once("dialog", dialog => void dialog.accept());
      await adminPage.getByRole("button", { name: "주제 삭제", exact: true }).click();
      await expect(adminPage.getByRole("alert").filter({ hasText: "주제가 방금 바뀌었습니다" })).toBeVisible();
      expect(await db.wikiTopic.count({ where: { spaceId: space.id } })).toBe(1);

      adminPage.once("dialog", dialog => void dialog.accept());
      await adminPage.getByRole("button", { name: "주제 더보기" }).click();
      await adminPage.getByRole("button", { name: "주제 삭제", exact: true }).click();
      await adminPage.waitForURL(url => url.pathname.endsWith("/-/llm-wiki"));
      await expect(adminPage.getByRole("link", { name: "배포 회의록 주제" })).toHaveCount(0);
      expect(await db.wikiTopic.count({ where: { spaceId: space.id } })).toBe(0);
      expect(await db.page.count({ where: { spaceId: space.id, deletedAt: null } })).toBe(1);
    } finally {
      await admin.close();
    }
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
