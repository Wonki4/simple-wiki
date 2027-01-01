import { prisma } from "@/lib/db";
import { foldText, searchExcerpt, searchTerms } from "@/lib/search-terms";
import { Prisma } from "@prisma/client";

export interface SearchResult {
  spaceKey: string;
  spaceName: string;
  slug: string;
  title: string;
  snippet: string;
  kind: "document" | "wiki";
  /** 내용을 마지막으로 고친 때 */
  updatedAt: Date;
}

const API_PAGE_SIZE = 50;
export const WEB_PAGE_SIZE = 20;

export function parseSearchPage(raw: string | null | undefined): number | null {
  if (raw == null) return 1;
  const page = Number(raw);
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(page) ? page : null;
}

// 범위를 지정했지만 권한이 없으면 전체 검색으로 전환하지 않는다.
export function searchSpaceIds(spaces: { id: string; key: string }[], key?: string | null) {
  if (!key) return spaces.map(s => s.id);
  const selected = spaces.find(s => s.key === key);
  return selected ? [selected.id] : null;
}

// 낱말의 시작을 따질 글자. 영어 run이 prune에서도 나오는 것을 덜 쳐주려는 것이다. 한글은 앞에 다른 말이 붙어도
// 뜻이 이어지는 때가 많고(재배포), 한자·가나·태국 문자는 띄어 쓰지 않아 시작을 알 수 없다.
const SPACED = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}]/u;
// 글자와 숫자로만 된 검색어는 아래 낱말 조건만으로 충분하다. 기호나 or가 있으면 전문 검색의 해석(제외, 또는, 기호 무시)도 함께 쓴다.
const PLAIN_QUERY = /^[\p{L}\p{M}\p{N}\s]+$/u;

// 문서가 이보다 적은 범위는 인덱스 없이 그 문서들만 확인한다. 흔한 낱말은 인덱스 후보가 다른 스페이스에서도 쏟아진다.
const SMALL_SCOPE = 2000;

/** 접어 둔 글(folded.body)에 낱말이 모두 글자 그대로 들어 있는가. terms(term) 표가 있어야 한다. */
export const HAS_ALL_TERMS = Prisma.sql`(SELECT bool_and(strpos(folded.body, t.term) > 0) FROM terms t)`;

/**
 * 인덱스로 후보를 좁히는 조건. 낱말의 글자 묶음이 모두 있는 문서를 본문을 풀지 않고 찾는다. 글자가 이어지는지는 그 뒤에 확인한다.
 * 인덱스마다 한 번씩만 훑어 겹치는 문서만 남긴다. 한 글자 낱말뿐이면 좁힐 수 없다.
 */
function candidateIds(terms: string[], inScope: Prisma.Sql) {
  // 따옴표로 묶은 말은 띄어쓰기로 나눈다. 띄어 쓴 자리를 건너는 묶음은 색인하지 않는다.
  const words = terms.flatMap(term => foldText(term).split(/\s+/));
  const pairs = words.filter(word => [...word].length === 2);
  const longer = words.filter(word => [...word].length > 2);
  const scans: Prisma.Sql[] = [];
  if (longer.length) scans.push(Prisma.sql`SELECT c.id FROM "Page" c
    WHERE ${inScope} AND wiki_search_trigrams(c."searchText") @> (SELECT wiki_search_trigrams(wiki_search_text(${longer.join(" ")})))`);
  if (pairs.length) scans.push(Prisma.sql`SELECT c.id FROM "Page" c
    WHERE ${inScope} AND wiki_search_bigrams(c."searchText") @> (SELECT wiki_search_bigrams(wiki_search_text(${pairs.join(" ")})))`);
  return scans.length ? Prisma.join(scans, " INTERSECT ") : null;
}

