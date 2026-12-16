import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 데이터 계층에 도착한 slug를 적어 두고, 저장된 slug와 글자 그대로 같을 때만 "있다"고 답한다.
const store = vi.hoisted(() => {
  const existing = new Set<string>();
  const asked: string[] = [];
  const has = (slug: string) => {
    asked.push(slug);
    return existing.has(slug);
  };
  const edited = ({ slug }: { slug: string }) => (has(slug) ? { found: true, pageId: "p1", version: 2 } : { found: false });
  return { existing, asked, has, edited };
});

vi.mock("@/lib/api-auth", () => ({
  requireApiSpaceRole: async () => ({
    ok: true, actor: { userId: "u1" }, space: { id: "space-1", key: "eng", name: "엔지니어링" }, role: "editor",
  }),
  editSource: () => ({ source: "api", viaLabel: null }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    page: {
      findUnique: async ({ where }: { where: { spaceId_slug: { slug: string } } }) => {
        const { slug } = where.spaceId_slug;
        return store.has(slug) ? { id: "p1", slug, title: "제목", content: "본문", version: 1, updatedAt: new Date(0) } : null;
      },
      // 쓰기 경로의 위키 페이지 확인(rejectWikiPage). 여기 문서는 모두 원문 문서라 늘 null이다.
      findFirst: async ({ where }: { where: { slug: string } }) => {
        store.asked.push(where.slug);
        return null;
      },
    },
    pageRevision: { findMany: async () => [] },
    user: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/pages", () => ({
  updatePageInSpace: async (input: { slug: string }) => store.edited(input),
  appendToPage: async (input: { slug: string }) => store.edited(input),
  replaceInPage: async (input: { slug: string }) => store.edited(input),
  revertPage: async (input: { slug: string }) => store.edited(input),
  movePageInSpace: async ({ slug }: { slug: string }) => (store.has(slug) ? { ok: true } : { ok: false, reason: "not-found" }),
}));
vi.mock("@/lib/page-trash", () => ({
  deletePageInSpace: async (_spaceId: string, slug: string) => (store.has(slug) ? "trash-1" : null),
}));
vi.mock("@/lib/page-html", () => ({ savePageHtml: async ({ slug }: { slug: string }) => store.has(slug) }));
vi.mock("@/lib/timeline-write", () => ({
  saveTimeline: async (_spaceId: string, slug: string) => (store.has(slug) ? { version: 1, saved: 0 } : null),
}));
vi.mock("@/lib/wiki-pages", () => ({
  getWikiPage: async (_spaceId: string, path: string) => (store.has(path) ? { slug: path, title: "제목" } : null),
  wikiWriteNoticeOrNull: async () => null,
}));
vi.mock("@/lib/wiki-pages-write", () => ({
  updateWikiPage: async ({ slug }: { slug: string }) => (store.has(slug) ? { slug, version: 2 } : null),
  deleteWikiPage: async (_spaceId: string, path: string) => (store.has(path) ? { slug: path, version: 2 } : null),
  wikiPageErrorResponse: () => null,
}));

import * as page from "@/app/api/spaces/[spaceKey]/pages/[slug]/route";
import * as append from "@/app/api/spaces/[spaceKey]/pages/[slug]/append/route";
import * as html from "@/app/api/spaces/[spaceKey]/pages/[slug]/html/route";
import * as move from "@/app/api/spaces/[spaceKey]/pages/[slug]/move/route";
import * as replace from "@/app/api/spaces/[spaceKey]/pages/[slug]/replace/route";
import * as revert from "@/app/api/spaces/[spaceKey]/pages/[slug]/revert/route";
import * as revisions from "@/app/api/spaces/[spaceKey]/pages/[slug]/revisions/route";
import * as timeline from "@/app/api/spaces/[spaceKey]/pages/[slug]/timeline/route";
import * as wikiPage from "@/app/api/spaces/[spaceKey]/wiki-pages/[slug]/route";

// Next 15는 route handler에 경로 인자를 "주소 토막을 한 번 디코딩한 값"으로 넘긴다
// (이 저장소의 15.5.20에서 next dev와 standalone 서버 모두 확인). 이 함수가 그 동작을 대신한다.
// 화면(page.tsx)의 params는 반대로 다시 인코딩된 값이라, 화면 쪽 decodeURIComponent는 그대로 둔다.
const paramOf = (urlSegment: string) => decodeURIComponent(urlSegment);

type Handler = (
  request: NextRequest,
  ctx: { params: Promise<{ spaceKey: string; slug: string }> },
) => Promise<Response>;

const send = (method: string, data: unknown) => ({ method, body: JSON.stringify(data) });

const routes: { name: string; handler: Handler; path: (segment: string) => string; init?: { method: string; body?: string } }[] = [
  { name: "GET pages/{slug}", handler: page.GET, path: s => `pages/${s}` },
  { name: "PUT pages/{slug}", handler: page.PUT, path: s => `pages/${s}`, init: send("PUT", { title: "제목", content: "본문" }) },
  { name: "DELETE pages/{slug}", handler: page.DELETE, path: s => `pages/${s}`, init: { method: "DELETE" } },
  { name: "GET pages/{slug}/revisions", handler: revisions.GET, path: s => `pages/${s}/revisions` },
  { name: "POST pages/{slug}/revert", handler: revert.POST, path: s => `pages/${s}/revert`, init: send("POST", { version: 1 }) },
  { name: "POST pages/{slug}/move", handler: move.POST, path: s => `pages/${s}/move`, init: send("POST", { parent: null }) },
  { name: "POST pages/{slug}/append", handler: append.POST, path: s => `pages/${s}/append`, init: send("POST", { content: "추가" }) },
  { name: "POST pages/{slug}/replace", handler: replace.POST, path: s => `pages/${s}/replace`, init: send("POST", { old_string: "a", new_string: "b" }) },
  { name: "PUT pages/{slug}/html", handler: html.PUT, path: s => `pages/${s}/html`, init: send("PUT", { html: "<p>본문</p>", baseVersion: 1 }) },
  { name: "PUT pages/{slug}/timeline", handler: timeline.PUT, path: s => `pages/${s}/timeline`, init: send("PUT", { version: 1, entries: [] }) },
  { name: "GET wiki-pages/{path}", handler: wikiPage.GET, path: s => `wiki-pages/${s}` },
  { name: "PUT wiki-pages/{path}", handler: wikiPage.PUT, path: s => `wiki-pages/${s}`, init: send("PUT", { title: "제목", content: "본문", expectedVersion: 1, sources: [] }) },
  { name: "DELETE wiki-pages/{path}", handler: wikiPage.DELETE, path: s => `wiki-pages/${s}?expectedVersion=1`, init: { method: "DELETE" } },
];

beforeEach(() => {
  store.existing.clear();
  store.asked.length = 0;
});

describe.each(routes)("$name", ({ handler, path, init }) => {
  // 주소 토막(urlSegment)으로 요청했을 때 핸들러가 내는 응답
  const request = (urlSegment: string) => handler(
    new NextRequest(`http://localhost/api/spaces/eng/${path(urlSegment)}`, init),
    { params: Promise.resolve({ spaceKey: "eng", slug: paramOf(urlSegment) }) },
  );
  const askedSlugs = () => [...new Set(store.asked)];

  it("한 번 인코딩한 한글 주소로 그 문서를 찾는다", async () => {
    store.existing.add("배포-가이드");
    const response = await request(encodeURIComponent("배포-가이드"));
    expect(response.status).toBe(200);
    expect(askedSlugs()).toEqual(["배포-가이드"]);
  });

  it("공백·특수문자가 든 주소도 글자 그대로 찾는다", async () => {
    const slug = "릴리스 노트 (v2) & FAQ+α";
    store.existing.add(slug);
    const response = await request(encodeURIComponent(slug));
    expect(response.status).toBe(200);
    expect(askedSlugs()).toEqual([slug]);
  });

  it("두 번 인코딩한 주소는 원래 문서로 풀리지 않는다", async () => {
    store.existing.add("배포-가이드");
    const encodedOnce = encodeURIComponent("배포-가이드");
    const response = await request(encodeURIComponent(encodedOnce));
    expect(response.status).toBe(404);
    expect(askedSlugs()).toEqual([encodedOnce]);
  });

  it("%가 깨진 채로 도착한 주소는 서버 오류가 아니라 없는 문서다", async () => {
    // 주소의 %25는 Next가 %로 풀어 준다. 핸들러가 받는 값은 "100%-완료"다.
    const response = await request("100%25-%EC%99%84%EB%A3%8C");
    expect(response.status).toBe(404);
    expect(askedSlugs()).toEqual(["100%-완료"]);
  });
});
