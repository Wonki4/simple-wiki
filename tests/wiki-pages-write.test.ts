import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  queryRaw: vi.fn(), pageFindFirst: vi.fn(), pageFindMany: vi.fn(), revisionFindMany: vi.fn(), createPage: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: db.queryRaw,
    page: { findFirst: db.pageFindFirst, findMany: db.pageFindMany },
    pageRevision: { findMany: db.revisionFindMany },
  },
}));
vi.mock("@/lib/pages", () => ({ createPageInSpace: db.createPage, updatePageInSpace: vi.fn() }));

import { createWikiPage } from "@/lib/wiki-pages-write";
import { humanWikiSources } from "@/lib/wiki-page-sources";
import { getWikiDestinations } from "@/lib/wiki-link-destinations";

beforeEach(() => { for (const mock of Object.values(db)) mock.mockReset(); });

const name = (slug: string) => ({ name: slug, slug, priority: 0 });

// 화면용 이름 목록은 최대 60초 늦다. 다른 레플리카에서 방금 만든 문서를 인용하는 쓰기가
// 그 목록으로 판단되면 "없는 문서"로 거절되거나 근거에서 빠진다.
it("화면용 이름 목록에 아직 없는, 방금 만든 문서를 인용하는 위키 페이지를 받는다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  await getWikiDestinations("space-create"); // 이 프로세스가 문서 생성 전에 읽어 둔 목록
  db.queryRaw.mockResolvedValue([name("가이드"), name("근거-문서")]);
  db.pageFindFirst.mockResolvedValue(null);
  db.pageFindMany
    .mockResolvedValueOnce([]) // 스페이스의 위키 페이지
    .mockResolvedValueOnce([{ id: "d1", slug: "근거-문서", deletedSlug: null, deletedAt: null, kind: "document" }]);
  db.revisionFindMany.mockResolvedValue([{ pageId: "d1", version: 1 }]);
  db.createPage.mockResolvedValue({ slug: "wiki-요약", created: true, pageId: "w1" });

  await expect(createWikiPage({
    spaceId: "space-create", spaceKey: "eng", title: "요약", content: "요약 [[근거 문서]]",
    sources: [{ slug: "근거-문서", version: 1 }], authorId: "u1", source: "api", viaLabel: null,
  })).resolves.toEqual({ slug: "요약", version: 1 });
});

it("사람이 고친 위키 페이지의 근거에 화면용 이름 목록에 아직 없는 문서도 기록한다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  await getWikiDestinations("space-human");
  db.queryRaw.mockResolvedValue([name("가이드"), name("근거-문서")]);
  const tx = {
    space: { findUniqueOrThrow: vi.fn().mockResolvedValue({ key: "eng" }) },
    page: { findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "d1", version: 3 }]) },
    wikiPageSource: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const rows = await humanWikiSources(tx as never, { id: "w1", spaceId: "space-human" }, "요약 [[근거 문서]]");
  expect(rows).toEqual([{ sourcePageId: "d1", sourceVersion: 3 }]);
});
