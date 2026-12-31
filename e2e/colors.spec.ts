import { PrismaClient } from "@prisma/client";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { login } from "./helpers";

const db = new PrismaClient();
test.afterAll(() => db.$disconnect());

const api = "/api/spaces/notice/pages";
const token = (page: Page, name: string) => page.evaluate((name) => {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = `var(${name})`;
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}, name);
const css = (locator: Locator, property: string) => locator.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), property);

async function create(page: Page, title: string, content: string) {
  const res = await page.request.post(api, { data: { title, content } });
  expect(res.status()).toBe(201);
  return (await res.json()).slug as string;
}
const remove = (slugs: string[]) => db.page.deleteMany({ where: { slug: { in: slugs }, space: { key: "notice" } } });

test("링크는 읽을 때, 편집할 때, 첨부파일 목록에서 같은 파랑이고 없는 문서는 빨강이다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const name = `링크 색 ${Date.now()}`;
  const slugs: string[] = [];
  try {
    const upload = await page.request.post("/api/spaces/notice/attachments", {
      multipart: { file: { name: `${name}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") } },
    });
    const { url } = await upload.json();
    slugs.push(await create(page, `${name} 점검표`, "점검 항목"));
    const slug = await create(page, name, `자세한 항목은 [[${name} 점검표]]에 있습니다. [[${name} 신청]]도 참고하세요. [자료](${url})\n\n끝 문단`);
    slugs.push(slug);
    const path = `/s/notice/${encodeURIComponent(slug)}`;

    await page.goto(path);
    const [link, danger] = [await token(page, "--link"), await token(page, "--danger")];
    const read = page.locator(".prose-wiki");
    await expect(read.getByRole("link", { name: `${name} 점검표` })).toHaveCSS("color", link);
    const missing = read.getByRole("link", { name: `${name} 신청` });
    await expect(missing).toHaveCSS("color", danger);
    await expect(missing).toHaveCSS("text-decoration-color", danger);

    await page.goto(`${path}/edit`);
    const edit = page.locator(".live-editor");
    await expect(edit.getByText(`${name} 점검표`)).toHaveCSS("color", link);
    await expect(edit.getByText("자료", { exact: true })).toHaveCSS("color", link);
    await expect(edit.getByText(`${name} 신청`)).toHaveCSS("color", danger);
    await expect(edit.getByText(`${name} 신청`)).toHaveCSS("text-decoration-style", "dotted");

    await page.goto(`/s/notice/-/attachments?filename=${encodeURIComponent(name)}`);
    await expect(page.locator("main").getByRole("link", { name, exact: true })).toHaveCSS("color", link);
  } finally {
    await remove(slugs);
  }
});

test("막힌 일은 빨강으로, 알아 둘 일은 주황으로 알린다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `안내 색 ${Date.now()}`;
  const slug = await create(page, title, "처음 글");
  const path = `/s/notice/${encodeURIComponent(slug)}`;
  try {
    const saved = await page.request.put(`${api}/${encodeURIComponent(slug)}/html`, { data: { html: "<p>보고서</p>", baseVersion: 1 } });
    expect(saved.ok()).toBe(true);
    const edited = await page.request.put(`${api}/${encodeURIComponent(slug)}`, { data: { title, content: "고친 글", expectedVersion: 1 } });
    expect(edited.ok()).toBe(true);
    await page.goto(`${path}/html`);
    const notice = page.getByRole("status").filter({ hasText: "기준으로 만들었습니다" });
    await expect(notice).toBeVisible();
    const plain = await css(notice, "background-color");

    await page.goto(`${path}/edit`);
    await page.locator(".live-editor .cm-content").click();
    await page.keyboard.type("더 쓴 글");
    expect((await page.request.delete(`${api}/${encodeURIComponent(slug)}`)).ok()).toBe(true);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    const failure = page.getByRole("alert").filter({ hasText: "저장할 수 없습니다" });
    await expect(failure).toHaveCSS("border-top-color", await token(page, "--danger-border"));
    expect(await css(failure, "background-color")).not.toBe(plain);
  } finally {
    await remove([slug]);
  }
});

test("키보드로 옮겨 간 자리는 진한 테두리로 보인다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  await page.goto("/s/notice");
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveCSS("outline-color", await token(page, "--accent"));
});

test("지금 보는 곳은 연한 주황, 주요 단추는 링크와 같은 계열의 파랑이다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `고른 자리 ${Date.now()}`;
  const slug = await create(page, title, "본문");
  const path = `/s/notice/${encodeURIComponent(slug)}`;
  try {
    await page.goto(path);
    const [here, primary, brand] = [await token(page, "--accent-soft"), await token(page, "--primary"), await token(page, "--brand")];
    await expect(page.locator(".brand__badge")).toHaveCSS("background-color", brand);
    const spaceRow = page.locator(".lnb__space-row").getByRole("link", { name: "공지사항" });
    const documentRow = page.locator(".lnb__docs").getByRole("link", { name: title });
    for (const row of [spaceRow, documentRow]) {
      await expect(row).toHaveCSS("background-color", here);
      await row.hover();
      await page.waitForTimeout(200);
      await expect(row).toHaveCSS("background-color", here);
    }

    await page.goto(`${path}/edit`);
    const [save, cancel] = [page.getByRole("button", { name: "저장", exact: true }), page.getByRole("link", { name: "취소" })];
    await expect(save).toHaveCSS("background-color", primary);
    const middle = (locator: Locator) => locator.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const { top, height } = range.getBoundingClientRect();
      return top + height / 2;
    });
    expect(Math.abs(await middle(save) - await middle(cancel))).toBeLessThanOrEqual(0.5);

    await page.goto("/s/notice/-/timeline");
    await expect(page.getByRole("navigation", { name: "조회 기간" }).locator("[aria-current]")).toHaveCSS("background-color", here);
  } finally {
    await remove([slug]);
  }
});

// 코드와 입력칸 밖에서 고정폭 글꼴로 그려지는 한글. 영문용 글꼴의 넓은 공백이 끼어 띄어쓰기가 벌어진다.
const monospacedHangul = (page: Page) => page.evaluate(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode.nodeValue!.trim();
    const parent = walker.currentNode.parentElement!;
    if (!/[가-힣]/.test(text) || parent.closest("code, pre, script, style, textarea")) continue;
    if (/^"?IBM Plex Mono/.test(getComputedStyle(parent).fontFamily)) texts.push(`${decodeURIComponent(location.pathname)}: ${text}`);
  }
  return texts;
});

test("작은 한글 글자에 영문용 고정폭 글꼴을 섞지 않는다", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "로그인" })).toBeVisible();
  const found = await monospacedHangul(page);
  await login(page, "wiki-admin", "admin1234");
  const name = `글꼴 ${Date.now()}`;
  const slugs = [await create(page, `${name} 상위`, `[[${name} 없는 문서]]`)];
  try {
    slugs.push(await create(page, `${name} 삭제`, "지운 글"));
    expect((await page.request.delete(`${api}/${encodeURIComponent(slugs[1])}`)).ok()).toBe(true);
    const upload = await page.request.post("/api/spaces/notice/attachments", {
      multipart: { file: { name: `${name}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") } },
    });
    expect(upload.ok()).toBe(true);
    const parent = await db.page.findFirstOrThrow({ where: { slug: slugs[0], space: { key: "notice" } } });
    await db.comment.create({ data: { pageId: parent.id, authorId: parent.createdById, body: "댓글" } });
    const written = await page.request.post("/api/spaces/notice/wiki-pages", {
      data: { title: `${name} 정리`, content: `[[${name} 상위]]를 정리한 글`, expectedVersion: 0, sources: [{ slug: slugs[0], version: 1 }] },
    });
    expect(written.status(), await written.text()).toBe(201);
    const wiki = (await written.json()).slug as string;
    slugs.push(`wiki-${wiki}`);

    const [doc, home] = [`/s/notice/${encodeURIComponent(slugs[0])}`, "/s/notice"];
    for (const path of ["/", home, doc, `${doc}/edit`, `${doc}/history`, `${home}/new?parent=${encodeURIComponent(slugs[0])}`,
      `${home}/-/attachments`, `${home}/-/trash`, `${home}/-/timeline`, `${home}/-/broken-links`, `${home}/-/orphan-pages`,
      `${home}/-/answer-reports`, `${home}/-/llm-wiki`, `${home}/-/llm-wiki/${encodeURIComponent(wiki)}`,
      `${home}/settings`, "/settings/tokens", "/groups", "/spaces/trash", "/search?q=글꼴"]) {
      const response = await page.goto(path);
      expect(response!.status(), path).toBe(200);
      await expect(page.locator("main")).toBeVisible();
      found.push(...await monospacedHangul(page));
    }
    expect(found).toEqual([]);
  } finally {
    await remove(slugs);
  }
});
