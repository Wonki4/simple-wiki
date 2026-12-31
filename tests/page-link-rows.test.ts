import { expect, it } from "vitest";
import { linkRows } from "@/lib/document-links";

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
