import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

// 저장된 문서 둘. 하나는 원문 문서, 하나는 LLM Wiki 페이지다.
const rows = vi.hoisted(() => ({
  "배포-회의록": { id: "p1", slug: "배포-회의록", title: "배포 회의록", content: "본문", version: 2, updatedAt: new Date(0), kind: "document" },
  "wiki-배포-롤백": { id: "p2", slug: "wiki-배포-롤백", title: "배포 롤백", content: "정리", version: 3, updatedAt: new Date(0), kind: "wiki" },
}) as Record<string, Record<string, unknown>>);

vi.mock("@/lib/api-auth", () => ({
  requireApiSpaceRole: async () => ({
    ok: true, actor: { userId: "u1" }, space: { id: "space-1", key: "eng", name: "엔지니어링" }, role: "viewer",
  }),
  editSource: () => ({ source: "api", viaLabel: null }),
}));
// 실제 Prisma처럼 select에 적힌 항목만 돌려준다. route가 kind를 고르지 않으면 응답에 kind가 없다.
vi.mock("@/lib/db", () => ({
  prisma: {
    page: {
      findUnique: async ({ where, select }: { where: { spaceId_slug: { slug: string } }; select: Record<string, boolean> }) => {
        const row = rows[where.spaceId_slug.slug];
        return row ? Object.fromEntries(Object.keys(select).map(k => [k, row[k]])) : null;
      },
      findFirst: async () => null,
    },
    pageRevision: {
      findUnique: async () => ({ version: 1, title: "옛 제목", content: "옛 본문", source: "web", viaLabel: null, createdAt: new Date(0) }),
    },
  },
}));
vi.mock("@/lib/pages", () => ({ updatePageInSpace: async () => ({ found: false }) }));
vi.mock("@/lib/page-trash", () => ({ deletePageInSpace: async () => null }));
vi.mock("@/lib/wiki-pages", () => ({ wikiWriteNoticeOrNull: async () => null }));

import { GET } from "@/app/api/spaces/[spaceKey]/pages/[slug]/route";

const get = async (slug: string, qs = "") => {
  const res = await GET(
    new NextRequest(`http://wiki.test/api/spaces/eng/pages/${encodeURIComponent(slug)}${qs}`),
    { params: Promise.resolve({ spaceKey: "eng", slug }) },
  );
  expect(res.status).toBe(200);
  return res.json();
};

it("문서 읽기 응답이 문서인지 LLM Wiki 페이지인지 알려 준다", async () => {
  expect(await get("배포-회의록")).toMatchObject({ slug: "배포-회의록", version: 2, kind: "document" });
  expect(await get("wiki-배포-롤백")).toMatchObject({ slug: "wiki-배포-롤백", version: 3, kind: "wiki" });
  expect(await get("wiki-배포-롤백", "?version=1")).toMatchObject({ version: 1, title: "옛 제목", kind: "wiki" });
});
