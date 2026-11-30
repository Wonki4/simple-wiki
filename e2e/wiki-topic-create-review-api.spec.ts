import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

const CONTENT = [
  "카나리 첫 구간은 오류율이 1% 아래일 때만 확대한다.",
  "주말 저유량 배포는 리허설로 취급한다.",
  "야간 장애는 당번 책임자에게 먼저 전화한다.",
  "입금 차이와 수수료는 분리해서 기록한다.",
].join("\n\n");

test("이미 주제가 있는 스페이스에서는 기존 주제 목록을 확인한 뒤에만 새 주제를 만든다", async ({ request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `review-${randomUUID()}`, name: "새 주제 확인", visibility: "restricted" } });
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
    const created = await request.post(`${api}/pages`, { headers, data: { title: "배포 운영 회의록", content: CONTENT } });
    expect(created.status()).toBe(201);
    const source = await created.json();
    const save = async (...topics: object[]) => {
      const response = await request.put(`${api}/pages/${source.slug}/llm-wiki`, { headers, data: { pageId: source.pageId, version: 1, topics } });
      return { status: response.status(), body: await response.json() };
    };
    const topic = (key: string, title: string, expectedVersion: number, item: string, evidence: string, extra: object = {}) => ({
      key, title, expectedVersion, ...extra, changes: [{ key: item, kind: "current", text: evidence, evidence }],
    });
    const listed = async (params: Record<string, string> = {}) =>
      (await (await request.get(`${api}/llm-wiki`, { headers, params })).json()).topics.map((t: { key: string }) => t.key);

    // The first topic of a space has nothing to be compared with.
    const rollout = topic("rollout", "단계적 배포", 0, "canary", "카나리 첫 구간은 오류율이 1% 아래일 때만 확대한다.");
    expect(await save(rollout)).toEqual({ status: 200, body: { version: 1, topics: [{ key: "rollout", version: 1 }] } });

    const oncall = topic("oncall", "야간 장애 연락", 0, "call", "야간 장애는 당번 책임자에게 먼저 전화한다.");
    const first = await save(oncall);
    expect(first.status).toBe(409);
    expect(first.body).toMatchObject({
      newTopicKeys: ["oncall"], existingTopics: [{ key: "rollout", title: "단계적 배포", itemCount: 1 }],
    });
    expect(first.body.createToken).toMatch(/^[0-9a-f]{16}$/);
    expect(await listed()).toEqual(["rollout"]);

    // An existing topic keeps growing without a token, and a refused request saves none of its topics.
    const weekend = topic("rollout", "단계적 배포", 1, "weekend", "주말 저유량 배포는 리허설로 취급한다.");
    expect((await save(weekend, oncall)).status).toBe(409);
    expect((await (await request.get(`${api}/llm-wiki/rollout`, { headers })).json()).version).toBe(1);
    expect((await save(weekend)).body.topics).toEqual([{ key: "rollout", version: 2 }]);

    expect((await save({ ...oncall, createToken: "0000000000000000" })).body.createToken).toBe(first.body.createToken);
    expect((await save({ ...oncall, createToken: first.body.createToken })).body.topics).toEqual([{ key: "oncall", version: 1 }]);
    // A retransmission of the accepted request reports the same result.
    expect((await save({ ...oncall, createToken: first.body.createToken })).body.topics).toEqual([{ key: "oncall", version: 1 }]);

    // The token names the topic set that was shown, so it stops working once that set changes.
    const settlement = topic("settlement", "정산 대사", 0, "fees", "입금 차이와 수수료는 분리해서 기록한다.", { createToken: first.body.createToken });
    const stale = await save(settlement);
    expect(stale.status).toBe(409);
    expect(stale.body.createToken).not.toBe(first.body.createToken);
    expect(stale.body.existingTopics.map((t: { key: string }) => t.key).sort()).toEqual(["oncall", "rollout"]);

    // A topic that already covers the new text is listed first, whatever the new topic is called.
    const duplicate = await save(topic("midnight-calls", "새벽 전화 순서", 0, "call", "야간 장애는 당번 책임자에게 먼저 전화한다."));
    expect(duplicate.body.existingTopics[0].key).toBe("oncall");

    // Search reads item text as well as the title, and every word has to appear somewhere in the topic.
    expect(await listed({ q: "리허설" })).toEqual(["rollout"]);
    expect(await listed({ q: "배포 카나리" })).toEqual(["rollout"]);
    expect(await listed({ q: "야간 리허설" })).toEqual([]);
    expect(await listed({ q: "ONCALL" })).toEqual(["oncall"]);
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
