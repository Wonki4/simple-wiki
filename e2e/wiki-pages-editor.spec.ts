import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { fillMarkdown, login } from "./helpers";

async function issue(db: PrismaClient, userId: string, spaceId: string) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: "쓰기", readOnly: false, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

test("편집기 미리보기는 있는 LLM Wiki 페이지 링크를 링크로, 없는 것은 href 없는 표시로 보여 준다", async ({ page, request }) => {
  const db = new PrismaClient();
  const editorId = randomUUID();
  const space = await db.space.create({ data: { key: `ed-${randomUUID().slice(0, 8)}`, name: "위키 편집기", visibility: "restricted" } });
  try {
    await db.user.create({ data: { id: editorId, name: "토큰 편집자" } });
    await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: editorId, role: "editor" } });
    const write = await issue(db, editorId, space.id);
    const doc = await request.post(`/api/spaces/${space.key}/pages`, { headers: write, data: { title: "롤백 기록", content: "롤백했다" } });
    expect(doc.status(), await doc.text()).toBe(201);
    const res = await request.post(`/api/spaces/${space.key}/wiki-pages`, {
      headers: write, data: { title: "배포 롤백", content: "롤백 기준은 [[롤백 기록]]에 있다.", expectedVersion: 0, sources: [{ slug: "롤백-기록", version: 1 }] },
    });
    expect(res.status(), await res.text()).toBe(201);

    await login(page, "wiki-admin", "admin1234");
    await page.goto(`/s/${space.key}/new`);
    await fillMarkdown(page, "[[wiki/배포 롤백]] [[wiki/없는 것]]");
    const editor = page.locator(".live-editor .cm-content");
    const existing = editor.locator(".wiki-link:not(.wiki-link-missing)");
    await expect(existing).toHaveCount(1);
    // 접두사 없이 이름만 보이고, 서버 렌더러와 같은 문서 주소로 이어진다
    await expect(existing).toHaveText("배포 롤백");
    const href = `/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}`;
    await expect(existing).toHaveAttribute("href", href);
    const missing = editor.locator(".wiki-link-missing");
    await expect(missing).toHaveCount(1);
    await expect(missing).toHaveText("없는 것");
    await expect(missing).toHaveAttribute("title", "아직 없는 LLM Wiki 페이지");
    expect(await missing.getAttribute("href")).toBeNull();

    // 문서 주소는 LLM Wiki 탭으로 넘어간다
    const other = await page.context().newPage();
    await other.goto(href);
    await expect(other).toHaveURL(new RegExp(`/s/${space.key}/-/llm-wiki/${encodeURIComponent("배포-롤백")}$`));
  } finally {
    await db.space.delete({ where: { id: space.id } }).catch(() => {});
    await db.user.delete({ where: { id: editorId } }).catch(() => {});
    await db.$disconnect();
  }
});
