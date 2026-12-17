import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, loadPublishConfig, loadServeConfig, ConfigError } from "../lib/config.mjs";
import { createLlm, InfraError, LlmContextError } from "../lib/llm.mjs";
import { McpConnectError, READ_TOOLS, ToolNotAllowedError, classifyToolError, mcpConnectError, withRetry, wrapClient } from "../lib/mcp.mjs";
import { fakeLlmServer, fakeMcp, toolCall, assistant, assistantText, fakeLlm } from "./fakes.mjs";

const OK = { choices: [{ message: { role: "assistant", content: "안녕" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
const recorder = () => { const waits = []; return { waits, sleep: async (ms) => { waits.push(ms); } }; };
const serve = async (script, fn) => {
  const srv = await fakeLlmServer(script);
  try { return await fn(srv); } finally { await srv.close(); }
};
const TOOLS = [{ type: "function", function: { name: "get_page", description: "d", parameters: { type: "object" } } }];

test("temperature 0과 도구 정의를 보낸다", async () => {
  await serve(() => ({ status: 200, body: OK }), async (srv) => {
    const llm = createLlm({ baseUrl: srv.url + "/", model: "m1", key: null, sleep: async () => {} });
    const out = await llm.chat({ messages: [{ role: "user", content: "hi" }], tools: TOOLS });
    assert.equal(srv.requests[0].path, "/chat/completions");
    assert.equal(srv.requests[0].body.model, "m1");
    assert.equal(srv.requests[0].body.temperature, 0);
    assert.deepEqual(srv.requests[0].body.tools, TOOLS);
    assert.deepEqual(out, { message: OK.choices[0].message, usage: OK.usage });
    assert.equal(llm.model, "m1");
  });
});

test("도구가 없으면 tools를 보내지 않는다", async () => {
  await serve(() => ({ status: 200, body: OK }), async (srv) => {
    const llm = createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {} });
    await llm.chat({ messages: [] });
    await llm.chat({ messages: [], tools: [] });
    assert.ok(!("tools" in srv.requests[0].body));
    assert.ok(!("tools" in srv.requests[1].body));
  });
});

test("키가 있을 때만 Authorization을 보낸다", async () => {
  await serve(() => ({ status: 200, body: OK }), async (srv) => {
    await createLlm({ baseUrl: srv.url, model: "m", key: "k-1", sleep: async () => {} }).chat({ messages: [] });
    await createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {} }).chat({ messages: [] });
    assert.equal(srv.requests[0].headers.authorization, "Bearer k-1");
    assert.equal(srv.requests[1].headers.authorization, undefined);
  });
});

test("429는 Retry-After만큼 기다린다", async () => {
  const { waits, sleep } = recorder();
  await serve((_b, n) => (n === 1 ? { status: 429, headers: { "retry-after": "2" }, body: "{}" } : { status: 200, body: OK }), async (srv) => {
    await createLlm({ baseUrl: srv.url, model: "m", key: null, sleep }).chat({ messages: [] });
    assert.deepEqual(waits, [2000]);
    assert.equal(srv.requests.length, 2);
  });
});

test("Retry-After는 120초로 막고 숫자가 아니면 배수 대기를 쓴다", async () => {
  const { waits, sleep } = recorder();
  const headers = ["9999", "soon"];
  await serve((_b, n) => (n <= 2 ? { status: 429, headers: { "retry-after": headers[n - 1] }, body: "{}" } : { status: 200, body: OK }), async (srv) => {
    await createLlm({ baseUrl: srv.url, model: "m", key: null, sleep }).chat({ messages: [] });
    assert.deepEqual(waits, [120000, 2000]);
  });
});

test("5xx는 다섯 번까지 시도하고 기반 오류가 된다", async () => {
  const { waits, sleep } = recorder();
  await serve(() => ({ status: 503, body: "unavailable" }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key: "secret-key", sleep }).chat({ messages: [] }),
      (e) => e instanceof InfraError && e.kind === "llm_5xx" && !e.message.includes("secret-key") && e.message.includes("503"),
    );
    assert.equal(srv.requests.length, 5);
    assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
  });
});

