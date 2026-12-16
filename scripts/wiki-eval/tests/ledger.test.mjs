import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ledgerLines, readLedgerState, appendLedger, writtenPairs } from "../lib/ledger.mjs";
import { latestByPair } from "../lib/runfiles.mjs";

const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-ledger-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const call = (name, read) => ({ name, args: { secret: "도구 인자 글" }, ms: 1, chars: 1, isError: false, ...(read ? { read } : {}) });
const rec = (qid, arm, calls = [], status = "answered") => ({
  qid, arm, status, answer: "답의 글 ZZZ", citations: [], calls, model: "m", at: "t", ms: 1,
});
const ctx = {
  space: "s", roleSlugs: new Set(), changedSources: new Set(),
  wikiSources: new Map([["p1", [{ slug: "d1", changed: false }]]]),
};
const Q1 = { id: "q1", question: "질문의 글 YYY", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] };
const Q2 = { id: "q2", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] };
const Q3 = { id: "q3", question: "?", expect: "absent" };

const maps = (pairs) => ({
  records: latestByPair(pairs.map(([qid, arm, , calls, status]) => rec(qid, arm, calls, status))),
  verdicts: latestByPair(pairs.map(([qid, arm, verdict]) => ({ qid, arm, verdict }))),
});
const lines = (questions, pairs, previous = new Map()) =>
  ledgerLines({ runId: "r1", at: "2026-12-16T09:00:00.000Z", model: "m", questions, ...maps(pairs), ctx, previous });

test("정답이 아닌 것을 적는다", () => {
  const calls = [
    call("get_wiki_page", { kind: "wiki", slug: "p1", version: 3, sources: [{ slug: "d1", changed: false }] }),
    call("get_wiki_page", { kind: "wiki", slug: "p1", version: 3 }),
    call("get_page", { kind: "document", slug: "d9", version: 2 }),
    call("search_pages"),
  ];
  const out = lines([Q1], [["q1", "wiki-first", "wrong", calls]]);
  assert.deepEqual(out, [{
    runId: "r1", at: "2026-12-16T09:00:00.000Z", model: "m", qid: "q1", arm: "wiki-first", verdict: "wrong",
    cause: "stopped_at_wiki", path: "source",
    read: [{ kind: "wiki", slug: "p1", version: 3 }, { kind: "document", slug: "d9", version: 2 }],
  }]);
  const other = lines([Q1], [["q1", "source", "wrong", [call("search_pages")]]]);
  assert.equal(other[0].path, null);
  assert.equal(other[0].cause, "not_found");
  assert.deepEqual(other[0].read, []);
  const failed = lines([Q1], [["q1", "wiki", "failed", [], "failed"]]);
  assert.equal(failed[0].cause, "failed");
  const fab = lines([Q3], [["q3", "wiki", "fabricated"]]);
  assert.equal(fab[0].cause, null);
  assert.ok(Object.hasOwn(fab[0], "cause"));
});

