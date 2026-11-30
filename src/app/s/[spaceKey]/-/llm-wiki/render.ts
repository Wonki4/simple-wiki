import { prisma } from "@/lib/db";
import { listReadableSpaces } from "@/lib/access";
import { getRenderedPage } from "@/lib/page-render-cache";
import { wikiSlugOfPath } from "@/lib/wiki-page-slug";

type Session = Parameters<typeof listReadableSpaces>[0];

// 위키 페이지 본문을 문서와 같은 렌더러로 그린다. 렌더 캐시는 페이지 id와 버전으로 나뉜다.
export async function renderWikiBody(
  space: { id: string; key: string }, session: Session, path: string, page: { content: string; version: number },
) {
  const row = await prisma.page.findFirstOrThrow({
    where: { spaceId: space.id, slug: wikiSlugOfPath(path), kind: "wiki", deletedAt: null }, select: { id: true },
  });
  return getRenderedPage({
    pageId: row.id, version: page.version, content: page.content, spaceId: space.id, spaceKey: space.key,
    readable: await listReadableSpaces(session),
  });
}
