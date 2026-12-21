import { test } from "node:test";
import assert from "node:assert/strict";
import { solveOne, SUBMIT_ANSWER_TOOL, systemPrompt } from "../lib/solve.mjs";
import { LlmContextError, InfraError } from "../lib/llm.mjs";
import { withRetry } from "../lib/mcp.mjs";
import { verdictOf } from "../lib/verdict.mjs";
import { fakeLlm, fakeMcp, toolCall, assistant, assistantText } from "./fakes.mjs";

const TOOL_NAMES = ["list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"];
const mcpTools = TOOL_NAMES.map((name) => ({ name, description: `${name} 설명`, inputSchema: { type: "object", properties: {} } }));

const ctx = () => ({
  space: "DOCS",
  wikiSources: new Map([["p", [{ slug: "d1", changed: true }]]]),
  wikiPageSlugs: new Set(["wiki-p"]),
  roleSlugs: new Set(),
  changedSources: new Set(["d1"]),
  sourceDocs: new Map(),
});
const question = { id: "q1", question: "배포는 어떻게 하나요?", expect: "answer" };
const json = (o) => ({ text: JSON.stringify(o), isError: false });
const submit = (o) => toolCall("submit_answer", o);
const okSubmit = () => submit({ answered: true, answer: "A", citations: ["p"] });

function setup({ script, handler, arm = "wiki", mcpOpts = {}, llmOpts }) {
  const llm = fakeLlm(script, llmOpts);
  const mcp = fakeMcp({ instructions: "서버 안내문", tools: mcpTools, handler: handler ?? (() => json({})), ...mcpOpts });
  return { llm, mcp, run: (extra = {}) => solveOne({ question, arm, ctx: ctx(), llm, mcp, ...extra }) };
}

test("위키를 읽고 답한다", async () => {
  const wikiPage = { slug: "p", title: "P", content: "본문", version: 2, sources: [{ slug: "d1", title: "T", citedVersion: 1, currentVersion: 2, changed: true, trashed: false }] };
  const { llm, mcp, run } = setup({
    script: [assistant(toolCall("get_wiki_page", { slug: "p" })), assistant(okSubmit())],
    handler: () => json(wikiPage),
  });
  const rec = await run();
  assert.equal(rec.status, "answered");
  assert.equal(rec.qid, "q1");
  assert.equal(rec.arm, "wiki");
  assert.equal(rec.answer, "A");
  assert.deepEqual(rec.citations, ["p"]);
  assert.equal(rec.model, "fake-model");
  assert.deepEqual(rec.calls[0].read, { kind: "wiki", slug: "p", version: 2, sources: [{ slug: "d1", changed: true }] });
  assert.equal(rec.calls[0].isError, false);
  assert.equal(mcp.calls[0].args.space, "DOCS");
  assert.ok(!Number.isNaN(Date.parse(rec.at)));
  assert.equal(typeof rec.ms, "number");
  const [sys, user] = llm.requests[0].messages;
  assert.equal(sys.role, "system");
  assert.ok(sys.content.startsWith("서버 안내문"));
  assert.deepEqual(user, { role: "user", content: question.question });
  const names = llm.requests[0].tools.map((t) => t.function.name);
  assert.ok(names.includes("get_wiki_page") && names.at(-1) === "submit_answer");
  assert.ok(!names.includes("get_page"));
});

test("시스템 프롬프트는 안내문 뒤에 정해진 글을 붙인다", () => {
  const p = systemPrompt("안내", "DOCS");
  assert.equal(
    p,
    "안내\n\n---\n이 대화에서는 `DOCS` 스페이스에 대한 질문 하나에 답합니다.\n" +
      "- 쓸 수 있는 도구는 지금 제공된 것뿐입니다.\n" +
      "- 답은 글로 쓰지 말고 `submit_answer` 도구로 한 번 제출합니다.\n" +
      "- 읽은 내용에 답이 없으면 `answered`를 false로 제출합니다.",
  );
  assert.equal(SUBMIT_ANSWER_TOOL.function.name, "submit_answer");
  assert.deepEqual(SUBMIT_ANSWER_TOOL.function.parameters.required, ["answered", "answer", "citations"]);
});

test("answered: false면 declined", async () => {
  const { run } = setup({ script: [assistant(submit({ answered: false, answer: "없음", citations: [] }))] });
  const rec = await run();
  assert.equal(rec.status, "declined");
  assert.equal(rec.answer, "없음");
  assert.deepEqual(rec.citations, []);
  assert.deepEqual(rec.calls, []);
});

