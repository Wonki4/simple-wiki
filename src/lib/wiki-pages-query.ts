const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_QUERY_LENGTH = 160;

// 위키 페이지 목록 검색어(웹 탭의 ?q=, 목록 API의 ?q=). 다듬은 값, 올바르지 않으면(NUL, 160자 초과) null.
export function wikiQuery(raw: string | null | undefined): string | null {
  const q = (raw ?? "").trim().normalize("NFC");
  return q.length > MAX_QUERY_LENGTH || q.includes("\0") ? null : q;
}

// 목록·상태 API의 ?offset=&limit=. 올바르지 않으면 null.
export function pageWindow(params: URLSearchParams): { offset: number; limit: number } | null {
  const raw = (name: string) => params.get(name);
  const offset = raw("offset") === null ? 0 : /^\d{1,9}$/.test(raw("offset")!) ? Number(raw("offset")) : NaN;
  const limit = raw("limit") === null ? DEFAULT_LIMIT : /^\d{1,9}$/.test(raw("limit")!) ? Number(raw("limit")) : NaN;
  if (Number.isNaN(offset) || Number.isNaN(limit) || limit < 1) return null;
  return { offset, limit: Math.min(limit, MAX_LIMIT) };
}
