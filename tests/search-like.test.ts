import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw, count } = vi.hoisted(() => ({ queryRaw: vi.fn(), count: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: queryRaw, page: { count } } }));

import { searchPages } from "@/lib/search";

async function searchSql(query: string) {
  await searchPages(query, ["s1"]);
  const [strings, ...values] = queryRaw.mock.calls.at(-1)!;
  return Prisma.sql(strings, ...values).sql;
}

const TRIGRAM = `wiki_search_trigrams(c."searchText") @> (SELECT`;
const PAIR = `wiki_search_bigrams(c."searchText") @> (SELECT`;
const FULL_TEXT = "websearch_to_tsquery";

// 찾는 결과는 e2e/search-languages.spec.ts가 실제 DB로 확인한다. 여기서는 느린 계획을 고르지 않는지만 본다.
describe("검색어 길이에 맞는 인덱스를 쓴다", () => {
  beforeEach(() => {
    queryRaw.mockReset().mockResolvedValue([]);
    count.mockReset().mockResolvedValue(2001);
  });

  it("3글자 이상은 trigram, 2글자는 두 글자 인덱스로 찾고 섞이면 겹치는 문서만 남긴다", async () => {
    const long = await searchSql("모니터링");
    expect(long).toContain(TRIGRAM);
    expect(long).not.toContain(PAIR);

    const short = await searchSql("배포 v2 😀😀");
    expect(short).toContain(PAIR);
    expect(short).not.toContain(TRIGRAM);

    const mixed = await searchSql("우선순위 설정");
    expect(mixed).toContain(TRIGRAM);
    expect(mixed).toContain(PAIR);
    expect(mixed).toContain("INTERSECT");
  });

  // LIKE는 색인으로 찾은 문서마다 낱말 수만큼 본문을 풀어 다시 확인한다.
  it("후보를 찾을 때 본문을 풀지 않는다", async () => {
    for (const query of ["모니터링 대시보드", "배포 절차", "우선순위 설정", "gateway -legacy"]) expect(await searchSql(query), query).not.toContain("LIKE");
  });

  it("따옴표로 묶은 말은 띄어쓰기로 나눈 길이로 고른다", async () => {
    const short = await searchSql("\"v2 배포\"");
    expect(short).toContain(PAIR);
    expect(short).not.toContain(TRIGRAM);
    const mixed = await searchSql("\"v2 모니터링\"");
    expect(mixed).toContain(PAIR);
    expect(mixed).toContain(TRIGRAM);
  });

  // 악센트를 떼거나 합치면 길이가 달라진다. 접은 뒤의 길이로 골라야 한다.
  it("길이는 접은 글자로 센다", async () => {
    expect(await searchSql("ｶﾞｷﾞ")).toContain(PAIR);
    expect(await searchSql("㎡㎡")).toContain(TRIGRAM);
  });

  it("한 글자는 인덱스 조건에 넣지 않는다", async () => {
    const mixed = await searchSql("배포 할 때");
    expect(mixed.split(PAIR)).toHaveLength(2);
    expect(mixed).not.toContain(TRIGRAM);
    const alone = await searchSql("할");
    expect(alone).not.toContain(PAIR);
    expect(alone).not.toContain(TRIGRAM);
  });

  it("문서가 적은 범위는 인덱스 없이 그 문서만 확인한다", async () => {
    count.mockResolvedValue(2000);
    const sql = await searchSql("우선순위 설정");
    expect(sql).not.toContain(TRIGRAM);
    expect(sql).not.toContain(PAIR);
    expect(count.mock.calls[0][0]).toMatchObject({ where: { spaceId: { in: ["s1"] } }, take: 2001 });
  });

  it("제외(-), 또는(or), 기호가 있을 때만 전문 검색의 해석을 함께 쓴다", async () => {
    for (const query of ["배포 절차", "deploy step", "Étape 2", "order for"]) expect(await searchSql(query), query).not.toContain(FULL_TEXT);
    for (const query of ["배포 -운영", "배포 or 롤백", "kv-cache", "\"배포 절차\""]) expect(await searchSql(query), query).toContain(FULL_TEXT);
  });
});
