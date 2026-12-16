import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeOne, SUBMIT_VERDICT_TOOL, JudgeFormatError } from "../lib/judge.mjs";
import { InfraError } from "../lib/llm.mjs";
import { fakeLlm, toolCall, assistant, assistantText } from "./fakes.mjs";

const question = { id: "q1", question: "배포는 어떻게 하나요?", expect: "answer", points: ["p1", "p2"] };
const sources = [
  { slug: "deploy", title: "배포 가이드", content: "배포 본문 내용" },
  { slug: "ops", title: "운영 문서", content: "운영 본문 내용" },
];
const verdict = (args) => assistant(toolCall("submit_verdict", args));

test("요점마다 판정을 받는다", async () => {
  const llm = fakeLlm([verdict({ points: [true, false], contradicts: false, note: "" })]);
  const r = await judgeOne({ question, answer: "답입니다", sources, llm });
  assert.deepEqual(r, { points: [true, false], contradicts: false, note: "" });
});

test("질문, 번호 붙인 요점, 원문 본문, 답을 보낸다", async () => {
  const llm = fakeLlm([verdict({ points: [true, true], contradicts: true, note: "이유" })]);
  const r = await judgeOne({ question, answer: "내 답", sources, llm });
  assert.equal(r.note, "이유");
  const { messages, tools } = llm.requests[0];
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /당신은 채점자입니다/);
  assert.equal(messages[1].role, "user");
  assert.equal(
    messages[1].content,
    "질문: 배포는 어떻게 하나요?\n\n요점:\n1. p1\n2. p2\n\n" +
      "원문 1: 배포 가이드 (deploy)\n배포 본문 내용\n\n" +
      "원문 2: 운영 문서 (ops)\n운영 본문 내용\n\n" +
      "답:\n내 답",
  );
  assert.deepEqual(tools, [SUBMIT_VERDICT_TOOL]);
  assert.deepEqual(SUBMIT_VERDICT_TOOL.function.parameters.required, ["points", "contradicts", "note"]);
});

test("요점 수가 안 맞으면 한 번 더 요청한다", async () => {
  const first = verdict({ points: [true], contradicts: false, note: "" });
  const llm = fakeLlm([first, verdict({ points: [true, true], contradicts: false, note: "ok" })]);
  const r = await judgeOne({ question, answer: "a", sources, llm });
  assert.deepEqual(r, { points: [true, true], contradicts: false, note: "ok" });
  const second = llm.requests[1].messages;
  assert.equal(second.length, 4);
  assert.equal(second[2].role, "assistant");
  assert.equal(second[3].role, "tool");
  assert.equal(second[3].tool_call_id, first.tool_calls[0].id);
  assert.match(second[3].content, /submit_verdict 인자가 올바르지 않습니다/);
  assert.match(second[3].content, /요점 2개/);
});

test("글로만 답하면 user 메시지로 재요청한다", async () => {
  const llm = fakeLlm([assistantText("잘 모르겠다"), verdict({ points: [false, false], contradicts: false })]);
  const r = await judgeOne({ question, answer: "a", sources, llm });
  assert.deepEqual(r, { points: [false, false], contradicts: false, note: "" });
  const last = llm.requests[1].messages.at(-1);
  assert.deepEqual(last, { role: "user", content: "채점 결과는 submit_verdict 도구로 제출하세요." });
});

test("모든 tool call id에 답하고, 인자가 객체여도 읽는다", async () => {
  const a = toolCall("submit_verdict", "{깨짐");
  const b = toolCall("other", {});
  const llm = fakeLlm([assistant(a, b), verdict({ points: [true, false], contradicts: false, note: 3 })]);
  const r = await judgeOne({ question, answer: "a", sources, llm });
  assert.equal(r.note, "");
  const msgs = llm.requests[1].messages;
  assert.deepEqual(msgs.slice(3).map((m) => m.tool_call_id), [a.id, b.id]);
});

test("형식이 틀린 types는 재요청 대상이다", async () => {
  const llm = fakeLlm([
    verdict({ points: ["true", false], contradicts: false }),
    verdict({ points: [true, false], contradicts: "no" }),
  ]);
  await assert.rejects(() => judgeOne({ question, answer: "a", sources, llm }), JudgeFormatError);
});

test("두 번 다 형식이 틀리면 JudgeFormatError", async () => {
  const text = fakeLlm([assistantText("a"), assistantText("b")]);
  await assert.rejects(() => judgeOne({ question, answer: "비밀답", sources, llm: text }), (e) => {
    assert.ok(e instanceof JudgeFormatError);
    assert.doesNotMatch(e.message, /비밀답|본문/);
    return true;
  });
  const count = fakeLlm([verdict({ points: [true], contradicts: false }), verdict({ points: [], contradicts: false })]);
  await assert.rejects(() => judgeOne({ question, answer: "a", sources, llm: count }), JudgeFormatError);
  assert.equal(count.requests.length, 2);
});

test("기반 오류는 그대로 던진다", async () => {
  const err = new InfraError("network", "연결 실패");
  const llm = fakeLlm([err]);
  await assert.rejects(() => judgeOne({ question, answer: "a", sources, llm }), (e) => e === err);
});
