import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { listAttachmentUsage } from "../src/lib/attachment-usage";
import { listBrokenWikiLinks } from "../src/lib/broken-wiki-links";
import { prisma } from "../src/lib/db";
import { listOrphanPages } from "../src/lib/orphan-pages";
import { fillLinksToNewSpace, fillMissingLinks } from "../src/lib/page-links";
import { deletePageInSpace, restoreTrashedPage } from "../src/lib/page-trash";
import { createPageInSpace, updatePageInSpace } from "../src/lib/pages";
import { getBacklinks, invalidateBacklinks } from "../src/lib/wiki-link-destinations";
import { wikiSlug } from "../src/lib/wiki-page-slug";
import { wikiStatus } from "../src/lib/wiki-pages";

// DB만 쓰는 테스트다. 서버와 로그인이 필요 없다.
process.env.AUTH_URL = "http://localhost:3000";
test.afterAll(() => prisma.$disconnect());

type Space = { id: string; key: string };
const by = "링크 시험";
const slug = "배포-가이드", encoded = encodeURIComponent(slug);

async function withSpaces(run: (home: Space, other: Space) => Promise<void>) {
  const mark = randomUUID().slice(0, 8);
  const make = (key: string) => prisma.space.create({ data: { key: `${key}-${mark}`, name: key, visibility: "restricted" } });
  const home = await make("home"), other = await make("other");
  try { await run(home, other); } finally {
    await prisma.space.deleteMany({ where: { key: { endsWith: mark } } });
  }
}

const write = (space: Space, title: string, content: string) => createPageInSpace({ spaceId: space.id, title, content, authorId: by });
async function titles(space: Space, target: string, readable: Space[]) {
  invalidateBacklinks();
  return (await getBacklinks(space, target, readable)).map(page => page.title);
}
const missing = (spaces: Space[]) => prisma.page.count({
  where: { spaceId: { in: spaces.map(s => s.id) }, OR: [{ linksVersion: null }, { linksVersion: { not: { equals: prisma.page.fields.version } } }] },
});

test("저장할 때 적은 링크로 찾은 결과가 본문에서 찾은 결과와 같다", async () => {
  await withSpaces(async (home, other) => {
    const url = `/s/${home.key}/${slug}`;
    const long = Array.from({ length: 100 }, () => randomUUID()).join("-");
    const linking = [
      "[[배포 가이드]]", "[[배포 가이드|안내]]", "[[배포 가이드#설치]]", `[[${home.key}:배포 가이드]]`, `[[${home.key}:배포 가이드#설치]]`, "[[예전 제목]]",
      "[[배포&#45;가이드]]", String.raw`[[배포\_가이드]]`, `[절차](./${slug})`, `[절차](${slug})`, `[절차](${url}?mode=read#설치)`, `[절차](${url}/)`,
      `[절차](/s/${home.key}/${encoded})`, "[절차](./배포&#45;가이드)", String.raw`[절차](./배포\-가이드)`, `[절차](../${home.key}/${slug})`,
      `[절차][ref]\n\n[ref]: ${slug}`, `<http://localhost:3000/s/${home.key}/${encoded}>`, `http://localhost:3000${encodeURI(url)} 참고`,
      `[[배포 가이드#겹친 제목]] [[배포 가이드#절]]`,
    ];
    const unrelated = [
      `[다른 사이트](https://other.example${url})`, `[이력](${url}/history)`, `![그림](${url})`, `\`[[배포 가이드]] [절차](${url})\``, `${slug} & 100%`,
      "[[배포 가이드#겹친 제목]]", `[[${home.key}:겹친 이름]]`, "[잘못된 주소](/s/%00/%00) [잘못된 주소](/s/%ff/a)", `[너무 긴 주소](./${long}) [[${long}]]`,
      `[[${other.key}:배포 가이드]]`, `[다른 스페이스](/s/${other.key}/${slug})`, "[[없는 문서]]", "링크 없음",
    ];
    // 두 스페이스에 같은 본문을 두어, 스페이스마다 다르게 이어지는 링크도 비교한다.
    const contents = [...linking, ...unrelated];
    const title = (space: Space, i: number) => `원본 ${space.key} ${String(i).padStart(2, "0")}`;
    for (const space of [home, other]) {
      await write(space, "예전 제목", "");
      await updatePageInSpace({ spaceId: space.id, slug: "예전-제목", title: "배포 안내", content: "[나](#절)", authorId: by });
      await prisma.page.updateMany({ where: { spaceId: space.id, slug: "예전-제목" }, data: { slug } });
      // 제목이 링크 글자와 똑같은 문서가 있으면 [[a#b]]와 [[a:b]]는 그 문서로 간다.
      await write(space, "배포 가이드#겹친 제목", "");
      await write(space, "겹친 이름", "");
      if (space === other) await write(space, `${home.key}:겹친 이름`, "");
      for (const [i, content] of contents.entries()) await write(space, title(space, i), content);
    }
    const spaces = [home, other];
    expect(await missing(spaces)).toBe(0);
    const targets = [slug, "배포-가이드-겹친-제목", "겹친-이름"];
    const look = async () => {
      const result: Record<string, string[]> = {};
      for (const space of spaces) for (const target of targets) for (const readable of [spaces, [space]]) {
        result[`${space.key} ${target} ${readable.length}`] = await titles(space, target, readable);
      }
      return result;
    };
    const recorded = await look();
    expect(recorded[`${home.key} ${slug} 1`]).toEqual(linking.map((_, i) => title(home, i)));

    // 옛 서버가 저장한 문서처럼 만들어 본문에서 찾게 한다.
    await prisma.page.updateMany({ where: { spaceId: { in: spaces.map(s => s.id) } }, data: { linksVersion: null } });
    expect(await look()).toEqual(recorded);

    const before = await prisma.page.findMany({ where: { spaceId: home.id }, select: { id: true, updatedAt: true }, orderBy: { id: "asc" } });
    await Promise.all([fillMissingLinks(), fillMissingLinks()]);
    expect(await missing(spaces)).toBe(0);
    expect(await look()).toEqual(recorded);
    // 채우기는 문서를 고친 것이 아니다.
    expect(await prisma.page.findMany({ where: { spaceId: home.id }, select: { id: true, updatedAt: true }, orderBy: { id: "asc" } })).toEqual(before);
    const rows = await prisma.pageLink.findMany({ where: { fromPage: { spaceId: home.id } }, select: { fromPageId: true, toSpaceId: true, toSlug: true, address: true, unlessName: true } });
    expect(new Set(rows.map(row => JSON.stringify(row))).size).toBe(rows.length);
  });
});

