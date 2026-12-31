import { expect, test, type Locator } from "@playwright/test";
import { login } from "./helpers";

// 글자가 시작하는 자리(줄마다)와 첫 줄의 가운데 높이
const lines = (item: Locator) => item.evaluate(el => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent!.trim()) node = walker.nextNode();
  const range = document.createRange();
  range.setStart(node!, node!.textContent!.search(/\S/));
  range.setEnd(node!, node!.textContent!.trimEnd().length);
  const rects = [...range.getClientRects()];
  return { left: rects.map(rect => rect.left), middle: rects[0].top + rects[0].height / 2 };
});

test("체크리스트는 점 없이 네모만 보이고 글자가 보통 목록과 나란하다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `checklist-${Date.now()}`;
  const long = "배포하기 전에 데이터베이스와 첨부파일을 모두 백업했는지 확인합니다. ".repeat(3).trim();
  const content = [
    "- 보통 점", `- [ ] ${long}`, "- [x] 공지 올리기", "  - [ ] 담당자 정하기", "  - 하위 점", "",
    "문단", "", "- [ ] 사이를 띈 첫째", "", "- [x] 사이를 띈 둘째", "", "문단", "", "1. [ ] 번호 첫째", "2. [x] 번호 둘째",
  ].join("\n");
  expect((await page.request.post("/api/spaces/notice/pages", { data: { title, content } })).status()).toBe(201);
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/s/notice/${title}`);
      const article = page.locator(".prose-wiki");
      const item = (text: string) => article.getByRole("listitem").filter({ hasText: text }).last();
      const dot = await lines(item("보통 점"));
      await expect(item("보통 점")).toHaveCSS("list-style-type", "disc");
      await expect(item("하위 점")).toHaveCSS("list-style-type", /disc|circle/);
      await expect(item("번호 첫째")).toHaveCSS("list-style-type", "decimal");
      for (const text of ["배포하기 전에", "담당자 정하기", "사이를 띈 첫째", "사이를 띈 둘째"]) {
        await expect(item(text)).toHaveCSS("list-style-type", "none");
        const label = await lines(item(text));
        const box = (await item(text).getByRole("checkbox").boundingBox())!;
        expect(Math.abs(box.y + box.height / 2 - label.middle), `${text} 높이 ${width}px`).toBeLessThan(1.5);
        expect(box.x + box.width, `${text} 겹침 ${width}px`).toBeLessThan(label.left[0]);
        const plain = text === "담당자 정하기" ? (await lines(item("하위 점"))).left[0] : dot.left[0];
        for (const left of label.left) expect(Math.abs(left - plain), `${text} 왼쪽 ${width}px`).toBeLessThan(1);
      }
      const size = async (text: string) => (await item(text).getByRole("checkbox").boundingBox())!.width;
      expect(await size("번호 첫째")).toBeCloseTo(await size("담당자 정하기"), 1);
      expect((await lines(item("배포하기 전에"))).left.length).toBeGreaterThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  } finally {
    await page.request.delete(`/api/spaces/notice/pages/${title}`);
  }
});
