import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Browser, type BrowserContext, type BrowserContextOptions, type Locator } from "@playwright/test";
import { login } from "./helpers";

// 원문이 바뀐 뒤의 LLM Wiki와 HTML Viewer를 컴퓨터와 폰 크기로 열어, 이어지는 곳과 자리를 잰다.
const db = new PrismaClient();
const key = `screens-${randomUUID().slice(0, 8)}`;
const emptyKey = `${key}-empty`;
const editorId = randomUUID();
const desktop = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };
const tab = `/s/${key}/-/llm-wiki`;
const wikiPage = `${tab}/${encodeURIComponent("배포와-롤백")}`;
const doc = (slug: string) => `/s/${key}/${encodeURIComponent(slug)}`;
const changes = new RegExp(`${doc("배포-절차")}/history\\?from=1&to=2$`);
let signedIn: Awaited<ReturnType<BrowserContext["storageState"]>>;
const opened: BrowserContext[] = [];

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(180_000);
  const space = await db.space.create({ data: { key, name: "화면 검토", visibility: "restricted" } });
  await db.space.create({ data: { key: emptyKey, name: "빈 위키", visibility: "restricted" } });
  await db.user.create({ data: { id: editorId, name: "토큰 편집자" } });
  await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: editorId, role: "editor" } });
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId: editorId, spaceId: space.id, name: "쓰기", readOnly: false, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  const api = await playwright.request.newContext({ baseURL: "http://localhost:3000", extraHTTPHeaders: { Authorization: `Bearer ${secret}` } });
  const send = async (method: "post" | "put", path: string, data: object, status: number) => {
    const res = await api[method](`/api/spaces/${key}/${path}`, { data });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(status);
  };
  const write = (title: string, content: string) => send("post", "pages", { title, content }, 201);
  const wiki = (title: string, content: string, sources: string[], role?: string) =>
    send("post", "wiki-pages", { title, content, expectedVersion: 0, sources: sources.map(slug => ({ slug, version: 1 })), ...(role && { role }) }, 201);
  const html = (slug: string, body: string) =>
    send("put", `pages/${encodeURIComponent(slug)}/html`, { baseVersion: 1, html: `<h1>${body}</h1>${"<p>본문 한 줄입니다.</p>".repeat(80)}` }, 200);

  await write("배포 절차", "평일 오전 10시부터 오후 4시 사이에만 배포합니다.");
  await write("장애 대응 절차", "장애를 발견하면 먼저 당번에게 알립니다.");
  await write("모니터링 알림 기준", "오류율이 1%를 넘으면 당번에게 알림이 갑니다.");
  await write("온콜 당번 규칙", "당번은 한 주씩 돌아가며 맡습니다.");
  await write("비용 보고서", "12월 비용입니다.");
  await wiki("배포와 롤백", "새 버전을 언제, 어떻게 올리고 어떤 경우에 되돌리는지 정리한 페이지입니다.\n\n배포할 수 있는 시간은 [[배포 절차]]에 있습니다.", ["배포-절차"]);
  await wiki("장애가 났을 때", "장애를 발견한 사람이 무엇을 어떤 순서로 하는지 정리한 페이지입니다.\n\n순서는 [[장애 대응 절차]]를 따릅니다.", ["장애-대응-절차"]);
  await wiki("알림과 임계값", "어떤 지표가 얼마를 넘으면 누구에게 알림이 가는지 정리한 페이지입니다.\n\n기준은 [[모니터링 알림 기준]]에 있습니다.", ["모니터링-알림-기준"]);
  await wiki("작성 규칙", "원문을 인용해 씁니다.", [], "rules");
  await send("put", "wiki-pages/reviews", { sources: ["배포-절차", "장애-대응-절차", "모니터링-알림-기준"].map(slug => ({ slug, version: 1 })) }, 200);
  await html("배포-절차", "배포 절차 요약");
  await html("비용-보고서", "비용 보고서 요약");
  // HTML과 위키가 v1을 본 뒤에 원문이 바뀐다
  await send("put", `pages/${encodeURIComponent("배포-절차")}`, { title: "배포 절차", content: "평일 오전 10시부터 오후 3시 사이에만 배포합니다.", expectedVersion: 1 }, 200);
  await api.dispose();

  const context = await browser.newContext();
  await login(await context.newPage(), "wiki-admin", "admin1234");
  signedIn = await context.storageState();
  await context.close();
});

test.afterEach(async () => {
  await Promise.all(opened.splice(0).map(context => context.close()));
});

