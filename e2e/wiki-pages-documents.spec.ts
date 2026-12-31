import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

async function issue(db: PrismaClient, userId: string, spaceId: string, readOnly: boolean) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: readOnly ? "읽기" : "쓰기", readOnly, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

test("문서 목록·링크 자동완성·링크 해석은 LLM Wiki 페이지를 제목으로 찾지 않고, 검색은 종류를 알려준다", async ({ page, request }) => {
  const db = new PrismaClient();
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `wikipages-${randomUUID()}`, name: "위키 페이지 구분", visibility: "restricted" } });
  const api = `/api/spaces/${space.key}`;
  try {
    await db.user.create({ data: { id: userId, name: "편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
    const write = await issue(db, userId, space.id, false);
    const read = await issue(db, userId, space.id, true);

    const source = await request.post(`${api}/pages`, { headers: write, data: { title: "장애 대응 절차", content: "장애 대응은 당번이 맡는다." } });
    expect(source.status()).toBe(201);
    const content = "장애 대응 위키 페이지 본문은 [[장애 대응 절차]]를 인용한다.";
    await db.page.create({ data: {
      spaceId: space.id, slug: "wiki-장애-대응", title: "장애 대응", content, kind: "wiki",
      createdById: userId, updatedById: userId,
      revisions: { create: { version: 1, title: "장애 대응", content, authorId: userId, source: "web" } },
    } });

    const list = await (await request.get(`${api}/pages`, { headers: read })).json();
    expect(JSON.stringify(list)).toContain("장애-대응-절차");
    expect(JSON.stringify(list)).not.toContain("wiki-장애-대응");
    const links = await (await request.get(`${api}/wiki-links?q=${encodeURIComponent("장애")}`, { headers: read })).json();
    expect(JSON.stringify(links)).toContain("장애-대응-절차");
    expect(JSON.stringify(links)).not.toContain("wiki-장애-대응");
    const search = await (await request.get(`/api/search?q=${encodeURIComponent("장애 대응")}&space=${space.key}`, { headers: read })).json();
    expect(search.results.find((r: { slug: string }) => r.slug === "wiki-장애-대응").kind).toBe("wiki");
    expect(search.results.find((r: { slug: string }) => r.slug === "장애-대응-절차").kind).toBe("document");

    // 제목으로는 위키 페이지에 닿지 않고, wiki/ 경로로는 닿는다
    const doc = await request.post(`${api}/pages`, { headers: write, data: { title: "링크 확인", content: "[[장애 대응]] [[wiki/장애 대응]]" } });
    expect(doc.status()).toBe(201);
    const rows = await db.pageLink.findMany({ where: { fromPage: { slug: "링크-확인", spaceId: space.id } }, select: { toSlug: true } });
    expect(rows.map(r => r.toSlug).sort()).toEqual(["wiki-장애-대응", "장애-대응"].sort());

    await login(page, "wiki-admin", "admin1234");
    await page.goto(`/s/${space.key}`);
    await expect(page.getByRole("link", { name: "장애 대응 절차" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "장애 대응", exact: true })).toHaveCount(0);
    await page.goto(`/s/${space.key}/링크-확인`);
    await expect(page.getByRole("link", { name: "장애 대응 절차" }).first()).toBeVisible();
    // [[wiki/장애 대응]]은 접두사 없이 "장애 대응"으로 보이고 위키 페이지 주소로, [[장애 대응]]은 없는 문서 만들기 링크로 이어진다
    await expect(page.getByRole("link", { name: "장애 대응", exact: true })).toHaveCount(2);
    await expect(page.locator(`a.wiki-link[href$="${encodeURIComponent("wiki-장애-대응")}"]`)).toHaveText("장애 대응");
    await expect(page.locator("a.wiki-link-missing")).toHaveCount(1);
    await expect(page.locator("a.wiki-link:not(.wiki-link-missing)")).toHaveCount(1);

    // 위키 페이지만 링크한 문서는 여전히 링크되지 않은 문서다
    await page.goto(`/s/${space.key}/-/orphan-pages`);
    const orphans = page.locator("main .recent-list a");
    await expect(orphans.filter({ hasText: "장애 대응 절차" })).toHaveCount(1);
    await expect(orphans.filter({ hasText: "링크 확인" })).toHaveCount(1);
    await expect(orphans).toHaveCount(2);
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});