test("끝내 429면 llm_429다", async () => {
  await serve(() => ({ status: 429, body: "{}" }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {}, maxAttempts: 2 }).chat({ messages: [] }),
      (e) => e instanceof InfraError && e.kind === "llm_429",
    );
    assert.equal(srv.requests.length, 2);
  });
});

test("연결 실패는 다시 시도하고 llm_conn이 된다", async () => {
  const srv = await fakeLlmServer(() => ({ status: 200, body: OK }));
  const url = srv.url;
  await srv.close();
  const { waits, sleep } = recorder();
  await assert.rejects(
    createLlm({ baseUrl: url, model: "m", key: null, sleep, maxAttempts: 3 }).chat({ messages: [] }),
    (e) => e instanceof InfraError && e.kind === "llm_conn",
  );
  assert.deepEqual(waits, [1000, 2000]);
});

test("컨텍스트 초과는 다시 시도하지 않는다", async () => {
  await serve(
    () => ({ status: 400, body: { error: { message: "This model's maximum context length is 8192 tokens", code: "context_length_exceeded" } } }),
    async (srv) => {
      await assert.rejects(
        createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {} }).chat({ messages: [] }),
        (e) => e instanceof LlmContextError && e.message.includes("maximum context length"),
      );
      assert.equal(srv.requests.length, 1);
    },
  );
});

test("200인데 error 본문이거나 choices가 비면 기반 오류다", async () => {
  for (const body of [{ error: { message: "boom" } }, { choices: [] }, "not json"]) {
    await serve(() => ({ status: 200, body }), async (srv) => {
      await assert.rejects(
        createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {}, maxAttempts: 2 }).chat({ messages: [] }),
        (e) => e instanceof InfraError && e.kind === "llm_bad_response",
      );
      assert.equal(srv.requests.length, 2);
    });
  }
});

test("그 밖의 4xx는 다시 시도하지 않는 기반 오류다", async () => {
  await serve(() => ({ status: 401, body: { error: "no" } }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key: "k", sleep: async () => {} }).chat({ messages: [] }),
      (e) => e instanceof InfraError && e.kind === "llm_4xx",
    );
    assert.equal(srv.requests.length, 1);
  });
});

test("응답 본문이 키를 되돌려 보내도 오류 메시지에는 키를 넣지 않는다", async () => {
  const key = "sk-secret-777";
  for (const status of [401, 500, 429, 200]) {
    let srv;
    srv = await fakeLlmServer(() => {
      const echoed = `받은 헤더: ${srv.requests.at(-1).headers.authorization}`;
      return { status, body: status === 200 ? { error: echoed } : echoed };
    });
    try {
      await assert.rejects(
        createLlm({ baseUrl: srv.url, model: "m", key, sleep: async () => {}, maxAttempts: 2 }).chat({ messages: [] }),
        (e) => e instanceof InfraError && !e.message.includes(key) && e.message.includes("Bearer [키 가림]"),
      );
    } finally {
      await srv.close();
    }
  }
  // 컨텍스트 초과 메시지도 같다
  await serve(() => ({ status: 400, body: { error: { message: `maximum context length; key=${key}` } } }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key, sleep: async () => {} }).chat({ messages: [] }),
      (e) => e instanceof LlmContextError && !e.message.includes(key) && e.message.includes("[키 가림]"),
    );
  });
  // 키가 잘리는 자리에 걸쳐도 조각이 남지 않는다
  await serve(() => ({ status: 401, body: `${"x".repeat(195)}${key}` }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key, sleep: async () => {} }).chat({ messages: [] }),
      (e) => !e.message.includes("sk-") && e.message.endsWith("x[키 가림"),
    );
  });
});

test("MCP 서버에 연결하지 못하면 주소와 원래 메시지를 알리고 토큰은 넣지 않는다", () => {
  const e = mcpConnectError("http://localhost:3336/mcp", new TypeError("fetch failed"), "tok-123");
  assert.ok(e instanceof McpConnectError);
  assert.equal(e.message, "MCP 서버에 연결하지 못했습니다 (http://localhost:3336/mcp): fetch failed");
  const leak = mcpConnectError("http://w/mcp", new Error("Error POSTing to endpoint (HTTP 401): bad token tok-123"), "tok-123");
  assert.equal(leak.message, "MCP 서버에 연결하지 못했습니다 (http://w/mcp): Error POSTing to endpoint (HTTP 401): bad token [토큰 가림]");
});

