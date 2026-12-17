import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvalApiError, createEvalApi, createJobRunner, findRunDir, serveLoop } from "../lib/serve.mjs";
import { readJsonl } from "../lib/runfiles.mjs";
import { createLlm } from "../lib/llm.mjs";
import { assistant, assistantText, fakeLlmFn, fakeLlmServer, fakeMcp, fakeWikiApi, toolCall } from "./fakes.mjs";

const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-serve-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const contract = JSON.parse(readFileSync(new URL("./fixtures/publish-contract.json", import.meta.url), "utf8"));
const TOKEN = "swk_test_serve_TOKEN_9f3a";
const LLM_KEY = "sk-test-serve-KEY-7c1e";
const POLL = 60_000;

// 모든 시험이 찍은 줄. 마지막 시험이 토큰과 키가 없는지 본다.
const allLines = [];

const SEVEN = ["list_spaces", "list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"];
const json = (o) => ({ text: JSON.stringify(o), isError: false });

// release-lab 스페이스 하나를 읽기 전용 토큰으로 보는 가짜 MCP.
function wikiMcp() {
  return fakeMcp({
    instructions: "안내문",
    tools: SEVEN.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
    handler: (name) => {
      if (name === "list_spaces") return json({ spaces: [{ key: "release-lab", role: "viewer" }] });
      if (name === "list_wiki_pages") return json({ pages: [], nextOffset: null, overview: "", rules: "" });
      return json({ results: [] });
    },
  });
}

// ping에는 도구 호출로 답하고, 질문에는 "없다"고 답하는 가짜 LLM. noTools면 ping에 글로만 답한다.
function modelFor(name, { noTools = false, onSolve } = {}) {
  return fakeLlmFn(({ messages, tools }) => {
    if (tools?.[0]?.function?.name === "ping") return noTools ? assistantText("pong") : assistant(toolCall("ping", {}));
    onSolve?.();
    return assistant(toolCall("submit_answer", { answered: false, answer: "원문에 없습니다.", citations: [] }));
  }, { model: name });
}

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const isNext = (r) => r.method === "GET" && r.path === "/api/eval/next";
const isResult = (r) => r.method === "POST" && /\/result$/.test(r.path);

// 가짜 위키 하나에 serveLoop를 돌린다. 기본: 첫 next에 contract.next를 주고, 두 번째 next 뒤에 멈춘다.
async function serve({
  job = contract.next.job, windowEnd = contract.next.windowEnd, questionSet = contract.questionSet, script = () => undefined,
  runRoot = mkdtempSync(join(TMP, "root-")), stopAfterNext = 2, stopWhen, connect, models = {}, onSolve, llmFor, throwOn,
} = {}) {
  const lines = [];
  const out = (line) => {
    lines.push(line);
    allLines.push(line);
    if (throwOn?.(line)) throw new Error("찍다가 터짐");
  };
  const sleeps = [];
  let nexts = 0;
  let stop = false;
  const wiki = await fakeWikiApi((req, n) => {
    if (isNext(req)) nexts += 1;
    const custom = script(req, n);
    if (custom) return custom;
    if (isNext(req)) return nexts === 1 && job ? { status: 200, body: { job, windowEnd, reason: "job" } } : undefined;
    if (req.method === "GET" && req.path === `/api/eval/question-sets/${questionSet.id}`) return { status: 200, body: questionSet };
    return undefined;
  });
  const connects = [];
  const llms = [];
  try {
    const api = createEvalApi({ wikiUrl: wiki.url, token: TOKEN });
    const shouldStop = () => stop || nexts >= stopAfterNext || Boolean(stopWhen?.());
    const sleep = async (ms) => { sleeps.push({ ms, after: wiki.requests.length }); };
    const runJob = createJobRunner({
      runRoot, wikiUrl: wiki.url, token: TOKEN, api, out, shouldStop, sleep,
      now: () => new Date("2026-12-17T12:34:56.789Z"),
      connect: connect ?? (async () => { const mcp = wikiMcp(); connects.push(mcp); return mcp; }),
      llmFor: (model) => { const llm = llmFor?.(model) ?? modelFor(model, { ...models[model], onSolve }); llms.push(llm); return llm; },
    });
    await serveLoop({ api, runJob, out, sleep, shouldStop, pollMs: POLL });
  } finally {
    await wiki.close();
  }
  const requests = wiki.requests;
  return {
    lines, sleeps, requests, runRoot, connects, llms,
    nonProgress: requests.filter((r) => !/\/progress$/.test(r.path)),
    results: requests.filter(isResult),
    runFolders: () => readdirSync(runRoot).filter((name) => name !== "question-sets"),
  };
}

