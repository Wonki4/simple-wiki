import { expect, test } from "@playwright/test";
import { fillMarkdown, login, readMarkdown } from "./helpers";

const pages = "/api/spaces/notice/pages";
const newPage = "/s/notice/new";

test.beforeEach(async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
});

test("제목만 바꾸면 원문을 그대로 저장하고 본문 편집 후에도 코드와 위키링크를 보존한다", async ({ page }) => {
  const title = `editor-source-${Date.now()}`;
  const regex = String.raw`/\[INFO\]/`;
  const source = [
    "원문", "", "~~~~js", `const pattern = ${regex}; // [[example]]`, "~~~~", "",
    `인라인 \`${regex}\` / [[Guide|안내]] / \\[괄호\\]`, "", "마지막 문단", "",
  ].join("\r\n");
  const created = await page.request.post(pages, { data: { title, content: source } });
  expect(created.status()).toBe(201);
  const url = `/s/notice/${title}`;
  await page.goto(`${url}/edit`);
  const editor = page.locator(".live-editor .cm-content").first();
  await expect(editor).toContainText("마지막 문단");
  await page.getByRole("textbox", { name: "제목" }).fill(`${title} 수정`);
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(url);
  expect((await (await page.request.get(`${pages}/${title}`)).json()).content).toBe(source);

  await page.goto(`${url}/edit`);
  await editor.getByText("마지막 문단").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.insertText(" 수정");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(url);
  const saved = (await (await page.request.get(`${pages}/${title}`)).json()).content;
  expect(saved).toContain(`const pattern = ${regex}; // [[example]]`);
  expect(saved).toContain(`\`${regex}\``);
  expect(saved).toContain("[[Guide|안내]]");
  expect(saved).toContain(String.raw`\[괄호`);
  expect(saved).toBe(source.replace("마지막 문단", "마지막 문단 수정"));
  await expect(page.getByRole("link", { name: "안내", exact: true })).toBeVisible();
});

test("중복 주소에서도 제목과 본문을 유지하고 새로고침 후 다른 제목으로 저장한다", async ({ page }) => {
  const title = `editor-duplicate-${Date.now()}`;
  const url = `/s/notice/${title}`;
  const create = () => page.request.post(pages, { data: { title, content: "기존 문서" } });
  expect((await Promise.all([create(), create()])).map(r => r.status()).sort()).toEqual([201, 409]);
  await page.goto(newPage);
  const titleBox = page.getByRole("textbox", { name: "제목" });
  const editor = page.locator(".live-editor .cm-content").first();
  await titleBox.fill(title.toUpperCase());
  await editor.fill("다른 문서로 저장할 초안");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "같은 주소" })).toBeVisible();
  await expect(page).toHaveURL(newPage);
  await page.reload();
  await expect(titleBox).toHaveValue(title.toUpperCase());
  await expect(editor).toContainText("다른 문서로 저장할 초안");
  await titleBox.fill(`${title}-new`);
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(`${url}-new`);
  expect((await (await page.request.get(`${pages}/${title}`)).json()).content).toBe("기존 문서");
  await expect(page.getByText("다른 문서로 저장할 초안", { exact: true })).toBeVisible();
  await page.goto(newPage);
  await expect(editor).toBeVisible();
  await expect(titleBox).toBeEmpty();
  await expect(editor).not.toContainText("다른 문서로 저장할 초안");
});

test("입력 직후 새로고침과 페이지 이동은 초안을 복원하고 취소는 폐기한다", async ({ page }) => {
  await page.goto(newPage);
  const editor = page.locator(".live-editor .cm-content").first();
  const titleBox = page.getByRole("textbox", { name: "제목" });
  await titleBox.fill("작성 중");
  await editor.fill("아직 제출하지 않은 본문");
  await page.reload();
  await expect(editor).toContainText("아직 제출하지 않은 본문");
  await expect(titleBox).toHaveValue("작성 중");
  await page.goto("/s/notice");
  await page.goBack();
  await expect(editor).toContainText("아직 제출하지 않은 본문");

  // 쓴 글이 있으면 버릴지 먼저 묻는다. 아니라고 하면 그대로 이어서 쓴다.
  const cancel = page.getByRole("link", { name: "취소", exact: true });
  const asked: string[] = [];
  page.once("dialog", dialog => { asked.push(dialog.message()); void dialog.dismiss(); });
  await cancel.click();
  await expect.poll(() => asked).toEqual(["작성한 내용을 버릴까요?"]);
  await expect(page).toHaveURL(newPage);
  await expect(editor).toContainText("아직 제출하지 않은 본문");

  page.once("dialog", dialog => dialog.accept());
  await cancel.click();
  await expect(page).toHaveURL("/s/notice");
  await page.goto(newPage);
  await expect(editor).toBeVisible();
  await expect(titleBox).toBeEmpty();
  await expect(editor).not.toContainText("아직 제출하지 않은 본문");

  // 쓴 글이 없으면 묻지 않는다.
  page.once("dialog", dialog => { asked.push(dialog.message()); void dialog.accept(); });
  await cancel.click();
  await expect(page).toHaveURL("/s/notice");
  expect(asked).toHaveLength(1);
});

