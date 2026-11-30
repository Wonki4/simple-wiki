import type { WikiItemKind } from "@prisma/client";
import { JsonInputError, readBoundedJson } from "./bounded-json";

export interface WikiItemChange {
  key: string;
  kind: WikiItemKind;
  text: string;
  evidence: string;
}

export interface WikiTopicPatch {
  key: string;
  title: string;
  expectedVersion: number;
  /** Echoes the token returned with the existing topic list, required to create a topic beside others. */
  createToken?: string;
  changes: WikiItemChange[];
}

export interface WikiWriteInput {
  pageId?: string;
  version: number;
  topics: WikiTopicPatch[];
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new JsonInputError("JSON 객체가 필요합니다.");
  return value as Record<string, unknown>;
}

function validString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && value.isWellFormed() && !value.includes("\0");
}

function requiredText(value: unknown, name: string, max: number) {
  if (!validString(value, max) || !value.trim()) throw new JsonInputError(`${name} 항목은 1~${max}자여야 합니다.`);
  return value;
}

export function validWikiKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.normalize("NFC");
  return key.length <= 80 && /^[\p{L}\p{N}_-]+$/u.test(key) ? key : null;
}

function requireKey(value: unknown) {
  const key = validWikiKey(value);
  if (!key) throw new JsonInputError("키는 문자, 숫자, 하이픈, 밑줄로 구성한 1~80자여야 합니다.");
  return key;
}

function versionNumber(value: unknown, min: number, max: number, message = "문서 버전과 주제 버전을 확인하세요. 새 주제의 expectedVersion은 0입니다.") {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new JsonInputError(message);
  }
  return value;
}

function uniqueKeys(items: { key: string }[]) {
  if (new Set(items.map(item => item.key)).size !== items.length) throw new JsonInputError("같은 키가 두 번 포함되어 있습니다.");
}

// A quote of a character or two is found in any document and grounds nothing.
const MIN_EVIDENCE_CHARS = 8;

function parseChange(value: unknown): WikiItemChange {
  const { key, kind, text, evidence } = record(value);
  if (kind !== "current" && kind !== "example" && kind !== "discussion") {
    throw new JsonInputError("항목 종류는 current, example 또는 discussion이어야 합니다.");
  }
  const quote = requiredText(evidence, "근거 문장", 2000);
  if (quote.replace(/\s/gu, "").length < MIN_EVIDENCE_CHARS) {
    throw new JsonInputError(`근거 문장은 공백을 빼고 ${MIN_EVIDENCE_CHARS}자 이상이어야 합니다. 원문의 문장을 그대로 인용하세요.`);
  }
  return { key: requireKey(key), kind, text: requiredText(text, "내용", 2000).trim(), evidence: quote };
}

function parsePatch(value: unknown): WikiTopicPatch {
  const { key, title, expectedVersion, changes, createToken } = record(value);
  if (createToken !== undefined && (!validString(createToken, 64) || !createToken)) {
    throw new JsonInputError("createToken은 서버가 기존 주제 목록과 함께 돌려준 값을 그대로 보내야 합니다.");
  }
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 30) {
    throw new JsonInputError("주제별 변경 항목은 1~30개여야 합니다.");
  }
  const parsed = changes.map(parseChange);
  uniqueKeys(parsed);
  return { key: requireKey(key), title: requiredText(title, "주제 제목", 160).trim(),
    expectedVersion: versionNumber(expectedVersion, 0, 2147483646), ...(createToken !== undefined && { createToken }), changes: parsed };
}

export async function readWikiInput(request: Request): Promise<WikiWriteInput> {
  const body = record(await readBoundedJson(request, 1024 * 1024, "LLM Wiki 요청은 1MiB까지 보낼 수 있습니다."));
  if (!Array.isArray(body.topics) || body.topics.length > 12) throw new JsonInputError("한 번에 최대 12개 주제를 보낼 수 있습니다.");
  const topics = body.topics.map(parsePatch);
  uniqueKeys(topics);
  const pageId = body.pageId;
  if (pageId !== undefined && (!validString(pageId, 255) || !pageId.trim())) throw new JsonInputError("근거 문서 ID를 확인하세요.");
  return { ...(typeof pageId === "string" && { pageId }), version: versionNumber(body.version, 1, 2147483647), topics };
}

