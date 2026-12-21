import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { login } from "./helpers";

const db = new PrismaClient();
test.afterAll(() => db.$disconnect());

test("넓은 화면에서 문서는 읽기 영역 가운데에 있고 목차는 그 오른쪽에 있으며, 좁은 화면에서는 접힌 목차로 소제목에 이동한다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const key = `toc-${randomUUID()}`;
  const space = await db.space.create({ data: { key, name: "목차 검증", visibility: "restricted" } });
  try {
    const title = "guide";
    const section = "서비스 장애가 발생했을 때 확인할 항목과 운영 담당자에게 연락하는 방법";
    const nested = "문서버전별접근권한변경이력을확인하는방법".repeat(3);
    const content = `## 운영 안내\n\n### ${section}\n\n##### ${nested}\n\n담당자에게 확인합니다.`;
    const pages = `/api/spaces/${key}/pages`;
    expect((await page.request.post(pages, { data: { title, content } })).status()).toBe(201);
    expect((await page.request.put(`${pages}/${title}`, {
      data: { title, content: `${content}\n\n연락망을 갱신했습니다.` },
    })).ok()).toBe(true);

    const path = `/s/${key}/${title}`;
    const toc = page.getByRole("navigation", { name: "문서 목차" });
    for (const route of [path, `${path}/history/1`]) {
      // 전체 화면: 문서는 왼쪽 메뉴를 뺀 읽기 영역의 가운데에 있고, 목차는 문서 바로 오른쪽 여백에 있다.
      for (const width of [1920, 1728, 1536]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(route);
        await expect(toc.getByRole("link", { name: section, exact: true })).toBeVisible();
        const area = (await page.locator(".shell__content").boundingBox())!;
        const body = (await page.locator(".document-body").boundingBox())!;
        const rail = (await toc.boundingBox())!;
        expect(Math.abs(body.x + body.width / 2 - (area.x + area.width / 2))).toBeLessThanOrEqual(1);
        expect(body.width).toBeCloseTo(704, 0);
        expect(rail.x - (body.x + body.width)).toBeCloseTo(32, 0);
        expect(rail.x + rail.width).toBeLessThanOrEqual(area.x + area.width);
        if (width >= 1728) expect(rail.width).toBeGreaterThanOrEqual(280);
        // 옆 목차는 본문(17px)보다 작은 13px로, 긴 목차가 한 화면에 더 많이 보이게 한다.
        await expect(toc.getByRole("link", { name: section, exact: true })).toHaveCSS("font-size", "13px");
      }

      // 여백이 목차보다 좁은 화면: 목차 폭을 지키고 문서가 왼쪽으로 옮겨 간다. 문서 폭은 그대로다.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(route);
      await expect(toc.getByRole("link", { name: section, exact: true })).toBeVisible();
      expect((await toc.boundingBox())!.width).toBeGreaterThanOrEqual(224);
      await expect(page.locator(".document-body")).toHaveCSS("width", "704px");

      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await toc.locator("summary").click();
        const panel = toc.locator(".disclosure__panel");
        // 접힌 목차는 손가락으로 누르는 화면에서도 쓰므로 14px를 유지한다.
        await expect(toc.getByRole("link", { name: nested, exact: true })).toHaveCSS("font-size", "14px");
        const panelBox = (await panel.boundingBox())!;
        const row = (await page.locator(".document-meta-row").boundingBox())!;
        expect(panelBox.x).toBeCloseTo(row.x, 0);
        expect(panelBox.width).toBeCloseTo(row.width, 0);
        expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width);
        expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
        await toc.getByRole("link", { name: nested, exact: true }).click();
        await expect(page.locator("article :target")).toContainText(nested);
        await expect(panel).toBeHidden();
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    const handle = await page.getByRole("separator", { name: "사이드바 너비 조절" }).boundingBox();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(480, handle!.y + handle!.height / 2);
    await page.mouse.up();
    await toc.locator("summary").click();
    const box = (await toc.locator(".disclosure__panel").boundingBox())!;
    const article = (await page.locator(".document-body").boundingBox())!;
    expect(box.width).toBeGreaterThan(304);
    expect(box.x).toBeGreaterThanOrEqual(article.x);
    expect(box.x + box.width).toBeLessThanOrEqual(article.x + article.width + 1);
  } finally {
    await db.space.delete({ where: { id: space.id } });
  }
});
