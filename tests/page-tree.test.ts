import { describe, it, expect } from "vitest";
import { buildTree, selfAndDescendantIds, findInTree, flattenTree, visibleTreePages, type TreePageInput } from "@/lib/page-tree";

const pages: TreePageInput[] = [
  { id: "1", slug: "guide", title: "가이드", parentId: null },
  { id: "2", slug: "onboard", title: "온보딩", parentId: "1" },
  { id: "3", slug: "arch", title: "아키텍처", parentId: "1" },
  { id: "4", slug: "faq", title: "FAQ", parentId: null },
  { id: "5", slug: "deep", title: "심화", parentId: "2" },
];

describe("buildTree", () => {
  it("부모-자식 중첩과 형제 제목순 정렬", () => {
    const roots = buildTree(pages);
    expect(roots.map((r) => r.title)).toEqual(["FAQ", "가이드"]);
    const guide = roots[1];
    expect(guide.children.map((c) => c.title)).toEqual(["아키텍처", "온보딩"]);
    expect(guide.children[1].children.map((c) => c.title)).toEqual(["심화"]);
  });
  it("목록에 없는 부모를 가진 문서(고아)는 최상위로", () => {
    const roots = buildTree([{ id: "x", slug: "x", title: "X", parentId: "ghost" }]);
    expect(roots.map((r) => r.title)).toEqual(["X"]);
  });
});

describe("selfAndDescendantIds", () => {
  it("자기 자신 + 모든 자손", () => {
    expect(selfAndDescendantIds(pages, "1")).toEqual(new Set(["1", "2", "3", "5"]));
    expect(selfAndDescendantIds(pages, "4")).toEqual(new Set(["4"]));
  });
});

describe("flattenTree", () => {
  it("들여쓰기 depth와 트리 순서", () => {
    const flat = flattenTree(buildTree(pages));
    expect(flat.map((f) => `${f.depth}:${f.title}`)).toEqual([
      "0:FAQ",
      "0:가이드",
      "1:아키텍처",
      "1:온보딩",
      "2:심화",
    ]);
  });
});

it("여러 조상이 휴지통에 있어도 실제 트리는 유지하고 가장 가까운 상위 문서를 표시한다", () => {
  const deleted = new Date();
  const pages = [
    { id: "root", parentId: null, deletedAt: null },
    { id: "parent", parentId: "root", deletedAt: deleted },
    { id: "child", parentId: "parent", deletedAt: deleted },
    { id: "leaf", parentId: "child", deletedAt: null },
  ];
  expect(visibleTreePages(pages).map(p => [p.id, p.parentId])).toEqual([["root", null], ["leaf", "root"]]);
  expect(pages[3].parentId).toBe("child");
  expect(visibleTreePages(pages.map(p => p.id === "child" ? { ...p, deletedAt: null } : p))
    .map(p => [p.id, p.parentId])).toEqual([["root", null], ["child", "root"], ["leaf", "child"]]);
});

describe("findInTree", () => {
  const list = flattenTree(buildTree(pages));
  const found = (query: string, from = list) => findInTree(from, query).map(p => `${p.path.join(">")}|${p.title}`);
  it("이름 일부로 찾고 어디에 있는 문서인지 함께 준다", () => {
    expect(found("온보")).toEqual(["가이드|온보딩"]);
    expect(found("심화")).toEqual(["가이드>온보딩|심화"]);
    expect(found("가")).toEqual(["|가이드"]);
    expect(found("없음")).toEqual([]);
  });
  it("대소문자, 앞뒤 빈칸, 한글 저장 방식을 가리지 않는다", () => {
    expect(found(" faq ")).toEqual(["|FAQ"]);
    expect(found("온보딩".normalize("NFD"))).toEqual(["가이드|온보딩"]);
    expect(found("온보딩", list.map(p => ({ ...p, title: p.title.normalize("NFD") }))).length).toBe(1);
  });
  it("앞 가지의 문서를 다음 가지의 상위로 잇지 않는다", () => {
    const two = flattenTree(buildTree([...pages, { id: "6", slug: "z", title: "하늘", parentId: null }, { id: "7", slug: "y", title: "구름", parentId: "6" }]));
    expect(found("구름", two)).toEqual(["하늘|구름"]);
  });
});
