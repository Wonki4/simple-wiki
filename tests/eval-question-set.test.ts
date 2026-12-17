import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { QUESTION_SET_MAX_BYTES, checkQuestionSet } from "@/lib/eval-question-set";

const example = readFileSync(new URL("../scripts/wiki-eval/examples/release-lab.questions.json", import.meta.url), "utf8");

describe("checkQuestionSet", () => {
  it("측정 도구의 예시 파일을 받아들이고 글자 그대로의 해시를 낸다", () => {
    const out = checkQuestionSet(example, "release-lab");
    expect(out).toEqual({
      ok: true, space: "release-lab", questionCount: JSON.parse(example).questions.length,
      sha256: createHash("sha256").update(Buffer.from(example, "utf8")).digest("hex"),
    });
  });
  it("파일의 스페이스 키가 다르면 거절한다", () => {
    expect(checkQuestionSet(example, "other")).toEqual({
      ok: false, errors: ["파일의 스페이스 키(release-lab)가 올리는 스페이스(other)와 다릅니다."],
    });
  });
  it("형식 오류는 측정 도구가 내는 이유를 그대로 돌려준다", () => {
    const bad = JSON.stringify({ space: "s", questions: [{ id: "q1", question: "?", expect: "maybe", extra: 1 }] });
    const out = checkQuestionSet(bad, "s");
    expect(out).toEqual({ ok: false, errors: ["q1: 알 수 없는 키입니다: extra", 'q1: expect 값은 "answer" 또는 "absent"여야 합니다'] });
  });
  it("JSON이 아니면 이유 한 줄", () => {
    const out = checkQuestionSet("{", "s");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.errors).toHaveLength(1);
    expect(!out.ok && out.errors[0]).toMatch(/^파일이 JSON이 아닙니다/);
  });
  it("800KB를 넘으면 읽지 않고 거절한다", () => {
    const big = " ".repeat(QUESTION_SET_MAX_BYTES + 1);
    expect(checkQuestionSet(big, "s")).toEqual({ ok: false, errors: ["질문 파일이 너무 큽니다(800KB까지)."] });
  });
});
