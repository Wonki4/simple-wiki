import test from "node:test";
import assert from "node:assert/strict";
import { ARM_TOOLS, ARM_LABELS, armTools, prepareCall, filterResult, rejectResult } from "../lib/arms.mjs";

const ctx = { space: "release-lab", wikiPageSlugs: new Set(["wiki-개요"]) };
const mcpTools = ["list_pages","search_pages","get_page","get_page_history","list_wiki_pages","get_wiki_page","save_wiki_page","update_page"]
  .map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } }));

test("방식마다 정해진 도구만 준다", () => {
  assert.deepEqual(armTools("source", mcpTools).map((t) => t.function.name), ["list_pages","search_pages","get_page","get_page_history"]);
  assert.deepEqual(armTools("wiki", mcpTools).map((t) => t.function.name), ["list_wiki_pages","get_wiki_page","search_pages"]);
  assert.equal(armTools("wiki-first", mcpTools).length, 6);
  assert.deepEqual(armTools("wiki", mcpTools)[0], { type: "function", function: { name: "list_wiki_pages", description: "list_wiki_pages", parameters: { type: "object", properties: {} } } });
});
test("방식 이름표와 목록", () => {
  assert.deepEqual(ARM_LABELS, { source: "원문만", wiki: "위키만", "wiki-first": "위키 먼저" });
  assert.equal(new Set(ARM_TOOLS["wiki-first"]).size, 6);
});
test("서버에 도구가 없으면 시작하지 않는다", () => assert.throws(() => armTools("wiki", mcpTools.slice(0, 2)), /list_wiki_pages/));
test("space를 고정한다", () => {
  assert.deepEqual(prepareCall("wiki-first", "search_pages", { query: "x" }, ctx), { args: { query: "x", space: "release-lab" } });
  assert.equal(prepareCall("source", "get_page", { space: "other", slug: "문서" }, ctx).args.space, "release-lab");
  const input = { slug: "문서" };
  prepareCall("source", "get_page", input, ctx);
  assert.deepEqual(input, { slug: "문서" });
  assert.deepEqual(prepareCall("source", "list_pages", null, ctx), { args: { space: "release-lab" } });
});
test("원문만 방식에서 위키 페이지를 막는다", () => {
  assert.equal(prepareCall("source", "get_page", { slug: "wiki-개요" }, ctx).denied, "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.equal(prepareCall("source", "get_page_history", { slug: "wiki-개요" }, ctx).denied, "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.ok(prepareCall("source", "get_page", { slug: "wiki-로-시작하는-원문" }, ctx).args);
  assert.ok(prepareCall("source", "get_page", { slug: "wiki-개요".normalize("NFD") }, ctx).denied);
});
test("원문만 방식에서 퍼센트 인코딩한 위키 slug도 막는다", () => {
  const full = encodeURIComponent("wiki-개요");
  const partly = `wiki-${encodeURIComponent("개")}요`;
  const twice = encodeURIComponent(full);
  const nfdEncoded = encodeURIComponent("wiki-개요".normalize("NFD"));
  for (const name of ["get_page", "get_page_history"]) {
    for (const slug of [full, partly, twice, nfdEncoded]) {
      assert.equal(prepareCall("source", name, { slug }, ctx).denied, "이 실행에서는 읽을 수 없는 페이지입니다.", `${name} ${slug}`);
    }
  }
  // 고친 slug가 아니라 받은 slug를 그대로 보낸다
  assert.equal(prepareCall("source", "get_page", { slug: encodeURIComponent("문서") }, ctx).args.slug, encodeURIComponent("문서"));
  // 깨진 퍼센트 표기는 그대로 둔다(던지지 않는다)
  assert.equal(prepareCall("source", "get_page", { slug: "wiki-개요%" }, ctx).args.slug, "wiki-개요%");
  assert.equal(prepareCall("source", "get_page", { slug: "100%-완료" }, ctx).args.slug, "100%-완료");
});
test("돌아온 페이지가 위키 페이지인지 본다", () => {
  const page = (slug) => JSON.stringify({ slug, title: "t", content: "c", version: 1 });
  assert.equal(rejectResult("source", "get_page", page("wiki-개요"), ctx), "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.equal(rejectResult("source", "get_page", page("wiki-개요".normalize("NFD")), ctx), "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.equal(rejectResult("source", "get_page", page("문서"), ctx), null);
  assert.equal(rejectResult("source", "get_page", "JSON 아님", ctx), null);
  assert.equal(rejectResult("wiki-first", "get_page", page("wiki-개요"), ctx), null);
  assert.equal(rejectResult("source", "list_pages", page("wiki-개요"), ctx), null);
});
test("목록 밖의 도구를 막는다", () => {
  assert.equal(prepareCall("source", "get_wiki_page", {}, ctx).denied, "이 실행에서는 쓸 수 없는 도구입니다: get_wiki_page");
  assert.match(prepareCall("wiki-first", "update_page", {}, ctx).denied, /update_page/);
});
test("검색 결과를 방식에 맞게 걸러 낸다", () => {
  const text = JSON.stringify({ query: "x", total: 3, results: [{ slug: "wiki-a", kind: "wiki" }, { slug: "b", kind: "document" }, { slug: "c", kind: "document" }] });
  assert.deepEqual(JSON.parse(filterResult("source", "search_pages", text)).results.map((r) => r.slug), ["b", "c"]);
  assert.deepEqual(JSON.parse(filterResult("wiki", "search_pages", text)).results.map((r) => r.slug), ["wiki-a"]);
  assert.equal(JSON.parse(filterResult("source", "search_pages", text)).total, 3);
  assert.equal(filterResult("wiki-first", "search_pages", text), text);
  assert.equal(filterResult("source", "get_page", text), text);
  // 오류 결과는 거르지 않고 모델에게 그대로 간다
  assert.equal(filterResult("source", "search_pages", "요청 실패 (HTTP 400)\n{}", { isError: true }), "요청 실패 (HTTP 400)\n{}");
});
test("모양이 예상과 다른 검색 결과는 원문만·위키만 방식에서 넘기지 않는다", () => {
  const unreadable = "검색 결과를 읽을 수 없습니다.";
  for (const arm of ["source", "wiki"]) {
    for (const text of ['{"a":1}', "JSON 아님", "[]", "null", '{"results":{}}']) {
      assert.equal(filterResult(arm, "search_pages", text), unreadable, `${arm} ${text}`);
    }
    // 결과 항목이 객체가 아니면 그 항목만 뺀다
    const mixed = JSON.stringify({ results: [null, 3, { slug: "wiki-a", kind: "wiki" }, { slug: "b", kind: "document" }] });
    assert.deepEqual(JSON.parse(filterResult(arm, "search_pages", mixed)).results.map((r) => r.slug), arm === "wiki" ? ["wiki-a"] : ["b"]);
  }
  assert.equal(filterResult("wiki-first", "search_pages", '{"a":1}'), '{"a":1}');
});

test("안내(notice)가 붙은 검색 응답도 걸러 내고 안내는 남긴다", () => {
  const text = JSON.stringify({ notice: ["결과가 없습니다."], query: "x", total: 0, results: [] });
  for (const arm of ["source", "wiki"]) {
    const body = JSON.parse(filterResult(arm, "search_pages", text));
    assert.deepEqual(body.notice, ["결과가 없습니다."]);
    assert.deepEqual(body.results, []);
  }
});
