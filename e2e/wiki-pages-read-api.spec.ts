import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { wikiSlugOfPath } from "../src/lib/wiki-page-slug";
import { expect, test, type APIRequestContext } from "@playwright/test";

async function issue(db: PrismaClient, userId: string, spaceId: string, readOnly = false) {
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId, spaceId, name: "토큰", readOnly, prefix: secret.slice(0, 12),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  return { Authorization: `Bearer ${secret}` };
}

async function setup(db: PrismaClient, request: APIRequestContext) {
  const space = await db.space.create({ data: { key: `wr-${randomUUID().slice(0, 8)}`, name: "위키 페이지 조회", visibility: "restricted" } });
  const editorId = randomUUID();
  const viewerId = randomUUID();
  await db.user.create({ data: { id: editorId, name: "편집자" } });
  await db.user.create({ data: { id: viewerId, name: "열람자" } });
  await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: editorId, role: "editor" } });
  await db.spacePermission.create({ data: { spaceId: space.id, subjectType: "user", subjectRef: viewerId, role: "viewer" } });
  const write = await issue(db, editorId, space.id);
  const viewer = await issue(db, viewerId, space.id);
  const readOnly = await issue(db, editorId, space.id, true);
  const api = `/api/spaces/${space.key}`;
  const doc = async (title: string, content = "내용") => {
    const res = await request.post(`${api}/pages`, { headers: write, data: { title, content } });
    expect(res.status()).toBe(201);
    return res.json();
  };
  const cleanup = async () => {
    await db.space.delete({ where: { id: space.id } });
    await db.user.deleteMany({ where: { id: { in: [editorId, viewerId] } } });
    await db.$disconnect();
  };
  return { space, api, write, viewer, readOnly, doc, cleanup };
}

