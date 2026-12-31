import { setImmediate } from "node:timers/promises";
import { prisma } from "./db";
import { linksMissing } from "./page-links";
import { getWikiDestinations } from "./wiki-link-destinations";
import { canOpen, documentUrl, linkedPageSlugs } from "./document-links";

type SpaceRef = { id: string; key: string };

export async function listOrphanPages(space: SpaceRef, readable: SpaceRef[]) {
  const pages = await prisma.page.findMany({
    where: { spaceId: space.id, deletedAt: null, kind: "document" },
    select: { slug: true, title: true, updatedAt: true },
    orderBy: [{ title: "asc" }, { slug: "asc" }],
  });
  if (!pages.length) return [];
  const orphans = new Set(pages.map(page => page.slug));
  const targetNames = await getWikiDestinations(space.id);
  const namesBySpace = new Map([[space.id, targetNames]]);
  async function namesOf(spaceId: string) {
    const names = namesBySpace.get(spaceId) ?? await getWikiDestinations(spaceId);
    namesBySpace.set(spaceId, names);
    return names;
  }
  // LLM Wiki 페이지의 인용은 세지 않는다: 위키 페이지만 링크한 문서도 링크되지 않은 문서다.
  const sources = { spaceId: { in: readable.map(s => s.id) }, deletedAt: null, kind: "document" as const };

  // 링크를 아직 적지 않은 문서는 본문에서 찾는다. 이쪽을 먼저 봐야 그 사이에 적힌 문서도 아래에서 다시 찾는다.
  const otherSpaces = new Map([[space.key, targetNames]]);
  const batchSize = 100;
  let after: string | undefined;
  for (;;) {
    const unrecorded = await prisma.page.findMany({
      where: { ...sources, ...linksMissing(), id: { gt: after } },
      select: { id: true, slug: true, content: true, space: { select: { id: true, key: true } } },
      orderBy: { id: "asc" }, take: batchSize,
    });
    for (const source of unrecorded) {
      const options = { spaceKey: source.space.key, destinations: await namesOf(source.space.id), otherSpaces };
      for (const slug of linkedPageSlugs(source.content, documentUrl(source.space.key, source.slug), space.key, options)) {
        if (source.space.id !== space.id || slug !== source.slug) orphans.delete(slug);
      }
      // 해석하는 사이사이에 서버가 다른 요청을 받는다.
      await setImmediate();
    }
    if (unrecorded.length < batchSize) break;
    after = unrecorded[unrecorded.length - 1].id;
  }

  const links = await prisma.pageLink.findMany({
    where: {
      toSpaceId: space.id,
      OR: [{ address: null }, { address: { in: ["", documentUrl(space.key, "").origin] } }],
      fromPage: { ...sources, linksVersion: { equals: prisma.page.fields.version } },
    },
    select: { toSlug: true, address: true, unlessName: true, fromPage: { select: { spaceId: true, slug: true } } },
  });
  for (const { toSlug, address, unlessName, fromPage } of links) {
    const slug = address === null ? targetNames.get(toSlug) : toSlug;
    if (!slug || !canOpen(slug) || (fromPage.spaceId === space.id && fromPage.slug === slug)) continue;
    if (!unlessName || !(await namesOf(fromPage.spaceId)).has(unlessName)) orphans.delete(slug);
  }
  return pages.filter(page => orphans.has(page.slug));
}
