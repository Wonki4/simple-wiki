import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditAgreement, auditEntries, auditItemsFromRun, pickAuditSample } from "../lib/audit.mjs";
import { SetupError } from "../lib/runfiles.mjs";
import { SetupError as RunSetupError } from "../lib/run.mjs";

const VERDICTS = ["correct", "incomplete", "wrong"];
const item = (i, verdict = VERDICTS[i % 3]) => ({ qid: `q${i}`, arm: "wiki", verdict, note: `메모${i}`, answer: `답${i}` });
const many = (n) => Array.from({ length: n }, (_, i) => item(i));

test("채점된 것(correct, incomplete, wrong)만 표본에 든다", () => {
  const items = [item(1, "correct"), item(2, "declined"), item(3, "absent_correct"), item(4, "fabricated"), item(5, "failed"),
    item(6, "infra"), item(7, "unjudged"), item(8, "wrong"), item(9, "incomplete")];
  const sample = pickAuditSample(items, 50, 1);
  assert.deepEqual(sample.map((s) => s.qid).sort(), ["q1", "q8", "q9"]);
});

test("씨앗이 같으면 표본이 같다", () => {
  const items = many(30);
  const a = pickAuditSample(items, 10, 7).map((s) => s.qid);
  const b = pickAuditSample(items, 10, 7).map((s) => s.qid);
  const c = pickAuditSample(items, 10, 8).map((s) => s.qid);
  assert.deepEqual(a, b);
  assert.equal(a.length, 10);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a).size, 10);
});

test("항목이 n보다 적으면 전부 낸다", () => {
  const items = many(4);
  const before = items.map((i) => i.qid);
  const sample = pickAuditSample(items, 50);
  assert.deepEqual(sample.map((s) => s.qid).sort(), ["q0", "q1", "q2", "q3"]);
  assert.deepEqual(items.map((i) => i.qid), before);
});

test("검수 항목은 번호와 질문, 점수 기준을 붙이고 human은 비워 둔다", () => {
  const sample = [item(1, "wrong"), { qid: "q2", arm: "source", verdict: "correct", answer: "a" }];
  const byId = new Map([["q1", { id: "q1", question: "질문1", points: ["가", "나"] }], ["q2", { id: "q2", question: "질문2" }]]);
  const entries = auditEntries(sample, byId);
  assert.deepEqual(Object.keys(entries[0]), ["n", "qid", "arm", "question", "points", "answer", "judge", "judgeNote", "human"]);
  assert.deepEqual(entries[0], { n: 1, qid: "q1", arm: "wiki", question: "질문1", points: ["가", "나"], answer: "답1", judge: "wrong", judgeNote: "메모1", human: "" });
  assert.equal(entries[1].n, 2);
  assert.equal(entries[1].judgeNote, "");
  assert.deepEqual(entries[1].points, []);
  const plain = auditEntries(sample, { q1: { question: "질문1" }, q2: { question: "질문2" } });
  assert.equal(plain[1].question, "질문2");
});

const filled = (n, judge, human) => ({ n, qid: `q${n}`, arm: "wiki", judge, human });

test("일치율", () => {
  const entries = [];
  for (let i = 1; i <= 9; i++) entries.push(filled(i, "correct", i === 1 ? " correct " : "correct"));
  entries.push(filled(10, "wrong", "incomplete"));
  entries.push(filled(11, "correct", ""), filled(12, "wrong", "  "));
  const r = auditAgreement(entries);
  assert.equal(r.filled, 10);
  assert.equal(r.agree, 9);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.disagreements, [{ n: 10, qid: "q10", arm: "wiki", judge: "wrong", human: "incomplete" }]);
});

test("human 값이 틀리면 번호와 함께 알린다", () => {
  assert.throws(() => auditAgreement([filled(1, "correct", "correct"), filled(2, "wrong", "맞음")]),
    (e) => e instanceof Error && e.message.includes("2") && e.message.includes("correct, incomplete, wrong"));
});

test("실행 폴더에서 질문별 최신 기록과 채점으로 항목을 만든다", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ arms: ["wiki"], questions: [{ id: "q1", question: "질문", points: ["가"] }] }));
  writeFileSync(join(dir, "answers.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", status: "answered", answer: "옛 답" }, { qid: "q1", arm: "wiki", status: "answered", answer: "새 답" },
    { qid: "gone", arm: "wiki", status: "answered", answer: "x" }]));
  writeFileSync(join(dir, "verdicts.jsonl"), jsonl([
    { qid: "q1", arm: "wiki", verdict: "wrong", note: "옛" }, { qid: "q1", arm: "wiki", verdict: "correct", note: "새" },
    { qid: "gone", arm: "wiki", verdict: "correct" }]));
  const { items, questionsById } = auditItemsFromRun(dir);
  assert.deepEqual(items, [{ qid: "q1", arm: "wiki", verdict: "correct", note: "새", answer: "새 답" }]);
  assert.equal(questionsById.get("q1").question, "질문");
  assert.throws(() => auditItemsFromRun(mkdtempSync(join(tmpdir(), "audit-"))), SetupError);
});

test("SetupError는 runfiles.mjs에 있고 run.mjs도 같은 것을 내보낸다", () => {
  assert.equal(RunSetupError, SetupError);
});
