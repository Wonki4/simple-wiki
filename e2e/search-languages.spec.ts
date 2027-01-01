import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "../src/lib/db";
import { searchPages } from "../src/lib/search";
import { listWikiPages } from "../src/lib/wiki-pages";

// DB만 쓰는 테스트다. 서버와 로그인이 필요 없다.
test.afterAll(() => prisma.$disconnect());

type Doc = { slug: string; title?: string; content?: string; kind?: "document" | "wiki" };

async function withSpace(docs: Doc[], run: (spaceId: string) => Promise<void>) {
  const key = `search-lang-${randomUUID()}`;
  const space = await prisma.space.create({ data: { key, name: "검색 언어 검사", visibility: "restricted" } });
  try {
    await prisma.page.createMany({ data: docs.map(d => ({
      spaceId: space.id, slug: d.slug, title: d.title ?? d.slug, content: d.content ?? "", kind: d.kind ?? "document",
      createdById: "search-lang", updatedById: "search-lang",
    })) });
    await run(space.id);
  } finally {
    await prisma.space.delete({ where: { id: space.id } });
  }
}

const slugs = async (query: string, spaceId: string) => (await searchPages(query, [spaceId])).results.map(r => r.slug);

// 낱말마다 글자가 들어 있으면 찾는다. 띄어쓰기가 없는 말, 조사·어미가 붙는 말, 합성어가 있는 말을 고루 넣었다.
const LANGUAGES: [language: string, query: string, content: string][] = [
  ["한국어", "배포 절차", "배포를 할 때는 이 절차를 따른다"],
  ["영어", "deploy step", "Deployment requires three steps before release"],
  ["독일어", "Server Wartung", "Die Serverwartung beginnt um acht"],
  ["스페인어", "servidor reinicio", "Pasos para el reinicio de los servidores"],
  ["프랑스어", "serveur sauvegarde", "La sauvegarde des serveurs est quotidienne"],
  ["튀르키예어", "sunucu yedek", "Sunucunun yedeklerini alma adımları"],
  ["러시아어", "сервер копия", "Резервная копия серверов"],
  ["아랍어", "خادم نشر", "خطوات نشر الخادم الجديد"],
  ["힌디어", "सर्वर बैकअप", "सर्वर का बैकअप कैसे लें"],
  ["베트남어", "máy sao", "Sao lưu máy chủ hằng ngày"],
  ["태국어", "ระบบ ติดตั้ง", "วิธีติดตั้งระบบใหม่"],
  ["일본어", "手順 デプロイ", "本番環境へのデプロイ手順を説明します"],
  ["중국어", "部署 流程", "生产环境的部署流程说明"],
];

test("어느 언어든 낱말이 모두 들어 있는 문서를 찾는다", async () => {
  await withSpace(LANGUAGES.map(([slug, , content]) => ({ slug, content })), async spaceId => {
    for (const [language, query] of LANGUAGES) expect(await slugs(query, spaceId), language).toEqual([language]);
  });
});

// 문서가 2,000개를 넘으면 색인으로 후보를 좁힌다(src/lib/search.ts의 SMALL_SCOPE).
test("문서가 많은 범위에서도 같은 문서를 찾는다", async () => {
  const filler = Array.from({ length: 2001 }, (_, i) => ({ slug: `filler-${i}`, content: "그 밖의 메모" }));
  const more: Doc[] = [
    { slug: "phrase", content: "이번 v2 배포는 월요일이다" }, { slug: "symbols", content: "C++ 모듈과 max_tokens 값, 사용률 100%" },
    { slug: "emoji", content: "끝났다 😀🎉🎉" }, { slug: "accent", content: "Étape du Déploiement" },
  ];
  await withSpace([...filler, ...LANGUAGES.map(([slug, , content]) => ({ slug, content })), ...more], async spaceId => {
    for (const [language, query] of LANGUAGES) expect(await slugs(query, spaceId), language).toEqual([language]);
    for (const [query, slug] of [
      ["\"v2 배포\"", "phrase"], ["\"v2 배포는 월요일\"", "phrase"], ["배포는 월요일이다", "phrase"], ["c++ 모듈", "symbols"], ["max_tokens", "symbols"],
      ["100%", "symbols"], ["😀🎉🎉", "emoji"], ["🎉🎉", "emoji"], ["deploiement etape", "accent"],
    ]) expect(await slugs(query, spaceId), query).toEqual([slug]);
    expect(await slugs("월요일 화요일", spaceId)).toEqual([]);
  });
});