test("get_page로 읽은 것을 기록한다", async () => {
  const { run } = setup({
    arm: "wiki-first",
    script: [
      assistant(toolCall("get_page", { slug: "d1" })),
      assistant(toolCall("get_page", { slug: "wiki-p" })),
      assistant(okSubmit()),
    ],
    handler: (_n, args) => json({ slug: args.slug, content: "x", version: args.slug === "d1" ? 5 : 3 }),
  });
  const rec = await run();
  assert.deepEqual(rec.calls[0].read, { kind: "document", slug: "d1", version: 5 });
  assert.deepEqual(rec.calls[1].read, { kind: "wiki", slug: "p", version: 3 });
});

test("읽기 실패나 JSON이 아닌 결과에는 read가 없다", async () => {
  const { run } = setup({
    arm: "wiki-first",
    script: [assistant(toolCall("get_page", { slug: "d1" })), assistant(toolCall("get_page", { slug: "d2" })), assistant(okSubmit())],
    handler: (_n, args) => (args.slug === "d1" ? { text: "요청 실패 (HTTP 500)", isError: true } : { text: "JSON 아님", isError: false }),
  });
  const rec = await run();
  assert.ok(!("read" in rec.calls[0]) && !("read" in rec.calls[1]));
});

test("도구 호출이 20회를 넘으면 한도 초과", async () => {
  const script = Array.from({ length: 25 }, () => assistant(toolCall("list_pages", {})));
  const { mcp, run } = setup({ arm: "source", script });
  const rec = await run();
  assert.equal(rec.status, "failed");
  assert.equal(rec.failure, "limit");
  assert.equal(rec.calls.length, 20);
  assert.equal(mcp.calls.length, 20);
});

test("글로만 끝내면 한 번 더 요청하고, 또 그러면 형식 오류", async () => {
  const { llm, run } = setup({ script: [assistantText("그냥 글"), assistantText("또 글")] });
  const rec = await run();
  assert.equal(rec.status, "failed");
  assert.equal(rec.failure, "format");
  assert.deepEqual(llm.requests[1].messages.at(-1), { role: "user", content: "답은 submit_answer 도구로 제출하세요." });
  assert.equal(llm.requests.length, 2);
});

test("글로만 한 번 답하고 이어서 제출하면 정상", async () => {
  const { run } = setup({ script: [assistantText("글"), assistant(okSubmit())] });
  const rec = await run();
  assert.equal(rec.status, "answered");
});

test("submit_answer 인자가 올바르지 않으면 한 번 더, 또 그러면 형식 오류", async () => {
  const bad = () => submit({ answered: "예", answer: "A", citations: [] });
  const { llm, mcp, run } = setup({ script: [assistant(bad()), assistant(bad())] });
  const rec = await run();
  assert.equal(rec.status, "failed");
  assert.equal(rec.failure, "format");
  assert.deepEqual(rec.calls, []);
  assert.equal(mcp.calls.length, 0);
  const tool = llm.requests[1].messages.at(-1);
  assert.equal(tool.role, "tool");
  assert.equal(tool.content, "submit_answer 인자가 올바르지 않습니다. answered(boolean), answer(string), citations(string 배열)이 필요합니다.");
});

test("글 한 번과 잘못된 submit_answer 한 번은 같은 종류의 문제로 센다", async () => {
  const { run } = setup({ script: [assistantText("글"), assistant(submit("{깨짐"))] });
  const rec = await run();
  assert.equal(rec.failure, "format");
});

test("citations가 없으면 빈 배열로 저장한다", async () => {
  const { run } = setup({ script: [assistant(submit({ answered: true, answer: "A" }))] });
  const rec = await run();
  assert.equal(rec.status, "answered");
  assert.deepEqual(rec.citations, []);
});

test("컨텍스트 초과", async () => {
  const { run } = setup({
    arm: "wiki-first",
    script: [
      assistant(toolCall("get_page", { slug: "a" })),
      assistant(toolCall("get_page", { slug: "b" })),
      new LlmContextError("too long"),
    ],
    handler: (_n, args) => ({ text: args.slug === "a" ? "x".repeat(10) : "y".repeat(30), isError: false }),
  });
  const rec = await run();
  assert.equal(rec.status, "failed");
  assert.equal(rec.failure, "context");
  assert.equal(rec.contextChars, 40);
  assert.deepEqual(rec.largestCall, { name: "get_page", chars: 30 });
});

