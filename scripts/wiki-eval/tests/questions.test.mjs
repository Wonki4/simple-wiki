import test from "node:test";
import assert from "node:assert/strict";
import { parseQuestionFile, partitionBySources, QuestionFileError } from "../lib/questions.mjs";

test("올바른 파일을 읽는다", () => {
  const f = parseQuestionFile(JSON.stringify({ space: "release-lab", questions: [
    { id: "q1", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "a", version: 3 }] },
    { id: "q2", question: "?", expect: "absent", holdout: true } ] }));
  assert.equal(f.space, "release-lab"); assert.equal(f.questions.length, 2);
});
test("틀린 곳을 한 번에 모두 알려 준다", () => {
  const bad = { space: "", questions: [
    { id: "q1", question: "?", expect: "answer", points: [], sources: [{ slug: "a", version: 0 }] },
    { id: "q1", question: "", expect: "maybe" },
    { id: "q3", question: "?", expect: "absent", points: ["x"] },
    { id: "q4", question: "?", expect: "absent", source: [] } ] };
  assert.throws(() => parseQuestionFile(JSON.stringify(bad)), (e) => {
    assert.ok(e instanceof QuestionFileError);
    for (const re of [/space/, /q1.*points/, /q1.*version/, /q1.*중복/, /expect/, /q3.*points/, /q4.*source/])
      assert.ok(e.errors.some((m) => re.test(m)), String(re));
    return true; });
});
test("JSON이 아니면 한 줄로 알린다", () =>
  assert.throws(() => parseQuestionFile("{"), (e) => e instanceof QuestionFileError && e.errors.length === 1));
test("근거 원문이 없어지거나 바뀐 질문을 가려낸다", () => {
  const q = (id, sources) => ({ id, question: "?", expect: "answer", points: ["p"], sources });
  const qs = [q("qa", [{ slug: "a", version: 1 }]), q("qb", [{ slug: "b", version: 1 }]),
    q("qc", [{ slug: "c", version: 2 }, { slug: "a", version: 1 }]), { id: "qd", question: "?", expect: "absent" }];
  const r = partitionBySources(qs, new Map([["a", 1], ["b", null], ["c", 3]]));
  assert.deepEqual(r.runnable.map((x) => x.id), ["qa", "qd"]);
  assert.deepEqual(r.removed.missing, [{ id: "qb", slug: "b" }]);
  assert.deepEqual(r.removed.changed, [{ id: "qc", slug: "c", version: 2, currentVersion: 3 }]);
});
test("slug는 NFC로 맞춰 비교한다", () => {
  const r = partitionBySources([{ id: "q", question: "?", expect: "answer", points: ["p"],
    sources: [{ slug: "회의록".normalize("NFD"), version: 1 }] }], new Map([["회의록".normalize("NFC"), 1]]));
  assert.equal(r.runnable.length, 1);
});

test("질문 파일 오류는 '…합니다' 꼴로 알린다", () => {
  const bad = { space: "", extra: 1, questions: [
    { id: "q1", question: "?", expect: "answer", points: [], sources: [{ slug: "", version: 0, x: 1 }], holdout: "y" },
    { id: "q1", question: "", expect: "maybe" },
    { id: "q3", question: "?", expect: "absent", points: ["x"], sources: [] },
    3 ] };
  let errors;
  try { parseQuestionFile(JSON.stringify(bad)); } catch (e) { errors = e.errors; }
  assert.deepEqual(errors, [
    "알 수 없는 키입니다: extra",
    "space 값은 비어 있지 않은 글이어야 합니다",
    "q1: holdout 값은 true 또는 false여야 합니다",
    "q1: points 값은 비어 있지 않은 글이 1개 이상 든 배열이어야 합니다",
    "q1: 알 수 없는 키입니다: sources[0].x",
    "q1: sources[0].slug 값은 비어 있지 않은 글이어야 합니다",
    "q1: sources[0].version 값은 1 이상의 정수여야 합니다",
    "q1: 중복된 id입니다 (q1)",
    "q1: question 값은 비어 있지 않은 글이어야 합니다",
    'q1: expect 값은 "answer" 또는 "absent"여야 합니다',
    "q3: absent 질문에는 points를 쓰지 않습니다",
    "q3: absent 질문에는 sources를 쓰지 않습니다",
    "#4: 질문은 객체여야 합니다",
  ]);
  for (const [text, message] of [["{", /^파일이 JSON이 아닙니다 \(/], ["[]", /^파일 최상위는 객체여야 합니다$/], ['{"space":"s","questions":[]}', /^questions 값은 질문이 1개 이상 든 배열이어야 합니다$/]]) {
    assert.throws(() => parseQuestionFile(text), (e) => message.test(e.errors[0]), text);
  }
  assert.throws(() => parseQuestionFile(JSON.stringify({ space: "s", questions: [{ id: "a", question: "?", expect: "answer", points: ["p"], sources: [] }] })),
    (e) => e.errors[0] === "a: sources 값은 항목이 1개 이상 든 배열이어야 합니다");
  assert.throws(() => parseQuestionFile(JSON.stringify({ space: "s", questions: [{ id: "a", question: "?", expect: "answer", points: ["p"], sources: [3] }] })),
    (e) => e.errors[0] === "a: sources[0] 값은 객체여야 합니다");
});
