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

export function prepareCall(arm, name, args, ctx) {
  if (!ARM_TOOLS[arm]?.includes(name)) return { denied: `이 실행에서는 쓸 수 없는 도구입니다: ${name}` };
  const base = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const next = { ...base, space: ctx.space };
  if (arm === "source" && PAGE_READ_TOOLS.has(name) && typeof next.slug === "string") {
    const slug = nfc(next.slug);
    const isWiki = [...ctx.wikiPageSlugs].some((s) => nfc(s) === slug);
    if (isWiki) return { denied: DENIED_PAGE };
  }
  return { args: next };
}

export function filterResult(arm, name, text) {
  if (name !== "search_pages" || (arm !== "source" && arm !== "wiki")) return text;
  let body;
  try { body = JSON.parse(text); } catch { return text; }
  if (!body || typeof body !== "object" || !Array.isArray(body.results)) return text;
  const keep = arm === "wiki" ? "wiki" : "document";
  return JSON.stringify({ ...body, results: body.results.filter((r) => r.kind === keep) });
}