test("호출 없이 컨텍스트가 넘치면 largestCall은 null", async () => {
  const { run } = setup({ script: [new LlmContextError("too long")] });
  const rec = await run();
  assert.equal(rec.failure, "context");
  assert.equal(rec.contextChars, 0);
  assert.equal(rec.largestCall, null);
});

test("기반 오류는 그대로 기록한다", async () => {
  const a = setup({
    script: [assistant(toolCall("list_wiki_pages", {}))],
    handler: () => { throw new InfraError("mcp_429", "많음"); },
  });
  const r1 = await a.run();
  assert.equal(r1.status, "infra");
  assert.equal(r1.infra, "mcp_429");
  assert.deepEqual(r1.calls, []);
  const b = setup({ script: [new InfraError("llm_5xx", "서버")] });
  const r2 = await b.run();
  assert.equal(r2.status, "infra");
  assert.equal(r2.infra, "llm_5xx");
});

test("그 밖의 예외는 그대로 던진다", async () => {
  const { run } = setup({ script: [new TypeError("버그")] });
  await assert.rejects(run(), TypeError);
});

test("막힌 호출은 MCP에 가지 않는다", async () => {
  const { llm, mcp, run } = setup({
    arm: "source",
    script: [assistant(toolCall("get_wiki_page", { slug: "p" })), assistant(okSubmit())],
  });
  const rec = await run();
  assert.equal(rec.calls[0].denied, true);
  assert.equal(rec.calls[0].isError, true);
  assert.equal(mcp.calls.length, 0);
  const tool = llm.requests[1].messages.at(-1);
  assert.equal(tool.role, "tool");
  assert.match(tool.content, /쓸 수 없는 도구/);
  assert.equal(rec.calls[0].chars, tool.content.length);
});

test("검색 결과를 걸러서 모델에게 준다", async () => {
  const body = { query: "q", results: [{ slug: "d1", kind: "document" }, { slug: "wiki-p", kind: "wiki" }] };
  const { llm, run } = setup({
    arm: "source",
    script: [assistant(toolCall("search_pages", { query: "q" })), assistant(okSubmit())],
    handler: () => json(body),
  });
  const rec = await run();
  const tool = llm.requests[1].messages.at(-1);
  assert.ok(!tool.content.includes('"wiki"'));
  assert.ok(tool.content.includes("d1"));
  assert.equal(rec.calls[0].chars, tool.content.length);
});

test("도구 결과를 자르지 않는다", async () => {
  const big = "가".repeat(200000);
  const { llm, run } = setup({
    arm: "source",
    script: [assistant(toolCall("list_pages", {})), assistant(okSubmit())],
    handler: () => ({ text: big, isError: false }),
  });
  const rec = await run();
  assert.equal(llm.requests[1].messages.at(-1).content, big);
  assert.equal(rec.calls[0].chars, 200000);
});

test("404는 모델에게 그대로 돌려준다", async () => {
  const text = '요청 실패 (HTTP 404)\n{ "error": "페이지가 없습니다." }';
  const { llm, run } = setup({
    arm: "source",
    script: [assistant(toolCall("get_page", { slug: "zz" })), assistant(okSubmit())],
    handler: () => ({ text, isError: true }),
  });
  const rec = await run();
  assert.equal(llm.requests[1].messages.at(-1).content, text);
  assert.equal(rec.calls[0].isError, true);
  assert.equal(rec.status, "answered");
});

test("한 메시지의 여러 호출은 순서대로, submit_answer에서 멈춘다", async () => {
  const { mcp, run } = setup({
    arm: "source",
    script: [assistant(toolCall("get_page", { slug: "a" }), okSubmit(), toolCall("get_page", { slug: "b" }))],
    handler: (_n, args) => json({ slug: args.slug, version: 1 }),
  });
  const rec = await run();
  assert.equal(mcp.calls.length, 1);
  assert.equal(mcp.calls[0].args.slug, "a");
  assert.equal(rec.status, "answered");
  assert.equal(rec.calls.length, 1);
});

test("한 메시지의 한도 초과 호출은 실행하지 않는다", async () => {
  const calls = Array.from({ length: 3 }, () => toolCall("list_pages", {}));
  const { mcp, run } = setup({ arm: "source", script: [assistant(...calls)] });
  const rec = await run({ maxToolCalls: 2 });
  assert.equal(rec.failure, "limit");
  assert.equal(mcp.calls.length, 2);
});

