import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rebuildReport } from "../lib/run.mjs";
import { readMeta } from "../lib/runfiles.mjs";
import { scoreboardView } from "../lib/report.mjs";
import { startPayload, resultPayload, failedPayload, runStatus, createPublisher } from "../lib/publish.mjs";
import { fakeWikiApi } from "./fakes.mjs";

const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-publish-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const baseMeta = (questions) => ({
  runId: "20261217-000246", space: "s", model: "m", judgeModel: "j", arms: ["wiki"], limit: null, maxToolCalls: 20,
  questionFile: "q.json", questionFileSha256: "a".repeat(64), startedAt: "2026-12-16T15:02:46.000Z",
  questions, removed: { missing: [], changed: [] },
  ctx: { space: "s", wikiSources: [], wikiPageSlugs: [], roleSlugs: [], changedSources: [], sourceDocs: [{ slug: "d1", title: "D1", version: 1 }] },
});

// 질문 3개 중 2개만 풀고 채점한 실행 폴더. 마지막 기록은 q2의 답이 끝난 15:03:08.000Z다.
function runFolder() {
  const dir = mkdtempSync(join(TMP, "run-"));
  const src = [{ slug: "d1", version: 1 }];
  writeFileSync(join(dir, "meta.json"), JSON.stringify(baseMeta([
    { id: "q1", question: "질문 하나", expect: "answer", points: ["p"], sources: src },
    { id: "q2", question: "질문 둘", expect: "absent" },
    { id: "q3", question: "질문 셋", expect: "answer", points: ["p"], sources: src },
  ])));
  writeFileSync(join(dir, "answers.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", status: "answered", answer: "틀린 답", calls: [], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }, at: "2026-12-16T15:02:50.000Z", ms: 4000 },
    { qid: "q2", arm: "wiki", status: "answered", answer: "지어낸 답", calls: [], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }, at: "2026-12-16T15:03:00.000Z", ms: 8000 },
  ]));
  writeFileSync(join(dir, "verdicts.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", verdict: "wrong", judgeModel: "j", at: "2026-12-16T15:02:59.000Z" },
    { qid: "q2", arm: "wiki", verdict: "fabricated", judgeModel: "j", at: "2026-12-16T15:03:06.500Z" },
  ]));
  return dir;
}

// 답 없음 질문 n개가 모두 지어냄이고 답이 같은 긴 글인 실행 폴더.
function bigRunFolder(n, answer) {
  const dir = mkdtempSync(join(TMP, "big-"));
  const ids = Array.from({ length: n }, (_, i) => `q${i}`);
  writeFileSync(join(dir, "meta.json"), JSON.stringify(baseMeta(ids.map((id) => ({ id, question: `질문 ${id}`, expect: "absent" })))));
  writeFileSync(join(dir, "answers.jsonl"), jsonl(ids.map((qid) => ({ qid, arm: "wiki", status: "answered", answer, calls: [] }))));
  writeFileSync(join(dir, "verdicts.jsonl"), jsonl(ids.map((qid) => ({ qid, arm: "wiki", verdict: "fabricated", judgeModel: "j", at: "x" }))));
  return dir;
}

test("올릴 내용: 시작, 결과, 상태", () => {
  const dir = runFolder();
  const summary = rebuildReport(dir);
  const meta = readMeta(dir);
  assert.deepEqual(startPayload({ key: "k-12345678", meta, total: 3, done: 2 }), {
    key: "k-12345678", space: "s", trigger: "manual", runId: "20261217-000246", startedAt: "2026-12-16T15:02:46.000Z",
    model: "m", judgeModel: "j", arms: ["wiki"], questionCount: 3, questionSha256: "a".repeat(64), total: 3, done: 2,
  });
  assert.equal(runStatus({ summary, stopped: false }), "partial"); // q3을 아직 안 풀었다
  const p = resultPayload({ runDir: dir, summary, status: "partial" });
  assert.deepEqual([p.status, p.failure, p.done, p.total, p.wrongTotal], ["partial", null, 2, 3, 2]);
  assert.deepEqual(p.summary, summary);
  assert.deepEqual(p.board, scoreboardView(summary));
  assert.equal(p.board.warning, "주의: (질문, 방식) 1개를 아직 풀지 않았습니다.");
  assert.deepEqual(p.board.list, { arm: "wiki", label: "위키만", accuracy: p.board.rows[0].cells[1], k: 0, n: 2, fabricated: 1 });
  assert.deepEqual(p.wrong, [
    { qid: "q1", question: "질문 하나", arm: "wiki", armLabel: "위키만", verdict: "wrong", verdictLabel: "오답", cause: "not_found", causeLabel: "못 찾음", answer: "틀린 답" },
    { qid: "q2", question: "질문 둘", arm: "wiki", armLabel: "위키만", verdict: "fabricated", verdictLabel: "지어냄", cause: null, causeLabel: null, answer: "지어낸 답" },
  ]);
  assert.deepEqual(p.usage, { promptTokens: 30, completionTokens: 12 });
  assert.equal(p.finishedAt, "2026-12-16T15:03:08.000Z"); // q2의 답: 15:03:00 + 8초
});

