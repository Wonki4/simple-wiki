import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

test("같은 원문 버전으로 항목을 되돌리면 다시 적용하고, 같은 요청의 재전송은 중복 반영하지 않는다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `reapply-${randomUUID()}`, name: "되돌리기 검증", visibility: "restricted" } });
  const api = `/api/spaces/${space.key}`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const secret = "swk_" + randomBytes(32).toString("base64url");
    await db.apiToken.create({ data: {
      userId, spaceId: space.id, name: "검증", readOnly: false, prefix: secret.slice(0, 12),
      tokenHash: createHash("sha256").update(secret).digest("hex"),
    } });
    const headers = { Authorization: `Bearer ${secret}` };
    const created = await request.post(`${api}/pages`, { headers, data: { title: "plan-review", content: "A안과 B안을 검토했다." } });
    expect(created.status()).toBe(201);
    const source = await created.json();
    const choose = async (text: string, expectedVersion: number) => {
      const response = await request.put(`${api}/pages/${source.slug}/llm-wiki`, { headers, data: {
        pageId: source.pageId, version: 1, topics: [{ key: "plan", title: "계획", expectedVersion,
          changes: [{ key: "choice", kind: "discussion", text, evidence: "A안과 B안을 검토했다." }] }],
      } });
      return { status: response.status(), body: await response.json() };
    };
    const topic = async () => {
      const { version, items } = await (await request.get(`${api}/llm-wiki/plan`, { headers })).json();
      return { version, choice: items[0].text };
    };

    expect(await choose("A안을 따른다.", 0)).toEqual({ status: 200, body: { version: 1, topics: [{ key: "plan", version: 1 }] } });
    expect((await choose("B안을 따른다.", 1)).body.topics).toEqual([{ key: "plan", version: 2 }]);
    // A late duplicate of the first request reports its original result and leaves the newer claim alone.
    expect((await choose("A안을 따른다.", 0)).body.topics).toEqual([{ key: "plan", version: 1 }]);
    expect(await topic()).toEqual({ version: 2, choice: "B안을 따른다." });
    // Sent against the current version, the same claim is a new edit that restores the earlier wording.
    expect((await choose("A안을 따른다.", 2)).body.topics).toEqual([{ key: "plan", version: 3 }]);
    expect(await topic()).toEqual({ version: 3, choice: "A안을 따른다." });
    expect((await choose("A안을 따른다.", 2)).body.topics).toEqual([{ key: "plan", version: 3 }]);
    expect((await choose("B안을 따른다.", 1)).body.topics).toEqual([{ key: "plan", version: 2 }]);
    expect(await topic()).toEqual({ version: 3, choice: "A안을 따른다." });
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
