import { describe, expect, it } from "vitest";
import { AnswerReportInputError, parseAnswerReport, reportFingerprint } from "@/lib/answer-report-input";

const base = { kind: "wrong", question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.", documents: [] };

describe("기록 본문 검증", () => {
  it("있어야 할 것만 보내면 나머지는 null과 기본값이 된다", () => {
    expect(parseAnswerReport({ ...base, documents: [{ space: "hr", slug: "출장비-규정" }] })).toEqual({
      kind: "wrong", question: base.question, answer: base.answer, space: null, correction: null,
      documents: [{ space: "hr", slug: "출장비-규정", version: null, kind: "document" }],
    });
  });

  it("앞뒤 공백과 NUL을 떼고, 빈 space와 correction은 null로 본다", () => {
    const r = parseAnswerReport({ ...base, question: "  질\u0000문  ", space: " ", correction: "" });
    expect([r.question, r.space, r.correction]).toEqual(["질문", null, null]);
  });

  it("본문에 사람을 적어 보내도 결과에 없다", () => {
    expect(Object.keys(parseAnswerReport({ ...base, askerId: "u9", asker: "남" })).sort())
      .toEqual(["answer", "correction", "documents", "kind", "question", "space"]);
  });

  it.each([
    ["본문이 객체가 아님", []], ["모르는 kind", { ...base, kind: "bad" }],
    ["빈 질문", { ...base, question: " \u0000 " }], ["질문 2,001자", { ...base, question: "가".repeat(2001) }],
    ["빈 답", { ...base, answer: "" }], ["답 20,001자", { ...base, answer: "가".repeat(20001) }],
    ["correction 5,001자", { ...base, correction: "가".repeat(5001) }],
    ["documents 없음", { ...base, documents: undefined }],
    ["문서 51개", { ...base, documents: Array(51).fill({ space: "a", slug: "b", version: 1 }) }],
    ["버전 0", { ...base, documents: [{ space: "a", slug: "b", version: 0 }] }],
    ["버전이 int4를 넘음", { ...base, documents: [{ space: "a", slug: "b", version: 2147483648 }] }],
    ["문서 kind가 이상함", { ...base, documents: [{ space: "a", slug: "b", kind: "x" }] }],
  ])("%s이면 거절한다", (_name, body) => {
    expect(() => parseAnswerReport(body)).toThrow(AnswerReportInputError);
  });

  it("거절 글은 어느 항목이 왜 틀렸는지 말하고 받은 값은 넣지 않는다", () => {
    const message = (body: unknown) => {
      try { parseAnswerReport(body); } catch (error) { return (error as Error).message; }
      return "";
    };
    expect(message({ ...base, question: "비밀".repeat(1001) })).toBe("question은 2,000자까지입니다.");
    expect(message({ ...base, documents: [{ space: "비밀-스페이스", slug: "b", version: "비밀" }] }))
      .toMatch(/^documents\[0\]\.version은 (?!.*비밀)/);
    expect(message({ ...base, kind: "비밀" })).not.toContain("비밀");
  });

  it("한도는 글자 수로 세고 꼭 맞으면 받는다", () => {
    expect(parseAnswerReport({ ...base, question: "😀".repeat(2000) }).question).toHaveLength(4000);
  });

  it("해시는 공백 차이를 무시하고 종류·질문·답이 다르면 다르다", () => {
    const h = (o = {}) => reportFingerprint({ ...base, kind: "wrong", ...o });
    expect(h({ question: " 숙박비  한도가\n얼마야? " })).toBe(h());
    expect(new Set([h(), h({ kind: "not_found" }), h({ question: "다른 질문" }), h({ answer: "12만 원입니다." })]).size).toBe(4);
    expect(reportFingerprint({ kind: "wrong", question: "a b", answer: "c" }))
      .not.toBe(reportFingerprint({ kind: "wrong", question: "a", answer: "b c" }));
  });
});
