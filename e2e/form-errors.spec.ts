import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

// 운영 빌드에서는 서버 액션이 던진 오류의 내용이 가려진다. 사용자가 고칠 수 있는 실패는 까닭을 보여 주고 입력을 남겨야 한다.
const alert = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ });

async function openEditor(page: Page, path: string) {
  await page.goto(path);
  await page.locator(".live-editor .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
}

test("스페이스 키가 겹치거나 형식이 틀리면 까닭을 알려 주고 입력을 남긴다", async ({ page }) => {
  const db = new PrismaClient();
  const key = `form-${Date.now()}`;
  try {
    await login(page, "wiki-admin", "admin1234");
    await page.goto("/spaces/new");
    const keyInput = page.locator('input[name="key"]');
    const nameInput = page.getByLabel("이름", { exact: true });
    const description = page.getByLabel("설명", { exact: true });
    const isPrivate = page.getByRole("radio", { name: "비공개", exact: true });
    const submit = page.getByRole("button", { name: "만들기", exact: true });
    await nameInput.fill("개발팀 위키");
    await description.fill("배포와 장애 대응 절차");
    await isPrivate.check();

    // 브라우저가 형식을 먼저 거른다.
    for (const wrong of ["Eng-Team", "개발팀", "a", "-eng"]) {
      await keyInput.fill(wrong);
      expect(await keyInput.evaluate((input: HTMLInputElement) => input.validity.patternMismatch), wrong).toBe(true);
    }
    await keyInput.fill("notice");
    expect(await keyInput.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    await submit.click();
    await expect(alert(page)).toHaveText("이미 있는 키입니다. 다른 키를 입력하세요.");

    // 브라우저 검사를 지나와도 서버가 까닭을 돌려준다.
    await keyInput.evaluate((input: HTMLInputElement) => input.removeAttribute("pattern"));
    await keyInput.fill("Eng-Team");
    await submit.click();
    await expect(alert(page)).toHaveText("키는 소문자, 숫자, 하이픈으로 2~32자여야 합니다. 첫 글자는 소문자나 숫자로 쓰세요.");
    await expect(keyInput).toHaveValue("Eng-Team");
    await expect(nameInput).toHaveValue("개발팀 위키");
    await expect(description).toHaveValue("배포와 장애 대응 절차");
    await expect(isPrivate).toBeChecked();

    await keyInput.fill(key);
    await submit.click();
    await expect(page).toHaveURL(new RegExp(`/s/${key}$`));
    const space = await db.space.findUniqueOrThrow({ where: { key } });
    expect([space.name, space.description, space.visibility]).toEqual(["개발팀 위키", "배포와 장애 대응 절차", "restricted"]);
  } finally {
    await db.space.deleteMany({ where: { key } });
    await db.$disconnect();
  }
});

test("편집 중에 문서가 지워지면 까닭을 알려 주고, 복원한 뒤 다시 저장할 수 있다", async ({ page }) => {
  const db = new PrismaClient();
  const title = `지워질 문서 ${Date.now()}`;
  try {
    await login(page, "wiki-admin", "admin1234");
    const created = await page.request.post("/api/spaces/notice/pages", { data: { title, content: "처음 글" } });
    const { slug } = await created.json();
    const path = `/s/notice/${encodeURIComponent(slug)}`;
    await openEditor(page, `${path}/edit`);
    await page.keyboard.type(" 오래 쓴 글");
    expect((await page.request.delete(`/api/spaces/notice/pages/${encodeURIComponent(slug)}`)).ok()).toBe(true);

    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(alert(page)).toHaveText("문서가 삭제되어 저장할 수 없습니다. 휴지통에서 복원한 뒤 다시 저장하거나, 작성 내용을 복사해 새 문서로 저장하세요.");
    await expect(page.locator(".live-editor .cm-content")).toContainText("오래 쓴 글");

    const trash = await page.context().newPage();
    await trash.goto("/s/notice/-/trash");
    await trash.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: `${title} 복원`, exact: true }).click();
    await expect(trash).toHaveURL(new RegExp(`${path}$`));
    await trash.close();

    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByText("처음 글 오래 쓴 글")).toBeVisible();
  } finally {
    await db.page.deleteMany({ where: { title, space: { key: "notice" } } });
    await db.$disconnect();
  }
});