test("링크를 고치거나 문서를 지우고 되살리면 목록이 바로 따라간다", async () => {
  await withSpaces(async home => {
    await write(home, "배포 가이드", "");
    await write(home, "점검표", "[절차](./배포-가이드) [나](#절)");
    expect(await titles(home, slug, [home])).toEqual(["점검표"]);
    await updatePageInSpace({ spaceId: home.id, slug: "점검표", title: "점검표", content: "뺐다", authorId: by });
    expect(await titles(home, slug, [home])).toEqual([]);
    await updatePageInSpace({ spaceId: home.id, slug: "점검표", title: "점검표", content: "[[배포 가이드]] [나](#절)", authorId: by });
    const id = await deletePageInSpace(home.id, "점검표", by);
    expect(await titles(home, slug, [home])).toEqual([]);
    // 다른 주소로 되살려도, 원래 주소를 새로 쓰는 문서를 링크한 것으로 보이지 않는다.
    await write(home, "점검표", "새 문서");
    expect(await restoreTrashedPage(home.id, id!, "옛 점검표")).toMatchObject({ status: "restored" });
    expect(await titles(home, slug, [home])).toEqual(["점검표"]);
    expect(await titles(home, "점검표", [home])).toEqual([]);
  });
});

test("먼저 걸어 둔 링크도 스페이스를 만들면 이어진다", async () => {
  await withSpaces(async home => {
    const key = `later-${home.key.slice(5)}`;
    await write(home, "이름으로", `[[${key}:새 문서]]`);
    await write(home, "주소로", `[새 문서](/s/${key}/새-문서)`);
    const later = await prisma.space.create({ data: { key, name: "나중", visibility: "restricted" } });
    await fillLinksToNewSpace(key);
    await write(later, "새 문서", "");
    expect((await titles(later, "새-문서", [home, later])).sort()).toEqual(["이름으로", "주소로"]);
  });
});