const label = (r) => `${r.method} ${r.path}`;

// ---- createEvalApi ----

test("기본 가짜 위키의 next 답은 계약의 nextIdle과 같다", async () => {
  const wiki = await fakeWikiApi();
  try {
    const api = createEvalApi({ wikiUrl: wiki.url, token: TOKEN });
    assert.deepEqual(await api.next(), contract.nextIdle);
    assert.equal(wiki.requests[0].headers.authorization, `Bearer ${TOKEN}`);
  } finally {
    await wiki.close();
  }
});

test("API 오류: 응답 코드와 서버의 error 글만 싣고, 다시 해 볼 만한지 알려 준다", async () => {
  const statuses = [500, 400, 408, 429, 409];
  const wiki = await fakeWikiApi((req, n) => ({ status: statuses[n - 1], body: { error: "이유" } }));
  try {
    const api = createEvalApi({ wikiUrl: wiki.url, token: TOKEN });
    const seen = [];
    for (let i = 0; i < statuses.length; i++) {
      const e = await api.next().then(() => null, (err) => err);
      assert.ok(e instanceof EvalApiError);
      seen.push([e.message, e.retryable]);
    }
    assert.deepEqual(seen, [
      ["HTTP 500 이유", true], ["HTTP 400 이유", false], ["HTTP 408 이유", true], ["HTTP 429 이유", true], ["HTTP 409 이유", false],
    ]);
  } finally {
    await wiki.close();
  }
  const down = createEvalApi({ wikiUrl: "http://127.0.0.1:1", token: TOKEN });
  const e = await down.questionSet("qs-1").then(() => null, (err) => err);
  assert.deepEqual([e instanceof EvalApiError, e.message, e.retryable], [true, "연결 실패", true]);
  // 주소에 계정 정보가 있어도 글에 싣지 않는다.
  const withCredentials = createEvalApi({ wikiUrl: "http://user:secret-pass@127.0.0.1:1", token: TOKEN });
  const e2 = await withCredentials.next().then(() => null, (err) => err);
  assert.equal(e2.message, "연결 실패");
});

test("abandon과 failStart가 보내는 본문", async () => {
  const wiki = await fakeWikiApi((req) => (req.path === "/api/eval/runs" ? { status: 201, body: { id: "run-9" } } : undefined));
  try {
    const api = createEvalApi({ wikiUrl: wiki.url, token: TOKEN });
    await api.abandon("run-3", contract.abandon.reason);
    await api.failStart({ job: contract.next.job, questionCount: 2, failure: "이유", now: new Date("2026-12-17T01:02:03.456Z") });
    const [abandon, open, result] = wiki.requests;
    assert.equal(label(abandon), "POST /api/eval/runs/run-3/abandon");
    assert.deepEqual(abandon.body, contract.abandon);
    assert.equal(label(open), "POST /api/eval/runs");
    assert.match(open.body.key, /^[0-9a-f-]{36}$/);
    assert.deepEqual({ ...open.body, key: "k" }, {
      key: "k", space: "release-lab", trigger: "auto", runId: "preflight-20261217010203", startedAt: "2026-12-17T01:02:03.456Z",
      model: "m-a", judgeModel: "m-a", arms: ["source", "wiki", "wiki-first"], questionCount: 2,
      questionSha256: contract.next.job.questionSet.sha256, total: 6, done: 0, questionSetId: "qs-1",
    });
    assert.equal(label(result), "POST /api/eval/runs/run-9/result");
    assert.deepEqual(result.body, { ...contract.failed, failure: "이유", total: 6 });
  } finally {
    await wiki.close();
  }
});

// ---- findRunDir ----

test("findRunDir: publish.json의 id가 같은 폴더, 없으면 null, 깨진 폴더는 건너뛴다", () => {
  const root = mkdtempSync(join(TMP, "find-"));
  const make = (name, text) => {
    mkdirSync(join(root, name), { recursive: true });
    if (text !== undefined) writeFileSync(join(root, name, "publish.json"), text);
  };
  make("20261201-000000", "{ 깨짐");
  make("20261202-000000");
  make("20261203-000000", JSON.stringify({ key: "k-1", id: "run-7" }));
  make("question-sets", JSON.stringify({ key: "k-2", id: "run-8" }));
  assert.equal(findRunDir(root, "run-7"), join(root, "20261203-000000"));
  assert.equal(findRunDir(root, "run-8"), null);
  assert.equal(findRunDir(root, "run-1"), null);
  assert.equal(findRunDir(join(root, "없음"), "run-7"), null);
});

