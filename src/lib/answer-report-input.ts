import { createHash } from "node:crypto";
import { clean, len } from "@/lib/eval-input";

// 틀린 답·못 찾은 질문 기록(POST /api/answer-reports)의 본문 검증. 순수 함수만 둔다.
// 거절 글은 LLM이 읽고 고쳐 보낸다. 받은 값은 넣지 않는다(질문과 답이 로그나 다른 글로 새지 않게).

export const REPORT_BODY_LIMIT = 512 * 1024;
const NAME_MAX = 300;
const DOCUMENTS_MAX = 50;
const INT4_MAX = 2_147_483_647;

export class AnswerReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerReportInputError";
  }
}

export type ReportDocumentInput = { space: string; slug: string; version: number | null; kind: "document" | "wiki" };
export type AnswerReportInput = {
  kind: "wrong" | "not_found";
  question: string;
  answer: string;
  space: string | null;
  correction: string | null;
  documents: ReportDocumentInput[];
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// subject는 조사까지 붙인 항목 이름이다("question은").
function text(value: unknown, subject: string, max: number): string {
  if (typeof value !== "string") throw new AnswerReportInputError(`${subject} 글자여야 합니다.`);
  const result = clean(value).trim();
  if (result === "") throw new AnswerReportInputError(`${subject} 비워 둘 수 없습니다.`);
  if (len(result) > max) throw new AnswerReportInputError(`${subject} ${max.toLocaleString("en-US")}자까지입니다.`);
  return result;
}

function optionalText(value: unknown, subject: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && clean(value).trim() === "") return null;
  return text(value, subject, max);
}

function parseDocument(value: unknown, index: number): ReportDocumentInput {
  const at = `documents[${index}]`;
  if (!isObject(value)) throw new AnswerReportInputError(`${at}는 객체여야 합니다.`);
  const { version, kind } = value;
  if (kind !== undefined && kind !== "document" && kind !== "wiki") {
    throw new AnswerReportInputError(`${at}.kind는 document 또는 wiki여야 합니다.`);
  }
  if (version !== undefined && version !== null
    && (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > INT4_MAX)) {
    throw new AnswerReportInputError(`${at}.version은 1 이상의 정수여야 합니다. 모르면 빼세요.`);
  }
  return {
    space: text(value.space, `${at}.space는`, NAME_MAX),
    slug: text(value.slug, `${at}.slug는`, NAME_MAX),
    version: version ?? null,
    kind: kind ?? "document",
  };
}

export function parseAnswerReport(body: unknown): AnswerReportInput {
  if (!isObject(body)) throw new AnswerReportInputError("JSON 객체가 필요합니다.");
  const { kind, documents } = body;
  if (kind !== "wrong" && kind !== "not_found") {
    throw new AnswerReportInputError("kind는 wrong 또는 not_found여야 합니다.");
  }
  if (!Array.isArray(documents)) {
    throw new AnswerReportInputError("documents는 배열이어야 합니다. 답에 쓴 문서가 없으면 []를 보내세요.");
  }
  if (documents.length > DOCUMENTS_MAX) {
    throw new AnswerReportInputError(`documents는 ${DOCUMENTS_MAX}개까지입니다.`);
  }
  return {
    kind,
    question: text(body.question, "question은", 2000),
    answer: text(body.answer, "answer는", 20_000),
    space: optionalText(body.space, "space는", NAME_MAX),
    correction: optionalText(body.correction, "correction은", 5000),
    documents: documents.map(parseDocument),
  };
}

// 같은 것을 다시 보냈는지 가리는 값. 앞뒤와 겹친 공백은 무시한다.
export function reportFingerprint(p: Pick<AnswerReportInput, "kind" | "question" | "answer">): string {
  const flat = (value: string) => value.replace(/\s+/g, " ").trim();
  return createHash("sha256").update(JSON.stringify([p.kind, flat(p.question), flat(p.answer)])).digest("hex");
}
