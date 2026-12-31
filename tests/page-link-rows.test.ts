import { expect, it } from "vitest";
import { linkFields, linkRows } from "@/lib/document-links";
import { extractWikiLinks } from "@/lib/wiki-links";
import { wikiSections } from "@/lib/wiki-sections";

const name = (toName: string, extra = {}) => ({ space: null, slug: toName, address: null, unlessName: null, ...extra });

it("[[이름]] 링크는 이름 그대로 적고, 제목일 수도 있는 링크는 그 제목도 함께 적는다", () => {
  expect(linkRows("[[배포 가이드]] [[배포 가이드|안내]] `[[코드]]` [[#설치]]")).toEqual([name("배포-가이드")]);
  expect(linkRows("[[배포 가이드#설치]]")).toEqual([
    name("배포-가이드", { unlessName: "배포-가이드-설치" }), name("배포-가이드-설치"),
  ]);
  expect(linkRows("[[eng:배포]]")).toEqual([name("배포", { space: "eng", unlessName: "eng-배포" }), name("eng-배포")]);
});

it("주소 링크는 문서로 가는 것만 적고, 적힌 사이트를 구분한다", () => {
  const address = (space: string | null, slug: string, site = "") => ({ space, slug, address: site, unlessName: null });
  expect(linkRows("[a](./배포) [b](배포#설치) [c](/s/eng/배포?mode=read) [d](../eng/배포/)")).toEqual([address(null, "배포"), address("eng", "배포")]);
  expect(linkRows("[a](https://wiki.example/s/eng/%EB%B0%B0%ED%8F%AC) http://localhost:3000/s/eng/a")).toEqual([
    address("eng", "배포", "https://wiki.example"), address("eng", "a", "http://localhost:3000"),
  ]);
  // 문서 자신, 문서가 아닌 화면, 그림, 다른 주소, 잘못된 주소는 적지 않는다.
  expect(linkRows("[a](#설치) [b](?mode=read) [c](/s/eng/new) [d](/s/eng/settings) [e](/s/eng/배포/history) ![f](/s/eng/배포) [g](mailto:a@b.c) [h](/s/eng/%ff) [i](https://a.b/c)")).toEqual([]);
});

it("적어 두는 [[대상]]과 소제목은 화면이 본문에서 찾는 것과 같다", () => {
  const content = [
    "# 배포 [[wiki/운영 규칙]] 안내", "## 설치", "## 설치", "## `코드`와 **굵게** [주소](/s/eng/a) ![그림 설명](/a.png)", "## [[배포 가이드#절|별칭]]", "## 링크 \\[[아님|표시]]", "##", "## !!",
    "제목줄\n---", "[[없는 문서]] [[없는 문서|별칭]] [[배포 가이드#절]] [[eng:배포]] [[#설치]] [[ #설치 ]] [[!!]] [[!!#a]] [[eng:#a]]", "`[[코드]]` \\[[아님]] [[[겹침]]]",
    "각주[^1]", "[^1]: [[각주 문서]]", "[^2]: [[안 쓰인 각주]]",
  ].join("\n\n");
  const fields = linkFields(content);
  expect(fields).toEqual({
    linkTargets: extractWikiLinks(content).map(link => link.target),
    sectionIds: wikiSections(content).map(section => section.id),
    attachmentRefs: [],
  });
  expect(fields.linkTargets).toEqual([
    "wiki/운영 규칙", "배포 가이드#절", "없는 문서", "eng:배포", "#설치", "겹침", "각주 문서", "안 쓰인 각주",
  ]);
  expect(fields.sectionIds).toEqual([
    "section-배포-운영-규칙-안내", "section-설치", "section-설치-2", "section-코드와-굵게-주소-그림-설명", "section-별칭", "section-링크-아님-표시", "section-heading", "section-제목줄",
  ]);
});
