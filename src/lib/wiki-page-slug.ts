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

export function wikiTabUrl(spaceKey: string, slug?: string): string {
  const base = `/s/${spaceKey}/-/llm-wiki`;
  return slug ? `${base}/${encodeURIComponent(wikiPath(slug))}` : base;
}

// 위키 페이지로 가는 링크 문구. 제목에 링크 문법 문자가 있으면 slug 형식으로 쓴다.
export function wikiLinkText(title: string): string {
  if (/[[\]|#:\r\n]/.test(title)) {
    const slug = wikiSlug(title);
    if (slug) return `[[${slug}|${title.replace(/\s+/g, " ").trim()}]]`;
  }
  return `[[wiki/${title}]]`;
}
