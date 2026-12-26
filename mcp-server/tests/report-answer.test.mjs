import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../dist/tools.js";

async function connect(t, reply) {
  const server = createWikiMcpServer("report-test", "http://wiki.internal");
  const client = new Client({ name: "report-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer report-test");
    requests.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(init.body) });
    return reply();
  });
  return {
    requests,
    report: args => client.callTool({ name: "report_answer", arguments: args }),
    tool: (await client.listTools()).tools.find(tool => tool.name === "report_answer"),
  };
}
const recorded = () => Response.json({ id: "r1", status: "recorded", message: "기록했습니다. 사용자에게 한 줄로 알리세요." }, { status: 201 });
const full = {
  kind: "wrong", question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.", space: "hr", correction: "12만 원",
  documents: [{ space: "hr", slug: "출장비-규정", version: 3, kind: "document" }, { space: "hr", slug: "출장", kind: "wiki" }],
};

test("인자를 그대로 보내고, 뺀 인자는 본문에도 없다", async t => {
  const { report, requests } = await connect(t, recorded);
  const result = await report(full);
  assert.equal(result.isError, false);
  assert.match(result.content[0].text, /사용자에게 한 줄로 알리세요/);
  const least = { kind: "not_found", question: "법인카드 분실하면?", answer: "찾지 못했습니다.", documents: [] };
  await report(least);
  assert.deepEqual(requests, [full, least].map(body => ({ path: "/api/answer-reports", method: "POST", body })));
});

test("문서 목록이 틀리면 이유를 LLM에게 돌려준다", async t => {
  const { report } = await connect(t, () => Response.json({
    error: "답에 쓴 문서 목록에 고칠 것이 있습니다.",
    invalidDocuments: [{ space: "hr", slug: "없음", version: null, reason: "문서를 찾을 수 없습니다." }],
  }, { status: 400 }));
  const result = await report(full);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /HTTP 400/);
  assert.match(result.content[0].text, /문서를 찾을 수 없습니다\./);
});

test("documents가 없으면 보내지 않고 오류를 낸다", async t => {
  const { report, requests } = await connect(t, recorded);
  const { documents, ...rest } = full;
  const result = await report(rest).catch(error => ({ isError: true, error }));
  assert.equal(result.isError, true);
  assert.deepEqual(requests, []);
});

test("도구 설명이 무엇을 언제 남기는지 알려 준다", async t => {
  const { tool } = await connect(t, recorded);
  for (const phrase of ["묻지 않고 기록한 뒤", "제목이나 내용이 들어간 문서를 빠짐없이", "열어 봤지만 쓰지 않은 문서는 넣지 않습니다",
    "상관없는 문서의 제목과 내용은 적지 않습니다", "질문한 사람의 이름", "읽기 전용 토큰으로도"])
    assert.ok(tool.description.includes(phrase), phrase);
  assert.deepEqual([...tool.inputSchema.required].sort(), ["answer", "documents", "kind", "question"]);
});