// ---- serveLoop ----

test("일이 없으면 pollMs를 쉬고 다시 묻는다. 멈춤 표시가 켜지면 더 묻지 않는다", async () => {
  const r = await serve({ job: null, stopAfterNext: 3 });
  assert.deepEqual(r.requests.map(label), Array(3).fill("GET /api/eval/next"));
  assert.deepEqual(r.sleeps, [{ ms: POLL, after: 1 }, { ms: POLL, after: 2 }]);
});

test("next가 실패하면 한 줄을 찍고 쉰 뒤 다시 묻는다", async () => {
  const r = await serve({ job: null, script: (req, n) => (n === 1 ? { status: 500, body: { error: "고장" } } : undefined) });
  assert.deepEqual(r.requests.map(label), ["GET /api/eval/next", "GET /api/eval/next"]);
  assert.deepEqual(r.lines, ["위키에 닿지 못했습니다: HTTP 500 고장"]);
  assert.deepEqual(r.sleeps, [{ ms: POLL, after: 1 }]);
});

test("새 일 하나: 질문 세트를 받아 돌리고 결과를 올린 뒤 쉬지 않고 다시 묻는다", async () => {
  const r = await serve();
  assert.deepEqual(r.nonProgress.map(label), [
    "GET /api/eval/next",
    "GET /api/eval/question-sets/qs-1",
    "POST /api/eval/runs",
    "POST /api/eval/runs/run-1/result",
    "GET /api/eval/next",
  ]);
  const open = r.nonProgress[2].body;
  assert.equal(open.trigger, "auto");
  assert.equal(open.questionSetId, "qs-1");
  assert.deepEqual([open.space, open.model, open.judgeModel, open.arms], ["release-lab", "m-a", "m-a", ["source", "wiki", "wiki-first"]]);
  assert.equal(r.results[0].body.status, "done");
  assert.deepEqual(r.sleeps, []);
  assert.equal(readFileSync(join(r.runRoot, "question-sets", "qs-1.json"), "utf8"), contract.questionSet.content);
  assert.equal(r.connects.length, 1);
  // 답 모델과 채점 모델이 같으면 한 번만 본다.
  assert.equal(r.llms.length, 1);
});

test("질문 세트 파일은 같은 내용이면 그대로 두고, 다르면 받은 글자로 바꾼다", async () => {
  const runRoot = mkdtempSync(join(TMP, "root-"));
  const file = join(runRoot, "question-sets", "qs-1.json");
  mkdirSync(join(runRoot, "question-sets"));
  writeFileSync(file, "옛 내용");
  await serve({ runRoot });
  assert.equal(readFileSync(file, "utf8"), contract.questionSet.content);
});

test("받은 내용의 해시가 다르면 돌리지 않고 실패로 올린다", async () => {
  const r = await serve({ questionSet: { ...contract.questionSet, content: `${contract.questionSet.content} ` } });
  assert.equal(r.connects.length, 0);
  assert.deepEqual(r.runFolders(), []);
  assert.deepEqual(r.nonProgress.map(label), [
    "GET /api/eval/next", "GET /api/eval/question-sets/qs-1", "POST /api/eval/runs", "POST /api/eval/runs/run-1/result", "GET /api/eval/next",
  ]);
  assert.equal(r.results[0].body.status, "failed");
  assert.equal(r.results[0].body.failure, "질문 세트의 내용이 서버가 알려 준 것과 다릅니다.");
  assert.equal(existsSync(join(r.runRoot, "question-sets", "qs-1.json")), false);
});

test("답 모델이 도구 호출을 돌려주지 않으면 돌리지 않고 실패로 올린다", async () => {
  const r = await serve({ models: { "m-a": { noTools: true } } });
  assert.equal(r.connects.length, 0);
  assert.deepEqual(r.runFolders(), []);
  const open = r.requests.find((x) => label(x) === "POST /api/eval/runs");
  assert.equal(open.body.total, contract.questionSet.questionCount * 3);
  assert.equal(open.body.questionCount, contract.questionSet.questionCount);
  assert.equal(r.results[0].body.status, "failed");
  assert.match(r.results[0].body.failure, /m-a/);
  assert.deepEqual(r.sleeps, []);
});