test("본문은 넣지 않는다", () => {
  const calls = [call("get_page", { kind: "document", slug: "d1", version: 1, extra: "덤" })];
  const out = lines([Q1], [["q1", "wiki-first", "wrong", calls]]);
  const text = JSON.stringify(out);
  for (const secret of ["답의 글 ZZZ", "질문의 글 YYY", "도구 인자 글", "덤"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(Object.keys(out[0]), ["runId", "at", "model", "qid", "arm", "verdict", "cause", "path", "read"]);
  assert.deepEqual(Object.keys(out[0].read[0]), ["kind", "slug", "version"]);
});

test("보류 문항은 넣지 않는다", () => {
  const held = { ...Q1, holdout: true };
  assert.deepEqual(lines([held], [["q1", "wiki", "wrong"]]), []);
  const prev = new Map([["q1|wiki", "wrong"]]);
  assert.deepEqual(lines([held], [["q1", "wiki", "correct"]], prev), []);
});

test("전에 틀렸다가 이번에 맞으면 적는다", () => {
  const prev = new Map([["q1|wiki", "wrong"], ["q3|wiki", "fabricated"]]);
  const out = lines([Q1, Q3], [["q1", "wiki", "correct"], ["q3", "wiki", "absent_correct"]], prev);
  assert.deepEqual(out.map((l) => [l.qid, l.verdict, l.recovered]), [["q1", "correct", true], ["q3", "absent_correct", true]]);
  const bad = lines([Q1], [["q1", "wiki", "wrong"]], new Map([["q1|wiki", "wrong"]]));
  assert.equal(bad.length, 1);
  assert.ok(!Object.hasOwn(bad[0], "recovered"));
});

test("계속 맞는 것은 적지 않는다", () => {
  const pairs = [["q1", "wiki", "correct"], ["q3", "wiki", "absent_correct"]];
  assert.deepEqual(lines([Q1, Q3], pairs), []);
  assert.deepEqual(lines([Q1, Q3], pairs, new Map([["q1|wiki", "correct"], ["q3|wiki", "absent_correct"]])), []);
  assert.deepEqual(lines([Q1], [["q1", "wiki", "correct"]], new Map([["q1|source", "wrong"]])), []);
});

test("기반 오류와 채점 실패는 적지 않는다", () => {
  const prev = new Map([["q1|wiki", "wrong"]]);
  assert.deepEqual(lines([Q1], [["q1", "wiki", "infra"]], prev), []);
  assert.deepEqual(lines([Q1], [["q1", "wiki", "unjudged"]], prev), []);
  assert.deepEqual(lines([Q1], [["q1", "wiki", "declined"]]).map((l) => l.verdict), ["declined"]);
  assert.deepEqual(lines([Q1], [["q1", "wiki", "incomplete"]]).map((l) => l.verdict), ["incomplete"]);
});

test("줄은 질문 순서, 방식 순서로 나오고 목록에 없는 질문은 건너뛴다", () => {
  const out = lines([Q2, Q1], [
    ["q1", "wiki", "wrong"], ["q2", "wiki-first", "wrong"], ["q2", "source", "wrong"], ["q9", "wiki", "wrong"],
  ]);
  assert.deepEqual(out.map((l) => `${l.qid}/${l.arm}`), ["q2/source", "q2/wiki-first", "q1/wiki"]);
});

test("파일 읽기와 덧붙이기", () => {
  const dir = mkdtempSync(join(TMP, "f-"));
  const file = join(dir, "ledger", "s.jsonl");
  assert.equal(readLedgerState(file, "m").size, 0);
  appendLedger(file, []);
  assert.ok(!existsSync(join(dir, "ledger")));
  appendLedger(file, [
    { runId: "r1", model: "m", qid: "q1", arm: "wiki", verdict: "wrong" },
    { runId: "r1", model: "m", qid: "q2", arm: "wiki", verdict: "wrong" },
  ]);
  appendLedger(file, [{ runId: "r2", model: "m", qid: "q1", arm: "wiki", verdict: "correct", recovered: true }]);
  writeFileSync(file, readFileSync(file, "utf8") + "깨진 줄\n");
  const state = readLedgerState(file, "m");
  assert.deepEqual([...state], [["q1|wiki", "correct"], ["q2|wiki", "wrong"]]);
  assert.deepEqual([...writtenPairs(file, "r1")].sort(), ["q1|wiki", "q2|wiki"]);
  assert.deepEqual([...writtenPairs(file, "r2")], ["q1|wiki"]);
  assert.equal(writtenPairs(join(dir, "none.jsonl"), "r1").size, 0);
});

test("앞 판정은 같은 답 모델의 줄에서만 읽는다", () => {
  const file = join(TMP, "per-model.jsonl");
  const row = (model, qid) => ({ runId: "r0", at: "t", model, qid, arm: "wiki", verdict: "wrong", cause: "not_found", path: null, read: [] });
  appendLedger(file, [row("a", "q1"), row("b", "q2")]);
  assert.deepEqual([...readLedgerState(file, "a")], [["q1|wiki", "wrong"]]);
  assert.deepEqual([...readLedgerState(file, "b")], [["q2|wiki", "wrong"]]);
  assert.deepEqual([...readLedgerState(file, "c")], []);
});
