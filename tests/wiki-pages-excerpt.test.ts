import { describe, expect, it } from "vitest";
import { wikiExcerpt } from "@/lib/wiki-pages";

describe("wikiExcerpt", () => {
  it("첫 문단을 평문으로 바꾼다", () => {
    expect(wikiExcerpt("# 제목\n\n**롤백** 기준은 [[배포 회의록|회의록]]에서 정했다.[^1]\n\n둘째 문단")).toBe("롤백 기준은 회의록에서 정했다.");
  });
  it("160자 이내로 자른다", () => {
    expect(wikiExcerpt("가".repeat(300)).length).toBeLessThanOrEqual(160);
    expect(wikiExcerpt("😀".repeat(300)).length).toBeLessThanOrEqual(160);
  });
  it("빈 본문은 빈 문자열", () => {
    expect(wikiExcerpt("")).toBe("");
    expect(wikiExcerpt("# 제목만")).toBe("");
  });
  it("위키링크 접두사·링크·목록 기호를 걷어낸다", () => {
    expect(wikiExcerpt("- [문서](/s/a/b)와 [[wiki/배포 롤백]] 그리고 `코드`")).toBe("문서와 배포 롤백 그리고 코드");
  });
});