test("채점 모델이 다르면 그것도 보고, 안 되면 그 이름으로 실패를 올린다", async () => {
  const job = { ...contract.next.job, judgeModel: "j-b" };
  const r = await serve({ job, models: { "j-b": { noTools: true } } });
  assert.deepEqual(r.llms.map((l) => l.model), ["m-a", "j-b"]);
  assert.equal(r.connects.length, 0);
  assert.equal(r.results[0].body.status, "failed");
  assert.match(r.results[0].body.failure, /j-b/);
});

test("끝 시각이 이미 지났으면 덜 풀림으로 올린다", async () => {
  const r = await serve({ windowEnd: "2026-01-01T00:00:00.000Z" });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].body.status, "partial");
});

test("이어 돌리기: publish.json의 id가 같은 폴더로 이어 돌리고 같은 key로 연다", async () => {
  const runRoot = mkdtempSync(join(TMP, "root-"));
  // 먼저 끝 시각이 지난 새 일로 실행 폴더를 하나 만든다(아무것도 풀지 않은 채 덜 풀림).
  await serve({ runRoot, windowEnd: "2026-01-01T00:00:00.000Z" });
  const [folder] = readdirSync(runRoot).filter((name) => name !== "question-sets" && name !== "ledger");
  const saved = JSON.parse(readFileSync(join(runRoot, folder, "publish.json"), "utf8"));
  assert.equal(saved.id, "run-1");

  const job = { ...contract.next.job, kind: "resume", runId: "run-1" };
  const r = await serve({ runRoot, job });
  const open = r.requests.find((x) => label(x) === "POST /api/eval/runs");
  assert.equal(open.body.key, saved.key);
  assert.equal(open.body.runId, folder);
  assert.equal(r.results[0].body.status, "done");
  assert.equal(readJsonl(join(runRoot, folder, "answers.jsonl")).length, 3);
  assert.deepEqual(readdirSync(runRoot).filter((name) => name !== "question-sets" && name !== "ledger"), [folder]);
});

test("이어 돌리기: 폴더가 없으면 중단됨으로 알리고 돌리지 않는다", async () => {
  const job = { ...contract.next.job, kind: "resume", runId: "run-5" };
  const r = await serve({ job });
  assert.equal(r.connects.length, 0);
  assert.deepEqual(r.runFolders(), []);
  const abandon = r.requests.find((x) => label(x) === "POST /api/eval/runs/run-5/abandon");
  assert.deepEqual(abandon.body, contract.abandon);
  assert.equal(r.requests.some((x) => label(x) === "POST /api/eval/runs"), false);
  assert.deepEqual(r.sleeps, []);
});

test("이어 돌리기: 모델이 도구 호출을 돌려주지 않으면 아무 줄도 만들지 않고 쉰다", async () => {
  const runRoot = mkdtempSync(join(TMP, "root-"));
  await serve({ runRoot, windowEnd: "2026-01-01T00:00:00.000Z" });
  const job = { ...contract.next.job, kind: "resume", runId: "run-1" };
  const r = await serve({ runRoot, job, models: { "m-a": { noTools: true } } });
  assert.equal(r.connects.length, 0);
  assert.equal(r.requests.filter((x) => x.method === "POST").length, 0);
  assert.equal(r.sleeps.length, 1);
  assert.equal(r.sleeps[0].ms, POLL);
});

test("결과 올리기가 500, 500, 200이면 쉬어 가며 세 번 보낸다", async () => {
  let n = 0;
  const r = await serve({
    script: (req) => {
      if (!isResult(req)) return undefined;
      n += 1;
      return n < 3 ? { status: 500, body: { error: "잠깐" } } : undefined;
    },
  });
  assert.equal(r.results.length, 3);
  assert.deepEqual(r.sleeps.map((s) => s.ms), [POLL, POLL]);
  const resultAt = r.requests.map((x, i) => (isResult(x) ? i + 1 : null)).filter(Boolean);
  // 첫째와 둘째 결과 뒤에 한 번씩 쉰다.
  assert.deepEqual(r.sleeps.map((s) => s.after <= resultAt[1] && s.after >= resultAt[0]), [true, true]);
});