async function runSearch(query: string, terms: string[], spaceIds: string[], requestedPage: number, pageSize: number) {
  // 낱말의 시작에서 맞는지 볼 tsquery. 'word':* 모양으로 만들고, 따지지 않을 낱말은 비워 둔다.
  const prefixes = terms.map(term => SPACED.test(term) ? `'${term.replace(/['\\]/g, "$&$&")}':*` : null);
  const longest = [...terms].sort((a, b) => b.length - a.length)[0];
  const operators = !PLAIN_QUERY.test(query) || /(^|\s)or(\s|$)/i.test(query);
  const small = await prisma.page.count({ where: { spaceId: { in: spaceIds } }, take: SMALL_SCOPE + 1 }) <= SMALL_SCOPE;
  const inScope = Prisma.sql`c."spaceId" = ANY(${spaceIds})`;
  const candidates = small ? null : candidateIds(terms, inScope);
  // 전체 건수와 페이지를 한 스냅샷에서 읽고, 본문 조각은 현재 페이지의 문서에서만 가져온다.
  const rows = await prisma.$queryRaw<(SearchResult & { total: bigint })[]>`
    WITH terms AS MATERIALIZED (
      SELECT wiki_search_text(term) AS term, to_tsquery('simple', prefix) AS prefix
      FROM unnest(${terms}::text[], ${prefixes}::text[]) AS t(term, prefix)
    ), candidates AS MATERIALIZED (
      ${candidates ?? Prisma.sql`SELECT c.id FROM "Page" c WHERE ${inScope}`}
      ${candidates && operators ? Prisma.sql`UNION SELECT c.id FROM "Page" c WHERE ${inScope} AND c."searchVector" @@ websearch_to_tsquery('simple', ${query})` : Prisma.empty}
    ), matches AS MATERIALIZED (
      SELECT p.id, score.rank,
        CASE WHEN p.title = ${query} THEN 2 WHEN folded.title = wiki_search_text(${query}) THEN 1 ELSE 0 END AS title_match
      FROM candidates JOIN "Page" p ON p.id = candidates.id
      -- 압축된 본문을 문서마다 한 번만 푼다. searchText의 첫 줄이 제목이다. 두 번에 나눠 잇지 않는다.
      -- 나누면 PostgreSQL이 푼 본문을 열쇠로 결과를 외워 두느라(Memoize) 푸는 것보다 오래 걸린다.
      CROSS JOIN LATERAL (
        SELECT unpacked.body, split_part(unpacked.body, E'\\n', 1) AS title FROM (SELECT p."searchText" || '' AS body OFFSET 0) unpacked OFFSET 0
      ) folded
      CROSS JOIN LATERAL (
        -- 본문에 많이 나올수록 높지만 갈수록 덜 더하고, 제목에 있으면 0.5를 더한다. 영어 같은 말에서 낱말의 시작이
        -- 맞지 않으면(run을 찾는데 prune) 덜 쳐준다. 긴 문서를 깎지 않는다. 실제 검색 기록으로 재 보니 정답이 밀려났다.
        SELECT sum(0.5 * (strpos(folded.title, t.term) > 0)::int + n / (n + 5)
          * CASE WHEN t.prefix IS NULL OR strpos(folded.body, ' ' || t.term) > 0 OR p."searchVector" @@ t.prefix THEN 1 ELSE 0.3 END) AS rank
        FROM terms t
        CROSS JOIN LATERAL (
          SELECT (octet_length(folded.body) - octet_length(replace(folded.body, t.term, '')))::float8 / NULLIF(octet_length(t.term), 0) AS n OFFSET 0
        ) hits
      ) score
      WHERE p."deletedAt" IS NULL AND p."spaceId" = ANY(${spaceIds}) AND (${HAS_ALL_TERMS}
        ${operators ? Prisma.sql`OR p."searchVector" @@ websearch_to_tsquery('simple', ${query})` : Prisma.empty})
    ), totals AS (SELECT count(*) AS total FROM matches),
    hits AS (
      SELECT * FROM matches ORDER BY title_match DESC, rank DESC, id
      LIMIT ${pageSize} OFFSET (
        SELECT LEAST(${requestedPage}::bigint - 1, GREATEST(total - 1, 0) / ${pageSize}::bigint) * ${pageSize} FROM totals
      )
    )
    SELECT s.key AS "spaceKey", s.name AS "spaceName", p.slug, p.title, p.kind::text AS kind, totals.total,
      -- 예전에는 문서를 옮기기만 해도 p."updatedAt"이 바뀌었다. 지금 버전이 저장된 때를 쓴다.
      COALESCE(r."createdAt", p."updatedAt") AS "updatedAt",
      -- 접은 글에서 찾은 자리는 원래 글과 조금 어긋날 수 있어 앞뒤를 넉넉히 자른다.
      substr(p.content, greatest(1, strpos(substr(p."searchText", length(wiki_search_text(p.title)) + 2), wiki_search_text(${longest})) - 600), 1600) AS snippet
    FROM hits JOIN "Page" p ON p.id = hits.id JOIN "Space" s ON s.id = p."spaceId"
    LEFT JOIN "PageRevision" r ON r."pageId" = p.id AND r.version = p.version CROSS JOIN totals
    ORDER BY hits.title_match DESC, hits.rank DESC, hits.id
  `;
  const total = Number(rows[0]?.total ?? 0);
  const totalPages = Math.ceil(total / pageSize);
  return {
    page: Math.min(requestedPage, Math.max(1, totalPages)), pageSize, total, totalPages,
    results: rows.map(({ spaceKey, spaceName, slug, title, snippet, kind, updatedAt }) => (
      { spaceKey, spaceName, slug, title, snippet: searchExcerpt(snippet, terms), kind, updatedAt }
    )),
  };
}

export async function searchPages(q: string, spaceIds: string[], page = 1, pageSize = API_PAGE_SIZE) {
  const query = q.trim();
  const terms = searchTerms(query);
  if (!terms.length || !spaceIds.length) return { page: 1, pageSize, total: 0, totalPages: 0, results: [] as SearchResult[] };
  // 결과를 캐시하지 않는다. Next 데이터 캐시는 만료된 항목도 한 번은 그대로 돌려줘 지우거나 고친 문서가 검색에 남는다.
  return runSearch(query, terms, spaceIds, page, pageSize);
}
