import type { Prisma } from "@prisma/client";
import { readWikiDestinations } from "./wiki-link-destinations";
import { extractWikiLinks, resolveWikiLink } from "./wiki-links";
import { isWikiLinkName } from "./wiki-page-slug";

export type SourceRef = { slug: string; version: number };

// 본문이 인용한 같은 스페이스 원문 문서(slug 집합)와, 해석되지 않는 링크 이름.
// 옛 제목·섹션 링크도 그 문서를 인용한 것이다. 다른 스페이스·위키 페이지·현재 문서 안의 섹션 링크는 보지 않는다.
// 렌더러와 같이 해석한다: "2026: 회고"처럼 스페이스 접두사로 보이는 제목도 이 스페이스의 문서가 있으면 그 문서다.
export function citedDocuments(content: string, spaceKey: string, names: Map<string, string>, wikiSlugs: Set<string>) {
  const cited = new Set<string>();
  const missing = new Set<string>();
  for (const link of extractWikiLinks(content)) {
    const target = resolveWikiLink(link, { spaceKey, destinations: names });
    if (!target || target.spaceKey !== spaceKey) continue;
    if (target.kind === "missing") {
      if (!isWikiLinkName(target.title)) missing.add(target.title);
    } else if (target.slug && !wikiSlugs.has(target.slug)) {
      cited.add(target.slug);
    }
  }
  return { cited, missing: [...missing] };
}

export function diffSources(cited: Set<string>, sources: SourceRef[]) {
  const declared = new Set(sources.map(source => source.slug));
  return {
    notInSources: [...cited].filter(slug => !declared.has(slug)).sort(),
    notInBody: [...declared].filter(slug => !cited.has(slug)).sort(),
  };
}

// 위키 페이지를 저장할 때마다 근거 행을 전부 다시 쓴다.
export async function rewriteWikiSources(
  tx: Prisma.TransactionClient,
  wikiPageId: string,
  rows: { sourcePageId: string; sourceVersion: number }[],
) {
  await tx.wikiPageSource.deleteMany({ where: { wikiPageId } });
  if (rows.length) await tx.wikiPageSource.createMany({ data: rows.map(row => ({ wikiPageId, ...row })) });
}

// 사람이 웹에서 고치거나 이력에서 복원할 때 서버가 정하는 근거: 본문이 가리키는, 휴지통에 없는 원문 문서.
// 이미 있던 근거는 기록된 버전을 유지하고, 새로 생긴 근거는 저장 시점의 최신 버전으로 기록한다.
export async function humanWikiSources(
  tx: Prisma.TransactionClient,
  page: { id: string; spaceId: string },
  content: string,
): Promise<{ sourcePageId: string; sourceVersion: number }[]> {
  const [space, names, wikiPages, recorded] = await Promise.all([
    tx.space.findUniqueOrThrow({ where: { id: page.spaceId }, select: { key: true } }),
    readWikiDestinations(page.spaceId),
    tx.page.findMany({ where: { spaceId: page.spaceId, kind: "wiki", deletedAt: null }, select: { slug: true } }),
    tx.wikiPageSource.findMany({ where: { wikiPageId: page.id } }),
  ]);
  const { cited } = citedDocuments(content, space.key, names, new Set(wikiPages.map(p => p.slug)));
  if (!cited.size) return [];
  const documents = await tx.page.findMany({
    where: { spaceId: page.spaceId, slug: { in: [...cited] }, kind: "document", deletedAt: null },
    select: { id: true, version: true },
  });
  const kept = new Map(recorded.map(row => [row.sourcePageId, row.sourceVersion]));
  return documents.map(doc => ({ sourcePageId: doc.id, sourceVersion: kept.get(doc.id) ?? doc.version }));
}