test("깨진 위키링크와 링크되지 않은 문서를 본문이 아니라 저장할 때 적은 기록으로 찾는다", async () => {
  await withSpaces(async (home, other) => {
    await write(home, "배포 가이드", "## 설치\n\n## 설치\n\n[[배포 가이드#설치]]");
    await write(home, "배포 가이드#겹친 제목", "");
    await write(home, "new", "");
    await write(other, "안내", "## 절\n\n[돌아가기](/s/" + home.key + "/마-코드)");
    await write(home, "가 이름", "[[없는 문서]] [[없는 문서|별칭]] [[배포 가이드]] [[new]] [[가 이름]]");
    await write(home, "나 소제목", "## 여기\n\n[[배포 가이드#설치-2]] [[배포 가이드#없는 절]] [[#여기]] [[#없는 여기]]");
    await write(home, "다 다른 스페이스", `[[${other.key}:없는 문서]] [[${other.key}:안내#절]] [[${other.key}:안내#없는 절]] [[no-such-space:문서]]`);
    await write(home, "라 겹친 제목", "[[배포 가이드#겹친 제목]] [주소](./나-소제목)");
    await write(home, "마 코드", "`[[없는 코드]]`");
    const page = (target: string, space: Space, title: string) => ({ target, spaceKey: space.key, missing: "page", title });
    const section = (target: string, space: Space, slug: string) => ({ target, spaceKey: space.key, missing: "section", slug });
    const broken = [
      { slug: "가-이름", title: "가 이름", issues: [page("없는 문서", home, "없는 문서")] },
      { slug: "나-소제목", title: "나 소제목", issues: [section("배포 가이드#없는 절", home, "배포-가이드"), section("#없는 여기", home, "나-소제목")] },
    ];
    const outside = { slug: "다-다른-스페이스", title: "다 다른 스페이스", issues: [
      page(`${other.key}:없는 문서`, other, "없는 문서"), section(`${other.key}:안내#없는 절`, other, "안내"),
    ] };
    const check = async () => {
      expect(await listBrokenWikiLinks(home, [home, other])).toEqual([...broken, outside]);
      expect(await listBrokenWikiLinks(home, [home])).toEqual(broken);
      const orphans = async (readable: Space[]) => (await listOrphanPages(home, readable)).map(p => p.title).sort();
      expect(await orphans([home, other])).toEqual(["new", "가 이름", "다 다른 스페이스", "라 겹친 제목"]);
      expect(await orphans([home])).toEqual(["new", "가 이름", "다 다른 스페이스", "라 겹친 제목", "마 코드"]);
    };
    await check();

    // 옛 서버가 저장해 기록이 없는 문서는 본문에서 찾는다.
    const ours = { spaceId: { in: [home.id, other.id] } };
    await prisma.page.updateMany({ where: ours, data: { linksVersion: null } });
    await prisma.pageLink.deleteMany({ where: { fromPage: ours } });
    await check();

    // 모두 적은 뒤에는 본문을 읽지 않는다. 본문을 지워도 결과가 같다.
    await fillMissingLinks();
    await prisma.page.updateMany({ where: ours, data: { content: "" } });
    await check();
  });
});

test("첨부파일을 쓰는 문서와 LLM Wiki의 끊어진 링크를 본문이 아니라 저장할 때 적은 기록으로 찾는다", async () => {
  await withSpaces(async (home, other) => {
    const upload = async (space: Space, filename: string) => (await prisma.attachment.create({
      data: { spaceId: space.id, filename, mime: "image/png", size: 1, storageKey: randomUUID(), uploaderId: by },
    })).id;
    const wiki = (title: string, content: string) =>
      createPageInSpace({ spaceId: home.id, title, content, authorId: by, kind: "wiki", slug: wikiSlug(title)! });
    const picture = await upload(home, "1 그림"), report = await upload(home, "2 보고서"), foreign = await upload(other, "남의 파일");
    const url = `/api/attachments/${picture}`;
    await write(home, "나 주소", `<http://localhost:3000${url}> [상대](../..${url}) [남의 파일](/api/attachments/${foreign})`);
    await write(home, "가 그림", `![그림](${url}) [받기](${url})`);
    await write(home, "다 아님", `\`[예시](${url})\` ${url} [밖](https://other.example${url}) [문서](${url}/a) [잘못된 주소](/api/attachments/%00)`);
    await write(other, "다른 스페이스", `![그림](${url})`);
    await wiki("라 개요", `[[wiki/마 배포]] [[wiki/없는 페이지]] [[wiki/없는 페이지|별칭]] \`[[wiki/코드]]\` [받기](${url})`);
    await wiki("마 배포", `[[가 그림]] [[wiki/라 개요#절]] [[없는 문서#절]] [[${home.key}:wiki/또 없는 페이지]] [[${other.key}:wiki/남의 페이지]]`);

    const usage = async () => Object.fromEntries((await listAttachmentUsage(home, "")).map(file => [file.filename, file.pages.map(page => page.title)]));
    const broken = async () => (await wikiStatus(home.id, { offset: 0, limit: 1 })).brokenLinks;
    expect(await usage()).toEqual({ "1 그림": ["가 그림", "나 주소", "라 개요"], "2 보고서": [] });
    const deploy = { slug: "마-배포", title: "마 배포", targets: ["wiki/또 없는 페이지", "없는 문서"] };
    expect(await broken()).toEqual([{ slug: "라-개요", title: "라 개요", targets: ["wiki/없는 페이지"] }, deploy]);

    // 옛 서버가 고친 문서는 기록이 옛 본문의 것이다. 본문에서 찾는다.
    for (const [title, content] of [["가 그림", `[받기](/api/attachments/${report})`], ["라 개요", `![그림](${url}) [[wiki/새로 없는 페이지]]`]]) {
      await prisma.page.updateMany({ where: { spaceId: home.id, title }, data: { content, version: 2 } });
    }
    const check = async () => {
      expect(await usage()).toEqual({ "1 그림": ["나 주소", "라 개요"], "2 보고서": ["가 그림"] });
      expect(await broken()).toEqual([{ slug: "라-개요", title: "라 개요", targets: ["wiki/새로 없는 페이지"] }, deploy]);
    };
    await check();

    // 모두 적은 뒤에는 본문을 읽지 않는다. 본문을 지워도 결과가 같다.
    await fillMissingLinks();
    await prisma.page.updateMany({ where: { spaceId: home.id }, data: { content: "" } });
    await check();
  });
});
