import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "../src/lib/db";
import { movePageInSpace } from "../src/lib/pages";
import { searchPages } from "../src/lib/search";

// DB만 쓰는 테스트다. 서버와 로그인이 필요 없다.
test.afterAll(() => prisma.$disconnect());

const FIRST = new Date("2026-01-05T01:00:00.000Z");
const SECOND = new Date("2026-03-10T02:00:00.000Z");
const user = "search-date";

async function withSpace(run: (spaceId: string) => Promise<void>) {
  const space = await prisma.space.create({ data: { key: `search-date-${randomUUID()}`, name: "검색 날짜 검사", visibility: "restricted" } });
  try {
    await run(space.id);
  } finally {
    await prisma.space.delete({ where: { id: space.id } });
  }
}

function createPage(spaceId: string, slug: string, versions: Date[]) {
  return prisma.page.create({ data: {
    spaceId, slug, title: slug, content: "배포 절차", createdById: user, updatedById: user,
    version: versions.length || 1, updatedAt: versions.at(-1) ?? FIRST,
    revisions: { create: versions.map((createdAt, i) => ({ version: i + 1, title: slug, content: "배포 절차", authorId: user, createdAt })) },
  } });
}

const dates = async (spaceId: string) =>
  Object.fromEntries((await searchPages("배포", [spaceId])).results.map(r => [r.slug, r.updatedAt]));

test("검색 결과에 내용을 마지막으로 고친 때가 나온다", async () => {
  await withSpace(async spaceId => {
    await createPage(spaceId, "한-번-쓴-문서", [FIRST]);
    await createPage(spaceId, "고친-문서", [FIRST, SECOND]);
    await createPage(spaceId, "이력이-없는-문서", []);
    expect(await dates(spaceId)).toEqual({ "한-번-쓴-문서": FIRST, "고친-문서": SECOND, "이력이-없는-문서": FIRST });
  });
});

// 예전에는 문서를 옮기기만 해도 updatedAt이 옮긴 때로 바뀌었다. 그렇게 남은 문서도 최근 문서로 보이면 안 된다.
test("내용을 고치지 않고 updatedAt만 바뀐 문서는 고친 날짜가 그대로다", async () => {
  await withSpace(async spaceId => {
    const page = await createPage(spaceId, "옮긴-문서", [FIRST]);
    await prisma.page.update({ where: { id: page.id }, data: { updatedAt: new Date() } });
    expect(await dates(spaceId)).toEqual({ "옮긴-문서": FIRST });
  });
});

test("문서를 옮겨도 마지막 수정 날짜는 바뀌지 않는다", async () => {
  await withSpace(async spaceId => {
    const parent = await createPage(spaceId, "상위", [FIRST]);
    const child = await createPage(spaceId, "하위", [FIRST, SECOND]);
    expect(await movePageInSpace({ spaceId, slug: "하위", parentSlug: "상위" })).toEqual({ ok: true });
    const moved = await prisma.page.findUniqueOrThrow({ where: { id: child.id } });
    expect({ parentId: moved.parentId, updatedAt: moved.updatedAt }).toEqual({ parentId: parent.id, updatedAt: SECOND });
  });
});