test("인자가 JSON이 아니면 오류 글을 돌려준다", async () => {
  const { llm, mcp, run } = setup({
    arm: "source",
    script: [assistant(toolCall("get_page", "{not json")), assistant(okSubmit())],
  });
  const rec = await run();
  assert.equal(llm.requests[1].messages.at(-1).content, "인자가 올바른 JSON이 아닙니다.");
  assert.equal(mcp.calls.length, 0);
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0].isError, true);
  assert.equal(rec.calls[0].args, "{not json");
  assert.equal(rec.status, "answered");
});

test("assistant 메시지는 받은 그대로 대화에 쌓는다", async () => {
  const msg = assistant(toolCall("list_pages", {}));
  const { llm, run } = setup({ arm: "source", script: [msg, assistant(okSubmit())] });
  await run();
  const m = llm.requests[1].messages;
  assert.deepEqual(m[2], msg);
  assert.equal(m[3].tool_call_id, msg.tool_calls[0].id);
});

test("토큰 사용량을 더한다", async () => {
  const { run } = setup({
    arm: "source",
    script: [
      { message: assistant(toolCall("list_pages", {})), usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
      { message: assistant(okSubmit()), usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } },
    ],
  });
  const rec = await run();
  assert.deepEqual(rec.usage, { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 });
});

test("usage가 한 번도 없으면 null이고 선택 필드는 키가 없다", async () => {
  const { run } = setup({ script: [assistant(okSubmit())] });
  const rec = await run();
  assert.equal(rec.usage, null);
  for (const k of ["failure", "infra", "contextChars", "largestCall"]) assert.ok(!(k in rec), k);
  assert.doesNotThrow(() => JSON.stringify(rec));
});

// 일부 서버는 arguments를 빈 글이나 이미 파싱한 객체로 보낸다.
const withRawArguments = (tc, raw) => ({ ...tc, function: { ...tc.function, arguments: raw } });

test("arguments가 빈 글이나 공백이면 빈 객체로 본다", async () => {
  const { mcp, run } = setup({
    arm: "source",
    script: [
      assistant(withRawArguments(toolCall("list_pages", {}), "")),
      assistant(withRawArguments(toolCall("list_pages", {}), "  \n")),
      assistant(okSubmit()),
    ],
  });
  const rec = await run();
  assert.deepEqual(mcp.calls.map((c) => c.args), [{ space: "DOCS" }, { space: "DOCS" }]);
  assert.equal(rec.calls[0].isError, false);
  assert.equal(rec.status, "answered");
});

test("빈 arguments의 submit_answer는 여전히 올바르지 않다", async () => {
  const { llm, run } = setup({
    script: [assistant(withRawArguments(toolCall("submit_answer", {}), "")), assistant(okSubmit())],
  });
  const rec = await run();
  assert.match(llm.requests[1].messages.at(-1).content, /submit_answer 인자가 올바르지 않습니다/);
  assert.equal(rec.status, "answered");
});

test("arguments가 이미 객체면 그대로 받아들인다", async () => {
  const { mcp, run } = setup({
    arm: "source",
    script: [
      assistant(withRawArguments(toolCall("get_page", {}), { slug: "a" })),
      assistant(withRawArguments(toolCall("submit_answer", {}), { answered: true, answer: "A", citations: ["a"] })),
    ],
    handler: () => json({ slug: "a", version: 1 }),
  });
  const rec = await run();
  assert.deepEqual(mcp.calls[0].args, { slug: "a", space: "DOCS" });
  assert.equal(rec.status, "answered");
  assert.deepEqual(rec.citations, ["a"]);
});

test("배열·숫자·null·객체가 아닌 JSON 글은 올바른 JSON이 아니다", async () => {
  for (const raw of [[1], 5, null, "[1]", "null", "5", '"s"']) {
    const { llm, mcp, run } = setup({
      arm: "source",
      script: [assistant(withRawArguments(toolCall("get_page", {}), raw)), assistant(okSubmit())],
    });
    const rec = await run();
    assert.equal(llm.requests[1].messages.at(-1).content, "인자가 올바른 JSON이 아닙니다.", String(raw));
    assert.equal(mcp.calls.length, 0);
    assert.equal(rec.calls[0].isError, true);
  }
});