test("끝난 시각: 모든 줄 가운데 가장 늦은 기록, 기록이 없으면 null", () => {
  const empty = mkdtempSync(join(TMP, "empty-"));
  writeFileSync(join(empty, "meta.json"), JSON.stringify(baseMeta([{ id: "q1", question: "질문", expect: "absent" }])));
  assert.equal(resultPayload({ runDir: empty, summary: rebuildReport(empty), status: "partial" }).finishedAt, null);

  const dir = runFolder();
  writeFileSync(join(dir, "answers.jsonl"), jsonl([
    // 같은 짝의 앞선 줄도 센다. 읽히지 않는 시각과 숫자가 아닌 ms는 건너뛴다.
    { qid: "q1", arm: "wiki", status: "infra", answer: null, calls: [], at: "2026-12-16T15:10:00.000Z", ms: 2000 },
    { qid: "q1", arm: "wiki", status: "answered", answer: "틀린 답", calls: [], at: "2026-12-16T15:02:50.000Z", ms: 4000 },
    { qid: "q2", arm: "wiki", status: "answered", answer: "지어낸 답", calls: [], at: "2026-12-16T15:20:00.000Z", ms: "8000" },
    { qid: "q2", arm: "wiki", status: "answered", answer: "지어낸 답", calls: [], at: "어제", ms: 1 },
  ]));
  writeFileSync(join(dir, "verdicts.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", verdict: "wrong", judgeModel: "j", at: "2026-12-16T15:10:01.250Z" },
    { qid: "q2", arm: "wiki", verdict: "fabricated", judgeModel: "j", at: "x" },
  ]));
  assert.equal(resultPayload({ runDir: dir, summary: rebuildReport(dir), status: "partial" }).finishedAt, "2026-12-16T15:10:02.000Z");

  writeFileSync(join(dir, "verdicts.jsonl"), jsonl([{ qid: "q1", arm: "wiki", verdict: "wrong", judgeModel: "j", at: "2026-12-16T15:30:00.000Z" }]));
  assert.equal(resultPayload({ runDir: dir, summary: rebuildReport(dir), status: "partial" }).finishedAt, "2026-12-16T15:30:00.000Z");
});

test("상태: 다 풀고 남은 오류가 없으면 done, 끝 시각에 멈췄으면 partial", () => {
  const done = { pending: 0, arms: { wiki: { infra: 0, unjudged: 0 } } };
  assert.equal(runStatus({ summary: done, stopped: false }), "done");
  assert.equal(runStatus({ summary: done, stopped: true }), "partial");
  assert.equal(runStatus({ summary: { pending: 0, arms: { wiki: { infra: 1, unjudged: 0 } } }, stopped: false }), "partial");
  assert.equal(runStatus({ summary: { pending: 0, arms: { wiki: { infra: 0, unjudged: 1 } } }, stopped: false }), "partial");
});

test("실패한 실행의 내용은 이유 한 줄만 싣는다", () => {
  const p = failedPayload({ failure: `첫 줄\n둘째 줄 ${"가".repeat(600)}`, done: 1, total: 3 });
  assert.deepEqual([p.status, p.done, p.total, p.summary, p.board, p.wrong, p.wrongTotal, p.usage, p.finishedAt], ["failed", 1, 3, null, null, [], 0, null, null]);
  assert.ok(!p.failure.includes("\n") && p.failure.startsWith("첫 줄 둘째 줄") && [...p.failure].length <= 500);
});

test("틀린 답이 많고 길어도 한도 안에 싣는다", () => {
  // 답 없음 질문 2,500개가 모두 지어냄이고, 답은 한글 5,000자씩이다.
  const dir = bigRunFolder(2500, "가".repeat(5000));
  const p = resultPayload({ runDir: dir, summary: rebuildReport(dir), status: "done" });
  assert.equal(p.wrongTotal, 2500);
  assert.equal(p.wrong.length, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 6_000_000);
  assert.equal([...p.wrong[0].answer].length, 4001); // 4,000자 + "…"
  assert.ok(p.wrong[0].answer.endsWith("…"));
  assert.equal(p.wrong.at(-1).answer, null);
});