test.afterAll(async () => {
  await db.space.deleteMany({ where: { key: { in: [key, emptyKey] } } });
  await db.user.deleteMany({ where: { id: editorId } });
  await db.$disconnect();
});

async function open(browser: Browser, url: string, options: BrowserContextOptions = desktop) {
  const context = await browser.newContext({ storageState: signedIn, ...options });
  opened.push(context);
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

// 한 줄에 들어갈 낱말인데 두 줄로 쪼개진 것을 찾는다. 주소처럼 붙임표나 빗금으로 이은 말은 그 자리에서 줄을 바꿔도 된다.
function splitWords(target: Locator) {
  return target.evaluateAll(elements => elements.flatMap(element => {
    const width = element.getBoundingClientRect().width;
    const found: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of (node.nodeValue ?? "").matchAll(/[^\s/-]+[/-]*/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const rects = [...range.getClientRects()];
        const lines = new Set(rects.map(rect => Math.round(rect.top)));
        if (lines.size > 1 && rects.reduce((sum, rect) => sum + rect.width, 0) < width) found.push(word[0]);
      }
    }
    return found;
  }));
}

const heightOf = async (target: Locator) => Math.round((await target.boundingBox())!.height);
const blockClipboard = () => { Object.defineProperty(navigator, "clipboard", { value: undefined }); };

test("위키 페이지의 원문 변경 알림과 근거 문서에서 바뀐 내용 비교로 간다", async ({ browser }) => {
  const page = await open(browser, wikiPage);
  const notice = page.getByRole("status").filter({ hasText: "아직 반영되지 않았습니다" });
  await expect(notice.getByRole("link", { name: "배포 절차(v1 → v2)", exact: true })).toHaveAttribute("href", changes);
  const source = page.locator("section[aria-labelledby=wiki-sources] li").filter({ hasText: "배포 절차" });
  // 문서 이름은 인용한 그때의 판으로, "비교"는 그 뒤에 바뀐 내용으로 간다
  await expect(source.getByRole("link", { name: "배포 절차", exact: true })).toHaveAttribute("href", /\/history\/1$/);
  await source.getByRole("link", { name: "최신 v2와 비교", exact: true }).click();
  await expect(page).toHaveURL(changes);
  await expect(page.getByRole("region", { name: "버전 비교 결과" })).toContainText("오후 3시");
});

test("원문이 바뀐 HTML Viewer의 알림에서 바뀐 내용 비교로 간다", async ({ browser }) => {
  const page = await open(browser, `${doc("배포-절차")}/html`);
  const notice = page.getByRole("status").filter({ hasText: "현재 문서는 v2입니다" });
  const link = notice.getByRole("link", { name: "바뀐 내용 보기", exact: true });
  await expect(link).toHaveAttribute("href", changes);
  await link.click();
  await expect(page).toHaveURL(changes);
  await expect(page.getByRole("region", { name: "버전 비교 결과" })).toContainText("오후 3시");
});

for (const [size, options] of [["컴퓨터", desktop], ["폰", phone]] as const) {
  test(`원문이 바뀐 HTML Viewer는 알림이 제목과 떨어져 있고 페이지가 스크롤되지 않는다 (${size})`, async ({ browser }) => {
    const page = await open(browser, `${doc("배포-절차")}/html`, options);
    const notice = page.getByRole("status").filter({ hasText: "현재 문서는 v2입니다" });
    const heading = (await page.locator("main header").boundingBox())!;
    expect((await notice.boundingBox())!.y - (heading.y + heading.height)).toBeGreaterThanOrEqual(8);
    expect(await heightOf(page.locator("iframe"))).toBeGreaterThanOrEqual(320);
    // 긴 HTML은 틀 안에서만 스크롤한다
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  });
}