test("위키에 닿지 못한 도구 오류로만 끝난 absent 질문은 답 안 함이 아니라 기반 오류다", async () => {
  const absent = { id: "q9", question: "식당 메뉴는?", expect: "absent" };
  const llm = fakeLlm([
    assistant(toolCall("list_wiki_pages", {})),
    assistant(submit({ answered: false, answer: "없음", citations: [] })),
  ]);
  const inner = fakeMcp({ instructions: "안내", tools: mcpTools, handler: () => ({ text: "fetch failed", isError: true }) });
  const mcp = withRetry(inner, { sleep: async () => {} });
  const rec = await solveOne({ question: absent, arm: "wiki", ctx: ctx(), llm, mcp });
  assert.equal(rec.status, "infra");
  assert.equal(rec.infra, "mcp_tool_error");
  assert.equal(llm.requests.length, 1);
  assert.equal(inner.calls.length, 5);
  assert.equal(verdictOf(absent, rec, null), "infra");
});

test("원문만 방식에서 돌아온 것이 위키 페이지면 막고 읽은 것으로 적지 않는다", async () => {
  const wikiBody = { space: { key: "DOCS" }, pageId: "x", slug: "wiki-p", title: "P", content: "위키 본문", version: 4 };
  const { llm, mcp, run } = setup({
    arm: "source",
    script: [assistant(toolCall("get_page", { slug: "다른-이름" })), assistant(okSubmit())],
    handler: () => json(wikiBody),
  });
  const rec = await run();
  assert.equal(mcp.calls.length, 1);
  const tool = llm.requests[1].messages.at(-1);
  assert.equal(tool.content, "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.ok(!tool.content.includes("위키 본문"));
  assert.equal(rec.calls[0].denied, true);
  assert.equal(rec.calls[0].isError, true);
  assert.equal(rec.calls[0].chars, tool.content.length);
  assert.ok(!("read" in rec.calls[0]));

  // NFD로 돌아와도 막는다. 위키 먼저 방식에서는 막지 않는다.
  const nfd = setup({
    arm: "source",
    script: [assistant(toolCall("get_page", { slug: "x" })), assistant(okSubmit())],
    handler: () => json({ ...wikiBody, slug: "wiki-p".normalize("NFD") }),
  });
  assert.equal((await nfd.run()).calls[0].denied, true);
  const wf = setup({
    arm: "wiki-first",
    script: [assistant(toolCall("get_page", { slug: "x" })), assistant(okSubmit())],
    handler: () => json(wikiBody),
  });
  const wfRec = await wf.run();
  assert.ok(!wfRec.calls[0].denied);
  assert.deepEqual(wfRec.calls[0].read, { kind: "wiki", slug: "p", version: 4 });
});

test("원문만 방식에서 퍼센트 인코딩한 위키 slug는 MCP에 가지 않는다", async () => {
  const { mcp, run } = setup({
    arm: "source",
    script: [
      assistant(toolCall("get_page", { slug: "wiki-%70" })),
      assistant(toolCall("get_page_history", { slug: "%2577iki-p" })),
      assistant(okSubmit()),
    ],
  });
  const rec = await run();
  assert.equal(mcp.calls.length, 0);
  assert.deepEqual(rec.calls.map((c) => c.denied), [true, true]);
});

test("모양이 예상과 다른 검색 결과는 모델에게 넘기지 않는다", async () => {
  const { llm, run } = setup({
    arm: "wiki",
    script: [assistant(toolCall("search_pages", { query: "q" })), assistant(okSubmit())],
    handler: () => json({ hits: [{ slug: "d1", snippet: "원문 내용" }] }),
  });
  const rec = await run();
  const tool = llm.requests[1].messages.at(-1);
  assert.equal(tool.content, "검색 결과를 읽을 수 없습니다.");
  assert.equal(rec.calls[0].chars, tool.content.length);
});

test("안내(notice)가 맨 앞에 붙은 위키 페이지 응답도 읽은 것으로 기록한다", async () => {
  const wikiPage = { notice: ["원문 1개가 바뀌었습니다."], slug: "p", title: "P", content: "본문", version: 2, sources: [{ slug: "d1", title: "T", citedVersion: 1, currentVersion: 2, changed: true, trashed: false }] };
  const { run } = setup({
    script: [assistant(toolCall("get_wiki_page", { slug: "p" })), assistant(okSubmit())],
    handler: () => json(wikiPage),
  });
  const rec = await run();
  assert.deepEqual(rec.calls[0].read, { kind: "wiki", slug: "p", version: 2, sources: [{ slug: "d1", changed: true }] });
});
