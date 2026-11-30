const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

// 목록·상태 API의 ?offset=&limit=. 올바르지 않으면 null.
export function pageWindow(params: URLSearchParams): { offset: number; limit: number } | null {
  const raw = (name: string) => params.get(name);
  const offset = raw("offset") === null ? 0 : /^\d{1,9}$/.test(raw("offset")!) ? Number(raw("offset")) : NaN;
  const limit = raw("limit") === null ? DEFAULT_LIMIT : /^\d{1,9}$/.test(raw("limit")!) ? Number(raw("limit")) : NaN;
  if (Number.isNaN(offset) || Number.isNaN(limit) || limit < 1) return null;
  return { offset, limit: Math.min(limit, MAX_LIMIT) };
}