test("계약 파일이 지금의 올릴 내용과 같다", () => {
  const contract = JSON.parse(readFileSync(new URL("./fixtures/publish-contract.json", import.meta.url), "utf8"));
  const dir = runFolder();
  const summary = rebuildReport(dir);
  assert.deepEqual(contract.start, startPayload({ key: "k-12345678", meta: readMeta(dir), total: 3, done: 2 }));
  assert.deepEqual(contract.progress, { done: 2, total: 3 });
  assert.deepEqual(contract.result, resultPayload({ runDir: dir, summary, status: "partial" }));
  assert.deepEqual(contract.failed, failedPayload({ failure: "모델이 도구 호출을 돌려주지 않았습니다.", done: 0, total: 3 }));
});

// ---- 올리기 ----

const TOKEN = "swk_test";
async function withWiki(script, body) {
  const wiki = await fakeWikiApi(script);
  try {
    return await body(wiki);
  } finally {
    await wiki.close();
  }
}
function publisherFor(wiki, over = {}) {
  const lines = [];
  const publisher = createPublisher({
    wikiUrl: wiki?.url ?? "http://127.0.0.1:1", token: TOKEN, out: (l) => lines.push(l), retryDelayMs: 0, ...over,
  });
  return { publisher, lines };
}
const bodyOf = (dir) => {
  const meta = readMeta(dir);
  return { runDir: dir, meta, total: 3, done: 2 };
};
const publishJson = (dir) => JSON.parse(readFileSync(join(dir, "publish.json"), "utf8"));

test("시작, 진행, 결과를 차례로 올린다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    const summary = rebuildReport(dir);
    const { publisher, lines } = publisherFor(wiki, { now: () => 0 });
    await publisher.start(bodyOf(dir));
    publisher.progress({ done: 2, total: 3 });
    await new Promise((r) => setTimeout(r, 100));
    const ok = await publisher.finish({ runDir: dir, summary, status: "partial" });
    assert.equal(ok, true);
    assert.deepEqual(wiki.requests.map((r) => r.path), ["/api/eval/runs", "/api/eval/runs/run-1/progress", "/api/eval/runs/run-1/result"]);
    for (const r of wiki.requests) {
      assert.equal(r.method, "POST");
      assert.equal(r.headers.authorization, "Bearer swk_test");
    }
    assert.deepEqual(publishJson(dir), { key: wiki.requests[0].body.key, id: "run-1" });
    assert.deepEqual(wiki.requests[1].body, { done: 2, total: 3 });
    assert.equal(wiki.requests[2].body.status, "partial");
    assert.ok(lines.includes(`이력에 올림: ${wiki.url}/eval?run=run-1`));
    assert.ok(!JSON.stringify(lines).includes(TOKEN));
    assert.ok(!readFileSync(join(dir, "publish.json"), "utf8").includes(wiki.url));
  });
});

test("진행 알림은 10초에 한 번을 넘지 않는다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    let t = 0;
    const { publisher } = publisherFor(wiki, { now: () => t });
    await publisher.start(bodyOf(dir));
    for (const at of [0, 3000, 9999, 10000]) {
      t = at;
      publisher.progress({ done: 1, total: 3 });
    }
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(wiki.requests.filter((r) => r.path.endsWith("/progress")).length, 2);
  });
});

test("진행 알림은 시작이 안 올라갔으면 아무것도 하지 않는다", async () => {
  await withWiki(undefined, async (wiki) => {
    const { publisher } = publisherFor(wiki);
    publisher.progress({ done: 1, total: 3 });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(wiki.requests.length, 0);
  });
});

test("같은 실행 폴더는 같은 key를 다시 쓴다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    await publisherFor(wiki).publisher.start(bodyOf(dir));
    await publisherFor(wiki).publisher.start(bodyOf(dir));
    assert.equal(wiki.requests.length, 2);
    assert.equal(wiki.requests[0].body.key, wiki.requests[1].body.key);
    assert.match(wiki.requests[0].body.key, /^[0-9a-f-]{36}$/);
  });
});

