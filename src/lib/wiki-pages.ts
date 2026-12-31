import type { WikiRole } from "@prisma/client";
import { prisma } from "./db";
import { HAS_ALL_TERMS } from "./search";
import { searchTerms } from "./search-terms";
import { getWikiDestinations } from "./wiki-link-destinations";
import { slugify } from "./slug";
import { extractWikiLinks, splitWikiTarget } from "./wiki-links";
import { wikiLinkText, wikiPath, wikiSlugOfPath } from "./wiki-page-slug";

const EXCERPT_LENGTH = 160;

// 본문 첫 문단(제목 줄 제외)을 평문으로. 마크다운 기호·각주 표시·위키링크 괄호를 걷어내고 160자 이내로 자른다.
export function wikiExcerpt(content: string): string {
  const block = content.split(/\r?\n\s*\r?\n/).map(part => part.trim()).find(part => part && !/^#{1,6}(\s|$)/.test(part));
  if (!block) return "";
  const plain = block
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\^[^\]]*\]/g, "")
    .replace(/\[\[([^\[\]|\r\n]+)\|([^\[\]\r\n]+)\]\]/g, "$2")
    .replace(/\[\[([^\[\]\r\n]+)\]\]/g, (_, name: string) => name.replace(/^wiki\//i, ""))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= EXCERPT_LENGTH) return plain;
  let cut = plain.slice(0, EXCERPT_LENGTH - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd() + "…";
}

type Ref = { slug: string; title: string };
type SourceRow = {
  sourceVersion: number;
  sourcePage: { slug: string; deletedSlug: string | null; title: string; version: number; deletedAt: Date | null; wikiReview: { version: number } | null };
};

const reviewed = (row: SourceRow) => row.sourcePage.wikiReview?.version ?? 0;
// 원문이 인용한 버전과 반영한 버전 중 더 늦은 것보다 새 버전이 나왔다
const isChanged = (row: SourceRow) => row.sourcePage.version > Math.max(row.sourceVersion, reviewed(row));
const sourceSlug = (row: SourceRow) => row.sourcePage.deletedAt ? row.sourcePage.deletedSlug ?? row.sourcePage.slug : row.sourcePage.slug;
const sourceSelect = {
  sourceVersion: true,
  sourcePage: { select: { slug: true, deletedSlug: true, title: true, version: true, deletedAt: true, wikiReview: { select: { version: true } } } },
} as const;

const liveWiki = (spaceId: string) => ({ spaceId, kind: "wiki" as const, deletedAt: null });

// 살아 있는 위키 페이지의 저장 slug(wiki-…). 편집기 미리보기가 링크 존재 여부를 가릴 때 쓴다.
export async function listWikiSlugs(spaceId: string): Promise<string[]> {
  const rows = await prisma.page.findMany({ where: liveWiki(spaceId), select: { slug: true }, orderBy: { slug: "asc" } });
  return rows.map(row => row.slug);
}

export async function hasWiki(spaceId: string): Promise<boolean> {
  return (await prisma.page.count({ where: liveWiki(spaceId), take: 1 })) > 0;
}

// withoutRoles: 개요·작성 규칙을 뺀 일반 페이지만(웹 목록용)
async function listWhere(spaceId: string, q: string, withoutRoles: boolean) {
  const where = { ...liveWiki(spaceId), ...(withoutRoles && { wikiRole: null }) };
  if (!q.trim()) return where;
  const terms = searchTerms(q);
  const found = terms.length ? await prisma.$queryRaw<{ id: string }[]>`
    WITH terms AS MATERIALIZED (SELECT wiki_search_text(term) AS term FROM unnest(${terms}::text[]) AS t(term))
    SELECT p.id FROM "Page" p
    CROSS JOIN LATERAL (SELECT p."searchText" || '' AS body OFFSET 0) folded
    WHERE p."spaceId" = ${spaceId} AND p.kind = 'wiki' AND p."deletedAt" IS NULL AND ${HAS_ALL_TERMS}
  ` : [];
  return { ...where, id: { in: found.map(row => row.id) } };
}

export async function countWikiPages(spaceId: string, opts: { q: string; withoutRoles?: boolean }) {
  return prisma.page.count({ where: await listWhere(spaceId, opts.q, opts.withoutRoles ?? false) });
}

export async function listWikiPages(spaceId: string, opts: { q: string; offset: number; limit: number; withoutRoles?: boolean }) {
  const rows = await prisma.page.findMany({
    where: await listWhere(spaceId, opts.q, opts.withoutRoles ?? false),
    orderBy: [{ title: "asc" }, { slug: "asc" }],
    skip: opts.offset, take: opts.limit + 1,
    select: { slug: true, title: true, wikiRole: true, content: true, version: true, updatedAt: true, wikiSources: { select: sourceSelect } },
  });
  const roles = await prisma.page.findMany({ where: { ...liveWiki(spaceId), wikiRole: { not: null } }, select: { slug: true, wikiRole: true } });
  const roleSlug = (role: WikiRole) => { const page = roles.find(r => r.wikiRole === role); return page ? wikiPath(page.slug) : null; };
  const page = rows.slice(0, opts.limit);
  return {
    pages: page.map(row => ({
      slug: wikiPath(row.slug), title: row.title, role: row.wikiRole, link: wikiLinkText(row.slug, row.title),
      excerpt: wikiExcerpt(row.content), version: row.version, updatedAt: row.updatedAt.toISOString(),
      sourceCount: row.wikiSources.length, changedSourceCount: row.wikiSources.filter(isChanged).length,
    })),
    nextOffset: rows.length > opts.limit ? opts.offset + opts.limit : null,
    overview: roleSlug("overview"),
    rules: roleSlug("rules"),
  };
}

export async function getWikiPage(spaceId: string, path: string) {
  const slug = wikiSlugOfPath(path);
  const page = await prisma.page.findFirst({
    where: { ...liveWiki(spaceId), slug },
    select: { id: true, slug: true, title: true, wikiRole: true, content: true, version: true, updatedAt: true, wikiSources: { select: sourceSelect } },
  });
  if (!page) return null;
  const linking = await prisma.page.findMany({
    where: { ...liveWiki(spaceId), id: { not: page.id }, linksFrom: { some: { toSpaceId: spaceId, toSlug: page.slug, address: null } } },
    orderBy: [{ title: "asc" }, { slug: "asc" }], select: { slug: true, title: true },
  });
  return {
    slug: wikiPath(page.slug), title: page.title, role: page.wikiRole, link: wikiLinkText(page.slug, page.title),
    content: page.content, version: page.version, updatedAt: page.updatedAt.toISOString(),
    sources: page.wikiSources.map(row => ({
      slug: sourceSlug(row), title: row.sourcePage.title, citedVersion: row.sourceVersion, currentVersion: row.sourcePage.version,
      changed: isChanged(row), trashed: row.sourcePage.deletedAt !== null,
    })).sort((a, b) => a.slug.localeCompare(b.slug)),
    linkedFrom: linking.map(row => ({ slug: wikiPath(row.slug), title: row.title })),
  };
}

type BacklogRow = { id: string; slug: string; title: string; version: number; reviewedVersion: number | null };

export async function wikiStatus(spaceId: string, opts: { offset: number; limit: number }) {
  if (!(await hasWiki(spaceId))) {
    return { hasWiki: false, backlog: [], backlogTotal: 0, nextOffset: null, changedPages: [], trashedSourcePages: [], brokenLinks: [], orphanPages: [], singleSourcePages: [] };
  }
  const [backlogRows, [{ count }], wikiPages, links] = await Promise.all([
    prisma.$queryRaw<BacklogRow[]>`
      SELECT p.id, p.slug, p.title, p.version, r.version AS "reviewedVersion"
      FROM "Page" p LEFT JOIN "WikiSourceReview" r ON r."pageId" = p.id
      WHERE p."spaceId" = ${spaceId} AND p.kind = 'document' AND p."deletedAt" IS NULL AND (r."pageId" IS NULL OR p.version > r.version)
      ORDER BY p."updatedAt" DESC, p.id
      LIMIT ${opts.limit + 1} OFFSET ${opts.offset}`,
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count
      FROM "Page" p LEFT JOIN "WikiSourceReview" r ON r."pageId" = p.id
      WHERE p."spaceId" = ${spaceId} AND p.kind = 'document' AND p."deletedAt" IS NULL AND (r."pageId" IS NULL OR p.version > r.version)`,
    prisma.page.findMany({
      where: liveWiki(spaceId), orderBy: [{ title: "asc" }, { slug: "asc" }],
      select: { id: true, slug: true, title: true, wikiRole: true, content: true, wikiSources: { select: sourceSelect } },
    }),
    prisma.pageLink.findMany({
      where: { toSpaceId: spaceId, address: null, fromPage: liveWiki(spaceId) },
      select: { fromPageId: true, toSlug: true },
    }),
  ]);

  const backlogPage = backlogRows.slice(0, opts.limit);
  const citations = await prisma.wikiPageSource.findMany({
    where: { sourcePageId: { in: backlogPage.map(row => row.id) }, wikiPage: liveWiki(spaceId) },
    select: { sourcePageId: true, sourceVersion: true, wikiPage: { select: { slug: true, title: true } } },
    orderBy: { wikiPage: { title: "asc" } },
  });
  const backlog = backlogPage.map(row => ({
    slug: row.slug, title: row.title, version: row.version, reviewedVersion: row.reviewedVersion,
    citedBy: citations.filter(c => c.sourcePageId === row.id)
      .map(c => ({ slug: wikiPath(c.wikiPage.slug), title: c.wikiPage.title, citedVersion: c.sourceVersion })),
  }));

  const ref = (page: { slug: string; title: string }): Ref => ({ slug: wikiPath(page.slug), title: page.title });
  const changedPages = wikiPages.flatMap(page => {
    const sources = page.wikiSources.filter(isChanged)
      .map(row => ({ slug: sourceSlug(row), title: row.sourcePage.title, citedVersion: row.sourceVersion, currentVersion: row.sourcePage.version }));
    return sources.length ? [{ ...ref(page), sources }] : [];
  });
  const trashedSourcePages = wikiPages.flatMap(page => {
    const sources = page.wikiSources.filter(row => row.sourcePage.deletedAt).map(row => ({ slug: sourceSlug(row), title: row.sourcePage.title }));
    return sources.length ? [{ ...ref(page), sources }] : [];
  });
  const singleSourcePages = wikiPages.filter(page => page.wikiSources.length === 1)
    .map(page => ({ ...ref(page), source: sourceSlug(page.wikiSources[0]) }));

  const linkedWikiSlugs = new Set(links.flatMap(link => {
    const from = wikiPages.find(page => page.id === link.fromPageId);
    return from && from.slug !== link.toSlug ? [link.toSlug] : [];
  }));
  const orphanPages = wikiPages.filter(page => !page.wikiRole && !linkedWikiSlugs.has(page.slug)).map(ref);

  return {
    hasWiki: true, backlog, backlogTotal: Number(count),
    nextOffset: backlogRows.length > opts.limit ? opts.offset + opts.limit : null,
    changedPages, trashedSourcePages, brokenLinks: await brokenLinks(spaceId, wikiPages, links), orphanPages, singleSourcePages,
  };
}

// 위키 페이지 본문의 링크 중 렌더러(resolveWikiLink)가 "없는 페이지"로 보여 주는 것.
// 같은 스페이스(스코프가 자기 키인 것 포함)로 나가는 링크만 보고, 섹션·스코프 링크는 본문 그대로의
// 제목(slugify(target))으로도 찾는다. 후보는 PageLink가 있는 페이지로 좁히고, 색인의 보조 행은 쓰지 않는다.
// targets는 본문에 적힌 대상(섹션·스페이스 키 제외), 중복 없이.
async function brokenLinks(
  spaceId: string,
  wikiPages: { id: string; slug: string; title: string; content: string }[],
  links: { fromPageId: string }[],
) {
  const linking = new Set(links.map(link => link.fromPageId));
  const space = await prisma.space.findUniqueOrThrow({ where: { id: spaceId }, select: { key: true } });
  const parsed = wikiPages.filter(page => linking.has(page.id)).map(page => ({
    page,
    links: extractWikiLinks(page.content).filter(link => link.slug && (!link.space || link.space === space.key)),
  }));
  const names = [...new Set(parsed.flatMap(p => p.links.flatMap(link => [link.slug, slugify(link.target)])))];
  if (!names.length) return [];
  const [live, destinations] = await Promise.all([
    prisma.page.findMany({ where: { spaceId, deletedAt: null, slug: { in: names } }, select: { slug: true } }),
    getWikiDestinations(spaceId),
  ]);
  const alive = new Set(live.map(page => page.slug));
  const exists = (slug: string) => alive.has(slug) || destinations.has(slug);
  return parsed.flatMap(({ page, links }) => {
    const targets = [...new Set(links
      .filter(link => !exists(link.slug) && (!(link.space || link.section !== undefined) || !exists(slugify(link.target))))
      .map(link => splitWikiTarget(link.target).name))].sort();
    return targets.length ? [{ slug: wikiPath(page.slug), title: page.title, targets }] : [];
  });
}

// 문서 쓰기 응답에 싣는 알림: 이 문서를 인용한 위키 페이지. 위키가 없는 스페이스면 null.
export async function wikiWriteNotice(spaceId: string, pageId: string) {
  if (!(await hasWiki(spaceId))) return null;
  const rows = await prisma.wikiPageSource.findMany({
    where: { sourcePageId: pageId, wikiPage: liveWiki(spaceId) },
    select: { sourceVersion: true, wikiPage: { select: { slug: true, title: true } } },
    orderBy: { wikiPage: { title: "asc" } },
  });
  return { citedBy: rows.map(row => ({ slug: wikiPath(row.wikiPage.slug), title: row.wikiPage.title, citedVersion: row.sourceVersion })) };
}

// 문서 쓰기가 커밋된 뒤에 붙이는 안내라서 실패해도 쓰기 응답을 실패로 바꾸지 않는다.
export async function wikiWriteNoticeOrNull(spaceId: string, pageId: string) {
  try {
    return await wikiWriteNotice(spaceId, pageId);
  } catch (error) {
    console.error("[llm-wiki] 문서 쓰기 응답의 위키 안내를 만들지 못했습니다.", error);
    return null;
  }
}

export async function recentWikiChanges(spaceId: string, limit: number) {
  const revisions = await prisma.pageRevision.findMany({
    where: { page: liveWiki(spaceId) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit,
    select: { version: true, title: true, authorId: true, source: true, viaLabel: true, createdAt: true, page: { select: { slug: true } } },
  });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(revisions.map(r => r.authorId))] } }, select: { id: true, name: true } });
  const names = new Map(users.map(user => [user.id, user.name]));
  return revisions.map(rev => ({
    slug: wikiPath(rev.page.slug), title: rev.title, version: rev.version,
    authorName: names.get(rev.authorId) || null,
    viaLabel: rev.source === "api" ? rev.viaLabel : null,
    createdAt: rev.createdAt.toISOString(),
  }));
}