test("오류 메시지에는 본문을 200자까지만 넣는다", async () => {
  await serve(() => ({ status: 401, body: "x".repeat(500) }), async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key: null, sleep: async () => {} }).chat({ messages: [] }),
      (e) => e.message.includes("x".repeat(200)) && !e.message.includes("x".repeat(201)),
    );
  });
});

test("응답이 없으면 시간 제한 뒤 다시 시도하고 llm_conn이 된다", async () => {
  const { waits, sleep } = recorder();
  await serve(() => null, async (srv) => {
    await assert.rejects(
      createLlm({ baseUrl: srv.url, model: "m", key: null, sleep, timeoutMs: 50, maxAttempts: 2 }).chat({ messages: [] }),
      (e) => e instanceof InfraError && e.kind === "llm_conn" && e.message.includes("50"),
    );
    assert.equal(srv.requests.length, 2);
    assert.deepEqual(waits, [1000]);
  });
});

test("도구 오류 글을 가른다", () => {
  assert.equal(classifyToolError("요청 실패 (HTTP 429)\n{}"), "retry");
  assert.equal(classifyToolError("요청 실패 (HTTP 503)\n{}"), "retry");
  assert.equal(classifyToolError("요청 실패 (HTTP 404)\n{}"), "model");
  assert.equal(classifyToolError("slug와 role 중 하나만 지정하세요."), "model");
  for (const code of [400, 404, 409, 422]) assert.equal(classifyToolError(`요청 실패 (HTTP ${code})\n{}`), "model", String(code));
  assert.equal(classifyToolError("MCP error -32602: Input validation error: Invalid arguments for tool get_page: []"), "model");
  assert.equal(classifyToolError("요청 실패 (HTTP 401)\n{}"), "auth");
  assert.equal(classifyToolError("요청 실패 (HTTP 403)\n{}"), "auth");
  // 위키에 닿지 못한 MCP 서버의 예외, 알 수 없는 글, 목록에 없는 HTTP 코드는 다시 시도한다
  assert.equal(classifyToolError("fetch failed"), "retry");
  assert.equal(classifyToolError("Unexpected token < in JSON at position 0"), "retry");
  assert.equal(classifyToolError("요청 실패 (HTTP 405)\n{}"), "retry");
  assert.equal(classifyToolError(""), "retry");
});

