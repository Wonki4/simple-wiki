import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rebuildReport } from "../lib/run.mjs";
import { readMeta } from "../lib/runfiles.mjs";
import { scoreboardView } from "../lib/report.mjs";
import { startPayload, resultPayload, failedPayload, runStatus } from "../lib/publish.mjs";

const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-publish-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const baseMeta = (questions) => ({
  runId: "20261217-000246", space: "s", model: "m", judgeModel: "j", arms: ["wiki"], limit: null, maxToolCalls: 20,
  questionFile: "q.json", questionFileSha256: "a".repeat(64), startedAt: "2026-12-16T15:02:46.000Z",
  questions, removed: { missing: [], changed: [] },
  ctx: { space: "s", wikiSources: [], wikiPageSlugs: [], roleSlugs: [], changedSources: [], sourceDocs: [{ slug: "d1", title: "D1", version: 1 }] },
});

// 질문 3개 중 2개만 풀고 채점한 실행 폴더.
function runFolder() {
  const dir = mkdtempSync(join(TMP, "run-"));
  const src = [{ slug: "d1", version: 1 }];
  writeFileSync(join(dir, "meta.json"), JSON.stringify(baseMeta([
    { id: "q1", question: "질문 하나", expect: "answer", points: ["p"], sources: src },
    { id: "q2", question: "질문 둘", expect: "absent" },
    { id: "q3", question: "질문 셋", expect: "answer", points: ["p"], sources: src },
  ])));
  writeFileSync(join(dir, "answers.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", status: "answered", answer: "틀린 답", calls: [], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } },
    { qid: "q2", arm: "wiki", status: "answered", answer: "지어낸 답", calls: [], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } },
  ]));
  writeFileSync(join(dir, "verdicts.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", verdict: "wrong", judgeModel: "j", at: "x" },
    { qid: "q2", arm: "wiki", verdict: "fabricated", judgeModel: "j", at: "x" },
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
  assert.deepEqual([p.status, p.done, p.total, p.summary, p.board, p.wrong, p.wrongTotal, p.usage], ["failed", 1, 3, null, null, [], 0, null]);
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
