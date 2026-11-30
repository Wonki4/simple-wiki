import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

async function issue(db: PrismaClient, userId: string, spaceId: string) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: "쓰기", readOnly: false, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

test("LLM Wiki 탭은 위키 페이지 목록과 본문을 보여 주고 문서 쪽 표시와 이어진다", async ({ page, browser, request }) => {
  const db = new PrismaClient();
  const editorId = randomUUID();
  const space = await db.space.create({ data: { key: `tab-${randomUUID().slice(0, 8)}`, name: "위키 탭", visibility: "restricted" } });
  const emptySpace = await db.space.create({ data: { key: `tab-${randomUUID().slice(0, 8)}`, name: "빈 위키", visibility: "restricted" } });
  try {
    await db.user.create({ data: { id: editorId, name: "토큰 편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: editorId, role: "editor" } });
    // bob은 처음 로그인할 때 만들어진다
    const viewerContext = await browser.newContext();
    const viewer = await viewerContext.newPage();
    await login(viewer, "bob", "bob1234");
    const bob = await db.user.findUniqueOrThrow({ where: { username: "bob" } });
    for (const s of [space, emptySpace]) {
      await db.spacePermission.create({ data: { spaceId: s.id, subjectType: "user", subjectRef: bob.id, role: "viewer" } });
    }
    const write = await issue(db, editorId, space.id);
    const api = `/api/spaces/${space.key}`;
    const doc = async (title: string, content: string) => {
      const res = await request.post(`${api}/pages`, { headers: write, data: { title, content } });
      expect(res.status()).toBe(201);
    };
    const wiki = async (title: string, content: string, sources: { slug: string; version: number }[], role?: string) => {
      const res = await request.post(`${api}/wiki-pages`, { headers: write, data: { title, content, expectedVersion: 0, sources, ...(role && { role }) } });
      expect(res.status(), await res.text()).toBe(201);
    };
    await doc("배포 회의록", "첫 회의");
    await doc("롤백 기록", "롤백했다");
    const cited = [{ slug: "배포-회의록", version: 1 }, { slug: "롤백-기록", version: 1 }];
    await wiki("배포 롤백", "롤백 기준은 [[배포 회의록]]과 [[롤백 기록]]에 있다.", cited);
    await wiki("개요", "이 스페이스는 배포 운영을 다룬다. [[wiki/배포 롤백]]", [], "overview");
    await wiki("작성 규칙", "원문을 인용해 쓴다.", [], "rules");
    // 두 문서를 v1까지 반영한 뒤 하나만 v2로 고친다
    expect((await request.put(`${api}/wiki-pages/reviews`, { headers: write, data: { sources: cited } })).status()).toBe(200);
    expect((await request.put(`${api}/pages/${encodeURIComponent("배포-회의록")}`, { headers: write, data: { title: "배포 회의록", content: "둘째 회의", expectedVersion: 1 } })).status()).toBe(200);

    await login(page, "wiki-admin", "admin1234");
    const tab = `/s/${space.key}/-/llm-wiki`;
    await page.goto(tab);
    await expect(page.getByText("이 스페이스는 배포 운영을 다룬다.")).toBeVisible();
    await expect(page.getByText("반영 안 된 원문 1개 · 원문이 바뀐 페이지 1개")).toBeVisible();
    await expect(page.getByRole("link", { name: "작성 규칙", exact: true })).toBeVisible();
    // 개요의 [[wiki/배포 롤백]]은 접두사 없이 이름만 링크로 보인다
    await expect(page.locator("article.prose-wiki").getByRole("link", { name: "배포 롤백", exact: true })).toBeVisible();
    await expect(page.getByText("wiki/배포 롤백")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "요청 복사" })).toBeVisible();
    // 개요·작성 규칙은 "페이지" 목록에서 빠진다
    await expect(page.getByRole("heading", { name: "페이지 1", exact: true })).toBeVisible();
    await expect(page.getByText("원문 변경", { exact: true })).toHaveCount(1);
    const listTitleY = (await page.locator("h1.document-title").boundingBox())!.y;
    await page.screenshot({ path: "test-results/wiki-tab-list.png", fullPage: true });

    await page.getByRole("link", { name: "배포 롤백", exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/-/llm-wiki/${encodeURIComponent("배포-롤백")}$`));
    await expect(page.getByRole("status").filter({ hasText: "인용한 원문 1개가 바뀌었고 아직 반영되지 않았습니다" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "배포 회의록(v1 → v2)" })).toBeVisible();
    await expect(page.getByRole("link", { name: /배포 회의록/ }).last()).toHaveAttribute("href", new RegExp("/history/1$"));
    await expect(page.getByText("최신 v2")).toBeVisible();
    await expect(page.getByRole("heading", { name: "이 페이지를 링크한 위키 페이지" })).toBeVisible();
    expect((await page.locator("h1.document-title").boundingBox())!.y).toBe(listTitleY);
    await page.screenshot({ path: "test-results/wiki-tab-page.png", fullPage: true });

    // 원문 하나를 휴지통에 넣으면 알림이 뜨고 그 원문은 링크가 아니다
    expect((await request.delete(`${api}/pages/${encodeURIComponent("롤백-기록")}`, { headers: write })).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: "인용한 원문 1개가 휴지통에 있습니다" })).toBeVisible();
    const trashedSource = page.locator("section[aria-labelledby=wiki-sources] li").filter({ hasText: "롤백 기록" });
    await expect(trashedSource.getByText("휴지통")).toBeVisible();
    await expect(trashedSource.getByRole("link")).toHaveCount(0);
    await page.goto(`/s/${space.key}/-/trash`);
    await page.locator(".trash-list li").filter({ hasText: "롤백 기록" }).getByRole("button", { name: "복원" }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${space.key}/${encodeURIComponent("롤백-기록")}$`));
    await page.goto(`${tab}/${encodeURIComponent("배포-롤백")}`);

    // 문서 보기·HTML Viewer 주소는 탭으로 간다
    await page.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}`);
    await expect(page).toHaveURL(new RegExp("/-/llm-wiki/"));
    await page.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}/html`);
    await expect(page).toHaveURL(new RegExp(`/-/llm-wiki/${encodeURIComponent("배포-롤백")}$`));
    // 편집 화면은 문서 주소 그대로 열린다
    await page.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}/edit`);
    await expect(page).toHaveURL(/\/edit$/);

    // 검색 결과와 원문 문서의 역링크에 LLM Wiki 표시
    await page.goto(`/search?q=${encodeURIComponent("롤백 기준")}`);
    await expect(page.locator(".results-list li").filter({ hasText: "배포 롤백" }).getByText("LLM Wiki")).toBeVisible();
    await page.goto(`/s/${space.key}/${encodeURIComponent("롤백-기록")}`);
    await expect(page.locator(".document-backlinks li").filter({ hasText: "배포 롤백" }).getByText("LLM Wiki")).toBeVisible();

    // 삭제 → 목록, 휴지통에 표시와 함께 보임, 복원하면 다시 탭에 나온다
    await page.goto(`${tab}/${encodeURIComponent("배포-롤백")}`);
    await page.getByRole("button", { name: "위키 페이지 더보기" }).click();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${tab}$`));
    await expect(page.getByRole("heading", { name: "페이지 0", exact: true })).toBeVisible();
    await page.goto(`/s/${space.key}/-/trash`);
    const trashed = page.locator(".trash-list li").filter({ hasText: "배포 롤백" });
    await expect(trashed.getByText("LLM Wiki")).toBeVisible();
    await trashed.getByRole("button", { name: "복원" }).click();
    await expect(page).toHaveURL(new RegExp(`/-/llm-wiki/${encodeURIComponent("배포-롤백")}$`));

    // 열람자에게는 상태 줄과 더보기 메뉴가 없다
    try {
      await viewer.goto(tab);
      await expect(viewer.getByRole("link", { name: "작성 규칙", exact: true })).toBeVisible();
      await expect(viewer.getByText("반영 안 된 원문")).toHaveCount(0);
      await expect(viewer.getByRole("button", { name: "요청 복사" })).toHaveCount(0);
      await viewer.goto(`${tab}/${encodeURIComponent("배포-롤백")}`);
      await expect(viewer.locator("h1.document-title")).toHaveText("배포 롤백");
      await expect(viewer.getByRole("button", { name: "위키 페이지 더보기" })).toHaveCount(0);
    } finally {
      await viewerContext.close();
    }

    // 위키가 없는 스페이스
    await page.goto(`/s/${emptySpace.key}/-/llm-wiki`);
    await expect(page.getByText("아직 만들어진 위키 페이지가 없습니다.")).toBeVisible();
    await expect(page.getByRole("button", { name: "위키 만들기 요청 복사" })).toBeVisible();
    expect((await page.goto(`/s/${emptySpace.key}/-/llm-wiki/${encodeURIComponent("없는-페이지")}`))?.status()).toBe(404);
  } finally {
    await db.space.deleteMany({ where: { id: { in: [space.id, emptySpace.id] } } });
    await db.user.deleteMany({ where: { id: editorId } });
    await db.$disconnect();
  }
});
