// 질문에 답하는 LLM에게 필요한 순간에만 도구 응답에 넣는 안내. I/O 없음.
// 안내는 응답 JSON의 첫 항목 notice(글의 배열)로 들어간다. 붙일 것이 없으면 응답을 그대로 둔다.
// 위키 API의 응답 모양을 믿지 않는다. 예상과 다르면 안내 없이 받은 값을 그대로 돌려준다.

const MAX_LISTED = 10;
const MAX_WORDS = 5;
const MAX_TITLE = 80;
const WIKI_PREFIX = "wiki-";

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

type Source = { slug: string; title: string; citedVersion: number; currentVersion: number; changed: boolean; trashed: boolean };

function isSource(v: unknown): v is Source {
  return isObject(v) && typeof v.slug === "string" && typeof v.title === "string"
    && typeof v.citedVersion === "number" && typeof v.currentVersion === "number";
}

// 안내는 LLM이 "먼저 읽고 따르는" 글이다. 문서 제목이 그 안에서 지시문처럼 읽히지 않게 한 줄로 줄이고 따옴표로 감싼다.
function quoted(title: string): string {
  const chars = [...title.replace(/\s+/g, " ").trim().replace(/"/g, "'")];
  return `"${chars.length > MAX_TITLE ? chars.slice(0, MAX_TITLE).join("") + "…" : chars.join("")}"`;
}

function listed(items: string[]): string {
  const shown = items.slice(0, MAX_LISTED).join(", ");
  return items.length > MAX_LISTED ? `${shown} 외 ${items.length - MAX_LISTED}개` : shown;
}

// 앞의 공백과 목록·인용·제목·굵게 표시를 떼고 "충돌:"로 시작하는 줄. 문장 안에 든 "충돌:"은 세지 않는다.
const CONFLICT_LINE = /^(?:[\s>#*_+-]|\d+\.)*충돌(?:\*\*|__)?:/;

export function conflictLineCount(content: string): number {
  return content.split("\n").filter(line => CONFLICT_LINE.test(line)).length;
}

// get_wiki_page 응답에 붙일 안내: 바뀐 근거, 휴지통 근거, 충돌 표시 순.
export function wikiPageNotices(page: unknown): string[] {
  if (!isObject(page)) return [];
  const notices: string[] = [];
  const sources = Array.isArray(page.sources) ? page.sources.filter(isSource) : [];
  // 휴지통 원문은 get_page로 읽을 수 없으므로 "확인하세요" 목록에 넣지 않는다.
  const changed = sources.filter(s => s.changed === true && s.trashed !== true);
  const trashed = sources.filter(s => s.trashed === true);
  if (changed.length) {
    const items = changed.map(s => `${quoted(s.title)}(slug: ${s.slug}, v${s.citedVersion}→v${s.currentVersion})`);
    notices.push(`이 페이지가 인용한 원문 ${changed.length}개가 인용한 뒤 바뀌었습니다: ${listed(items)}. 이 원문에 기댄 내용은 답에 쓰기 전에 get_page로 지금 원문을 확인하세요.`);
  }
  if (trashed.length) {
    const items = trashed.map(s => `${quoted(s.title)}(slug: ${s.slug})`);
    notices.push(`근거 원문 ${trashed.length}개가 휴지통에 있습니다: ${listed(items)}. 이 원문에만 기댄 내용은 지금도 맞는지 알 수 없다고 답에 밝히세요.`);
  }
  const conflicts = typeof page.content === "string" ? conflictLineCount(page.content) : 0;
  if (conflicts) {
    notices.push(`이 페이지에는 "충돌:" 표시가 ${conflicts}곳 있습니다. 그 내용을 답에 쓸 때는 한쪽을 고르지 말고 양쪽을 근거와 함께 보여 주세요.`);
  }
  return notices;
}

// search_pages 결과가 0건일 때의 안내. 검색은 낱말이 모두 그 모양 그대로 있어야 걸리므로 낱말을 나눠 다시 찾게 한다.
export function searchNotices(query: string, body: unknown): string[] {
  if (!isObject(body) || body.total !== 0) return [];
  const words = [...new Set(query.trim().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
  const retry = words.length > 1
    ? `"없다"고 답하기 전에 낱말 하나씩, 조사를 뗀 말로 다시 검색하세요: ${words.map(w => `"${w}"`).join(", ")}.`
    : "\"없다\"고 답하기 전에 조사를 뗀 말이나 더 짧은 말로 다시 검색하세요.";
  return [[
    "결과가 없습니다. 검색은 검색어의 낱말이 모두 그 모양 그대로 있는 페이지만 찾습니다.",
    retry,
    // 개요는 LLM Wiki가 있는 스페이스에만 있다. 없는 스페이스에서 개요를 찾게 하면 "개요를 만들라"는 응답을 받는다.
    "그래도 없으면 다른 말(같은 뜻의 말, 영문·한글 표기, 줄임말)로 찾고, list_pages로 문서 제목을 훑으세요. LLM Wiki가 있는 스페이스면 개요(get_wiki_page의 role: \"overview\")도 확인하세요. 끝내 못 찾으면 \"찾지 못했습니다\"라고 답하고 찾아본 말을 밝히세요.",
    "report_answer 도구가 있으면 그 질문을 기록하세요.",
  ].join(" ")];
}

// 위키 페이지를 가리키는 문서 slug에서 위키 도구의 slug를 얻는다. 위키 페이지가 아니면 null.
function wikiSlugOf(item: Record<string, unknown>): string | null {
  return item.kind === "wiki" && typeof item.slug === "string" && item.slug.startsWith(WIKI_PREFIX) ? item.slug.slice(WIKI_PREFIX.length) : null;
}

// get_page로 LLM Wiki 페이지를 읽었을 때의 안내. 이 경로로는 근거와 바뀐 근거 표시가 오지 않는다.
export function documentReadNotices(body: unknown): string[] {
  const wikiSlug = isObject(body) ? wikiSlugOf(body) : null;
  if (wikiSlug === null) return [];
  return [`이것은 LLM Wiki 페이지입니다. 근거 원문과 바뀐 근거 표시는 get_wiki_page(slug: "${wikiSlug}")로 읽어야 옵니다.`];
}

// 검색 결과의 LLM Wiki 페이지에 get_wiki_page에 그대로 넣을 slug를 더한다.
export function withWikiSlugs(body: unknown): unknown {
  if (!isObject(body) || !Array.isArray(body.results)) return body;
  return {
    ...body,
    results: body.results.map(item => {
      const wikiSlug = isObject(item) ? wikiSlugOf(item) : null;
      return wikiSlug === null ? item : { ...(item as Record<string, unknown>), wikiSlug };
    }),
  };
}

// notice를 첫 항목으로 넣는다. 넣을 것이 없거나 응답이 객체가 아니면 그대로 돌려준다.
export function withNotice(data: unknown, notices: string[]): unknown {
  if (!notices.length || !isObject(data)) return data;
  return { notice: notices, ...data };
}
