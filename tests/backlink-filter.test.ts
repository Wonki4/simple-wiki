import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ queryRaw: vi.fn(), findMany: vi.fn() }));
// 링크를 아직 적지 않은 문서만 있다.
vi.mock("@/lib/db", () => ({ prisma: {
  $queryRaw: db.queryRaw, pageLink: { findMany: async () => [] },
  page: { findMany: db.findMany, findFirst: async () => ({ id: "아무 문서" }), fields: {} },
} }));
vi.mock("@/lib/document-links", async (load) => {
  const actual = await load<typeof import("@/lib/document-links")>();
  return { ...actual, linkedPageSlugs: vi.fn(actual.linkedPageSlugs) };
});

import { linkedPageSlugs } from "@/lib/document-links";
import { getBacklinks } from "@/lib/wiki-link-destinations";

beforeEach(() => { db.queryRaw.mockReset(); db.findMany.mockReset(); vi.mocked(linkedPageSlugs).mockClear(); });

const slug = "배포-가이드";
const encoded = encodeURIComponent(slug);
const names = [
  { name: slug, slug, priority: 0 }, { name: "배포 가이드", slug, priority: 1 }, { name: "릴리스 절차", slug, priority: 2 },
  { name: "다른-문서", slug: "다른-문서", priority: 0 },
];

const linking = [
  "[[배포 가이드]]", "[[배포 가이드|안내]]", "[[배포 가이드#설치]]", "[[eng:배포 가이드]]", "[[릴리스 절차]]",
  "[[배포&#45;가이드]]", String.raw`[[배포\_가이드]]`, "| 문서 |\n| --- |\n| [[배포 가이드\\|안내]] |",
  `[절차](./${slug})`, `[절차](${slug})`, `[절차]( <${slug}> )`, `[절차](/s/eng/${slug}?mode=read#설치)`, `[절차](/s/eng/${slug}/)`,
  `[절차](/s/eng/${encoded})`, `[절차](/s/eng/${encoded.toLowerCase()})`, `[절차](/s/eng/배포-${encodeURIComponent("가")}이드)`,
  "[절차](./배포&#45;가이드)", "[절차](./배포&#x2d;가이드)", String.raw`[절차](./배포\-가이드)`,
  `[절차][ref]\n\n[ref]: ${slug}`, `[절차][ref]\n\n[ref]:\n  /s/eng/${encoded}`, `> [절차][ref]\n>\n> [ref]:\n> ${slug}`,
  `<http://localhost:3000/s/eng/${encoded}>`, `http://localhost:3000/s/eng/${slug} 참고`, `[![그림](a.png)](./${slug})`,
];
const unrelated = [
  "A & B는 100% 끝났다. 배포 가이드는 아직 없다.", `${slug}라고 이름만 적은 글 & 메모`, `[다음 판](./${slug}-2) &amp; 100%25`,
  `[[다른 문서#배포 가이드]] &lt;b&gt;`, String.raw`C:\-x 와 50% 할인`,
];

it("링크가 있을 수 없는 문서는 해석하지 않고, 어떤 표기로 건 링크도 빠뜨리지 않는다", async () => {
  const space = { id: "backlinks-filter", key: "eng" };
  const page = (content: string, i: number, kind: string) => ({ id: `${kind}-${i}`, slug: `${kind}-${i}`, title: content, kind: "document", content, space });
  db.queryRaw.mockResolvedValue(names);
  const pages = [
    ...linking.map((content, i) => page(content, i, "linking")), ...unrelated.map((content, i) => page(content, i, "unrelated")),
  ];
  db.findMany.mockImplementation(async ({ where }) => where.id ? pages.filter(p => where.id.in.includes(p.id)) : pages);
  expect((await getBacklinks(space, slug, [space])).map(p => p.title)).toEqual(linking);
  expect(vi.mocked(linkedPageSlugs).mock.calls.map(([content]) => content)).toEqual(linking);
});
