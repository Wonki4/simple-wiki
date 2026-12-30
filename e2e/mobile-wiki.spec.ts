import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("모바일에서 문서 트리로 이동하고 긴 제목을 편집한다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "wiki-admin", "admin1234");
  await page.getByRole("button", { name: "위키 탐색 열기" }).click();
  const nav = page.getByRole("complementary", { name: "위키 탐색" });
  await nav.getByRole("link", { name: "엔지니어링" }).click();
  await expect(page.getByRole("heading", { name: "엔지니어링" })).toBeVisible();
  await expect(nav).toBeHidden();
  await page.getByRole("button", { name: "위키 탐색 열기" }).click();
  await nav.getByRole("link", { name: "새 문서" }).click();

  const title = page.getByRole("textbox", { name: "제목" });
  await title.fill("모바일 화면에서 여러 줄로 표시되는 엔지니어링 문서 편집 가이드");
  await expect(page.locator(".cm-content").first()).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await title.evaluate(el => el.clientHeight >= el.scrollHeight - 1)).toBe(true);
    await expect(page.getByRole("button", { name: "저장" })).toBeInViewport();
  }
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("link", { name: "취소" }).click();
  await expect(page).toHaveURL(/\/s\/eng$/);
  await page.getByRole("button", { name: "계정 메뉴" }).click();
  await expect(page.getByRole("button", { name: "로그아웃" })).toBeVisible();
});

test("모바일에서 표의 낱말이 쪼개지지 않고 넘치면 옆으로 민다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `mobile-table-${Date.now()}`;
  const content = [
    "| 단계 | 트래픽 | 지켜보는 시간 | 오류율 기준 | 응답 시간(p95) | 승인자 |", "| --- | ---: | ---: | ---: | ---: | --- |",
    "| 카나리 | 100% | 30분 | 0.10% 미만 | 320ms 미만 | 배포담당자 |", "", "표 다음 문단",
  ].join("\n");
  expect((await page.request.post("/api/spaces/notice/pages", { data: { title, content } })).status()).toBe(201);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, root] of [[`/s/notice/${title}`, "article"], [`/s/notice/${title}/edit`, ".live-editor"]]) {
    await page.goto(path);
    const table = page.locator(`${root} table`).first();
    await expect(table).toBeVisible();
    const broken = await table.evaluate(element => {
      const words: string[] = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of node.textContent!.matchAll(/[\p{L}\p{N}.%]+/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
          if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) words.push(match[0]);
        }
      }
      return words;
    });
    expect(broken, path).toEqual([]);
    // 표만 옆으로 밀리고 화면은 넘치지 않는다.
    expect(await table.evaluate(element => {
      let box: Element | null = element;
      while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement;
      return box && getComputedStyle(box).overflowX;
    }), path).toBe("auto");
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBe(390);
  }
});