test("원문이 그대로인 HTML Viewer도 페이지가 스크롤되지 않는다", async ({ browser }) => {
  const page = await open(browser, `${doc("비용-보고서")}/html`);
  await expect(page.locator("iframe")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
});

test("폰에서 알림·목록 요약·안내문의 낱말이 줄 사이에서 쪼개지지 않는다", async ({ browser }) => {
  test.setTimeout(120_000);
  for (const width of [360, 375, 390, 412]) {
    const page = await open(browser, wikiPage, { ...phone, viewport: { width, height: 812 } });
    expect(await splitWords(page.locator("main [role=status]")), `${width}px 위키 페이지 알림`).toEqual([]);
    await page.goto(tab);
    await expect(page.getByText("정리한 페이지입니다.").first()).toBeVisible();
    expect(await splitWords(page.locator("main li a").getByText("정리한 페이지입니다.")), `${width}px 목록 요약`).toEqual([]);
    await page.goto(`${doc("온콜-당번-규칙")}/html`);
    const empty = page.getByRole("region", { name: "아직 저장된 HTML이 없습니다" });
    expect(await splitWords(empty.locator("p, blockquote")), `${width}px HTML Viewer 안내`).toEqual([]);
    await page.goto(`/s/${emptyKey}/-/llm-wiki`);
    expect(await splitWords(page.locator(".empty-collection p")), `${width}px 빈 위키 안내`).toEqual([]);
  }
});

for (const [size, options] of [["컴퓨터", desktop], ["폰", phone]] as const) {
  test(`복사가 막히면 요청문이 넉넉한 폭으로 다 보이고 상태 글과 단추는 제자리에 있다 (${size})`, async ({ browser }) => {
    const page = await open(browser, tab, options);
    const button = page.getByRole("button", { name: "갱신 요청 복사", exact: true });
    const line = page.getByText(/반영 안 된 원문 \d+개/);
    await expect(button).toBeVisible();
    const before = [(await line.boundingBox())!.y, (await button.boundingBox())!.y];
    await page.evaluate(blockClipboard);
    await button.click();
    const request = page.getByRole("textbox", { name: "LLM Wiki 요청" });
    await expect(request).toBeVisible();
    expect(Math.abs((await line.boundingBox())!.y - before[0])).toBeLessThanOrEqual(1);
    expect(Math.abs((await button.boundingBox())!.y - before[1])).toBeLessThanOrEqual(1);
    const box = await request.evaluate((element: HTMLTextAreaElement) => ({ width: element.clientWidth, hidden: element.scrollHeight - element.clientHeight }));
    expect(box.width).toBeGreaterThanOrEqual(300);
    expect(box.hidden).toBeLessThanOrEqual(1);
  });
}

test("폰에서 두 기능의 단추와 링크는 44px 높이로 눌린다", async ({ browser }) => {
  const page = await open(browser, tab, phone);
  const search = page.getByRole("search", { name: "LLM Wiki 페이지 검색" });
  for (const target of [
    page.getByRole("link", { name: "작성 규칙", exact: true }),
    page.getByRole("button", { name: "갱신 요청 복사", exact: true }),
    search.getByRole("button", { name: "검색" }),
    search.getByRole("searchbox"),
  ]) expect(await heightOf(target), await target.evaluate(element => element.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);

  await page.goto(`${tab}?q=${encodeURIComponent("배포")}`);
  expect(await heightOf(search.getByRole("link", { name: "전체 보기", exact: true })), "전체 보기").toBeGreaterThanOrEqual(44);

  await page.goto(`/s/${emptyKey}/-/llm-wiki`);
  expect(await heightOf(page.getByRole("button", { name: "위키 만들기 요청 복사" }))).toBeGreaterThanOrEqual(44);

  await page.goto(wikiPage);
  const sources = page.locator("section[aria-labelledby=wiki-sources]");
  for (const target of [
    page.getByRole("status").getByRole("link", { name: "배포 절차(v1 → v2)", exact: true }),
    sources.getByRole("link", { name: "배포 절차", exact: true }),
    sources.getByRole("link", { name: "최신 v2와 비교", exact: true }),
  ]) expect(await heightOf(target), await target.innerText()).toBeGreaterThanOrEqual(44);

  await page.goto(`${doc("온콜-당번-규칙")}/html`);
  expect(await heightOf(page.getByRole("button", { name: "요청 복사", exact: true }))).toBeGreaterThanOrEqual(44);

  await page.goto(`${doc("배포-절차")}/html`);
  for (const name of ["마크다운 문서", "바뀐 내용 보기"]) {
    expect(await heightOf(page.getByRole("link", { name, exact: true })), name).toBeGreaterThanOrEqual(44);
  }
});

test("폰에서 검색 단추는 검색 칸 옆에 있다", async ({ browser }) => {
  const page = await open(browser, tab, phone);
  const search = page.getByRole("search", { name: "LLM Wiki 페이지 검색" });
  const field = (await search.getByRole("searchbox").boundingBox())!;
  const button = (await search.getByRole("button", { name: "검색" }).boundingBox())!;
  expect(button.x).toBeGreaterThanOrEqual(field.x + field.width);
  expect(button.y).toBeLessThan(field.y + field.height);
});
