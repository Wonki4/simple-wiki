import test from "node:test";
import assert from "node:assert/strict";
import { ARM_TOOLS, ARM_LABELS, armTools, prepareCall, filterResult } from "../lib/arms.mjs";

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
  assert.equal(filterResult("source", "search_pages", "요청 실패 (HTTP 400)\n{}"), "요청 실패 (HTTP 400)\n{}");
  assert.equal(filterResult("source", "search_pages", '{"a":1}'), '{"a":1}');
});