test("결과 올리기가 계속 실패해도 멈춤 표시가 켜지면 그만둔다", async () => {
  let stop = false;
  const r = await serve({
    stopWhen: () => stop,
    script: (req) => {
      if (!isResult(req)) return undefined;
      stop = true;
      return { status: 503, body: {} };
    },
  });
  assert.equal(r.results.length, 1);
  assert.deepEqual(r.sleeps, []);
  assert.equal(r.requests.filter(isNext).length, 1);
});

test("결과 올리기가 400이면 한 번만 보내고 중단됨으로 알린 뒤 다음 일을 묻는다", async () => {
  const r = await serve({ script: (req) => (isResult(req) ? { status: 400, body: { error: "형식" } } : undefined) });
  assert.equal(r.results.length, 1);
  const i = r.nonProgress.findIndex(isResult);
  assert.equal(label(r.nonProgress[i + 1]), "POST /api/eval/runs/run-1/abandon");
  assert.match(r.nonProgress[i + 1].body.reason, /^결과를 올리지 못했습니다: HTTP 400/);
  assert.equal(label(r.nonProgress[i + 2]), "GET /api/eval/next");
  assert.ok(r.lines.includes("결과를 올리지 못했습니다: HTTP 400 형식"));
  assert.deepEqual(r.sleeps, []);
});

test("MCP에 붙지 못하면 아무 줄도 만들지 않고 쉰다", async () => {
  const r = await serve({ connect: async () => { throw new Error("연결 거절"); } });
  assert.equal(r.requests.filter((x) => x.method === "POST").length, 0);
  assert.ok(r.lines.some((l) => l.startsWith("MCP 서버에 붙지 못했습니다")));
  assert.deepEqual(r.sleeps, [{ ms: POLL, after: 2 }]);
  assert.deepEqual(r.runFolders(), []);
});

test("runEval이 시작 전에 던지면 새 일은 실패로 올린다", async () => {
  // 읽기 전용이 아닌 토큰이면 준비 단계에서 던진다.
  const editor = async () => fakeMcp({
    tools: SEVEN.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
    handler: () => json({ spaces: [{ key: "release-lab", role: "editor" }] }),
  });
  const r = await serve({ connect: editor });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].body.status, "failed");
  assert.match(r.results[0].body.failure, /읽기 전용 토큰이 아닙니다/);
});

test("도는 중에 멈춤 표시가 켜지면 풀던 쌍만 마치고 덜 풀림으로 올린 뒤 끝난다", async () => {
  let stop = false;
  const job = { ...contract.next.job, concurrency: 1 };
  const r = await serve({ job, stopWhen: () => stop, onSolve: () => { stop = true; } });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].body.status, "partial");
  assert.equal(r.results[0].body.done, 1);
  assert.equal(r.requests.filter(isNext).length, 1);
  assert.deepEqual(r.sleeps, []);
});

test("LLM 서버가 키를 되돌려 보내도 줄과 올린 실패 이유에 키가 없다", async () => {
  const llmServer = await fakeLlmServer(() => ({ status: 401, body: { error: `bad key ${LLM_KEY}` } }));
  try {
    const r = await serve({ llmFor: (model) => createLlm({ baseUrl: llmServer.url, model, key: LLM_KEY, maxAttempts: 1 }) });
    assert.equal(llmServer.requests[0].headers.authorization, `Bearer ${LLM_KEY}`);
    assert.equal(r.results[0].body.status, "failed");
    assert.match(r.results[0].body.failure, /HTTP 401/);
    for (const req of r.requests) assert.ok(!JSON.stringify(req.body ?? "").includes(LLM_KEY));
  } finally {
    await llmServer.close();
  }
});

test("next를 묻는 사이에 멈춤 표시가 켜지면 받은 일을 시작하지 않는다", async () => {
  let stop = false;
  const r = await serve({ stopWhen: () => stop, script: (req) => { if (isNext(req)) stop = true; } });
  assert.deepEqual(r.requests.map(label), ["GET /api/eval/next"]);
  assert.deepEqual(r.sleeps, []);
});

// ---- 줄을 못 남긴 일 뒤에는 쉰다 ----

const MISMATCHED = { ...contract.questionSet, content: `${contract.questionSet.content} ` };
const isOpen = (r) => r.method === "POST" && r.path === "/api/eval/runs";

