import { PageTitleError } from "@/lib/page-edits";
import { slugify } from "@/lib/slug";

// 위키 페이지의 slug는 "wiki-" + slugify(제목). 화면·API 주소의 [slug]는 접두사를 뺀 path다.
const PREFIX = "wiki-";
// 위키 탭의 고정 하위 경로(/llm-wiki/status, /llm-wiki/reviews)와 겹치는 path
const RESERVED_PATHS = new Set(["status", "reviews"]);

export function wikiSlug(title: string): string | null {
  const base = slugify(title);
  if (!base || RESERVED_PATHS.has(base)) return null;
  return PREFIX + base;
}

export function wikiPath(slug: string): string {
  return slug.startsWith(PREFIX) ? slug.slice(PREFIX.length) : slug;
}

export function wikiSlugOfPath(path: string): string {
  return PREFIX + path;
}

// [[wiki/…]] 링크 이름인가(원문 문서가 아니라 위키 페이지를 가리킨다)
export function isWikiLinkName(name: string): boolean {
  return name.trim().toLowerCase().startsWith("wiki/");
}

// 문서 제목으로는 쓸 수 없는 이유. 문서 생성·제목 변경 거절에 같은 문구를 쓴다.
export class WikiTitleReservedError extends PageTitleError {
  constructor() {
    super("'wiki/'로 시작하는 제목은 LLM Wiki 페이지 링크에 쓰입니다. 다른 제목을 쓰세요.");
  }
}

export function wikiTabUrl(spaceKey: string, slug?: string): string {
  const base = `/s/${spaceKey}/-/llm-wiki`;
  return slug ? `${base}/${encodeURIComponent(wikiPath(slug))}` : base;
}

// 위키 페이지로 가는 링크 문구. slug는 저장된 slug(wiki-…)이고 title은 지금 제목이다.
// 제목이 바뀌었거나 제목에 링크 문법 문자가 있으면 저장된 path로 연결하고 제목은 표시 문구로 쓴다.
// 결과는 항상 [[wiki/로 시작해 저장된 slug로 해석된다.
export function wikiLinkText(slug: string, title: string): string {
  if (wikiSlug(title) === slug && !/[[\]|#:\r\n]/.test(title)) return `[[wiki/${title}]]`;
  const label = title.replace(/\s+/g, " ").trim();
  return /[[\]|]/.test(label) || !label ? `[[wiki/${wikiPath(slug)}]]` : `[[wiki/${wikiPath(slug)}|${label}]]`;
}
