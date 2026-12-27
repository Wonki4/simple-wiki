import { expect, it, vi } from "vitest";

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: queryRaw, page: { count: async () => 1 } } }));

import { parseSearchPage, searchPages, searchSpaceIds } from "@/lib/search";

const hit = (slug: string, total: number) => ({
  spaceKey: "eng", spaceName: "엔지니어링", slug, title: slug, snippet: "", kind: "document", total: BigInt(total),
});

// Next 데이터 캐시는 만료된 항목을 나이와 무관하게 한 번 더 돌려준다. 검색 결과를 거기에 두면
// 지우거나 고친 문서의 제목·본문이 다음 검색에 그대로 남으므로, 검색은 매번 DB에 묻는다.
it("같은 검색을 다시 하면 그때의 DB 결과를 돌려준다", async () => {
  queryRaw.mockResolvedValueOnce([hit("old", 1)]);
  expect((await searchPages("롤백", ["s1"])).results.map(r => r.slug)).toEqual(["old"]);

  queryRaw.mockResolvedValueOnce([hit("old", 2), hit("new", 2)]);
  const again = await searchPages("롤백", ["s1"]);
  expect(again.total).toBe(2);
  expect(again.results.map(r => r.slug)).toEqual(["old", "new"]);
});

it("명시한 범위가 없거나 권한이 없으면 전체 검색으로 풀지 않는다", () => {
  const spaces = [{ id: "1", key: "notice" }, { id: "2", key: "eng" }];
  expect(searchSpaceIds(spaces)).toEqual(["1", "2"]);
  expect(searchSpaceIds(spaces, "eng")).toEqual(["2"]);
  expect(searchSpaceIds(spaces, "hidden")).toBeNull();
});

it("페이지가 생략되면 1, 잘못된 양식이나 지원 범위를 벗어난 숫자는 오류로 처리한다", () => {
  expect(parseSearchPage(null)).toBe(1);
  expect(parseSearchPage("12")).toBe(12);
  for (const value of ["", "-1", "0", "1.5", "1e2", "1a", "9007199254740992"]) {
    expect(parseSearchPage(value)).toBeNull();
  }
});
