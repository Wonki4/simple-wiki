import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { fillMarkdown, login } from "./helpers";

async function issue(db: PrismaClient, userId: string, spaceId: string, readOnly: boolean) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: readOnly ? "읽기" : "쓰기", readOnly, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

async function setup(db: PrismaClient, request: APIRequestContext) {
  const userId = randomUUID();
  const space = await db.space.create({ data: { key: `wikiwrite-${randomUUID()}`, name: "위키 페이지 쓰기", visibility: "restricted" } });
  await db.user.create({ data: { id: userId, name: "편집자" } });
  await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: userId, role: "editor" } });
  const api = `/api/spaces/${space.key}`;
  const write = await issue(db, userId, space.id, false);
  const read = await issue(db, userId, space.id, true);
  const viewerId = randomUUID();
  await db.user.create({ data: { id: viewerId, name: "열람자" } });
  await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: viewerId, role: "viewer" } });
  const viewer = await issue(db, viewerId, space.id, false);
  const doc = async (title: string, content: string) => {
    const res = await request.post(`${api}/pages`, { headers: write, data: { title, content } });
    expect(res.status()).toBe(201);
  };
  const cleanup = async () => {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: { in: [userId, viewerId] } } });
    await db.$disconnect();
  };
  return { space, userId, api, write, read, viewer, doc, cleanup };
}

const body = "기준은 [[배포 회의록]]에서 정했다.[^1]\n\n[^1]: [[롤백 기록]]";
const page = (extra: object) => ({
  title: "배포 롤백", content: body, expectedVersion: 0,
  sources: [{ slug: "배포-회의록", version: 2 }, { slug: "롤백-기록", version: 1 }], ...extra,
});

