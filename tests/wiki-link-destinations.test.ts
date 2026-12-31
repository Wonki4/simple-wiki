import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ queryRaw: vi.fn(), findMany: vi.fn(), links: vi.fn() }));
// 모든 문서의 링크를 적어 둔 상태다.
vi.mock("@/lib/db", () => ({ prisma: {
  $queryRaw: db.queryRaw, pageLink: { findMany: db.links },
  page: { findMany: db.findMany, findFirst: async () => null, fields: {} },
} }));

import {
  getBacklinks, getWikiDestinations, invalidateBacklinks, invalidateWikiNames, resolveWikiNames,
} from "@/lib/wiki-link-destinations";

beforeEach(() => { vi.useFakeTimers(); db.queryRaw.mockReset(); db.findMany.mockReset(); db.links.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

const name = (slug: string) => ({ name: slug, slug, priority: 0 });

it("같은 이름이면 고정 주소, 현재 제목, 이전 제목 순서로 찾고 동순위의 모호한 이름은 제외한다", () => {
  const names = [
    { name: "고정", slug: "고정", priority: 0 },
    { name: "고정", slug: "다른", priority: 1 },
    { name: "최근", slug: "다른", priority: 1 },
    { name: "최근", slug: "고정", priority: 2 },
    { name: "공유", slug: "다른", priority: 2 },
    { name: "공유", slug: "고정", priority: 2 },
    { name: "옛 이름", slug: "고정", priority: 2 },
  ];
  const expected = new Map([["고정", "고정"], ["최근", "다른"], ["옛-이름", "고정"]]);
  expect(resolveWikiNames(names)).toEqual(expected);
  expect(resolveWikiNames(names.reverse())).toEqual(expected);
});

// 캐시는 프로세스에 하나라서 테스트마다 다른 스페이스 id를 쓴다.
it("이름 목록은 60초가 지나면 첫 호출부터 DB를 다시 읽는다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]);
  expect([...await getWikiDestinations("names-expire")]).toEqual([["가이드", "가이드"]]);
  db.queryRaw.mockResolvedValueOnce([name("가이드"), name("새-문서")]);
  vi.advanceTimersByTime(59_000);
  expect([...await getWikiDestinations("names-expire")]).toEqual([["가이드", "가이드"]]);
  vi.advanceTimersByTime(2_000);
  expect([...await getWikiDestinations("names-expire")]).toEqual([["가이드", "가이드"], ["새-문서", "새-문서"]]);
});

it("문서를 만들거나 지운 스페이스의 이름 목록은 바로 다시 읽는다", async () => {
  db.queryRaw.mockResolvedValueOnce([name("가이드")]).mockResolvedValueOnce([name("다른-스페이스")]);
  await getWikiDestinations("names-written");
  await getWikiDestinations("names-untouched");
  db.queryRaw.mockResolvedValueOnce([name("가이드"), name("새-문서")]);
  invalidateWikiNames("names-written");
  expect([...await getWikiDestinations("names-written")]).toEqual([["가이드", "가이드"], ["새-문서", "새-문서"]]);
  expect([...await getWikiDestinations("names-untouched")]).toEqual([["다른-스페이스", "다른-스페이스"]]);
});

const memo = { slug: "인사-메모", title: "인사 메모", kind: "document", space: { key: "eng" } };
const link = (spaceId: string, unlessName: string | null = null) => ({ fromPageId: "memo", unlessName, fromPage: { spaceId } });
const linked = [{ title: "인사 메모", slug: "인사-메모", kind: "document", spaceKey: "eng" }];

it("휴지통에 간 문서는 60초가 지나면 첫 호출부터 백링크에서 빠진다", async () => {
  const space = { id: "backlinks-expire", key: "eng" };
  db.queryRaw.mockResolvedValue([name("대상"), name("인사-메모")]);
  db.links.mockResolvedValueOnce([link(space.id)]);
  db.findMany.mockResolvedValue([memo]);
  expect(await getBacklinks(space, "대상", [space])).toEqual(linked);
  db.links.mockResolvedValueOnce([]);
  vi.advanceTimersByTime(61_000);
  expect(await getBacklinks(space, "대상", [space])).toEqual([]);
});

it("문서를 쓰거나 지우면 백링크를 바로 다시 찾는다", async () => {
  const space = { id: "backlinks-written", key: "eng" };
  db.queryRaw.mockResolvedValue([name("대상"), name("인사-메모")]);
  db.links.mockResolvedValueOnce([link(space.id)]);
  db.findMany.mockResolvedValue([memo]);
  expect(await getBacklinks(space, "대상", [space])).toEqual(linked);
  db.links.mockResolvedValueOnce([]);
  expect(await getBacklinks(space, "대상", [space])).toEqual(linked);
  invalidateBacklinks();
  expect(await getBacklinks(space, "대상", [space])).toEqual([]);
});

it("링크를 모두 적어 둔 뒤에는 어느 문서의 본문도 읽지 않는다", async () => {
  const space = { id: "backlinks-recorded", key: "eng" };
  db.queryRaw.mockResolvedValue([name("대상"), name("인사-메모")]);
  db.links.mockResolvedValue([link(space.id)]);
  db.findMany.mockResolvedValue([memo]);
  expect(await getBacklinks(space, "대상", [space])).toEqual(linked);
  expect(db.findMany).toHaveBeenCalledTimes(1);
  expect(db.findMany.mock.calls[0][0].select).not.toHaveProperty("content");
});