const retryMcp = (results) => {
  let n = 0;
  return fakeMcp({ instructions: "안내", tools: [{ name: "t" }], handler: async () => {
    const r = results[Math.min(n++, results.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  } });
};
const E429 = { text: "요청 실패 (HTTP 429)\n{}", isError: true };
const E503 = { text: "요청 실패 (HTTP 503)\n{}", isError: true };

test("MCP 429는 기다렸다 다시 부른다", async () => {
  const { waits, sleep } = recorder();
  const inner = retryMcp([E429, E429, { text: "정상", isError: false }]);
  const mcp = withRetry(inner, { sleep });
  assert.deepEqual(await mcp.callTool("get_page", { slug: "a" }), { text: "정상", isError: false });
  assert.deepEqual(waits, [1000, 2000]);
  assert.equal(inner.calls.length, 3);
  assert.equal(mcp.instructions, "안내");
  assert.deepEqual(mcp.tools, [{ name: "t" }]);
});

test("MCP가 끝내 안 되면 기반 오류다", async () => {
  const cases = [[E429, "mcp_429"], [E503, "mcp_5xx"], [new Error("ECONNRESET"), "mcp_conn"]];
  for (const [r, kind] of cases) {
    const { waits, sleep } = recorder();
    const inner = retryMcp([r]);
    await assert.rejects(withRetry(inner, { sleep }).callTool("x", {}), (e) => e instanceof InfraError && e.kind === kind);
    assert.equal(inner.calls.length, 5);
    assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
  }
});

test("안쪽에서 던진 InfraError는 그대로 다시 던진다", async () => {
  const boom = new InfraError("mcp_conn", "x");
  const inner = retryMcp([boom]);
  await assert.rejects(withRetry(inner, { sleep: async () => {} }).callTool("x", {}), (e) => e === boom);
  assert.equal(inner.calls.length, 1);
});

test("404는 모델에게 그대로 간다", async () => {
  const { waits, sleep } = recorder();
  const r = { text: "요청 실패 (HTTP 404)\n{\"error\":\"페이지가 없습니다.\"}", isError: true };
  const inner = retryMcp([r]);
  assert.deepEqual(await withRetry(inner, { sleep }).callTool("get_page", {}), r);
  assert.equal(inner.calls.length, 1);
  assert.deepEqual(waits, []);
});

test("인자 검증 오류(-32602)는 모델에게 그대로 간다", async () => {
  const { waits, sleep } = recorder();
  const r = { text: "MCP error -32602: Input validation error: Invalid arguments for tool get_page: slug", isError: true };
  const inner = retryMcp([r]);
  assert.deepEqual(await withRetry(inner, { sleep }).callTool("get_page", {}), r);
  assert.equal(inner.calls.length, 1);
  assert.deepEqual(waits, []);
});

test("MCP 서버가 위키에 닿지 못한 오류(fetch failed)는 다시 시도하고 기반 오류가 된다", async () => {
  for (const text of ["fetch failed", "알 수 없는 오류 글"]) {
    const { waits, sleep } = recorder();
    const inner = retryMcp([{ text, isError: true }]);
    await assert.rejects(
      withRetry(inner, { sleep }).callTool("get_page", {}),
      (e) => e instanceof InfraError && e.kind === "mcp_tool_error" && e.message.includes("get_page") && e.message.includes(text),
    );
    assert.equal(inner.calls.length, 5, text);
    assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
  }
  // 중간에 회복하면 정상 결과를 돌려준다
  const inner = retryMcp([{ text: "fetch failed", isError: true }, { text: "정상", isError: false }]);
  assert.deepEqual(await withRetry(inner, { sleep: async () => {} }).callTool("get_page", {}), { text: "정상", isError: false });
});

test("401·403은 다시 시도하지 않는 기반 오류다", async () => {
  for (const code of [401, 403]) {
    const { waits, sleep } = recorder();
    const inner = retryMcp([{ text: `요청 실패 (HTTP ${code})\n{"error":"인증이 필요합니다."}`, isError: true }]);
    await assert.rejects(
      withRetry(inner, { sleep }).callTool("list_spaces", {}),
      (e) => e instanceof InfraError && e.kind === "mcp_auth" && e.message.includes(String(code)),
    );
    assert.equal(inner.calls.length, 1);
    assert.deepEqual(waits, []);
  }
});

// SDK Client 대신 쓰는 가짜. callTool에 온 요청을 적는다.
function fakeSdkClient() {
  const sent = [];
  return {
    sent,
    getInstructions: () => "안내",
    listTools: async () => ({ tools: [{ name: "get_page", description: "d", inputSchema: { type: "object" }, annotations: {} }] }),
    callTool: async (req) => { sent.push(req); return { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }], isError: false }; },
    close: async () => {},
  };
}

test("MCP 연결은 읽기 도구 일곱 개만 부르고, 나머지는 서버에 보내지 않고 막는다", async () => {
  assert.deepEqual(READ_TOOLS, ["list_spaces", "list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"]);
  const client = fakeSdkClient();
  const mcp = await wrapClient(client);
  assert.equal(mcp.instructions, "안내");
  assert.deepEqual(mcp.tools, [{ name: "get_page", description: "d", inputSchema: { type: "object" } }]);
  assert.deepEqual(await mcp.callTool("get_page", { slug: "a" }), { text: "a\nb", isError: false });
  for (const name of ["save_wiki_page", "update_page", "delete_page", "create_page", "", undefined]) {
    await assert.rejects(mcp.callTool(name, {}), (e) => e instanceof ToolNotAllowedError && e.message.includes(String(name)));
  }
  assert.deepEqual(client.sent, [{ name: "get_page", arguments: { slug: "a" } }]);
  // 다시 시도하는 감싸개도 이 거절을 연결 실패로 보지 않고 바로 던진다
  const { waits, sleep } = recorder();
  await assert.rejects(withRetry(mcp, { sleep }).callTool("update_page", {}), ToolNotAllowedError);
  assert.deepEqual(waits, []);
  assert.equal(client.sent.length, 1);
});

