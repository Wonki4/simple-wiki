import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

test("주제 본문은 동시 수정을 구별하고, 보이지 않는 근거와 낡은 판본을 숨긴다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `article-${randomUUID()}`, name: "주제 본문 검증", visibility: "restricted" } });
  const api = `/api/spaces/${space.key}`;
  const url = `${api}/llm-wiki/release`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    async function token(readOnly: boolean) {
      const secret = "swk_" + randomBytes(32).toString("base64url");
      await db.apiToken.create({ data: {
        userId, spaceId: space.id, name: "검증", readOnly, prefix: secret.slice(0, 12),
        tokenHash: createHash("sha256").update(secret).digest("hex"),
      } });
      return { Authorization: `Bearer ${secret}` };
    }
    const editor = await token(false);
    const reader = await token(true);
    const detail = async () => (await request.get(url, { headers: reader })).json();
    const put = (expectedVersion: number, expectedArticleVersion: number, text: string, refs: string[], headers = editor) =>
      request.put(`${url}/article`, { headers, data: { expectedVersion, expectedArticleVersion, sections: [
        { heading: null, paragraphs: [{ text, refs }] },
      ] } });
    async function addSource(key: string, expectedVersion: number) {
      const response = await request.post(`${api}/pages`, { headers: editor, data: { title: key, content: key } });
      expect(response.status()).toBe(201);
      const page = await response.json();
      expect((await request.put(`${api}/pages/${page.slug}/llm-wiki`, { headers: editor, data: {
        pageId: page.pageId, version: 1, topics: [{ title: "배포", key: "release", expectedVersion,
          changes: [{ key, kind: "current", text: key, evidence: key }] }],
      } })).status()).toBe(200);
      return page.slug as string;
    }
    await addSource("limit", 0);
    const sample = await addSource("sample", 1);
    const keys = ["limit", "sample"];
    expect(await detail()).toMatchObject({ article: null, articleVersion: 0, version: 2 });
    expect((await put(2, 0, "안내", keys, reader)).status()).toBe(403);
    expect((await put(2, 0, "안내", ["limit"])).status()).toBe(422);
    expect((await put(2, 0, "안내", ["limit", "sample", "foreign"])).status()).toBe(422);
    const responses = await Promise.all(["첫 번째 원고", "두 번째 원고"].map(text => put(2, 0, text, keys)));
    expect(responses.map(response => response.status()).sort()).toEqual([200, 409]);
    const published = await detail();
    const text = published.article.sections[0].paragraphs[0].text;
    expect(await (await put(2, 0, text, keys)).json()).toEqual({ articleVersion: 1, version: 2 });
    expect(published.articleVersion).toBe(1);
    const deleted = await request.delete(`${api}/pages/${sample}`, { headers: editor });
    expect(deleted.status()).toBe(200);
    const { trashId } = await deleted.json();
    expect(await detail()).toMatchObject({ article: null, articleVersion: 1 });
    expect((await put(2, 1, text, keys)).status()).toBe(422);
    expect((await request.post(`${api}/trash/${trashId}/restore`, { headers: editor })).status()).toBe(200);
    expect((await detail()).article).toEqual(published.article);
    await addSource("exception", 2);
    expect(await detail()).toMatchObject({ article: null, articleVersion: 1, version: 3 });
    expect((await put(2, 1, text, keys)).status()).toBe(409);
    expect(await (await put(3, 1, "예외를 반영한 안내", [...keys, "exception"])).json())
      .toEqual({ articleVersion: 2, version: 3 });
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