test("위키에 닿지 못해도 던지지 않고 다시 올리는 법을 알린다", async () => {
  const dir = runFolder();
  const summary = rebuildReport(dir);
  const { publisher, lines } = publisherFor(null, { attempts: 2 });
  await publisher.start(bodyOf(dir));
  assert.ok(lines.includes("이력에 올리지 못했습니다(시작): 연결 실패"));
  assert.equal(await publisher.finish({ runDir: dir, summary, status: "partial" }), false);
  assert.equal(lines.at(-1), `다시 올리려면: node scripts/wiki-eval/eval.mjs publish ${dir}`);
  assert.ok(!JSON.stringify(lines).includes(TOKEN));
  assert.equal(publishJson(dir).id, null);
});

test("결과 올리기는 다시 시도한다", async () => {
  const codes = [500, 500, 200];
  await withWiki((req) => (req.path.endsWith("/result") ? { status: codes.shift(), body: codes.length < 2 ? { ok: true } : { error: "잠시 후" } } : undefined), async (wiki) => {
    const dir = runFolder();
    const summary = rebuildReport(dir);
    const { publisher } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    assert.equal(await publisher.finish({ runDir: dir, summary, status: "partial" }), true);
    assert.equal(wiki.requests.filter((r) => r.path.endsWith("/result")).length, 3);
  });
});

test("4xx는 다시 하지 않는다", async () => {
  await withWiki((req) => (req.path.endsWith("/result") ? { status: 403, body: { error: "권한이 부족합니다." } } : undefined), async (wiki) => {
    const dir = runFolder();
    const summary = rebuildReport(dir);
    const { publisher, lines } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    assert.equal(await publisher.finish({ runDir: dir, summary, status: "partial" }), false);
    assert.equal(wiki.requests.filter((r) => r.path.endsWith("/result")).length, 1);
    assert.ok(lines.includes("이력에 올리지 못했습니다: HTTP 403 권한이 부족합니다."));
  });
});

test("시작을 못 올렸어도 끝에 다시 연다", async () => {
  await withWiki((req, n) => (n === 1 ? { status: 500, body: { error: "고장" } } : undefined), async (wiki) => {
    const dir = runFolder();
    const summary = rebuildReport(dir);
    const { publisher } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    assert.equal(await publisher.finish({ runDir: dir, summary, status: "partial" }), true);
    assert.deepEqual(wiki.requests.map((r) => r.path), ["/api/eval/runs", "/api/eval/runs", "/api/eval/runs/run-1/result"]);
    assert.equal(wiki.requests[0].body.key, wiki.requests[1].body.key);
    assert.equal(wiki.requests[1].body.total, 3);
    assert.equal(wiki.requests[1].body.done, 2);
  });
});

test("실패를 알린다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    const { publisher } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    await publisher.fail("질문 파일이 없습니다\n둘째 줄");
    const last = wiki.requests.at(-1);
    assert.equal(last.path, "/api/eval/runs/run-1/result");
    assert.equal(last.body.status, "failed");
    assert.equal(last.body.failure, "질문 파일이 없습니다 둘째 줄");
  });
  await withWiki(undefined, async (wiki) => {
    const { publisher } = publisherFor(wiki);
    await publisher.fail("아무 일");
    assert.equal(wiki.requests.length, 0);
  });
});

// ---- 2단계: 자동 실행, 한 번만 올리기, 진행 다시 보내기 ----

test("시작 내용: auto는 questionSetId가 들어가고 manual은 열쇠가 없다", () => {
  const contract = JSON.parse(readFileSync(new URL("./fixtures/publish-contract.json", import.meta.url), "utf8"));
  const meta = readMeta(runFolder());
  assert.deepEqual(startPayload({ key: "k-12345678", meta, total: 3, done: 2, trigger: "auto", questionSetId: "qs-1" }), contract.startAuto);
  const manual = startPayload({ key: "k-12345678", meta, total: 3, done: 2 });
  assert.deepEqual(manual, contract.start);
  assert.equal(Object.hasOwn(manual, "questionSetId"), false);
});

test("auto 게시자의 시작 본문에 trigger와 questionSetId가 실린다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    const { publisher } = publisherFor(wiki, { trigger: "auto", questionSetId: "qs-1" });
    await publisher.start(bodyOf(dir));
    assert.equal(wiki.requests[0].body.trigger, "auto");
    assert.equal(wiki.requests[0].body.questionSetId, "qs-1");
  });
});

test("finishOnce: 200이면 한 번 올리고 글을 찍지 않는다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    const { publisher, lines } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(wiki.requests.map((q) => q.path), ["/api/eval/runs", "/api/eval/runs/run-1/result"]);
    assert.deepEqual(lines, []);
  });
});

