import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";

export interface SearchResult {
  spaceKey: string;
  spaceName: string;
  slug: string;
  title: string;
  snippet: string;
  kind: "document" | "wiki";
}

const API_PAGE_SIZE = 50;
export const WEB_PAGE_SIZE = 20;

export function parseSearchPage(raw: string | null | undefined): number | null {
  if (raw == null) return 1;
  const page = Number(raw);
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(page) ? page : null;
}

// 한글·한자·숫자·ASCII 기호·공백만 있는 검색어. 이 글자들은 대소문자가 없고 다른 글자의 소문자도 아니다.
const CASELESS_QUERY = /^[\p{Script=Hangul}\p{Script=Han}\p{Nd}\s!-@\[-`{-~]*$/u;

export function isCaselessQuery(query: string): boolean {
  return CASELESS_QUERY.test(query);
}

// 범위를 지정했지만 권한이 없으면 전체 검색으로 전환하지 않는다.
export function searchSpaceIds(spaces: { id: string; key: string }[], key?: string | null) {
  if (!key) return spaces.map(s => s.id);
  const selected = spaces.find(s => s.key === key);
  return selected ? [selected.id] : null;
}

export function searchCacheKeyParts(query: string, spaceIds: string[], page = 1, pageSize = API_PAGE_SIZE): string[] {
  return ["search-paged-v3", JSON.stringify({ s: [...spaceIds].sort(), q: query, page, pageSize })];
}

async function runSearch(query: string, spaceIds: string[], requestedPage: number, pageSize: number) {
  const literalTitle = query.replace(/[\\%_]/g, "\\$&");
  // ILIKE는 행마다 본문 전체를 소문자로 바꿔 비교한다. 대소문자가 없는 검색어는 결과가 같은 LIKE로 비교한다.
  const like = isCaselessQuery(query) ? Prisma.sql`LIKE` : Prisma.sql`ILIKE`;
  // 3글자 미만 검색어는 trigram 인덱스로 걸러 낼 것이 없다. 그런데도 준비된 문장이 공용 계획으로 넘어가면
  // 본문 trigram 인덱스를 전부 훑고 모든 문서를 다시 검사하므로, 본문 열을 식으로 바꿔 인덱스 후보에서 뺀다.
  const content = [...query].length < 3 ? Prisma.sql`(p.content || '')` : Prisma.sql`p.content`;
  // 전체 건수와 페이지를 한 스냅샷에서 읽고, 스니펫은 현재 페이지의 문서에 대해서만 만든다.
  const rows = await prisma.$queryRaw<(SearchResult & { total: bigint })[]>`
    WITH matches AS MATERIALIZED (
      SELECT p.id,
        CASE WHEN p.title = ${query} THEN 2
             WHEN p.title ${like} ${literalTitle} THEN 1 ELSE 0 END AS title_match,
        ts_rank(p."searchVector", websearch_to_tsquery('simple', ${query})) AS rank
      FROM "Page" p
      WHERE p."deletedAt" IS NULL AND p."spaceId" = ANY(${spaceIds})
        AND (p."searchVector" @@ websearch_to_tsquery('simple', ${query})
          -- 역슬래시 등으로 기존 부분 검색 패턴에서 누락되는 제목도 포함한다.
          OR p.title ${like} ${literalTitle}
          OR p.title ${like} '%' || ${query} || '%' OR ${content} ${like} '%' || ${query} || '%')
    ), totals AS (SELECT count(*) AS total FROM matches),
    hits AS (
      SELECT id, title_match, rank FROM matches ORDER BY title_match DESC, rank DESC, id
      LIMIT ${pageSize} OFFSET (
        SELECT LEAST(${requestedPage}::bigint - 1, GREATEST(total - 1, 0) / ${pageSize}::bigint) * ${pageSize} FROM totals
      )
    )
    SELECT s.key AS "spaceKey", s.name AS "spaceName", p.slug, p.title, p.kind::text AS kind, totals.total,
      ts_headline('simple', p.content, websearch_to_tsquery('simple', ${query}),
        'StartSel=[[HL]],StopSel=[[/HL]],MaxWords=30,MinWords=10') AS snippet
    FROM hits JOIN "Page" p ON p.id = hits.id JOIN "Space" s ON s.id = p."spaceId" CROSS JOIN totals
    ORDER BY hits.title_match DESC, hits.rank DESC, hits.id
  `;
  const total = Number(rows[0]?.total ?? 0);
  const totalPages = Math.ceil(total / pageSize);
  return {
    page: Math.min(requestedPage, Math.max(1, totalPages)), pageSize, total, totalPages,
    results: rows.map(({ spaceKey, spaceName, slug, title, snippet, kind }) => ({ spaceKey, spaceName, slug, title, snippet, kind })),
  };
}

export async function searchPages(q: string, spaceIds: string[], page = 1, pageSize = API_PAGE_SIZE) {
  const query = q.trim();
  if (!query || !spaceIds.length) return { page: 1, pageSize, total: 0, totalPages: 0, results: [] as SearchResult[] };
  return unstable_cache(() => runSearch(query, spaceIds, page, pageSize), searchCacheKeyParts(query, spaceIds, page, pageSize), {
    tags: ["page-search"],
    revalidate: 30,
  })();
}