test("위키 페이지를 만들고 고치고 지우며 오류 표의 각 경우를 돌려준다", async ({ request }) => {
  const db = new PrismaClient();
  const { space, api, write, read, viewer, userId, doc, cleanup } = await setup(db, request);
  let other: { id: string } | null = null;
  try {
    await doc("배포 회의록", "첫 회의");
    expect((await request.put(`${api}/pages/${encodeURIComponent("배포-회의록")}`, { headers: write, data: { title: "배포 회의록", content: "둘째 회의" } })).status()).toBe(200);
    await doc("롤백 기록", "롤백했다");
    const wikiUrl = `${api}/wiki-pages`;

    const created = await request.post(wikiUrl, { headers: write, data: page({}) });
    expect(created.status()).toBe(201);
    expect(await created.json()).toMatchObject({ slug: "배포-롤백", version: 1, link: "[[wiki/배포 롤백]]" });
    expect(await db.wikiPageSource.count({ where: { wikiPage: { slug: "wiki-배포-롤백" } } })).toBe(2);
    const row = await db.page.findFirstOrThrow({ where: { slug: "wiki-배포-롤백" }, include: { revisions: true } });
    expect(row.kind).toBe("wiki");
    expect(row.revisions[0].source).toBe("api");

    // 같은 slug의 페이지
    const dup = await request.post(wikiUrl, { headers: write, data: page({}) });
    expect(dup.status()).toBe(409);
    expect(await dup.json()).toMatchObject({ slug: "배포-롤백" });
    // 같은 slug의 문서: 제목 "Wiki 사용법"의 slug는 wiki-사용법
    await doc("Wiki 사용법", "문서");
    const taken = await request.post(wikiUrl, { headers: write, data: { title: "사용법", content: "", expectedVersion: 0, sources: [] } });
    expect(taken.status()).toBe(409);
    const takenBody = await taken.json();
    expect(takenBody).toMatchObject({ conflictsWith: "wiki-사용법" });
    expect(takenBody).not.toHaveProperty("slug");
    // 새 slug(wiki-개요)가 이미 원문 문서의 이름으로 해석된다: slug "개요-문서", 제목 "Wiki 개요"
    await doc("개요 문서", "");
    await db.page.update({ where: { spaceId_slug: { spaceId: space.id, slug: "개요-문서" } }, data: { title: "Wiki 개요" } });
    await doc("이름 캐시 갱신", "");
    const hijacked = await request.post(wikiUrl, { headers: write, data: { title: "개요", content: "", expectedVersion: 0, sources: [] } });
    expect(hijacked.status()).toBe(409);
    expect(await hijacked.json()).toMatchObject({ conflictsWith: "개요-문서" });

    // 제목 규칙
    for (const title of ["!!!", "status", "reviews"]) {
      expect((await request.post(wikiUrl, { headers: write, data: page({ title }) })).status(), title).toBe(400);
    }
    expect((await request.post(wikiUrl, { headers: write, data: page({ title: "wiki/중복" }) })).status()).toBe(400);

    // 인용 검사
    const missing = await request.post(wikiUrl, { headers: write, data: page({ title: "없는 인용", content: "[[없는 문서]] [[배포 회의록]] [[롤백 기록]]" }) });
    expect(missing.status()).toBe(400);
    expect((await missing.json()).missing).toEqual(["없는 문서"]);
    const mismatch = await request.post(wikiUrl, { headers: write, data: page({ title: "불일치", sources: [{ slug: "롤백-기록", version: 1 }] }) });
    expect(mismatch.status()).toBe(400);
    expect(await mismatch.json()).toMatchObject({ notInSources: ["배포-회의록"], notInBody: [] });
    const extra = await request.post(wikiUrl, { headers: write, data: page({ title: "초과", content: "[[롤백 기록]]" }) });
    expect(extra.status()).toBe(400);
    expect(await extra.json()).toMatchObject({ notInSources: [], notInBody: ["배포-회의록"] });

    // 근거 항목 오류: 없는 문서, 없는 버전, 위키 페이지, 다른 스페이스 문서, 휴지통
    other = await db.space.create({ data: { key: `wikiother-${randomUUID()}`, name: "다른 스페이스" } });
    await db.page.create({ data: {
      spaceId: other.id, slug: "other-space-doc", title: "다른 스페이스 문서", content: "x", createdById: userId, updatedById: userId,
      revisions: { create: { version: 1, title: "다른 스페이스 문서", content: "x", authorId: userId, source: "web" } },
    } });
    await doc("버려질 문서", "x");
    expect((await request.delete(`${api}/pages/${encodeURIComponent("버려질-문서")}`, { headers: write })).status()).toBe(200);
    const invalid = await request.post(wikiUrl, { headers: write, data: {
      title: "잘못된 근거", content: "", expectedVersion: 0,
      sources: [{ slug: "없는-문서", version: 1 }, { slug: "롤백-기록", version: 9 }, { slug: "wiki-배포-롤백", version: 1 },
        { slug: "other-space-doc", version: 1 }, { slug: "버려질-문서", version: 1 }],
    } });
    expect(invalid.status()).toBe(400);
    const { invalidSources } = await invalid.json();
    expect(invalidSources.map((s: { slug: string }) => s.slug)).toEqual(["없는-문서", "롤백-기록", "wiki-배포-롤백", "other-space-doc", "버려질-문서"]);
    expect(invalidSources.every((s: { reason: string }) => s.reason)).toBe(true);
    expect(invalidSources.find((s: { slug: string }) => s.slug === "other-space-doc").reason).toContain("없는 문서");
    // 다른 스페이스 링크만 추가한 본문은 저장된다
    const cross = await request.post(wikiUrl, { headers: write, data: page({ title: "교차", content: `${body} [[other-space:문서]]` }) });
    expect(cross.status()).toBe(201);
    // 원문을 인용하지 않은 페이지는 받지 않는다. 다른 스페이스나 위키 페이지로 가는 링크는 인용이 아니다
    for (const content of ["대화에서 들은 내용", "[[other-space:문서]]", "[[wiki/배포 롤백]]"]) {
      const bare = await request.post(wikiUrl, { headers: write, data: { title: "인용 없음", content, expectedVersion: 0, sources: [] } });
      expect(bare.status(), content).toBe(400);
      expect((await bare.json()).error, content).toContain("원문 문서를 하나도 인용하지 않은");
    }

    // 형식 오류
    for (const bad of [{ sources: "x" }, { expectedVersion: -1 }, { role: "none" }, { title: 3 }, { sources: [{ slug: "롤백-기록", version: 1 }, { slug: "롤백-기록", version: 1 }] }]) {
      expect((await request.post(wikiUrl, { headers: write, data: page({ title: "형식", ...bad }) })).status(), JSON.stringify(bad)).toBe(400);
    }

    // 역할은 하나뿐이고 동시 생성은 한쪽만 이긴다
    const both = await Promise.all([1, 2].map(n => request.post(wikiUrl, { headers: write, data: { title: `개요 ${n}`, content: "", expectedVersion: 0, sources: [], role: "overview" } })));
    expect(both.map(r => r.status()).sort()).toEqual([201, 409]);
    const loser = await (await request.post(wikiUrl, { headers: write, data: { title: "개요 3", content: "", expectedVersion: 0, sources: [], role: "overview" } })).json();
    expect(loser.slug).toMatch(/^개요-[12]$/);
    expect(await db.page.count({ where: { spaceId: space.id, wikiRole: "overview", deletedAt: null } })).toBe(1);

    // 수정
    const url = `${wikiUrl}/${encodeURIComponent("배포-롤백")}`;
    const put = await request.put(url, { headers: write, data: page({ expectedVersion: 1 }) });
    expect(put.status()).toBe(200);
    expect(await put.json()).toMatchObject({ slug: "배포-롤백", version: 2 });
    expect((await db.pageRevision.findFirstOrThrow({ where: { page: { slug: "wiki-배포-롤백", spaceId: space.id }, version: 2 } })).source).toBe("api");
    const stale = await request.put(url, { headers: write, data: page({ expectedVersion: 1 }) });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ currentVersion: 2 });
    expect((await request.put(url, { headers: write, data: page({ expectedVersion: 2, role: "rules" }) })).status()).toBe(400);
    // 개요는 인용 없이 고칠 수 있고, 다른 페이지는 인용을 모두 빼면 받지 않는다
    const overviewEdit = await request.put(`${wikiUrl}/${encodeURIComponent(loser.slug)}`, { headers: write, data: { title: loser.slug.replace("-", " "), content: "안내", expectedVersion: 1, sources: [] } });
    expect(overviewEdit.status()).toBe(200);
    const stripped = await request.put(url, { headers: write, data: { title: "배포 롤백", content: "인용 없는 본문", expectedVersion: 2, sources: [] } });
    expect(stripped.status()).toBe(400);
    expect((await stripped.json()).error).toContain("원문 문서를 하나도 인용하지 않은");
    // 제목을 바꿔도 link는 같은 페이지(저장된 slug)로 이어지고, 그 링크를 본문에 쓴 다른 페이지가 저장된다
    const renamed = await request.put(url, { headers: write, data: page({ expectedVersion: 2, title: "배포 되돌리기" }) });
    expect(renamed.status()).toBe(200);
    const renamedBody = await renamed.json();
    expect(renamedBody).toMatchObject({ slug: "배포-롤백", version: 3, link: "[[wiki/배포-롤백|배포 되돌리기]]" });
    const citing = await request.post(wikiUrl, { headers: write, data: { title: "참조 페이지", content: `자세한 내용은 ${renamedBody.link}를 보라. 근거는 [[롤백 기록]].`, expectedVersion: 0, sources: [{ slug: "롤백-기록", version: 1 }] } });
    expect(citing.status()).toBe(201);
    const linkRows = await db.pageLink.findMany({ where: { fromPage: { spaceId: space.id, slug: "wiki-참조-페이지" } }, select: { toSlug: true } });
    expect(linkRows.map(r => r.toSlug).sort()).toEqual(["wiki-배포-롤백", "롤백-기록"].sort());
    expect((await request.put(`${wikiUrl}/없음`, { headers: write, data: page({ expectedVersion: 1 }) })).status()).toBe(404);
    expect((await request.put(`${wikiUrl}/${encodeURIComponent("배포-회의록")}`, { headers: write, data: page({ expectedVersion: 2 }) })).status()).toBe(404);

    // 권한
    for (const headers of [viewer, read]) {
      expect((await request.post(wikiUrl, { headers, data: page({ title: "권한" }) })).status()).toBe(403);
      expect((await request.put(url, { headers, data: page({ expectedVersion: 2 }) })).status()).toBe(403);
      expect((await request.delete(`${url}?expectedVersion=2`, { headers })).status()).toBe(403);
    }

    // 삭제
    expect((await request.delete(`${url}?expectedVersion=1`, { headers: write })).status()).toBe(409);
    expect((await request.delete(url, { headers: write })).status()).toBe(400);
    const del = await request.delete(`${url}?expectedVersion=3`, { headers: write });
    expect(del.status()).toBe(200);
    expect(await del.json()).toMatchObject({ slug: "배포-롤백", version: 3 });
    expect((await db.page.findFirstOrThrow({ where: { spaceId: space.id, deletedSlug: "wiki-배포-롤백" } })).deletedAt).not.toBeNull();
    expect((await request.get(`${api}/pages/wiki-${encodeURIComponent("배포-롤백")}`, { headers: read })).status()).toBe(404);
    expect((await request.delete(`${url}?expectedVersion=3`, { headers: write })).status()).toBe(404);
  } finally {
    if (other) await db.space.delete({ where: { id: other.id } });
    await cleanup();
  }
});