test("위키 페이지 조회·상태·반영 표시", async ({ request }) => {
  const db = new PrismaClient();
  const { space, api, write, viewer, readOnly, doc, cleanup } = await setup(db, request);
  const wiki = `${api}/wiki-pages`;
  const put = (url: string, data: unknown, headers = write) => request.put(url, { headers, data });
  const status = async () => (await request.get(`${wiki}/status`, { headers: write })).json();
  const reviews = (sources: { slug: string; version: number }[], headers = write) => put(`${wiki}/reviews`, { sources }, headers);
  let other: { id: string; key: string } | null = null;
  try {
    // 1. 위키 없는 스페이스
    const empty = await request.get(`${wiki}/status`, { headers: write });
    expect(empty.status()).toBe(200);
    expect(await empty.json()).toMatchObject({
      hasWiki: false, backlog: [], backlogTotal: 0, nextOffset: null, changedPages: [], trashedSourcePages: [],
      brokenLinks: [], orphanPages: [], singleSourcePages: [],
    });
    const first = await doc("원문 A", "첫 내용");
    expect(first.wiki).toBeNull();

    // 2. 문서 B, C와 위키 페이지
    await doc("원문 B");
    await doc("원문 C");
    const save = async (title: string, content: string, sources: { slug: string; version: number }[], role?: string) => {
      const res = await request.post(wiki, { headers: write, data: { title, content, expectedVersion: 0, sources, ...(role && { role }) } });
      expect(res.status(), await res.text()).toBe(201);
      return res.json();
    };
    const P = await save("페이지 P", "**핵심**은 [[원문 A]]와 [[원문 B]]에 있다.", [{ slug: "원문-a", version: 1 }, { slug: "원문-b", version: 1 }]);
    await save("페이지 Q", "[[원문 A]]만 근거다.", [{ slug: "원문-a", version: 1 }]);
    await save("개요", "[[wiki/페이지 P]]를 보라.", [], "overview");

    // 문서 읽기 응답의 kind
    const kindOf = async (slug: string, qs = "") =>
      (await (await request.get(`${api}/pages/${encodeURIComponent(slug)}${qs}`, { headers: viewer })).json()).kind;
    expect(await kindOf("원문-a")).toBe("document");
    expect(await kindOf(wikiSlugOfPath(P.slug))).toBe("wiki");
    expect(await kindOf(wikiSlugOfPath(P.slug), "?version=1")).toBe("wiki");

    // 3. 목록
    const list = await (await request.get(wiki, { headers: viewer })).json();
    expect(list.pages).toHaveLength(3);
    expect(list.overview).toBe("개요");
    expect(list.rules).toBeNull();
    const listedP = list.pages.find((p: { slug: string }) => p.slug === P.slug);
    expect(listedP).toMatchObject({ title: "페이지 P", sourceCount: 2, changedSourceCount: 0, version: 1, link: "[[wiki/페이지 P]]" });
    expect(typeof listedP.excerpt).toBe("string");
    expect(listedP.excerpt).toContain("핵심은 원문 A와 원문 B에 있다.");
    expect((await (await request.get(`${wiki}?q=${encodeURIComponent("핵심")}`, { headers: viewer })).json()).pages).toHaveLength(1);
    // 웹 탭과 같은 검색어 검사: NUL이나 160자 초과는 400
    for (const q of ["%00", "가".repeat(161)]) {
      const bad = await request.get(`${wiki}?q=${q}`, { headers: viewer });
      expect(bad.status(), q.slice(0, 5)).toBe(400);
      expect((await bad.json()).error).toBe("검색어가 올바르지 않습니다.");
    }

    // 4. 상태
    let s = await status();
    expect(s.hasWiki).toBe(true);
    expect(s.backlog.map((b: { slug: string }) => b.slug).sort()).toEqual(["원문-a", "원문-b", "원문-c"]);
    expect(s.backlog.find((b: { slug: string }) => b.slug === "원문-a").citedBy.map((c: { slug: string }) => c.slug).sort()).toEqual(["페이지-p", "페이지-q"]);
    expect(s.orphanPages.map((p: { slug: string }) => p.slug)).toEqual(["페이지-q"]);
    expect(s.singleSourcePages).toEqual([expect.objectContaining({ slug: "페이지-q", source: "원문-a" })]);

    // 5. 반영 표시
    expect((await reviews([{ slug: "원문-a", version: 1 }, { slug: "원문-b", version: 1 }, { slug: "원문-c", version: 1 }])).status()).toBe(200);
    s = await status();
    expect(s.backlog).toEqual([]);

    // 6. 원문 A 수정
    const upd = await request.put(`${api}/pages/${encodeURIComponent("원문-a")}`, { headers: write, data: { title: "원문 A", content: "둘째 내용", expectedVersion: 1 } });
    expect(upd.status()).toBe(200);
    const updBody = await upd.json();
    expect(updBody.wiki.citedBy.map((c: { slug: string }) => c.slug).sort()).toEqual(["페이지-p", "페이지-q"]);
    expect(updBody.wiki.citedBy[0].citedVersion).toBe(1);
    s = await status();
    expect(s.changedPages.map((p: { slug: string }) => p.slug).sort()).toEqual(["페이지-p", "페이지-q"]);
    expect(s.backlog.map((b: { slug: string }) => b.slug)).toEqual(["원문-a"]);
    const detail = await (await request.get(`${wiki}/${encodeURIComponent(P.slug)}`, { headers: viewer })).json();
    expect(detail.sources.find((x: { slug: string }) => x.slug === "원문-a")).toMatchObject({ citedVersion: 1, currentVersion: 2, changed: true, trashed: false });
    expect(detail.linkedFrom).toEqual([{ slug: "개요", title: "개요" }]);
    expect(detail.link).toBe("[[wiki/페이지 P]]");

    // 7. A@2 반영
    expect((await reviews([{ slug: "원문-a", version: 2 }])).status()).toBe(200);
    s = await status();
    expect(s.changedPages).toEqual([]);
    expect(s.backlog).toEqual([]);
    const after = await (await request.get(`${wiki}/${encodeURIComponent(P.slug)}`, { headers: viewer })).json();
    expect(after.sources.find((x: { slug: string }) => x.slug === "원문-a")).toMatchObject({ citedVersion: 1, currentVersion: 2, changed: false });

    // 8. 잘못된 반영 표시는 전부 거절된다
    for (const bad of [{ slug: "원문-a", version: 1 }, { slug: "원문-a", version: 9 }, { slug: wikiSlugOfPath(P.slug), version: 1 }, { slug: "없는-문서", version: 1 }]) {
      const res = await reviews([{ slug: "원문-c", version: 1 }, bad]);
      expect(res.status()).toBe(400);
      const { invalidSources } = await res.json();
      expect(invalidSources).toEqual([expect.objectContaining({ slug: bad.slug })]);
      if (bad.slug === wikiSlugOfPath(P.slug)) expect(invalidSources[0].reason).toContain("LLM Wiki 페이지입니다");
      else expect(invalidSources[0].reason).not.toContain("LLM Wiki");
    }
    expect((await db.wikiSourceReview.findFirstOrThrow({ where: { page: { slug: "원문-c" } } })).version).toBe(1);
    // 반영 기록이 없는 문서에 처음 보내는 묶음도 일부만 적용되지 않는다
    await doc("원문 D");
    const mixed = await reviews([{ slug: "원문-d", version: 1 }, { slug: "원문-a", version: 1 }]);
    expect(mixed.status()).toBe(400);
    expect(await db.wikiSourceReview.count({ where: { page: { slug: "원문-d" } } })).toBe(0);
    expect((await reviews([])).status()).toBe(400);

    // 10. 끊긴 링크 (P가 B를 인용하는 동안 저장한다)
    const saved = await put(`${wiki}/${encodeURIComponent(P.slug)}`, {
      title: "페이지 P", content: "**핵심**은 [[원문 A]]와 [[원문 B]]에 있다. [[wiki/없는 페이지]]", expectedVersion: 1,
      sources: [{ slug: "원문-a", version: 2 }, { slug: "원문-b", version: 1 }],
    });
    expect(saved.status(), await saved.text()).toBe(200);
    s = await status();
    expect(s.brokenLinks).toEqual([expect.objectContaining({ slug: "페이지-p", targets: ["wiki/없는 페이지"] })]);

    // 10b. 섹션·같은 스페이스 스코프 링크도 끊긴 링크다. 있는 페이지의 섹션 링크와 다른 스페이스 링크는 아니다.
    other = await db.space.create({ data: { key: `wx-${randomUUID().slice(0, 8)}`, name: "다른 스페이스" } });
    const withLinks = await put(`${wiki}/${encodeURIComponent(P.slug)}`, {
      title: "페이지 P", expectedVersion: 2,
      content: `[[원문 A]] [[원문 B]] [[wiki/없는 페이지#섹션]] [[${space.key}:wiki/또 없는 페이지]] [[wiki/페이지 Q#섹션]] [[${other.key}:wiki/남의 페이지]]`,
      sources: [{ slug: "원문-a", version: 2 }, { slug: "원문-b", version: 1 }],
    });
    expect(withLinks.status(), await withLinks.text()).toBe(200);
    s = await status();
    expect(s.brokenLinks).toEqual([expect.objectContaining({ slug: "페이지-p", targets: ["wiki/또 없는 페이지", "wiki/없는 페이지"] })]);

    // 9. B를 휴지통으로
    expect((await request.delete(`${api}/pages/${encodeURIComponent("원문-b")}`, { headers: write })).status()).toBe(200);
    s = await status();
    expect(s.trashedSourcePages).toEqual([expect.objectContaining({ slug: "페이지-p", sources: [{ slug: "원문-b", title: "원문 B" }] })]);
    expect(s.backlog.map((b: { slug: string }) => b.slug)).toEqual(["원문-d"]);
    const trashedDetail = await (await request.get(`${wiki}/${encodeURIComponent(P.slug)}`, { headers: viewer })).json();
    expect(trashedDetail.sources.find((x: { slug: string }) => x.slug === "원문-b")).toMatchObject({ trashed: true });

    // 11. 권한
    expect((await reviews([{ slug: "원문-d", version: 1 }], readOnly)).status()).toBe(403);
    expect((await request.get(wiki, { headers: viewer })).status()).toBe(200);
    expect((await request.get(`${wiki}/status`, { headers: viewer })).status()).toBe(200);
    expect((await request.get(`${wiki}/${encodeURIComponent(P.slug)}`, { headers: viewer })).status()).toBe(200);
    expect((await reviews([{ slug: "원문-d", version: 1 }], viewer)).status()).toBe(403);
    expect((await request.get(`${wiki}/없는-페이지`, { headers: viewer })).status()).toBe(404);
  } finally {
    if (other) await db.space.delete({ where: { id: other.id } });
    await cleanup();
  }
});
