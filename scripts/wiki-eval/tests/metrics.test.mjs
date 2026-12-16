import test from "node:test";
import assert from "node:assert/strict";
import { firstPickHit, pathOf, causeOf, isStaleQuestion, summarize } from "../lib/metrics.mjs";

const call = (name, read) => ({ name, args: {}, ms: 1, chars: 1, isError: false, ...(read ? { read } : {}) });
const rec = (qid, arm, calls, status = "answered") => ({ qid, arm, status, calls, model: "m", at: "t", ms: 1 });

const ctx = { space: "s", roleSlugs: new Set(["개요", "작성-규칙"]), changedSources: new Set(["d2"]),
  wikiSources: new Map([["개요", []], ["p1", [{ slug: "d1", changed: false }]], ["p2", [{ slug: "d2", changed: true }]]]) };
const Q1 = { id: "q1", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] };
const Q2 = { id: "q2", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "d2", version: 2 }] };
const wiki = (slug) => call("get_wiki_page", { kind: "wiki", slug, version: 1, sources: ctx.wikiSources.get(slug) });
const doc = (slug) => call("get_page", { kind: "document", slug, version: 1 });

test("첫 선택: 개요와 작성 규칙은 건너뛴다", () => {
  assert.equal(firstPickHit(rec("q1", "wiki", [wiki("개요"), wiki("p1")]), Q1, ctx), true);
  assert.equal(firstPickHit(rec("q1", "wiki", [wiki("p2"), wiki("p1")]), Q1, ctx), false);
  assert.equal(firstPickHit(rec("q1", "wiki", [call("search_pages")]), Q1, ctx), false);
});
test("경로", () => {
  assert.equal(pathOf(rec("q1", "wiki-first", [wiki("p1")])), "wiki");
  assert.equal(pathOf(rec("q1", "wiki-first", [wiki("p1"), doc("d1")])), "source");
});
test("틀린 답의 원인", () => {
  assert.equal(causeOf(rec("q1", "wiki-first", [call("search_pages")]), Q1, "wrong", ctx), "not_found");
  assert.equal(causeOf(rec("q1", "wiki-first", [wiki("p1")]), Q1, "incomplete", ctx), "stopped_at_wiki");
  assert.equal(causeOf(rec("q2", "wiki-first", [wiki("p2")]), Q2, "wrong", ctx), "stopped_at_stale_wiki");
  assert.equal(causeOf(rec("q2", "wiki-first", [wiki("p2"), doc("d2")]), Q2, "wrong", ctx), "read_source");
  assert.equal(causeOf(rec("q1", "wiki-first", [], "failed"), Q1, "failed", ctx), "failed");
  assert.equal(causeOf(rec("q1", "wiki-first", [wiki("p1")]), Q1, "correct", ctx), null);
  assert.equal(causeOf(rec("q2", "wiki-first", [call("get_page", { kind: "wiki", slug: "p2", version: 1 })]), Q2, "wrong", ctx), "stopped_at_stale_wiki");
});
test("뒤처진 위키 질문", () => { assert.equal(isStaleQuestion(Q2, ctx), true); assert.equal(isStaleQuestion(Q1, ctx), false); });
test("요약: 뒤처진 위키 질문을 따로 집계한다", () => {
  const s = summarize({ meta: { space: "s", model: "m", judgeModel: "j", runId: "r" }, questions: [Q1, Q2], ctx, removed: { missing: [], changed: [] },
    records: [rec("q1", "wiki-first", [wiki("p1")]), rec("q2", "wiki-first", [wiki("p2"), doc("d2")]), rec("q1", "wiki", [wiki("p1")]), rec("q2", "wiki", [wiki("p2")])],
    verdicts: [{ qid: "q1", arm: "wiki-first", verdict: "correct" }, { qid: "q2", arm: "wiki-first", verdict: "correct" },
               { qid: "q1", arm: "wiki", verdict: "correct" }, { qid: "q2", arm: "wiki", verdict: "wrong" }] });
  assert.deepEqual(s.stale.questionIds, ["q2"]);
  assert.deepEqual(s.stale.arms["wiki-first"], { k: 1, n: 1, viaSource: 1 });
  assert.deepEqual(s.stale.arms.wiki, { k: 0, n: 1 });
  assert.equal(s.arms.wiki.accuracy.k, 1); assert.equal(s.arms.wiki.accuracy.n, 2);
  assert.deepEqual(s.arms["wiki-first"].firstPick, { k: 2, n: 2 });
  assert.equal(s.arms["wiki-first"].paths.source.accuracy.n, 1);
  assert.equal(s.causes.wiki.stopped_at_stale_wiki, 1);
  assert.deepEqual(s.wrong, [{ qid: "q2", arm: "wiki", verdict: "wrong", cause: "stopped_at_stale_wiki", holdout: false }]);
  assert.equal(s.arms.source, undefined);
});
test("요약: 보류, 부재 질문, 인프라, 컨텍스트 초과", () => {
  const QH = { ...Q1, id: "qh", holdout: true };
  const QA = { id: "qa", question: "?", expect: "absent" };
  const big = { ...rec("q1", "source", [doc("d1"), doc("d1")], "failed"), failure: "context", largestCall: { name: "get_page", chars: 900 } };
  const s = summarize({ meta: { space: "s", model: "m", judgeModel: "j", runId: "r" }, questions: [Q1, QH, QA], ctx, removed: { missing: ["x"], changed: [] },
    records: [big, rec("qh", "source", [doc("d1")]), rec("qa", "source", [], "answered"), rec("zz", "source", []), rec("q1", "wiki", [], "infra")],
    verdicts: [{ qid: "q1", arm: "source", verdict: "failed" }, { qid: "qh", arm: "source", verdict: "wrong" }, { qid: "qa", arm: "source", verdict: "fabricated" },
               { qid: "q1", arm: "wiki", verdict: "infra" }] });
  assert.deepEqual(s.counts, { total: 3, answer: 2, absent: 1, holdout: 1 });
  assert.deepEqual(s.removed, { missing: ["x"], changed: [] });
  assert.equal(s.arms.source.firstPick, null);
  assert.equal(s.arms.source.failed, 1);
  assert.equal(s.holdout.source.accuracy.k, 0); assert.equal(s.holdout.source.accuracy.n, 1);
  assert.ok(s.holdout.source.accuracy.hi > 0 && s.holdout.source.accuracy.hi < 1);
  assert.equal(s.arms.wiki.accuracy.lo, null);
  assert.equal(s.arms.wiki.callsPerQuestion, null);
  assert.equal(s.arms.wiki.infra, 1);
  assert.equal(s.arms.source.callsPerQuestion, 1);
  assert.deepEqual(s.causes.source, { not_found: 0, stopped_at_wiki: 0, stopped_at_stale_wiki: 0, read_source: 1, failed: 1 });
  assert.deepEqual(s.contextOverflow, { count: 1, largest: { name: "get_page", chars: 900 } });
  assert.deepEqual(s.wrong.map((w) => [w.qid, w.cause, w.holdout]), [["q1", "failed", false], ["qh", "read_source", true], ["qa", null, false]]);
  assert.equal(s.arms.source.paths, undefined);
  assert.deepEqual(Object.keys(s.holdout), ["source", "wiki"]);
});