test("새 일의 시작 실패를 올리는 POST runs가 500이면 다음 next 앞에 한 번 쉰다", async () => {
  const r = await serve({ models: { "m-a": { noTools: true } }, script: (req) => (isOpen(req) ? { status: 500, body: {} } : undefined) });
  assert.deepEqual(r.requests.map(label), [
    "GET /api/eval/next", "GET /api/eval/question-sets/qs-1", "POST /api/eval/runs", "GET /api/eval/next",
  ]);
  assert.deepEqual(r.sleeps, [{ ms: POLL, after: 3 }]);
  assert.ok(r.lines.includes("시작 실패를 올리지 못했습니다: HTTP 500"));
});

test("시작 실패의 줄은 열었는데 결과 POST가 실패하면 줄이 남았으므로 쉬지 않는다", async () => {
  const r = await serve({ models: { "m-a": { noTools: true } }, script: (req) => (isResult(req) ? { status: 500, body: {} } : undefined) });
  assert.equal(r.requests.filter(isOpen).length, 1);
  assert.equal(r.results.length, 1);
  assert.deepEqual(r.sleeps, []);
});

test("이어 돌리기: 폴더가 없고 abandon도 500이면 다음 next 앞에 한 번 쉰다", async () => {
  const job = { ...contract.next.job, kind: "resume", runId: "run-5" };
  const r = await serve({ job, script: (req) => (/\/abandon$/.test(req.path) ? { status: 500, body: {} } : undefined) });
  assert.deepEqual(r.requests.map(label), ["GET /api/eval/next", "POST /api/eval/runs/run-5/abandon", "GET /api/eval/next"]);
  assert.deepEqual(r.sleeps, [{ ms: POLL, after: 2 }]);
});

test("이어 돌리기: 받은 내용의 해시가 다르면 새 줄을 열지 않고 그 실행을 중단됨으로 닫는다", async () => {
  const runRoot = mkdtempSync(join(TMP, "root-"));
  await serve({ runRoot, windowEnd: "2026-01-01T00:00:00.000Z" });
  const job = { ...contract.next.job, kind: "resume", runId: "run-1" };
  const r = await serve({ runRoot, job, questionSet: MISMATCHED });
  assert.equal(r.connects.length, 0);
  assert.equal(r.llms.length, 0);
  assert.equal(r.requests.some(isOpen), false);
  const abandons = r.requests.filter((x) => label(x) === "POST /api/eval/runs/run-1/abandon");
  assert.deepEqual(abandons.map((x) => x.body), [{ reason: "질문 세트의 내용이 서버가 알려 준 것과 다릅니다." }]);
  assert.deepEqual(r.sleeps, []);
});

test("시작을 열지 못한 채 runEval이 던지면 새 일은 시작 실패로 올리고, 그것도 안 되면 쉰다", async () => {
  // 첫 POST runs(publisher의 시작)는 409로 거절된다. 첫 쌍을 찍는 줄에서 runEval이 던진다.
  const throwOn = (line) => line.startsWith("[1/");
  let opens = 0;
  const refuseFirst = (req) => (isOpen(req) && ++opens === 1 ? { status: 409, body: { error: "다른 자동 실행이 도는 중입니다." } } : undefined);
  const job = { ...contract.next.job, concurrency: 1 };
  const r = await serve({ job, throwOn, script: refuseFirst });
  const openBodies = r.requests.filter(isOpen).map((x) => x.body.runId);
  assert.equal(openBodies.length, 2);
  assert.match(openBodies[1], /^preflight-\d{14}$/);
  assert.equal(r.results.length, 1);
  assert.deepEqual([r.results[0].body.status, r.results[0].body.failure], ["failed", "찍다가 터짐"]);
  assert.deepEqual(r.sleeps, []);

  // 시작 실패를 올리는 것도 거절되면 아무 줄도 남지 않았으므로 한 번 쉰다.
  const r2 = await serve({ job, throwOn, script: (req) => (isOpen(req) ? { status: 409, body: {} } : undefined) });
  assert.equal(r2.results.length, 0);
  assert.deepEqual(r2.sleeps.map((x) => x.ms), [POLL]);
  assert.equal(label(r2.requests.at(-1)), "GET /api/eval/next");
});

test("어떤 줄에도 토큰과 LLM 키가 없다", () => {
  assert.ok(allLines.length > 20);
  for (const line of allLines) {
    assert.ok(!line.includes(TOKEN), line);
    assert.ok(!line.includes(LLM_KEY), line);
    assert.ok(!line.includes("secret-pass"), line);
  }
});
