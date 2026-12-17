import { createHash } from "node:crypto";
// 측정 도구(CLI)와 같은 검증 함수를 그대로 쓴다. 복사하지 않는다.
import { QuestionFileError, parseQuestionFile } from "../../scripts/wiki-eval/lib/questions.mjs";

export const QUESTION_SET_MAX_BYTES = 800 * 1024;

export type QuestionSetCheck =
  | { ok: true; space: string; questionCount: number; sha256: string }
  | { ok: false; errors: string[] };

export function checkQuestionSet(text: string, spaceKey: string): QuestionSetCheck {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > QUESTION_SET_MAX_BYTES) {
    return { ok: false, errors: ["질문 파일이 너무 큽니다(800KB까지)."] };
  }
  try {
    const parsed = parseQuestionFile(text);
    if (parsed.space !== spaceKey) {
      return {
        ok: false,
        errors: [`파일의 스페이스 키(${parsed.space})가 올리는 스페이스(${spaceKey})와 다릅니다.`],
      };
    }
    return {
      ok: true,
      space: parsed.space,
      questionCount: parsed.questions.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch (e) {
    if (e instanceof QuestionFileError) return { ok: false, errors: e.errors };
    throw e;
  }
}
