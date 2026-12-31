import { setImmediate } from "node:timers/promises";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { documentUrl, linkedPageSlugs, linkFinder } from "./document-links";
import { linksMissing } from "./page-links";
import { slugify } from "./slug";
import { forgetLocalTag, localCache } from "./local-cache";
import { extractWikiLinks } from "./wiki-links";

// 안정된 URL > 현재 제목 > 과거 제목. 같은 우선순위에 문서가 두 개면 주소를 임의로 고르지 않는다.
export function resolveWikiNames(names: { name: string; slug: string; priority: number }[]): Map<string, string> {
  const choices = new Map<string, { slug: string | null; priority: number }>();
  for (const { name, slug, priority } of names) {
    const key = slugify(name);
    if (!key) continue;
    const choice = choices.get(key);
    if (!choice || priority < choice.priority) choices.set(key, { slug, priority });
    else if (priority === choice.priority && slug !== choice.slug) choice.slug = null;
  }
  const resolved = new Map<string, string>();
  for (const [key, choice] of choices) if (choice.slug) resolved.set(key, choice.slug);
  return resolved;
}

export function spaceLinksTag(spaceId: string) {
  return `wiki-names:${spaceId}`;
}

export function invalidateWikiNames(spaceId: string) {
  forgetLocalTag(spaceLinksTag(spaceId));
}

/** 지금 DB의 이름 목록. 쓰기를 받을지 정하는 곳과 다른 캐시를 채우는 곳은 이쪽을 쓴다. */
export async function readWikiDestinations(spaceId: string) {
  // DB에서 제목만 중복 제거한다. 배포 전의 이름 변경도 별도 이관 없이 해석한다.
  const names = await prisma.$queryRaw<{ name: string; slug: string; priority: number }[]>`
    SELECT slug AS name, slug, 0 AS priority FROM "Page" WHERE "deletedAt" IS NULL AND "spaceId" = ${spaceId}
    UNION ALL
    SELECT title, slug, 1 FROM "Page" WHERE "deletedAt" IS NULL AND "spaceId" = ${spaceId} AND kind = 'document'
    UNION ALL
    SELECT DISTINCT r.title, p.slug, 2 FROM "PageRevision" r
    JOIN "Page" p ON r."pageId" = p.id
    WHERE p."deletedAt" IS NULL AND p."spaceId" = ${spaceId} AND p.kind = 'document' AND r.title <> p.title
  `;
  return resolveWikiNames(names);
}

const cachedNames = localCache<[string, string][]>("wiki-names", 200);

/** 최대 60초 전의 이름 목록(다른 레플리카에서 쓴 내용은 그만큼 늦게 보인다). 화면과 보고에 쓴다. */
export async function getWikiDestinations(spaceId: string) {
  // 호출자가 받은 Map을 고쳐도 캐시가 바뀌지 않도록 항목 배열로 두고 매번 새 Map을 만든다.
  return new Map(await cachedNames(spaceId, [spaceLinksTag(spaceId)], async () => [...await readWikiDestinations(spaceId)]));
}

type LinkSpace = { key: string; id: string };

export async function wikiLinkOptions(space: LinkSpace, others: LinkSpace[], names = getWikiDestinations) {
  const [destinations, entries] = await Promise.all([
    names(space.id),
    Promise.all(others.map(async s => [s.key, await names(s.id)] as const)),
  ]);
  return { spaceKey: space.key, destinations, otherSpaces: new Map(entries) };
}

export function linkedSpaces(content: string, currentKey: string, readable: LinkSpace[]) {
  const keys = new Set(extractWikiLinks(content).map(link => link.space));
  return readable.filter(s => s.key !== currentKey && keys.has(s.key));
}

const backlinksTag = "document-backlinks";

export function invalidateBacklinks() {
  forgetLocalTag(backlinksTag);
}