export function wikiListOptions(params: URLSearchParams) {
  const q = (params.get("q") ?? "").trim().normalize("NFC");
  if (!validString(q, 160)) throw new JsonInputError("검색어는 160자 이하여야 합니다.");
  const sourceSlug = params.get("sourceSlug");
  if (sourceSlug !== null && (!validString(sourceSlug, 4096) || !sourceSlug.trim())) {
    throw new JsonInputError("근거 문서의 slug를 확인하세요.");
  }
  const offset = params.get("offset") ?? "0";
  const limit = params.get("limit") ?? "30";
  if (!/^\d{1,10}$/.test(offset) || Number(offset) > 2147483647 ||
      !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) {
    throw new JsonInputError("offset은 0 이상, limit은 1~100 사이의 정수여야 합니다.");
  }
  return { q, ...(sourceSlug && { sourceSlug }), offset: Number(offset), limit: Number(limit) };
}

export type WikiArticleSection = {
  heading: string | null;
  paragraphs: { text: string; refs: string[] }[];
};

export interface WikiArticleWriteInput {
  expectedVersion: number;
  expectedArticleVersion: number;
  sections: WikiArticleSection[];
}

function boundedList(value: unknown, max: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) {
    throw new JsonInputError(`${label}은 1~${max}개여야 합니다.`);
  }
  return value;
}

export function parseWikiArticleSections(value: unknown): WikiArticleSection[] {
  return boundedList(value, 24, "본문 구역").map((section, index) => {
    const { heading, paragraphs } = record(section);
    if (index === 0 && heading !== null) throw new JsonInputError("첫 구역은 제목 없는 도입부여야 합니다.");
    return {
      heading: index === 0 ? null : requiredText(heading, "소제목", 160).trim(),
      paragraphs: boundedList(paragraphs, 32, "구역의 문단").map(paragraph => {
        const { text, refs } = record(paragraph);
        const keys = boundedList(refs, 32, "문단의 근거 항목").map(requireKey);
        if (new Set(keys).size !== keys.length) throw new JsonInputError("문단의 근거 항목이 중복되었습니다.");
        return { text: requiredText(text, "본문 문단", 4000).trim(), refs: keys };
      }),
    };
  });
}

export async function readWikiArticleInput(request: Request): Promise<WikiArticleWriteInput> {
  const body = record(await readBoundedJson(request, 512 * 1024, "주제 본문은 512KiB까지 보낼 수 있습니다."));
  return {
    expectedVersion: versionNumber(body.expectedVersion, 1, 2147483647, "조회한 주제의 version이 필요합니다."),
    expectedArticleVersion: versionNumber(body.expectedArticleVersion, 0, 2147483646, "조회한 주제의 articleVersion이 필요합니다. 첫 본문은 0입니다."),
    sections: parseWikiArticleSections(body.sections),
  };
}

export function coversWikiArticleItems(sections: WikiArticleSection[], visibleKeys: string[]) {
  const refs = new Set(sections.flatMap(section => section.paragraphs.flatMap(paragraph => paragraph.refs)));
  return refs.size === visibleKeys.length && visibleKeys.every(key => refs.has(key));
}

export function visibleWikiArticle(topicVersion: number, visibleKeys: string[], article:
  { topicVersion: number; sections: unknown } | null) {
  if (!article || article.topicVersion !== topicVersion) return null;
  const sections = parseWikiArticleSections(article.sections);
  return coversWikiArticleItems(sections, visibleKeys) ? { sections } : null;
}

/** A draft written for an earlier topic version, offered only while every item it cites stays readable. */
export function staleWikiArticle(topicVersion: number, visibleKeys: string[], article:
  { topicVersion: number; sections: unknown } | null) {
  if (!article || article.topicVersion >= topicVersion) return null;
  const sections = parseWikiArticleSections(article.sections);
  const visible = new Set(visibleKeys);
  const cited = sections.every(section => section.paragraphs.every(paragraph => paragraph.refs.every(ref => visible.has(ref))));
  return cited ? { topicVersion: article.topicVersion, sections } : null;
}
