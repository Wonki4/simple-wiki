import { expect, it } from "vitest";
import { citedDocuments, diffSources } from "@/lib/wiki-page-sources";

const names = new Map([["회의록", "회의록"], ["옛-회의록", "회의록"], ["wiki-장애-대응", "wiki-장애-대응"]]);
const wiki = new Set(["wiki-장애-대응"]);

it("본문이 인용한 원문 문서만 모은다: 옛 제목·섹션 링크는 같은 문서, 위키 페이지·다른 스페이스는 제외", () => {
  const r = citedDocuments("[[회의록]] [[옛 회의록#결정]] [[wiki/장애 대응]] [[wiki/아직 없음]] [[other:문서]] [[없는 문서]]", "eng", names, wiki);
  expect([...r.cited]).toEqual(["회의록"]);
  expect(r.missing).toEqual(["없는 문서"]);
});

it("같은 스페이스를 key로 쓴 링크와 현재 문서 섹션 링크를 처리한다", () => {
  const r = citedDocuments("[[eng:회의록]] [[#절]]", "eng", names, wiki);
  expect([...r.cited]).toEqual(["회의록"]);
  expect(r.missing).toEqual([]);
});

it("스페이스 접두사처럼 보이는 제목의 로컬 문서는 렌더러와 같이 인용으로 센다", () => {
  const local = new Map([...names, ["2026-회고", "2026-회고"]]);
  const r = citedDocuments("[[2026: 회고]] [[2026: 없는 회고]] [[other:회의록]]", "eng", local, wiki);
  expect([...r.cited]).toEqual(["2026-회고"]);
  expect(r.missing).toEqual([]);
});

it("본문 인용과 sources의 차이를 양쪽으로 알려 준다", () => {
  expect(diffSources(new Set(["a", "b"]), [{ slug: "b", version: 1 }, { slug: "c", version: 2 }]))
    .toEqual({ notInSources: ["a"], notInBody: ["c"] });
});