test("사람이 편집기와 이력 복원으로 위키 페이지를 고치면 근거를 서버가 다시 정한다", async ({ page: browser, request }) => {
  const db = new PrismaClient();
  const { space, api, write, doc, cleanup } = await setup(db, request);
  try {
    await doc("배포 회의록", "첫 회의");
    expect((await request.put(`${api}/pages/${encodeURIComponent("배포-회의록")}`, { headers: write, data: { title: "배포 회의록", content: "둘째 회의" } })).status()).toBe(200);
    await doc("롤백 기록", "롤백했다");
    await doc("휴지통 문서", "곧 버린다");
    expect((await request.post(`${api}/wiki-pages`, { headers: write, data: page({}) })).status()).toBe(201);
    const sources = async () => (await db.wikiPageSource.findMany({
      where: { wikiPage: { spaceId: space.id, slug: "wiki-배포-롤백" } }, include: { sourcePage: { select: { slug: true } } },
    })).map(s => `${s.sourcePage.slug}@${s.sourceVersion}`).sort();
    expect(await sources()).toEqual(["롤백-기록@1", "배포-회의록@2"]);

    await login(browser, "wiki-admin", "admin1234");
    const save = async (content: string) => {
      await browser.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}/edit`);
      await fillMarkdown(browser, content);
      await browser.getByRole("button", { name: "저장", exact: true }).click();
      await expect(browser).not.toHaveURL(/\/edit/);
    };

    // 본문에서 문서 하나를 빼면 그 근거만 남고 기록된 버전은 그대로다
    await save("[[롤백 기록]]만 남긴다.");
    expect(await sources()).toEqual(["롤백-기록@1"]);

    // 휴지통에 있는 문서로 가는 링크는 저장되지만 근거가 되지 않는다. 새 근거는 최신 버전으로 기록한다.
    expect((await request.delete(`${api}/pages/${encodeURIComponent("휴지통-문서")}`, { headers: write })).status()).toBe(200);
    await save("[[롤백 기록]] [[휴지통 문서]] [[배포 회의록]]");
    expect((await db.page.findFirstOrThrow({ where: { spaceId: space.id, slug: "wiki-배포-롤백" } })).version).toBe(3);
    expect(await sources()).toEqual(["롤백-기록@1", "배포-회의록@2"]);
    expect((await request.put(`${api}/pages/${encodeURIComponent("배포-회의록")}`, { headers: write, data: { title: "배포 회의록", content: "셋째 회의" } })).status()).toBe(200);
    await save("[[배포 회의록]]");
    expect(await sources()).toEqual(["배포-회의록@2"]);

    // 이력에서 v1로 복원하면 근거가 복원된 본문과 맞는다(없던 근거는 최신 버전)
    await browser.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}/history/1`);
    browser.once("dialog", d => d.accept());
    await browser.getByRole("button", { name: "이 버전으로 복원" }).click();
    await expect(browser).not.toHaveURL(/history/);
    await expect.poll(sources).toEqual(["롤백-기록@1", "배포-회의록@2"]);
  } finally {
    await cleanup();
  }
});
