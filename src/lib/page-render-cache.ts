import { linkedSpaces, readWikiDestinations, wikiLinkOptions, spaceLinksTag } from "./wiki-link-destinations";
import { forgetLocalTag, localCache } from "./local-cache";
import { renderMarkdown } from "@/lib/markdown";

export function pageCacheTag(pageId: string): string {
  return `page:${pageId}`;
}

const cachedRender = localCache<Awaited<ReturnType<typeof renderMarkdown>>>("page-reading", 300);

// 읽을 수 있는 대상 스페이스가 다른 사용자는 렌더 캐시를 공유하지 않는다.
export function getRenderedPage(args: {
  pageId: string;
  version: number;
  content: string;
  spaceId: string;
  spaceKey: string;
  readable: { key: string; id: string }[];
}) {
  const { pageId, version, content, spaceId, spaceKey } = args;
  const others = linkedSpaces(content, spaceKey, args.readable);
  return cachedRender(
    JSON.stringify([pageId, version, others.map(s => [s.key, s.id])]),
    [pageCacheTag(pageId), spaceLinksTag(spaceId), ...others.map(s => spaceLinksTag(s.id))],
    // 결과를 60초 두므로 이름 목록은 캐시가 아니라 DB에서 읽는다(다른 레플리카의 변경이 120초 늦지 않도록).
    async () => renderMarkdown(content, await wikiLinkOptions({ id: spaceId, key: spaceKey }, others, readWikiDestinations)),
  );
}

/** 이 프로세스에 있는 문서의 렌더 결과를 버린다. 쓰기·삭제 경로에서 호출한다. */
export function invalidatePageCache(pageId: string): void {
  forgetLocalTag(pageCacheTag(pageId));
}