const tmp = mkdtempSync(join(tmpdir(), "wiki-eval-cfg-"));
const file = (name, content) => { const p = join(tmp, name); writeFileSync(p, content); return p; };
const problemsOf = (env) => { try { loadConfig(env); } catch (e) { assert.ok(e instanceof ConfigError); return e.problems; } assert.fail("던져야 한다"); };

test("빠진 설정을 이름으로 모두 알린다", () => {
  const p = problemsOf({ WIKI_MCP_TOKEN_FILE: file("t", "tok") });
  assert.ok(p.some((s) => s.includes("EVAL_LLM_BASE_URL")));
  assert.ok(p.some((s) => s.includes("EVAL_LLM_MODEL")));
});

test("키·토큰 파일이 없거나 비면 경로로 알리고 내용은 넣지 않는다", () => {
  const missing = join(tmp, "없는-파일");
  let p = problemsOf({ EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m", EVAL_LLM_KEY_FILE: missing, WIKI_MCP_TOKEN_FILE: missing });
  assert.equal(p.length, 2);
  assert.ok(p.every((s) => s.includes(missing)));
  assert.ok(p.some((s) => s.includes("EVAL_LLM_KEY_FILE")) && p.some((s) => s.includes("WIKI_MCP_TOKEN_FILE")));
  const empty = file("empty", "  \n");
  const secret = file("secret", "sk-secret-123\n");
  const base = { EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m" };
  const leaks = (env) => {
    try { loadConfig(env); } catch (e) {
      assert.ok(e instanceof ConfigError);
      assert.ok(e.problems.length > 0);
      return e.message.includes("sk-secret-123") || JSON.stringify(e.problems).includes("sk-secret-123");
    }
    assert.fail("던져야 한다");
  };
  p = problemsOf({ ...base, EVAL_LLM_KEY_FILE: empty, WIKI_MCP_TOKEN_FILE: join(tmp, "nope") });
  assert.ok(p.some((s) => s.includes(empty)));
  // 읽히는 비밀 파일이 있고 다른 파일이 문제를 일으켜도 비밀은 새지 않는다
  assert.equal(leaks({ ...base, EVAL_LLM_KEY_FILE: secret, WIKI_MCP_TOKEN_FILE: join(tmp, "nope") }), false);
  assert.equal(leaks({ ...base, EVAL_LLM_KEY_FILE: secret, WIKI_MCP_TOKEN_FILE: empty }), false);
  assert.equal(leaks({ EVAL_LLM_KEY_FILE: secret, WIKI_MCP_TOKEN_FILE: join(tmp, "nope") }), false);
  // 비밀이 든 토큰 파일이 비어 있는 키 파일과 함께 있어도
  assert.equal(leaks({ ...base, EVAL_LLM_KEY_FILE: empty, WIKI_MCP_TOKEN_FILE: secret }), false);
});

test("기본값", () => {
  const c = loadConfig({ EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m", WIKI_MCP_TOKEN_FILE: file("tok", " tok-1 \n") });
  assert.deepEqual(c, { llmBaseUrl: "http://x", llmModel: "m", llmKey: null, judgeModel: "m", mcpUrl: "http://localhost:3334/mcp", mcpToken: "tok-1", wikiUrl: null });
});

test("값을 지정하면 파일 내용을 다듬어 읽는다", () => {
  const c = loadConfig({
    EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m", EVAL_JUDGE_MODEL: "j", WIKI_MCP_URL: "http://w/mcp",
    EVAL_LLM_KEY_FILE: file("key", "k-9\n"), WIKI_MCP_TOKEN_FILE: file("tok2", "t-9\n"),
  });
  assert.equal(c.llmKey, "k-9");
  assert.equal(c.mcpToken, "t-9");
  assert.equal(c.judgeModel, "j");
  assert.equal(c.mcpUrl, "http://w/mcp");
});

test("가짜들의 모양", async () => {
  const tc = toolCall("get_page", { slug: "a" });
  assert.equal(tc.function.arguments, '{"slug":"a"}');
  assert.equal(toolCall("x", "{잘못").function.arguments, "{잘못");
  assert.notEqual(toolCall("x", {}).id, toolCall("x", {}).id);
  assert.deepEqual(assistant(tc), { role: "assistant", content: null, tool_calls: [tc] });
  const llm = fakeLlm([assistant(tc), { message: assistantText("끝"), usage: { prompt_tokens: 1, completion_tokens: 2 } }, new Error("뚝")]);
  assert.equal((await llm.chat({ messages: [1], tools: [] })).usage, null);
  assert.equal((await llm.chat({ messages: [2] })).message.content, "끝");
  await assert.rejects(llm.chat({ messages: [3] }), /뚝/);
  await assert.rejects(llm.chat({ messages: [4] }), /떨어졌다/);
  assert.equal(llm.requests.length, 4);
  const m = fakeMcp({ handler: async (n, a) => ({ text: n + JSON.stringify(a), isError: false }) });
  assert.equal((await m.callTool("t", { a: 1 })).text, 't{"a":1}');
  assert.deepEqual(m.calls, [{ name: "t", args: { a: 1 } }]);
});

const problemsOf2 = (call) => { try { call(); } catch (e) { assert.ok(e instanceof ConfigError); return e.problems; } assert.fail("던져야 한다"); };

test("위키 주소는 올릴 때만 읽는다", () => {
  const env = { EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m", WIKI_MCP_TOKEN_FILE: file("tok-w", "tok-1\n"), EVAL_WIKI_URL: "http://wiki.test:3000/" };
  assert.equal(loadConfig(env).wikiUrl, null);
  assert.equal(loadConfig(env, { publish: true }).wikiUrl, "http://wiki.test:3000");
  assert.deepEqual(loadPublishConfig({ WIKI_MCP_TOKEN_FILE: env.WIKI_MCP_TOKEN_FILE, EVAL_WIKI_URL: "https://wiki.test" }), { wikiUrl: "https://wiki.test", mcpToken: "tok-1" });
  assert.deepEqual(problemsOf2(() => loadConfig({ ...env, EVAL_WIKI_URL: "wiki.test" }, { publish: true })), ["EVAL_WIKI_URL: http(s) 주소여야 합니다"]);
  assert.deepEqual(problemsOf2(() => loadPublishConfig({ WIKI_MCP_TOKEN_FILE: env.WIKI_MCP_TOKEN_FILE })), ["EVAL_WIKI_URL: 값이 필요합니다"]);
});

test("loadServeConfig: 다섯 값을 읽고 모델은 읽지 않는다", () => {
  const env = {
    EVAL_WIKI_URL: "http://wiki.test/", EVAL_LLM_BASE_URL: "http://llm", EVAL_LLM_MODEL: "m", EVAL_JUDGE_MODEL: "j",
    EVAL_LLM_KEY_FILE: file("serve-key", "k-1\n"), WIKI_MCP_TOKEN_FILE: file("serve-tok", "t-1\n"),
  };
  assert.deepEqual(loadServeConfig(env), {
    wikiUrl: "http://wiki.test", mcpUrl: "http://localhost:3334/mcp", mcpToken: "t-1", llmBaseUrl: "http://llm", llmKey: "k-1",
  });
  const bare = loadServeConfig({ EVAL_WIKI_URL: "http://w", EVAL_LLM_BASE_URL: "http://l", WIKI_MCP_TOKEN_FILE: env.WIKI_MCP_TOKEN_FILE, WIKI_MCP_URL: "http://m/mcp" });
  assert.equal(bare.llmKey, null);
  assert.equal(bare.mcpUrl, "http://m/mcp");
});

test("loadServeConfig: 위키 주소나 LLM 주소가 없으면 이름으로 알린다", () => {
  const tok = file("serve-tok2", "t\n");
  const problems = (env) => { try { loadServeConfig(env); } catch (e) { assert.ok(e instanceof ConfigError); return e.problems; } assert.fail("던져야 한다"); };
  const p = problems({ WIKI_MCP_TOKEN_FILE: tok });
  assert.ok(p.some((s) => s.includes("EVAL_WIKI_URL")) && p.some((s) => s.includes("EVAL_LLM_BASE_URL")));
  assert.ok(problems({ EVAL_WIKI_URL: "http://w", WIKI_MCP_TOKEN_FILE: tok }).some((s) => s.includes("EVAL_LLM_BASE_URL")));
  assert.ok(problems({ EVAL_LLM_BASE_URL: "http://l", WIKI_MCP_TOKEN_FILE: tok }).some((s) => s.includes("EVAL_WIKI_URL")));
});
