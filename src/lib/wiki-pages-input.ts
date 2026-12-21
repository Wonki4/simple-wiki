import { JsonInputError, readBoundedJson } from "./bounded-json";
import type { SourceRef } from "./wiki-page-sources";

const BODY_LIMIT = 1024 * 1024;
const MAX_SOURCES = 100;
const REVIEW_BODY_LIMIT = 64 * 1024;

export interface WikiPageInput {
  title: string;
  content: string;
  expectedVersion: number;
  sources: SourceRef[];
  role?: "overview" | "rules";
}

function text(value: unknown, name: string, max: number, required: boolean): string {
  if (typeof value !== "string" || value.length > max || !value.isWellFormed() || value.includes("\0") || (required && !value.trim())) {
    throw new JsonInputError(`${name} 항목이 올바르지 않습니다.`);
  }
  return value;
}

export function parseSource(value: unknown): SourceRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new JsonInputError("sources 항목은 { slug, version } 객체여야 합니다.");
  const { slug, version } = value as Record<string, unknown>;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new JsonInputError("sources 항목의 version은 1 이상의 정수여야 합니다.");
  }
  return { slug: text(slug, "sources의 slug", 300, true), version };
}

export async function readWikiPageInput(request: Request): Promise<WikiPageInput> {
  const body = await readBoundedJson(request, BODY_LIMIT, "요청 본문은 1MiB 이하여야 합니다.");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new JsonInputError("JSON 객체가 필요합니다.");
  const { title, content, expectedVersion, sources, role } = body as Record<string, unknown>;
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw new JsonInputError("expectedVersion은 0 이상의 정수여야 합니다. 새 페이지는 0입니다.");
  }
  if (!Array.isArray(sources) || sources.length > MAX_SOURCES) {
    throw new JsonInputError(`sources는 ${MAX_SOURCES}개 이하의 배열이어야 합니다. 개요와 작성 규칙처럼 근거가 없는 페이지는 빈 배열을 보내세요.`);
  }
  const parsed = sources.map(parseSource);
  if (new Set(parsed.map(source => source.slug)).size !== parsed.length) throw new JsonInputError("같은 문서가 sources에 두 번 들어 있습니다.");
  if (role !== undefined && role !== "overview" && role !== "rules") throw new JsonInputError("role은 overview 또는 rules여야 합니다.");
  return {
    title: text(title, "title", BODY_LIMIT, true),
    content: text(content, "content", BODY_LIMIT, false),
    expectedVersion,
    sources: parsed,
    ...(role && { role }),
  };
}

// PUT /wiki-pages/reviews 본문: { sources: [{ slug, version }] } (1~100개, 같은 문서는 한 번만)
export async function readWikiReviewInput(request: Request): Promise<SourceRef[]> {
  const body = await readBoundedJson(request, REVIEW_BODY_LIMIT, "요청 본문이 너무 큽니다.");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new JsonInputError("JSON 객체가 필요합니다.");
  const { sources } = body as Record<string, unknown>;
  if (!Array.isArray(sources) || sources.length < 1 || sources.length > MAX_SOURCES) {
    throw new JsonInputError(`sources는 1~${MAX_SOURCES}개의 배열이어야 합니다.`);
  }
  const parsed = sources.map(parseSource);
  if (new Set(parsed.map(source => source.slug)).size !== parsed.length) throw new JsonInputError("같은 문서가 sources에 두 번 들어 있습니다.");
  return parsed;
}
