import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

test("옛 LLM Wiki 주제 API는 모든 메서드에서 410과 업그레이드 안내를 돌려준다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `gone-${randomUUID().slice(0, 8)}`, name: "옛 API", visibility: "restricted" } });
  try {
    await db.user.create({ data: { id: userId, name: "토큰 편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const secret = "swk_" + randomBytes(32).toString("base64url");
    await db.apiToken.create({ data: {
      userId, spaceId: space.id, name: "쓰기", readOnly: false, prefix: secret.slice(0, 12),
      tokenHash: createHash("sha256").update(secret).digest("hex"),
    } });
    const write = { Authorization: `Bearer ${secret}` };
    for (const [method, path] of [
      ["get", "/llm-wiki"], ["get", "/llm-wiki/any"], ["delete", "/llm-wiki/any?expectedVersion=1"],
      ["put", "/llm-wiki/any/article"], ["put", "/pages/any/llm-wiki"], ["post", "/llm-wiki"],
    ] as const) {
      const res = await request[method](`/api/spaces/${space.key}${path}`, { headers: write, data: {} });
      expect(res.status(), `${method} ${path}`).toBe(410);
      expect((await res.json()).error).toContain("2.0.0");
    }
    // 인증 없이도 같은 답이다(내용이 없으므로)
    expect((await request.get(`/api/spaces/${space.key}/llm-wiki`)).status()).toBe(410);
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  }
});