test("낱말 하나라도 없는 문서는 나오지 않고, 제목과 본문에 나뉘어 있어도 찾는다", async () => {
  await withSpace([
    { slug: "half", content: "배포를 한다" },
    { slug: "split", title: "배포 안내", content: "이 절차를 따른다" },
  ], async spaceId => {
    expect(await slugs("배포 절차", spaceId)).toEqual(["split"]);
  });
});

test("악센트, 대소문자, 전각·반각이 달라도 찾는다", async () => {
  await withSpace([
    { slug: "fr", content: "Étape du Déploiement" },
    { slug: "ja", content: "サーバーの手順" },
    { slug: "ja-half", content: "ｹﾞｰﾄｳｪｲ設定" },
    { slug: "vi", content: "Văn phòng Đà Nẵng" },
    { slug: "wide", content: "Ｇｕｉｄｅ１２ 참고" },
    { slug: "de", content: "ÜBERSICHT" },
    { slug: "nfd", content: "릴리스 점검표".normalize("NFD") },
  ], async spaceId => {
    for (const [query, slug] of [
      ["etape deploiement", "fr"], ["ÉTAPE", "fr"], ["ｻｰﾊﾞｰ 手順", "ja"], ["ゲートウェイ", "ja-half"], ["da nang", "vi"],
      ["guide12", "wide"], ["übersicht", "de"], ["점검표", "nfd"],
    ]) expect(await slugs(query, spaceId), query).toEqual([slug]);
  });
});

// 일본어 탁점은 떼면 다른 글자가 된다.
test("뜻이 달라지는 부호는 떼지 않는다", async () => {
  await withSpace([{ slug: "ha", content: "はす" }, { slug: "ba", content: "ばす" }], async spaceId => {
    expect(await slugs("ばす", spaceId)).toEqual(["ba"]);
    expect(await slugs("はす", spaceId)).toEqual(["ha"]);
  });
});

test("%, _, 역슬래시는 입력한 글자로만 찾는다", async () => {
  await withSpace([
    { slug: "percent", content: "사용률 100% 도달" }, { slug: "wide-percent", content: "사용률 90％ 도달" },
    { slug: "number", content: "사용률 1000 도달" }, { slug: "underscore", content: "max_tokens 값" },
    { slug: "letters", content: "maxAtokens 값" }, { slug: "path", content: "C:\\temp 경로" },
  ], async spaceId => {
    expect(await slugs("100%", spaceId)).toEqual(["percent"]);
    expect(await slugs("90%", spaceId)).toEqual(["wide-percent"]);
    expect(await slugs("max_tokens", spaceId)).toEqual(["underscore"]);
    expect(await slugs("c:\\temp", spaceId)).toEqual(["path"]);
  });
});

test("따옴표로 묶은 말은 붙어 있을 때만 찾고, 낱말 끝의 문장부호는 무시한다", async () => {
  await withSpace([
    { slug: "together", content: "이 배포 절차를 따른다" }, { slug: "apart", content: "절차에 따라 배포한다" },
  ], async spaceId => {
    expect(await slugs("\"배포 절차\"", spaceId)).toEqual(["together"]);
    expect((await slugs("배포, 절차?", spaceId)).sort()).toEqual(["apart", "together"]);
  });
});

