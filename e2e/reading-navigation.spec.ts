import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const pages = "/api/spaces/notice/pages";

test("이름을 여러 번 바꾼 문서의 링크와 백링크가 현재 본문과 과거 버전에서 일치한다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const original = `guide-${Date.now()}`;
  const middle = `${original}-middle`;
  const latest = `${original}-latest`;
  const source = `${original}-references`;
  const aliasOnly = `${original}-alias-only`;
  const example = `${original}-examples`;
  const body = `[[${original}|처음]] [[${middle}|중간]] [[${latest}|현재]]`;
  const documents = [
    [original, "대상"],
    [source, body],
    [aliasOnly, `[[${middle}]]`],
    [example, `~~~\n[[${original}]]\n~~~\n\n\`[[${latest}]]\``],
  ];
  for (const [title, content] of documents) {
    expect((await page.request.post(pages, { data: { title, content } })).status()).toBe(201);
  }
  await page.goto(`/s/notice/${source}`);
  await expect(page.locator("article a.wiki-link-missing")).toHaveCount(2);
  for (const title of [middle, latest]) {
    expect((await page.request.put(`${pages}/${original}`, { data: { title, content: "대상" } })).ok()).toBe(true);
  }
  await page.reload();
  await expect(page.locator("article a.wiki-link-missing")).toHaveCount(0);
  expect((await page.request.put(`${pages}/${source}`, { data: { title: source, content: `${body}\n\n최신` } })).ok()).toBe(true);
  for (const path of [`/s/notice/${source}`, `/s/notice/${source}/history/1`]) {
    await page.goto(path);
    for (const label of ["처음", "중간", "현재"]) {
      await expect(page.locator("article").getByRole("link", { name: label, exact: true })).toHaveAttribute("href", `/s/notice/${original}`);
    }
  }
  await page.locator("article").getByRole("link", { name: "현재" }).click();
  await expect(page.getByRole("heading", { name: latest, exact: true })).toBeVisible();
  const backlinks = page.getByRole("complementary").filter({ hasText: "이 페이지를 링크한 문서" });
  await expect(backlinks.getByRole("link")).toHaveText([aliasOnly, source]);
});

test("모바일 목차에서 같은 이름의 소제목을 구분해 공유하고 첨부 원본을 연다", async ({ page, context }) => {
  await login(page, "wiki-admin", "admin1234");
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost:3000" });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
  const uploaded = await page.request.post("/api/spaces/notice/attachments", {
    multipart: { file: { name: "guide.png", mimeType: "image/png", buffer: png } },
  });
  expect(uploaded.ok()).toBe(true);
  const { url } = await uploaded.json();
  const title = `reading-${Date.now()}`;
  expect((await page.request.post(pages, { data: {
    title, content: `## 설치\n\n앞 문단\n\n### 설치\n\n![설치 화면](${url})`,
  } })).status()).toBe(201);
  await page.goto(`/s/notice/${title}`);
  const toc = page.getByRole("navigation", { name: "문서 목차" });
  await toc.locator("summary").click();
  await toc.getByRole("link", { name: "설치", exact: true }).nth(1).click();
  const sectionUrl = page.url();
  expect(decodeURI(sectionUrl)).toMatch(/#section-설치-2$/);
  await page.getByRole("link", { name: "설치 링크 복사" }).nth(1).click();
  await expect(page.getByText("소제목 링크를 복사했습니다.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sectionUrl);
  await page.reload();
  await expect(page.locator(":target")).toHaveAttribute("id", "section-설치-2");
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "설치 화면 원본 보기" }).click();
  const original = await popup;
  await expect(original).toHaveURL(url);
  await expect(original.locator("img")).toBeVisible();
});

test("긴 문서 목록에서 지금 보는 문서가 보이는 자리에 온다", async ({ page }) => {
  const db = new PrismaClient();
  const space = await db.space.create({ data: { key: `long-${Date.now()}`, name: "긴 목록" } });
  try {
    const by = { createdById: "fixture", updatedById: "fixture", spaceId: space.id };
    await db.page.createMany({ data: Array.from({ length: 80 }, (_, i) => {
      const n = String(i + 1).padStart(2, "0");
      return { ...by, slug: `문서-${n}`, title: `문서 ${n}`, content: i === 69 ? "[처음으로](./문서-01)" : "내용" };
    }) });
    await login(page, "wiki-admin", "admin1234");
    const nav = page.getByRole("complementary", { name: "위키 탐색" });
    const list = nav.locator(".lnb__docs-list");
    // 목록 안에서 잘리지 않고 다 보이는가
    const shown = (name: string) => expect.poll(() => nav.getByRole("link", { name, exact: true }).evaluate((link) => {
      const box = link.closest(".lnb__docs-list")!.getBoundingClientRect();
      const row = link.getBoundingClientRect();
      return row.height > 0 && row.top >= box.top && row.bottom <= box.bottom;
    }), name).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/s/${space.key}/문서-70`);
    await shown("문서 70");
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // 목록에 보이는 문서를 누르면 목록은 움직이지 않는다.
    const before = await list.evaluate(element => element.scrollTop);
    await nav.getByRole("link", { name: "문서 71", exact: true }).click();
    await expect(page.getByRole("heading", { name: "문서 71", exact: true })).toBeVisible();
    expect(await list.evaluate(element => element.scrollTop)).toBe(before);

    // 본문의 링크로 옮겨 가면 목록이 따라온다.
    await nav.getByRole("link", { name: "문서 70", exact: true }).click();
    await page.locator("article").getByRole("link", { name: "처음으로" }).click();
    await expect(page.getByRole("heading", { name: "문서 01", exact: true })).toBeVisible();
    await shown("문서 01");

    // 폰에서는 탐색을 열었을 때 맞춘다.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/s/${space.key}/문서-70`);
    await page.getByRole("button", { name: "위키 탐색 열기" }).click();
    await shown("문서 70");
  } finally {
    await db.space.delete({ where: { id: space.id } });
    await db.$disconnect();
  }
});