// 결과를 60초 두므로 이름 목록까지 캐시에서 읽으면 다른 레플리카의 변경이 120초 늦을 수 있다. 여기서는 DB를 읽는다.
async function findBacklinks(space: LinkSpace, slug: string, readableIds: string[]) {
  const names = new Map<string, Promise<Map<string, string>>>();
  const namesOf = (spaceId: string) => {
    if (!names.has(spaceId)) names.set(spaceId, readWikiDestinations(spaceId));
    return names.get(spaceId)!;
  };
  const keys = [...await namesOf(space.id)].filter(([, target]) => target === slug).map(([key]) => key);
  const sources = { spaceId: { in: readableIds }, deletedAt: null, NOT: { spaceId: space.id, slug } };
  // 아직 적지 않은 문서를 먼저 본다. 그 사이에 적힌 문서는 아래에서 다시 찾으므로 빠지지 않는다.
  const found = new Set(await findUnrecordedBacklinks(space, slug, keys, sources, namesOf));
  const links = await prisma.pageLink.findMany({
    where: {
      toSpaceId: space.id,
      OR: [{ address: null, toSlug: { in: keys } }, { address: { in: ["", documentUrl(space.key, slug).origin] }, toSlug: slug }],
      fromPage: { ...sources, linksVersion: { equals: prisma.page.fields.version } },
    },
    select: { fromPageId: true, unlessName: true, fromPage: { select: { spaceId: true } } },
  });
  for (const { fromPageId, unlessName, fromPage } of links) {
    if (!unlessName || !(await namesOf(fromPage.spaceId)).has(unlessName)) found.add(fromPageId);
  }
  if (!found.size) return [];
  const pages = await prisma.page.findMany({
    where: { ...sources, id: { in: [...found] } },
    select: { slug: true, title: true, kind: true, space: { select: { key: true } } },
    orderBy: [{ title: "asc" }, { slug: "asc" }],
  });
  return pages.map(page => ({ title: page.title, slug: page.slug, kind: page.kind, spaceKey: page.space.key }));
}

// 링크를 아직 적지 않은 문서는 본문에서 찾는다. 서버가 켜질 때 모두 채우므로(src/instrumentation.ts) 그 뒤에는 볼 문서가 없다.
async function findUnrecordedBacklinks(
  space: LinkSpace, slug: string, keys: string[], sources: Prisma.PageWhereInput, namesOf: typeof readWikiDestinations,
) {
  if (!await prisma.page.findFirst({ where: linksMissing(), select: { id: true } })) return [];
  const pages = await prisma.page.findMany({
    where: {
      ...sources,
      AND: linksMissing(),
      OR: [
        { linksFrom: { some: { toSpaceId: space.id, toSlug: { in: keys } } } },
        // Also find links written before scoped targets and sections were indexed.
        { content: { contains: `${space.key}:` } },
        { spaceId: space.id, AND: [{ content: { contains: "[[" } }, { content: { contains: "#" } }] },
        // 일반 링크는 예전 색인에 없다. URL에 slug가 그대로 있거나 일부 문자가
        // 퍼센트 인코딩, HTML 문자 참조, 이스케이프된 하이픈으로 적힌 본문만 후보로 둔다.
        { AND: [
          { OR: [{ content: { contains: "[" } }, { content: { contains: "/" } }] },
          { OR: [
            { content: { contains: slug } }, { content: { contains: "\\%" } },
            { content: { contains: "&" } }, { content: { contains: "\\\\-" } },
          ] },
        ] },
      ],
    },
    select: { id: true, slug: true, content: true, space: { select: { key: true, id: true } } },
  });
  const mayLink = linkFinder(slug, new Set(keys));
  const otherSpaces = new Map([[space.key, await namesOf(space.id)]]);
  const matches: string[] = [];
  for (const page of pages.filter(page => mayLink(page.content))) {
    const source = documentUrl(page.space.key, page.slug);
    const options = { spaceKey: page.space.key, destinations: await namesOf(page.space.id), otherSpaces };
    if (linkedPageSlugs(page.content, source, space.key, options).has(slug)) matches.push(page.id);
    // 링크한 문서가 많으면 해석이 길어진다. 한 문서마다 다른 요청이 끼어들 틈을 준다.
    await setImmediate();
  }
  return matches;
}

const cachedBacklinks = localCache<Awaited<ReturnType<typeof findBacklinks>>>("document-backlinks", 2000);

// 읽을 수 있는 스페이스가 다른 사용자는 백링크 목록을 공유하지 않는다.
export function getBacklinks(space: LinkSpace, slug: string, readable: LinkSpace[]) {
  const readableIds = readable.map(s => s.id).sort();
  return cachedBacklinks(JSON.stringify([space.id, space.key, slug, readableIds]), [backlinksTag],
    () => findBacklinks({ id: space.id, key: space.key }, slug, readableIds));
}
