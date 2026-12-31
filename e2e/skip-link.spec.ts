import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("첫 Tab으로 나오는 링크를 누르면 스페이스 목록을 건너뛰고 본문으로 간다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `skip-${Date.now()}`;
  const content = `[본문 첫 링크](https://example.com)\n\n${"긴 문단입니다.\n\n".repeat(60)}`;
  expect((await page.request.post("/api/spaces/notice/pages", { data: { title, content } })).status()).toBe(201);
  const skip = page.getByRole("link", { name: "본문으로 건너뛰기" });
  try {
    for (const path of [`/s/notice/${title}`, `/s/notice/${title}/history`, "/s/notice", "/search?q=skip", "/me", "/groups", "/settings/tokens"]) {
      await page.goto(path);
      expect((await skip.boundingBox())!.width, path).toBeLessThanOrEqual(1);
      await page.keyboard.press("Tab");
      await expect(skip, path).toBeFocused();
      await expect(skip).toBeInViewport({ ratio: 1 });
      const box = (await skip.boundingBox())!;
      const logo = (await page.locator(".brand__word").boundingBox())!;
      expect(box.height).toBeGreaterThan(30);
      expect(box.x + box.width, "로고가 옆으로 삐져나오지 않는다").toBeGreaterThanOrEqual(logo.x + logo.width);
      await page.keyboard.press("Enter");
      await expect(page.locator("main"), path).toBeFocused();
      expect(new URL(page.url()).hash, path).toBe("");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("main")), path).toBe(true);
    }

    // 아래로 내려간 뒤에 눌러도 본문의 처음부터 보인다.
    await page.goto(`/s/notice/${title}`);
    await page.keyboard.press("End");
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(500);
    await skip.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeInViewport();
    await expect(page.locator("main")).toHaveCSS("outline-style", "none");
  } finally {
    await page.request.delete(`/api/spaces/notice/pages/${title}`);
  }
});
