import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

async function issue(db: PrismaClient, userId: string, spaceId: string, readOnly: boolean) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: readOnly ? "읽기" : "쓰기", readOnly, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

test("문서 쓰기 경로는 LLM Wiki 페이지를 409로 거절하고 wiki/ 제목을 예약한다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `wikiguard-${randomUUID()}`, name: "위키 페이지 보호", visibility: "restricted" } });
  const api = `/api/spaces/${space.key}`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const write = await issue(db, userId, space.id, false);
    const read = await issue(db, userId, space.id, true);

    const content = "장애 대응 위키 페이지 본문";
    const wikiPage = await db.page.create({ data: {
      spaceId: space.id, slug: "wiki-장애-대응", title: "장애 대응", content, kind: "wiki",
      createdById: userId, updatedById: userId,
      revisions: { create: { version: 1, title: "장애 대응", content, authorId: userId, source: "web" } },
    } });

    expect((await request.post(`${api}/pages`, { headers: write, data: { title: "wiki/장애 대응", content: "" } })).status()).toBe(400);

    const base = `${api}/pages/${encodeURIComponent("wiki-장애-대응")}`;
    const calls = [
      ["put", "", { title: "x", content: "x" }], ["delete", "", undefined],
      ["post", "/append", { content: "x" }], ["post", "/replace", { old_string: "a", new_string: "b" }],
      ["post", "/revert", { version: 1 }], ["post", "/move", { parent: null }],
      ["put", "/html", { baseVersion: 1, html: "<p>x</p>" }],
      ["put", "/timeline", { version: 1, entries: [{ kind: "decision", summary: "x", evidence: "x" }] }],
    ] as const;
    for (const [method, path, data] of calls) {
      const res = await request[method](`${base}${path}`, { headers: write, data });
      expect(res.status(), `${method} ${path}`).toBe(409);
      expect((await res.json()).wikiPage, `${method} ${path}`).toBe("장애-대응");
    }
    expect((await request.get(base, { headers: read })).status()).toBe(200);
    const after = await db.page.findUniqueOrThrow({ where: { id: wikiPage.id } });
    expect([after.content, after.version, after.deletedAt]).toEqual([content, 1, null]);

    // 휴지통에서 다른 주소로 복원하면 wiki- 접두사가 유지된다
    await db.page.update({ where: { id: wikiPage.id }, data: { deletedSlug: "wiki-장애-대응", slug: `trash:${wikiPage.id}`, deletedAt: new Date(), deletedById: userId } });
    const restored = await request.post(`${api}/trash/${wikiPage.id}/restore?slug=${encodeURIComponent("새 주소")}`, { headers: write });
    expect(restored.status()).toBe(200);
    expect((await restored.json()).slug).toBe("wiki-새-주소");
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
