import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect as baseExpect, test } from "@playwright/test";
import { login } from "./helpers";

const contract = JSON.parse(readFileSync(path.join(__dirname, "../scripts/wiki-eval/tests/fixtures/publish-contract.json"), "utf8"));
const expect = baseExpect.configure({ timeout: 45_000 });

test("삭제한 스페이스는 모두에게 보이지 않고, 휴지통에서 문서·이력·첨부까지 복원한다", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const db = new PrismaClient();
  const mark = Date.now();
  const key = `trash-${mark}`;
  const name = `지웠다 되돌릴 스페이스 ${mark}`;
  const title = `되돌아올문서${mark}`;
  const reader = await browser.newContext();
  try {
    await login(page, "wiki-admin", "admin1234");
    const bob = await reader.newPage();
    await login(bob, "bob", "bob1234");
    await db.space.create({ data: { key, name } });
    const created = await page.request.post(`/api/spaces/${key}/pages`, { data: { title, content: "처음 내용" } });
    expect(created.status()).toBe(201);
    const { slug } = await created.json();
    expect((await page.request.put(`/api/spaces/${key}/pages/${slug}`, { data: { title, content: "고친 내용" } })).ok()).toBe(true);
    const upload = await page.request.post(`/api/spaces/${key}/attachments`, {
      multipart: { file: { name: "memo.txt", mimeType: "text/plain", buffer: Buffer.from("첨부 내용") } },
    });
    expect(upload.ok()).toBe(true);
    const file = (await upload.json()).url as string;
    const found = async (who: typeof page) =>
      (await (await who.request.get(`/api/search?q=${title}`)).json()).results.map((r: { title: string }) => r.title);
    const spaces = async (who: typeof page) =>
      (await (await who.request.get("/api/spaces")).json()).spaces.map((s: { key: string }) => s.key);
    for (const who of [page, bob]) {
      expect(await found(who)).toEqual([title]);
      expect(await spaces(who)).toContain(key);
      expect((await who.request.get(file)).status()).toBe(200);
    }

    const run = { ...contract.start, key: `k-${mark}`, space: key };
    const opened = await page.request.post("/api/eval/runs", { data: run });
    expect(opened.status()).toBe(201);
    const progress = `/api/eval/runs/${(await opened.json()).id}/progress`;
    expect((await page.request.post(progress, { data: contract.progress })).ok()).toBe(true);

    // 설정에서 삭제하면 휴지통으로 간다.
    await page.goto(`/s/${key}/settings`);
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "스페이스 삭제", exact: true }).click();
    await expect(page).toHaveURL("/spaces/trash");
    await expect(page.getByRole("heading", { name: "스페이스 휴지통", exact: true })).toBeVisible();
    const row = page.locator(".trash-list li").filter({ hasText: name });
    await expect(row).toContainText(`/${key}`);
    await expect(row).toContainText("문서 1개");
    await expect(page.getByRole("complementary", { name: "위키 탐색" }).locator(`a[href="/s/${key}"]`)).toHaveCount(0);

    for (const who of [page, bob]) {
      expect(await found(who)).toEqual([]);
      expect(await spaces(who)).not.toContain(key);
      expect((await who.request.get(file)).status()).toBe(404);
      expect((await who.request.get(`/s/${key}/${slug}`)).status()).toBe(404);
      expect((await who.request.get(`/api/spaces/${key}/pages/${slug}`)).status()).toBe(404);
    }
    expect((await page.request.post(`/api/spaces/${key}/pages`, { data: { title: "쓰기 불가" } })).status()).toBe(404);
    expect((await page.request.post("/api/eval/runs", { data: run })).status()).toBe(404);
    expect((await page.request.post(progress, { data: contract.progress })).status()).toBe(404);

    // 휴지통의 스페이스가 쓰던 키로 새로 만들 수 없고, 까닭을 알려 준다.
    await page.goto("/spaces/new");
    await page.getByLabel("키 (URL용, 소문자/숫자/하이픈)").fill(key);
    await page.getByLabel("이름", { exact: true }).fill("같은 키");
    await page.getByRole("button", { name: "만들기", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("휴지통에 있는 스페이스가 쓰는 키입니다.");

    // 전역 관리자가 아니면 휴지통을 볼 수 없다.
    await bob.goto("/spaces/trash");
    await expect(bob).toHaveURL("/denied");

    await page.goto("/groups");
    await page.getByRole("navigation", { name: "위키 관리" }).getByRole("link", { name: "스페이스 휴지통", exact: true }).click();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(row.getByRole("button", { name: "복원", exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await row.getByRole("button", { name: "복원", exact: true }).click();
    await expect(page).toHaveURL(`/s/${key}`);
    for (const who of [page, bob]) {
      expect(await found(who)).toEqual([title]);
      expect(await (await who.request.get(file)).text()).toBe("첨부 내용");
      expect((await (await who.request.get(`/api/spaces/${key}/pages/${slug}`)).json()).content).toBe("고친 내용");
      expect((await (await who.request.get(`/api/spaces/${key}/pages/${slug}?version=1`)).json()).content).toBe("처음 내용");
    }

    // 완전히 삭제는 휴지통에서만, 한 번 더 확인하고 한다.
    await page.goto(`/s/${key}/settings`);
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "스페이스 삭제", exact: true }).click();
    await expect(page).toHaveURL("/spaces/trash");
    page.once("dialog", d => d.dismiss());
    await row.getByRole("button", { name: "완전히 삭제", exact: true }).click();
    await expect(row).toBeVisible();
    expect(await db.space.count({ where: { key } })).toBe(1);
    let message = "";
    page.once("dialog", d => { message = d.message(); return d.accept(); });
    await row.getByRole("button", { name: "완전히 삭제", exact: true }).click();
    await expect(row).toHaveCount(0);
    expect(message).toContain("되돌릴 수 없습니다");
    expect(await db.space.count({ where: { key } })).toBe(0);
  } finally {
    await reader.close();
    await db.space.deleteMany({ where: { key } });
    await db.$disconnect();
  }
});
