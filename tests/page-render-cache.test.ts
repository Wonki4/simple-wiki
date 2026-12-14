import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: db.queryRaw } }));
// 렌더러 대신, 받은 위키 이름 목록을 그대로 적어 준다. 어떤 이름 목록으로 렌더했는지가 결과에 드러난다.
vi.mock("@/lib/markdown", () => ({
  renderMarkdown: async (_content: string, options: { destinations: Map<string, string> }) => (
    { html: [...options.destinations.keys()].join(","), sections: [] }
  ),
}));

import { getRenderedPage, invalidatePageCache } from "@/lib/page-render-cache";
import { invalidateWikiNames } from "@/lib/wiki-link-destinations";

beforeEach(() => { vi.useFakeTimers(); db.queryRaw.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

const name = (slug: string) => ({ name: slug, slug, priority: 0 });
const page = (id: string) => ({ pageId: id, version: 1, content: "[[새-문서]]", spaceId: `space-${id}`, spaceKey: "eng", readable: [] });

it("같은 버전을 다시 보면 렌더 결과를 다시 쓴다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]).mockResolvedValueOnce([name("가이드"), name("새-문서")]);
  expect((await getRenderedPage(page("reuse"))).html).toBe("가이드");
  expect((await getRenderedPage(page("reuse"))).html).toBe("가이드");
  expect(db.queryRaw).toHaveBeenCalledTimes(1);
});

it("링크 대상 문서가 생기면 60초가 지난 첫 조회부터 새 링크 상태로 렌더한다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  expect((await getRenderedPage(page("expire"))).html).toBe("가이드");
  db.queryRaw.mockResolvedValueOnce([name("가이드"), name("새-문서")]);
  vi.advanceTimersByTime(61_000);
  expect((await getRenderedPage(page("expire"))).html).toBe("가이드,새-문서");
});

it("같은 스페이스에 문서가 생기거나 지워지면 바로 다시 렌더한다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  expect((await getRenderedPage(page("names"))).html).toBe("가이드");
  db.queryRaw.mockResolvedValueOnce([name("가이드"), name("새-문서")]);
  invalidateWikiNames("space-names");
  expect((await getRenderedPage(page("names"))).html).toBe("가이드,새-문서");
});

it("문서를 지우거나 복원하면 그 문서를 바로 다시 렌더한다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  expect((await getRenderedPage(page("trash"))).html).toBe("가이드");
  db.queryRaw.mockResolvedValueOnce([name("복원됨")]);
  invalidatePageCache("trash");
  expect((await getRenderedPage(page("trash"))).html).toBe("복원됨");
});
