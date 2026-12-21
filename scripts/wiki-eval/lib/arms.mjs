// 방식(arm)별로 LLM이 쓸 수 있는 MCP 도구를 정하고, 호출 인자와 검색 결과를 제한한다. I/O 없음.
import { nfc } from "./questions.mjs";

const SOURCE_TOOLS = ["list_pages", "search_pages", "get_page", "get_page_history"];
const WIKI_TOOLS = ["list_wiki_pages", "get_wiki_page", "search_pages"];

export const ARM_TOOLS = {
  source: SOURCE_TOOLS,
  wiki: WIKI_TOOLS,
  "wiki-first": [...WIKI_TOOLS, ...SOURCE_TOOLS.filter((n) => !WIKI_TOOLS.includes(n))],
};

export const ARM_LABELS = { source: "원문만", wiki: "위키만", "wiki-first": "위키 먼저" };

const DENIED_PAGE = "이 실행에서는 읽을 수 없는 페이지입니다.";
const PAGE_READ_TOOLS = new Set(["get_page", "get_page_history"]);

export function armTools(arm, mcpTools) {
  const names = ARM_TOOLS[arm];
  if (!names) throw new Error(`알 수 없는 방식입니다: ${arm}`);
  const byName = new Map(mcpTools.map((t) => [t.name, t]));
  return names.map((name) => {
    const t = byName.get(name);
    if (!t) throw new Error(`MCP 서버에 필요한 도구가 없습니다: ${name}`);
    return { type: "function", function: { name, description: t.description, parameters: t.inputSchema } };
  });
}

const isWikiPageSlug = (slug, ctx) => {
  const key = nfc(slug);
  return [...ctx.wikiPageSlugs].some((s) => nfc(s) === key);
};

// 위키 서버는 slug를 한 번 더 풀어 읽으므로, 퍼센트 표기를 더 바뀌지 않을 때까지 푼다. 깨진 표기면 그 자리에서 멈춘다.
function decodeFully(slug) {
  let current = slug;
  for (;;) {
    let next;
    try {
      next = decodeURIComponent(current);
    } catch {
      return current;
    }
    if (next === current) return current;
    current = next;
  }
}

export function prepareCall(arm, name, args, ctx) {
  if (!ARM_TOOLS[arm]?.includes(name)) return { denied: `이 실행에서는 쓸 수 없는 도구입니다: ${name}` };
  const base = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const next = { ...base, space: ctx.space };
  if (arm === "source" && PAGE_READ_TOOLS.has(name) && typeof next.slug === "string") {
    if (isWikiPageSlug(decodeFully(next.slug), ctx)) return { denied: DENIED_PAGE };
  }
  return { args: next };
}

// 원문만 방식에서 get_page가 돌려준 것이 위키 페이지면 모델에게 줄 거절 글, 아니면 null.
// get_page 응답의 kind는 옛 위키 서버에는 없으므로 slug를 ctx.wikiPageSlugs와 맞춰 본다.
export function rejectResult(arm, name, text, ctx) {
  if (arm !== "source" || name !== "get_page") return null;
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== "object" || typeof body.slug !== "string") return null;
  return isWikiPageSlug(body.slug, ctx) ? DENIED_PAGE : null;
}

const UNREADABLE_SEARCH = "검색 결과를 읽을 수 없습니다.";

// 원문만·위키만 방식의 search_pages 결과에서 다른 쪽 항목을 뺀다. 모양이 예상과 다르면 아무것도 넘기지 않는다.
// 오류 결과(isError)는 거르지 않는다.
export function filterResult(arm, name, text, { isError = false } = {}) {
  if (isError || name !== "search_pages" || (arm !== "source" && arm !== "wiki")) return text;
  let body;
  try { body = JSON.parse(text); } catch { return UNREADABLE_SEARCH; }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.results)) return UNREADABLE_SEARCH;
  const keep = arm === "wiki" ? "wiki" : "document";
  return JSON.stringify({ ...body, results: body.results.filter((r) => r !== null && typeof r === "object" && r.kind === keep) });
}
