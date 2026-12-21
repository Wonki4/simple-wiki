import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  queryRaw: vi.fn(), pageFindFirst: vi.fn(), pageFindMany: vi.fn(), revisionFindMany: vi.fn(), createPage: vi.fn(), updatePage: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: db.queryRaw,
    page: { findFirst: db.pageFindFirst, findMany: db.pageFindMany },
    pageRevision: { findMany: db.revisionFindMany },
  },
}));
vi.mock("@/lib/pages", () => ({ createPageInSpace: db.createPage, updatePageInSpace: db.updatePage }));

import { createWikiPage, updateWikiPage } from "@/lib/wiki-pages-write";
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

// 원문을 인용하지 않은 페이지가 저장되면 그 내용은 LLM Wiki에만 있고 문서 탭에는 없다.
// 개요와 작성 규칙만 인용 없이 저장할 수 있다.
const noSources = { status: 400, message: expect.stringContaining("원문 문서를 하나도 인용하지 않은") };
const write = { spaceKey: "eng", authorId: "u1", source: "api" as const, viaLabel: null };

function emptySpace() {
  db.queryRaw.mockResolvedValue([]);
  db.pageFindMany.mockResolvedValue([]);
  db.revisionFindMany.mockResolvedValue([]);
}

it("원문을 인용하지 않은 위키 페이지는 만들지 않는다", async () => {
  emptySpace();
  db.pageFindFirst.mockResolvedValue(null);
  db.createPage.mockResolvedValue({ slug: "wiki-들은-내용", created: true, pageId: "w1" });

  await expect(createWikiPage({ ...write, spaceId: "space-nosrc", title: "들은 내용", content: "대화에서 들은 내용", sources: [] }))
    .rejects.toMatchObject(noSources);
  expect(db.createPage).not.toHaveBeenCalled();
});

it.each(["overview", "rules"] as const)("%s 페이지는 인용 없이 만든다", async role => {
  emptySpace();
  db.pageFindFirst.mockResolvedValue(null);
  db.createPage.mockResolvedValue({ slug: "wiki-머리", created: true, pageId: "w1" });

  await expect(createWikiPage({ ...write, spaceId: `space-${role}`, title: "머리", content: "안내", sources: [], role }))
    .resolves.toEqual({ slug: "머리", version: 1 });
});

it("위키 페이지를 고치면서 인용을 모두 빼면 받지 않는다", async () => {
  emptySpace();
  db.pageFindFirst.mockResolvedValue({ version: 2, wikiRole: null });
  db.updatePage.mockResolvedValue({ found: true, version: 3 });

  await expect(updateWikiPage({ ...write, spaceId: "space-strip", slug: "요약", title: "요약", content: "인용 없는 본문", sources: [], expectedVersion: 2 }))
    .rejects.toMatchObject(noSources);
  expect(db.updatePage).not.toHaveBeenCalled();
});

it("개요 페이지는 인용 없이 고친다", async () => {
  emptySpace();
  db.pageFindFirst.mockResolvedValue({ version: 2, wikiRole: "overview" });
  db.updatePage.mockResolvedValue({ found: true, version: 3 });

  await expect(updateWikiPage({ ...write, spaceId: "space-overview-edit", slug: "개요", title: "개요", content: "안내", sources: [], expectedVersion: 2 }))
    .resolves.toEqual({ slug: "개요", version: 3 });
});