test("긴 글 아래쪽에서 저장해도 실패한 까닭이 화면 안에 보인다", async ({ page }) => {
  const title = `editor-long-${Date.now()}`;
  const content = Array.from({ length: 80 }, (_, i) => `${i + 1}번째 문단`).join("\n\n");
  expect((await page.request.post(pages, { data: { title, content } })).status()).toBe(201);
  const save = page.getByRole("button", { name: "저장", exact: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/s/notice/${title}/edit`);
    const editor = page.locator(".live-editor .cm-content").first();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(" 고침");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const fail = `**/s/notice/${title}/edit`;
    await page.route(fail, route => route.request().headers()["next-action"] ? route.abort("failed") : route.continue());
    await save.click();
    const failed = page.getByRole("alert").filter({ hasText: "저장에 실패했습니다" });
    await expect(failed).toBeInViewport({ ratio: 1 });
    // 안내가 떠도 쓰던 자리는 그대로다.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    await page.unroute(fail);

    // 먼저 고친 사람이 있다는 안내도 같은 자리에 뜬다.
    const other = `${content}\n\n상대의 수정 ${viewport.width}`;
    expect((await page.request.put(`${pages}/${title}`, { data: { title, content: other } })).ok()).toBe(true);
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "먼저 수정했습니다" })).toBeInViewport({ ratio: 1 });
    await expect(failed).toHaveCount(0);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto("about:blank");
    await page.goto(`/s/notice/${title}`);
    await page.evaluate(() => sessionStorage.clear());
  }
});

test("초안 복원 후에도 이전 버전 기준으로 충돌을 감지하고 최신 내용을 다시 열 수 있다", async ({ page }) => {
  const title = `editor-conflict-${Date.now()}`;
  expect((await page.request.post(pages, { data: { title, content: "첫 버전" } })).status()).toBe(201);
  await page.goto(`/s/notice/${title}/edit`);
  const editor = page.locator(".live-editor .cm-content").first();
  await editor.fill("내 초안");
  expect((await page.request.put(`${pages}/${title}`, { data: { title, content: "상대의 수정" } })).ok()).toBe(true);
  await page.reload();
  await expect(editor).toContainText("내 초안");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "먼저 수정" })).toBeVisible();
  expect((await (await page.request.get(`${pages}/${title}`)).json()).content).toBe("상대의 수정");
  await page.getByRole("button", { name: "최신 내용 불러오기" }).click();
  await expect(editor).toContainText("상대의 수정");
});

test("새 문서 초안은 대상별로 분리되고 저장 공간이 막혀도 서버에 저장할 수 있다", async ({ page }) => {
  const title = `editor-storage-${Date.now()}`;
  await page.goto(newPage);
  const titleBox = page.getByRole("textbox", { name: "제목" });
  const editor = page.locator(".live-editor .cm-content").first();
  await titleBox.fill("다른 초안");
  await editor.fill("남겨 둘 내용");
  await page.goto(`${newPage}?title=${title}`);
  await expect(titleBox).toHaveValue(title);
  await expect(editor).toBeVisible();
  await expect(editor).not.toContainText("남겨 둘 내용");

  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("가득 참", "QuotaExceededError"); };
  });
  await editor.fill("서버로 저장할 내용");
  await expect(page.getByRole("alert").filter({ hasText: "보관할 수 없습니다" })).toBeVisible();
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(`/s/notice/${title}`);
  await expect(page.getByText("서버로 저장할 내용", { exact: true })).toBeVisible();
  await page.goto(newPage);
  await expect(titleBox).toHaveValue("다른 초안");
  await expect(editor).toContainText("남겨 둘 내용");
});

test("저장 요청이 실패해도 다시 열어 마지막 입력을 저장할 수 있다", async ({ page }) => {
  const title = `editor-retry-${Date.now()}`;
  await page.goto(newPage);
  const editor = page.locator(".live-editor .cm-content").first();
  const save = page.getByRole("button", { name: "저장" });
  await page.getByRole("textbox", { name: "제목" }).fill(title);
  await editor.fill("실패 후 재시도할 내용");
  await page.route("**/s/notice/new", (route) =>
    route.request().headers()["next-action"] ? route.abort("failed") : route.continue()
  );
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: "저장에 실패" })).toBeVisible();
  await page.unroute("**/s/notice/new");
  await page.reload();
  await expect(editor).toContainText("실패 후 재시도할 내용");
  await save.click();
  await expect(page).toHaveURL(`/s/notice/${title}`);
  await expect(page.getByText("실패 후 재시도할 내용", { exact: true })).toBeVisible();
});

test("이전 원문 모드 초안도 내용과 버전을 보존해 라이브로 복원한다", async ({ page }) => {
  await page.goto(newPage);
  await page.getByRole("textbox", { name: "제목" }).fill("이전 초안");
  await fillMarkdown(page, "초안 생성");
  const content = "# 기존 초안  \r\n\r\n~~~js\r\nconst x = 1;\r\n~~~\r\n";
  const key = await page.evaluate(() => Object.keys(sessionStorage).find(key => key.startsWith("simple-wiki:draft:"))!);
  await page.addInitScript(({ key, content }) => {
    sessionStorage.setItem(key, JSON.stringify({ title: "이전 초안", content, mode: "source", expectedVersion: 7 }));
  }, { key, content });
  await page.reload();
  await expect(page.getByRole("textbox", { name: "본문", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(라이브|원문)$/ })).toHaveCount(0);
  await expect(page.getByText("이 탭에 보관한 초안을 복원했습니다.")).toBeVisible();
  expect(await readMarkdown(page)).toBe(content.replace(/\r\n/g, "\n"));
  await page.getByRole("textbox", { name: "제목" }).fill("이전 초안 수정");
  expect(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!), key))
    .toEqual({ title: "이전 초안 수정", content, expectedVersion: 7 });
});
