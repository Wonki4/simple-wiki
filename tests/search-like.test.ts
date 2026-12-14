import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: queryRaw } }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));

import { isCaselessQuery, searchPages } from "@/lib/search";

async function searchSql(query: string) {
  await searchPages(query, ["s1"]);
  const [strings, ...values] = queryRaw.mock.calls.at(-1)!;
  return Prisma.sql(strings, ...values).sql;
}

describe("부분 일치 비교", () => {
  beforeEach(() => queryRaw.mockReset().mockResolvedValue([]));

  // ILIKE는 행마다 본문 전체를 소문자로 바꾼 뒤 비교한다. 대소문자가 없는 검색어는 결과가 같은 LIKE로 비교한다.
  it("대소문자가 없는 검색어는 LIKE로 비교한다", async () => {
    const sql = await searchSql("모니터링");
    expect(sql).toContain("p.content LIKE");
    expect(sql).not.toContain("ILIKE");
  });

  it("대소문자가 있는 글자가 하나라도 있으면 ILIKE를 유지한다", async () => {
    const sql = await searchSql("배포 Guide");
    expect(sql).toContain("p.content ILIKE");
    expect(sql).not.toMatch(/\bLIKE\b/);
  });

  // 준비된 문장이 공용 계획으로 넘어가면 3글자 미만 검색어에도 본문 trigram 인덱스를 골라
  // 인덱스 전체를 훑고 모든 문서를 다시 검사한다. 걸러 낼 것이 없는 길이에서는 인덱스 후보에서 뺀다.
  it("3글자 미만 검색어는 본문 trigram 인덱스를 쓸 수 없는 식으로 비교한다", async () => {
    expect(await searchSql("롤백")).toContain("(p.content || '') LIKE");
    expect(await searchSql("DB")).toContain("(p.content || '') ILIKE");
    expect(await searchSql("😀😀")).toContain("(p.content || '') ILIKE");
  });

  it("3글자 이상이면 본문 열을 그대로 비교해 trigram 인덱스를 쓸 수 있다", async () => {
    for (const query of ["롤백을", "API", "가 나"]) {
      expect(await searchSql(query), query).toMatch(/OR p\.content I?LIKE/);
    }
  });
});

describe("isCaselessQuery", () => {
  it("한글·한자·숫자·ASCII 기호·공백만 있으면 참", () => {
    for (const q of ["롤백", "배포 절차", "2024년 12월", "ㄱㄴ", "障害 対応", "100%", "롤_백", "\\", "１２"]) {
      expect(isCaselessQuery(q), q).toBe(true);
    }
  });

  it("대소문자가 있거나 다른 글자의 소문자일 수 있는 글자가 있으면 거짓", () => {
    // ⅰ(로마 숫자), ⓐ(원문자)처럼 글자가 아니어도 대문자 짝이 있는 문자가 있어 허용 목록으로만 판단한다.
    for (const q of ["DB", "db", "배포 Guide", "v2", "é", "ß", "ⅰ", "ⓐ", "ｋ", "가나다 σ"]) {
      expect(isCaselessQuery(q), q).toBe(false);
    }
  });
});
