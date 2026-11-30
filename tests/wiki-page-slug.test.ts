import { describe, expect, it } from "vitest";
import { slugify } from "@/lib/slug";
import {
  isWikiLinkName,
  wikiLinkText,
  wikiPath,
  wikiSlug,
  wikiSlugOfPath,
  wikiTabUrl,
} from "@/lib/wiki-page-slug";
import { extractWikiLinks } from "@/lib/wiki-links";

describe("wiki-page-slug", () => {
  it("제목에서 wiki- 접두사 slug를 만든다", () => {
    expect(wikiSlug("장애 대응")).toBe("wiki-장애-대응");
    expect(wikiSlug("!!!")).toBeNull();
    expect(wikiSlug("")).toBeNull();
  });

  it("예약된 이름은 거절한다", () => {
    expect(wikiSlug("Status")).toBeNull();
    expect(wikiSlug("reviews")).toBeNull();
    expect(wikiSlug("Reviews!")).toBeNull();
  });

  it("[[wiki/제목]]이 파서 변경 없이 같은 slug가 된다", () => {
    expect(slugify("wiki/장애 대응")).toBe(wikiSlug("장애 대응"));
  });

  it("path와 slug를 오간다", () => {
    expect(wikiPath("wiki-장애-대응")).toBe("장애-대응");
    expect(wikiSlugOfPath("장애-대응")).toBe("wiki-장애-대응");
    expect(wikiPath("other")).toBe("other");
  });

  it("wiki/ 링크 이름을 알아본다", () => {
    expect(isWikiLinkName(" Wiki/개요")).toBe(true);
    expect(isWikiLinkName("wiki/x")).toBe(true);
    expect(isWikiLinkName("위키/개요")).toBe(false);
    expect(isWikiLinkName("wikipedia")).toBe(false);
  });

  it("탭 주소를 만든다", () => {
    expect(wikiTabUrl("eng")).toBe("/s/eng/-/llm-wiki");
    expect(wikiTabUrl("eng", "wiki-장애-대응")).toBe(
      `/s/eng/-/llm-wiki/${encodeURIComponent("장애-대응")}`,
    );
  });

  it("링크 문구는 저장된 slug로 이어지고 제목이 바뀌어도 그 페이지를 가리킨다", () => {
    const cases: [string, string, string][] = [
      ["wiki-장애-대응", "장애 대응", "[[wiki/장애 대응]]"],
      ["wiki-배포-롤백", "배포 되돌리기", "[[wiki/배포-롤백|배포 되돌리기]]"],
      ["wiki-a-b", "A: B", "[[wiki/a-b|A: B]]"],
      ["wiki-a-b", "A#B", "[[wiki/a-b|A#B]]"],
      ["wiki-a-b", "A\nB", "[[wiki/a-b|A B]]"],
      ["wiki-a-b", "A|B", "[[wiki/a-b]]"],
      ["wiki-초안-계획", "[초안] 계획", "[[wiki/초안-계획]]"],
      ["wiki-a-b", "A]B", "[[wiki/a-b]]"],
    ];
    for (const [slug, title, link] of cases) {
      expect(wikiLinkText(slug, title), title).toBe(link);
      const parsed = extractWikiLinks(link);
      expect(parsed, link).toHaveLength(1);
      expect(parsed[0].slug, link).toBe(slug);
    }
  });
});