test("제목에 있는 낱말이 많은 문서, 본문에 자주 나오는 문서가 위로 온다", async () => {
  const filler = "그 밖의 운영 메모입니다. ".repeat(20);
  await withSpace([
    { slug: "a-once", content: `${filler} 배포를 한 번 언급하고 절차도 한 번 언급` },
    { slug: "b-often", content: `${filler} ${"배포를 할 때 절차를 지킨다. ".repeat(8)}` },
    { slug: "c-half-title", title: "배포를 하는 날", content: `${filler} 절차는 따로 있다` },
    { slug: "d-title", title: "배포용 절차서", content: filler },
  ], async spaceId => {
    expect(await slugs("배포 절차", spaceId)).toEqual(["d-title", "b-often", "c-half-title", "a-once"]);
  });
});

test("제목이 검색어와 같은 문서, 대소문자나 악센트만 다른 문서가 차례로 맨 위에 온다", async () => {
  await withSpace([
    { slug: "a-many", title: "Déploiement 안내", content: "déploiement ".repeat(50) },
    { slug: "b-plain", title: "DEPLOIEMENT" }, { slug: "c-exact", title: "déploiement" },
  ], async spaceId => {
    expect(await slugs("déploiement", spaceId)).toEqual(["c-exact", "b-plain", "a-many"]);
  });
});

test("긴 문서라고 아래로 밀지 않는다", async () => {
  await withSpace([
    { slug: "a-short", content: "배포 한 줄 메모" },
    { slug: "b-long", content: `${"그 밖의 설명입니다. ".repeat(1500)} 배포 기준과 배포 순서` },
  ], async spaceId => {
    expect(await slugs("배포", spaceId)).toEqual(["b-long", "a-short"]);
  });
});

test("띄어 쓰는 말은 낱말의 시작이 맞는 문서가 가운데만 맞는 문서보다 위로 온다", async () => {
  await withSpace([
    { slug: "a-inside", content: "We prune the trunk. Pruned trunks are truncated." }, { slug: "b-start", content: "Running the job once" },
  ], async spaceId => {
    expect(await slugs("run", spaceId)).toEqual(["b-start", "a-inside"]);
  });
});

test("검색 결과의 구절은 낱말이 나온 곳을 보여 주고 낱말을 강조한다", async () => {
  const filler = "앞부분 설명입니다. ".repeat(300);
  await withSpace([
    { slug: "far", title: "먼 곳", content: `${filler}\n\n배포를 할 때는 이 절차를 따른다.\n\n${filler}` },
    { slug: "accent", title: "accent", content: `${"intro ".repeat(500)} Étape du Déploiement` },
    { slug: "title-only", title: "릴리스 순서", content: "본문 첫 줄" },
  ], async spaceId => {
    const snippet = async (query: string) => (await searchPages(query, [spaceId])).results[0].snippet;
    expect(await snippet("배포 절차")).toContain("[[HL]]배포[[/HL]]를 할 때는 이 [[HL]]절차[[/HL]]를 따른다");
    expect(await snippet("deploiement")).toContain("Étape du [[HL]]Déploiement[[/HL]]");
    expect(await snippet("릴리스")).toBe("본문 첫 줄");
  });
});

test("LLM Wiki 페이지 목록의 검색도 같은 방법으로 찾는다", async () => {
  await withSpace([
    { slug: "wiki-ko", title: "배포 기준", content: "배포를 할 때는 이 절차를 따른다", kind: "wiki" },
    { slug: "wiki-fr", title: "fr", content: "Étape du Déploiement", kind: "wiki" },
    { slug: "doc", title: "배포 절차", content: "문서는 나오지 않는다" },
  ], async spaceId => {
    const found = async (q: string) => (await listWikiPages(spaceId, { q, offset: 0, limit: 30 })).pages.map(p => p.slug);
    expect(await found("절차 배포")).toEqual(["ko"]);
    expect(await found("deploiement")).toEqual(["fr"]);
    expect((await found("")).sort()).toEqual(["fr", "ko"]);
  });
});