test("브라우저 탭 이름으로 문서와 화면을 구분하고, 읽을 수 없는 문서의 이름은 드러내지 않는다", async ({ page, browser }) => {
  await login(page, "wiki-admin", "admin1234");
  const title = `탭 이름 ${Date.now()}`;
  const created = await page.request.post("/api/spaces/eng/pages", { data: { title, content: "본문" } });
  const path = `/s/eng/${encodeURIComponent((await created.json()).slug)}`;
  const names: [string, string][] = [
    ["/s/eng", "엔지니어링 · simple-wiki"],
    [path, `${title} · 엔지니어링`],
    [`${path}/edit`, `${title} 편집 · 엔지니어링`],
    [`${path}/history`, `${title} 변경 이력 · 엔지니어링`],
    [`${path}/history/1`, `${title} v1 · 엔지니어링`],
    [`${path}/html`, `${title} HTML · 엔지니어링`],
    ["/s/eng/new", "새 문서 · 엔지니어링"],
    ["/s/eng/-/llm-wiki", "LLM Wiki · 엔지니어링"],
    ["/s/eng/-/attachments", "첨부파일 · 엔지니어링"],
    ["/s/eng/-/answer-reports", "틀린 답·못 찾은 질문 · 엔지니어링"],
    ["/s/eng/-/timeline", "변경 이력 · 엔지니어링"],
    ["/s/eng/-/trash", "문서 휴지통 · 엔지니어링"],
    ["/s/eng/settings", "설정 · 엔지니어링"],
    ["/s/eng/%EC%97%86%EB%8A%94-%EB%AC%B8%EC%84%9C", "없는 문서 · 엔지니어링"],
    ["/search?q=배포", "배포 검색 · simple-wiki"],
    ["/groups", "그룹 관리 · simple-wiki"],
    ["/settings/tokens", "개인 액세스 토큰 · simple-wiki"],
    ["/me", "마이페이지 · simple-wiki"],
  ];
  for (const [url, name] of names) {
    await page.goto(url);
    await expect(page, url).toHaveTitle(name);
  }
  // 화면을 새로 받지 않고 옮겨 갈 때도 바뀐다.
  await page.goto("/s/eng");
  await page.getByRole("main").getByRole("link", { name: title }).click();
  await expect(page).toHaveTitle(`${title} · 엔지니어링`);

  const reader = await browser.newContext();
  const view = await reader.newPage();
  await login(view, "bob", "bob1234");
  for (const url of [path, "/s/eng"]) {
    const html = await (await view.goto(url))!.text();
    expect(html).not.toContain(title);
    expect(html).not.toContain("엔지니어링");
    expect(await view.title()).not.toContain("엔지니어링");
  }
  await reader.close();
});
