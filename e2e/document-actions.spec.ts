import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

const db = new PrismaClient();
test.afterAll(() => db.$disconnect());

async function inSpace(run: (space: { key: string; url: string; create: (title: string, parent?: string) => Promise<string> }) => Promise<void>, page: Page) {
  const key = `act-${randomUUID().slice(0, 8)}`;
  await login(page, "wiki-admin", "admin1234");
  await db.space.create({ data: { key, name: "문서 정리 시험", visibility: "organization" } });
  try {
    await run({
      key, url: `/s/${key}`,
      create: async (title, parent) => {
        const res = await page.request.post(`/api/spaces/${key}/pages`, { data: { title, content: "본문", parent } });
        expect(res.status()).toBe(201);
        return (await res.json()).slug;
      },
    });
  } finally {
    await db.space.deleteMany({ where: { key } });
  }
}
const at = (space: { url: string }, slug: string) => `${space.url}/${encodeURIComponent(slug)}`;
const done = (page: Page) => page.getByRole("status").filter({ hasText: "옮겼습니다" });

test("옮길 위치를 이름으로 찾아 옮기고, 옮겼다고 한 번만 알려 준다", async ({ page }) => {
  await inSpace(async space => {
    const deploy = await space.create("배포");
    const steps = await space.create("배포 절차", deploy);
    await space.create("긴급 Deploy 승인", steps);
    await space.create("네트워크");
    const doc = await space.create("장애 대응 연락망");
    await space.create("배포 연락망 하위", doc);
    const parentSlug = async () => {
      const { pages } = await (await page.request.get(`/api/spaces/${space.key}/pages`)).json();
      return pages.find((p: { slug: string }) => p.slug === doc).parentSlug;
    };

    await page.goto(at(space, doc));
    const menu = page.getByRole("button", { name: "문서 더보기" });
    const move = page.locator("details.move");
    const targets = move.locator('button[name="parent"]');
    await menu.click();
    await move.locator("summary").click();
    // 아무것도 쓰지 않으면 문서 전체가 트리 순서로 보인다. 자기 자신과 하위 문서로는 옮길 수 없다.
    await expect(targets).toHaveText(["(최상위)", "네트워크", "배포", "배포 절차", "긴급 Deploy 승인"]);

    const find = move.getByRole("textbox", { name: "옮길 위치 검색" });
    await find.fill("  배포 ");
    await expect(targets).toHaveText([/^배포\s*최상위 문서$/, /^배포 절차\s*배포$/]);
    await find.fill("deploy");
    await expect(targets).toHaveText([/^긴급 Deploy 승인\s*배포 › 배포 절차$/]);
    await find.fill("없는 이름");
    await expect(move).toContainText("일치하는 문서 없음");
    await expect(targets).toHaveCount(0);

    // 검색칸에서 Enter를 눌러도 첫 번째 위치로 옮겨지지 않는다.
    await find.fill("절차");
    let posts = 0;
    page.on("request", r => { if (r.method() === "POST") posts++; });
    await find.press("Enter");
    await page.waitForTimeout(500);
    expect(posts).toBe(0);
    expect(await parentSlug()).toBeNull();

    await targets.filter({ hasText: "배포 절차" }).click();
    await expect(done(page)).toHaveText("문서를 ‘배포 절차’ 아래로 옮겼습니다.");
    expect(await parentSlug()).toBe(steps);
    // 메뉴는 닫히고, 왼쪽 목록에서도 옮긴 자리에 있다.
    await expect(move).toBeHidden();
    const row = page.locator(".lnb__row").filter({ hasText: "장애 대응 연락망" });
    await expect(row).toHaveCSS("padding-left", "24px");

    // 이 주소를 복사해 보내도 받은 사람에게 옮겼다는 말이 나오지 않는다.
    await expect(page).toHaveURL(at(space, doc));
    await page.reload();
    await expect(page.getByRole("heading", { name: "장애 대응 연락망", exact: true })).toBeVisible();
    await expect(done(page)).toHaveCount(0);

    await menu.click();
    await move.locator("summary").click();
    await expect(find).toHaveValue("");
    await targets.filter({ hasText: "(최상위)" }).click();
    await expect(done(page)).toHaveText("문서를 최상위로 옮겼습니다.");
    expect(await parentSlug()).toBeNull();

    // 이어서 다시 옮겨도 새 위치를 말하고, 그 자리에서 댓글도 쓸 수 있다.
    await menu.click();
    await move.locator("summary").click();
    await targets.filter({ hasText: "네트워크" }).click();
    await expect(done(page)).toHaveText("문서를 ‘네트워크’ 아래로 옮겼습니다.");
    await page.getByPlaceholder("댓글을 남겨보세요").fill("옮긴 뒤 댓글");
    await page.getByRole("button", { name: "댓글 작성" }).click();
    await expect(page.locator("main").getByText("옮긴 뒤 댓글", { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("댓글을 남겨보세요")).toHaveValue("");
  }, page);
});

test("문서를 삭제하면 휴지통으로 옮겼다고 알려 주고 휴지통을 열어 준다", async ({ page }) => {
  await inSpace(async space => {
    await space.create("남는 문서");
    const doc = await space.create("지울 문서");
    await page.goto(at(space, doc));
    await page.getByRole("button", { name: "문서 더보기" }).click();
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(done(page)).toHaveText(/^문서를 휴지통으로 옮겼습니다\.\s*휴지통 보기$/);
    await expect(page.locator("main .recent-list a")).toHaveCount(1);
    await expect(page).toHaveURL(space.url);
    await done(page).getByRole("link", { name: "휴지통 보기" }).click();
    await expect(page.locator(".trash-list li")).toContainText("지울 문서");

    await page.goto(space.url);
    await expect(page.getByRole("heading", { name: "최근 수정한 문서" })).toBeVisible();
    await expect(done(page)).toHaveCount(0);
  }, page);
});

test("스페이스 홈은 최근 수정한 문서 20개만 보여 주고 나머지는 왼쪽 목록에서 연다", async ({ page }) => {
  await inSpace(async space => {
    const { id } = await db.space.findUniqueOrThrow({ where: { key: space.key } });
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));
    await db.page.createMany({
      data: Array.from({ length: 23 }, (_, n) => ({
        spaceId: id, slug: `doc-${n}`, title: `문서 ${n}`, content: "", createdById: "test", updatedById: "test", updatedAt: day(n),
      })),
    });
    await page.goto(space.url);
    await expect(page.locator("main .recent-list a span")).toHaveText(Array.from({ length: 20 }, (_, n) => `문서 ${22 - n}`));
    await page.locator(".lnb__docs").getByRole("link", { name: "문서 0", exact: true }).click();
    await expect(page.getByRole("heading", { name: "문서 0", exact: true })).toBeVisible();
  }, page);
});