test("finishOnce: 500은 다시 시도하지 않고 retryable로 알린다", async () => {
  await withWiki((req) => (req.path.endsWith("/result") ? { status: 500, body: { error: "서버 오류" } } : undefined), async (wiki) => {
    const dir = runFolder();
    const { publisher, lines } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
    assert.equal(r.ok, false);
    assert.equal(r.retryable, true);
    assert.match(r.message, /^HTTP 500/);
    assert.equal(wiki.requests.filter((q) => q.path.endsWith("/result")).length, 1);
    assert.deepEqual(lines, []);
  });
});

test("finishOnce: 그 밖의 4xx는 retryable이 아니고 408과 429는 retryable이다", async () => {
  const error = "board.rows이(가) 너무 많습니다.";
  await withWiki((req) => (req.path.endsWith("/result") ? { status: 400, body: { error } } : undefined), async (wiki) => {
    const dir = runFolder();
    const { publisher } = publisherFor(wiki);
    await publisher.start(bodyOf(dir));
    const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
    assert.deepEqual(r, { ok: false, retryable: false, message: `HTTP 400 ${error}` });
  });
  for (const [status, retryable] of [[408, true], [429, true], [404, false]]) {
    await withWiki((req) => (req.path.endsWith("/result") ? { status, body: {} } : undefined), async (wiki) => {
      const dir = runFolder();
      const { publisher } = publisherFor(wiki);
      await publisher.start(bodyOf(dir));
      const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
      assert.equal(r.retryable, retryable, String(status));
    });
  }
});

test("finishOnce: 위키에 닿지 못하면 연결 실패이고 토큰이 없다", async () => {
  const dir = runFolder();
  const { publisher, lines } = publisherFor(null);
  const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
  assert.deepEqual(r, { ok: false, retryable: true, message: "연결 실패" });
  assert.ok(!JSON.stringify(r).includes(TOKEN));
  assert.deepEqual(lines, []);
});

test("finishOnce: 시작을 못 올렸으면 먼저 실행 줄을 연다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    const { publisher } = publisherFor(wiki, { trigger: "auto", questionSetId: "qs-1" });
    const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(wiki.requests.map((q) => q.path), ["/api/eval/runs", "/api/eval/runs/run-1/result"]);
    assert.equal(wiki.requests[0].body.questionSetId, "qs-1");
    assert.equal(publishJson(dir).id, "run-1");
  });
  // 여는 데 실패해도 같은 모양으로 알린다
  await withWiki((req) => (req.path === "/api/eval/runs" ? { status: 503, body: { error: "점검 중" } } : undefined), async (wiki) => {
    const dir = runFolder();
    const { publisher } = publisherFor(wiki);
    const r = await publisher.finishOnce({ runDir: dir, summary: rebuildReport(dir), status: "partial" });
    assert.deepEqual(r, { ok: false, retryable: true, message: "HTTP 503 점검 중" });
    assert.equal(wiki.requests.length, 1);
  });
});

test("beat: 마지막으로 아는 진행 수를 다시 보낸다", async () => {
  await withWiki(undefined, async (wiki) => {
    const dir = runFolder();
    let t = 0;
    const { publisher } = publisherFor(wiki, { now: () => t, minIntervalMs: 10_000 });
    await publisher.start(bodyOf(dir));
    publisher.progress({ done: 3, total: 9 });
    await new Promise((r) => setTimeout(r, 50));
    publisher.beat(); // 간격이 지나지 않았다
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(wiki.requests.filter((q) => q.path.endsWith("/progress")).length, 1);
    t = 10_000;
    publisher.beat();
    await new Promise((r) => setTimeout(r, 100));
    const sent = wiki.requests.filter((q) => q.path.endsWith("/progress"));
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].body, { done: 3, total: 9 });
  });
});

test("beat: 올린 줄이 없으면 아무것도 하지 않는다", async () => {
  await withWiki(undefined, async (wiki) => {
    const { publisher } = publisherFor(wiki);
    publisher.beat();
    publisher.progress({ done: 1, total: 3 });
    publisher.beat();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(wiki.requests.length, 0);
  });
});

test("runId: 시작 전에는 null, 시작 뒤에는 서버의 id", async () => {
  await withWiki(undefined, async (wiki) => {
    const { publisher } = publisherFor(wiki);
    assert.equal(publisher.runId(), null);
    await publisher.start(bodyOf(runFolder()));
    assert.equal(publisher.runId(), "run-1");
  });
});
