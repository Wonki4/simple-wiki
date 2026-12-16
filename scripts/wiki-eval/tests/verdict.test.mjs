import test from "node:test";
import assert from "node:assert/strict";
import { verdictOf, needsJudge, rates } from "../lib/verdict.mjs";
import { wilson } from "../lib/stats.mjs";

const A = { id: "a", question: "?", expect: "answer", points: ["p1", "p2"], sources: [{ slug: "s", version: 1 }] };
const N = { id: "n", question: "?", expect: "absent" };
const rec = (status, extra = {}) => ({ qid: "x", arm: "wiki", status, calls: [], ...extra });

test("판정 표", () => {
  assert.equal(verdictOf(A, rec("answered"), { points: [true, true], contradicts: false }), "correct");
  assert.equal(verdictOf(A, rec("answered"), { points: [true, false], contradicts: false }), "incomplete");
  assert.equal(verdictOf(A, rec("answered"), { points: [true, true], contradicts: true }), "wrong");
  assert.equal(verdictOf(A, rec("answered"), null), "unjudged");
  assert.equal(verdictOf(A, rec("declined"), null), "declined");
  assert.equal(verdictOf(N, rec("declined"), null), "absent_correct");
  assert.equal(verdictOf(N, rec("answered"), null), "fabricated");
});
test("실패는 없음 정답이 되지 않는다", () => {
  assert.equal(verdictOf(N, rec("failed", { failure: "limit" }), null), "failed");
  assert.equal(verdictOf(A, rec("failed", { failure: "context" }), null), "failed");
  assert.equal(verdictOf(N, rec("infra", { infra: "mcp_429" }), null), "infra");
  assert.equal(verdictOf(A, rec("infra", { infra: "mcp_429" }), null), "infra");
});
test("채점이 필요한 경우", () => {
  assert.equal(needsJudge(A, rec("answered")), true);
  assert.equal(needsJudge(A, rec("declined")), false);
  assert.equal(needsJudge(N, rec("answered")), false);
});
test("설계 문서의 예: 질문 30개, 원문만", () => {
  const items = [...Array(20).fill([A, "correct"]), ...Array(2).fill([A, "incomplete"]), [A, "wrong"], [A, "declined"],
    [N, "fabricated"], ...Array(5).fill([N, "absent_correct"])].map(([question, verdict]) => ({ question, verdict }));
  const r = rates(items);
  assert.deepEqual(r.accuracy, { k: 20, n: 24 });
  assert.equal(r.incomplete, 2);
  assert.deepEqual(r.answered, { k: 23, n: 24 });
  assert.deepEqual(r.absentCorrect, { k: 5, n: 6 });
});
test("기반 오류는 어떤 비율에도 들지 않는다", () => {
  const r = rates([{ question: A, verdict: "infra" }, { question: N, verdict: "infra" }, { question: A, verdict: "correct" }]);
  assert.deepEqual([r.accuracy, r.answered, r.absentCorrect, r.infra], [{ k: 1, n: 1 }, { k: 1, n: 1 }, { k: 0, n: 0 }, 2]);
});
test("Wilson 구간", () => {
  const w = wilson(20, 24); assert.equal(Math.round(w.lo * 100), 64); assert.equal(Math.round(w.hi * 100), 93);
  assert.equal(wilson(0, 0), null); assert.equal(wilson(3, 3).hi, 1); assert.equal(Math.round(wilson(3, 3).lo * 100), 44);
});