test("주소로 쓸 글자가 없는 제목이면 제목을 고치라고 알려 준다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  await openEditor(page, "/s/notice/new");
  await page.keyboard.type("새로 쓴 글");
  for (const [title, message] of [["!!!", "제목에 글자나 숫자를 넣으세요."], ["   ", "제목을 입력하세요."]]) {
    await page.getByRole("textbox", { name: "제목", exact: true }).fill(title);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(alert(page)).toHaveText(message);
    await expect(page.locator(".live-editor .cm-content")).toContainText("새로 쓴 글");
  }
});

test("댓글 등록에 실패하면 문서와 쓴 글을 그대로 두고 까닭을 알려 준다", async ({ page, context }) => {
  const db = new PrismaClient();
  const title = `댓글 실패 ${Date.now()}`;
  try {
    await login(page, "wiki-admin", "admin1234");
    const { slug } = await (await page.request.post("/api/spaces/notice/pages", { data: { title, content: "본문" } })).json();
    const path = `/s/notice/${encodeURIComponent(slug)}`;
    await page.goto(path);
    const box = page.getByPlaceholder("댓글을 남겨보세요");
    const submit = page.getByRole("button", { name: "댓글 작성", exact: true });
    const kept = async (message: string) => {
      await expect(alert(page)).toHaveText(message);
      await expect(box).toHaveValue("오래 쓴 댓글");
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(submit).toBeEnabled();
    };
    await box.fill("오래 쓴 댓글");

    // 보내는 동안에는 다시 누를 수 없다.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**${path}`, async route => {
      if (!route.request().headers()["next-action"]) return route.continue();
      await held;
      await route.abort("failed");
    });
    await submit.click();
    await expect(submit).toBeDisabled();
    release();
    await kept("댓글을 등록하지 못했습니다. 잠시 후 다시 시도하세요.");
    await page.unroute(`**${path}`);

    // 쓰는 사이에 문서가 지워진 경우
    await db.page.updateMany({ where: { title }, data: { deletedAt: new Date() } });
    await submit.click();
    await kept("문서가 삭제되어 댓글을 등록할 수 없습니다.");
    await db.page.updateMany({ where: { title }, data: { deletedAt: null } });

    // 쓰는 사이에 로그인이 만료된 경우
    const cookies = await context.cookies();
    await context.clearCookies();
    await submit.click();
    await kept("로그인이 만료되었습니다. 새 탭에서 다시 로그인한 뒤 등록하세요.");
    await context.addCookies(cookies);

    await submit.click();
    await expect(page.locator(".comment__body")).toHaveText("오래 쓴 댓글");
    await expect(box).toHaveValue("");
    await expect(alert(page)).toHaveCount(0);
    expect(await db.comment.count({ where: { page: { title } } })).toBe(1);
  } finally {
    await db.page.deleteMany({ where: { title, space: { key: "notice" } } });
    await db.$disconnect();
  }
});

test("좋아요를 누른 직후에 등록한 댓글도 바로 보인다", async ({ page }) => {
  await login(page, "wiki-admin", "admin1234");
  const created = await page.request.post("/api/spaces/notice/pages", { data: { title: `좋아요와 댓글 ${Date.now()}`, content: "본문" } });
  await page.goto(`/s/notice/${encodeURIComponent((await created.json()).slug)}`);
  // 화면이 멈추는 일은 여러 번에 한 번 생겨서 되풀이한다.
  for (let i = 1; i <= 20; i++) {
    const like = page.getByRole("button", { name: i % 2 ? "좋아요" : "좋아요 취소", exact: true });
    await like.click();
    await expect(like).toHaveCount(0);
    await page.getByPlaceholder("댓글을 남겨보세요").fill(`${i}번째 댓글`);
    await page.getByRole("button", { name: "댓글 작성" }).click();
    await expect(page.locator(".comment__body")).toHaveCount(i);
  }
});
