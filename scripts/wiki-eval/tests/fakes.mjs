// 테스트용 가짜들. 이 파일은 테스트가 아니라 도우미 모듈이다.
import { createServer } from "node:http";

let nextId = 0;

// 도구 호출 하나. args가 문자열이면 그대로 arguments로 쓴다(잘못된 JSON을 보내는 시험용).
export function toolCall(name, args) {
  nextId += 1;
  return {
    id: `call_${nextId}`,
    type: "function",
    function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
  };
}

// 도구만 부르는 assistant 메시지.
export function assistant(...toolCalls) {
  return { role: "assistant", content: null, tool_calls: toolCalls };
}

// 글만 있는 assistant 메시지.
export function assistantText(content) {
  return { role: "assistant", content };
}

// createLlm 결과를 대신하는 HTTP 없는 가짜. script의 항목은 chat 호출마다 하나씩 쓰인다.
// 항목: assistant 메시지 | { message, usage } | Error(던진다).
export function fakeLlm(script, { model = "fake-model" } = {}) {
  const requests = [];
  let n = 0;
  async function chat({ messages, tools }) {
    requests.push(structuredClone({ messages, tools }));
    if (n >= script.length) throw new Error("fakeLlm: 준비한 응답이 다 떨어졌다");
    const item = script[n++];
    if (item instanceof Error) throw item;
    if (item && item.message) return { message: item.message, usage: item.usage ?? null };
    return { message: item, usage: null };
  }
  return { model, chat, requests };
}

// 요청을 보고 답을 고르는 가짜 LLM. 여러 일이 동시에 부르는 시험용이다.
// reply({ messages, tools }, n)은 assistant 메시지 | { message, usage }를 돌려주거나 던진다.
export function fakeLlmFn(reply, { model = "fake-model" } = {}) {
  const requests = [];
  async function chat({ messages, tools }) {
    const request = structuredClone({ messages, tools });
    requests.push(request);
    const item = await reply(request, requests.length);
    if (item && item.message) return { message: item.message, usage: item.usage ?? null };
    return { message: item, usage: null };
  }
  return { model, chat, requests };
}

// MCP 연결을 대신하는 가짜. handler(name, args)는 { text, isError }를 돌려주거나 던진다.
export function fakeMcp({ instructions = "", tools = [], handler } = {}) {
  const calls = [];
  return {
    instructions,
    tools,
    calls,
    async callTool(name, args) {
      calls.push({ name, args });
      return await handler(name, args);
    },
    async close() {},
  };
}

// 127.0.0.1의 임의 포트에서 듣는 가짜 /chat/completions 서버.
// script(body, n) -> { status, headers?, body }. body가 문자열이면 그대로, 아니면 JSON으로 보낸다.
// script가 null을 돌려주면 응답하지 않고 연결을 붙들어 둔다. close()는 남은 연결을 끊는다.
// requests의 각 항목은 { body: 파싱한 요청 본문, headers, path }.
export async function fakeLlmServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {}
      requests.push({ body, headers: req.headers, path: req.url });
      const out = script(body, requests.length);
      if (out === null) return; // 응답하지 않고 붙들어 둔다(시간 제한 시험용)
      const text = typeof out.body === "string" ? out.body : JSON.stringify(out.body);
      res.writeHead(out.status, { "content-type": "application/json", ...(out.headers ?? {}) });
      res.end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

// 127.0.0.1의 임의 포트에서 듣는 가짜 위키 측정 API.
// script(request, n)은 { status, body }를 돌려주거나, 아무것도 안 돌려주면 기본 응답을 쓴다
// (POST /api/eval/runs는 201 { id: "run-1" }, GET /api/eval/next는 계약의 nextIdle과 같은 "할 일 없음",
// 나머지는 200 { ok: true }).
// requests의 각 항목은 { method, path, headers, body: 파싱한 요청 본문 }.
export async function fakeWikiApi(script = () => undefined) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {}
      const request = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(request);
      const fallback = req.url === "/api/eval/runs" ? { status: 201, body: { id: "run-1" } }
        : req.method === "GET" && req.url === "/api/eval/next" ? { status: 200, body: { job: null, windowEnd: null, reason: "outside" } }
        : { status: 200, body: { ok: true } };
      const out = script(request, requests.length) ?? fallback;
      res.writeHead(out.status, { "content-type": "application/json" });
      res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
