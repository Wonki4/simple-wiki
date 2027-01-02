// MCP 서버를 spawn해 도구를 실제 호출하는 스모크 테스트.
// 사용: WIKI_API_TOKEN=... node smoke-test.mjs
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const token = process.env.WIKI_API_TOKEN;
if (!token) throw new Error("WIKI_API_TOKEN 필요");

const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(__dirname, "dist/index.js")],
  env: { ...process.env, WIKI_API_TOKEN: token, WIKI_BASE_URL: "http://localhost:3000" },
});
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: r.isError, text: r.content?.[0]?.text ?? "" };
};

const tools = await client.listTools();
console.log("TOOLS:", tools.tools.map((t) => t.name).join(", "));

const spaces = await call("list_spaces");
console.log("\n[list_spaces] isError=%s\n%s", spaces.isError, spaces.text.slice(0, 240));

const pages = await call("list_pages", { space: "eng" });
console.log("\n[list_pages eng] isError=%s\n%s", pages.isError, pages.text.slice(0, 200));

const created = await call("create_page", {
  space: "eng",
  title: "MCP 테스트 문서",
  content: "# MCP 테스트\n\nMCP 서버로 만든 문서입니다. [[배포 가이드]] 참고.",
});
console.log("\n[create_page] isError=%s\n%s", created.isError, created.text);
const slug = JSON.parse(created.text).slug;
const search = await call("search_pages", { query: "MCP 테스트 문서", space: "eng", page: 1 });
assert.ok(!search.isError);
const found = JSON.parse(search.text);
assert.equal(found.page, 1);
assert.equal(found.pageSize, 50);
assert.ok(found.results.some(r => r.slug === slug && r.spaceKey === "eng"));

const got = await call("get_page", { space: "eng", slug });
console.log("\n[get_page %s] isError=%s\n%s", slug, got.isError, got.text.slice(0, 180));

assert.ok(!got.isError);
const baseVersion = JSON.parse(got.text).version;
const previewInput = { space: "eng", slug, baseVersion, html: "<article><h1>HTML 미리보기</h1></article>" };
const saved = await call("save_page_html", previewInput);
assert.ok(!saved.isError, saved.text);
const preview = new URL(JSON.parse(saved.text).previewUrl);
assert.equal(preview.pathname, `/s/eng/${encodeURIComponent(slug)}/html`);

const updated = await call("update_page", {
  space: "eng",
  slug,
  title: "MCP 테스트 문서",
  content: "# MCP 테스트\n\nMCP 서버로 **수정**했습니다.",
  expectedVersion: baseVersion,
});
console.log("\n[update_page] isError=%s\n%s", updated.isError, updated.text);

assert.ok(!updated.isError, updated.text);
const stale = await call("save_page_html", previewInput);
assert.ok(stale.isError);
assert.match(stale.text, /HTTP 409/);

const notFound = await call("get_page", { space: "eng", slug: "없는-문서-xyz" });
console.log("\n[get_page 없는문서] isError=%s (true 기대)\n%s", notFound.isError, notFound.text.slice(0, 120));

const denied = await call("create_page", { space: "notice", title: "몰래", content: "x" });
console.log("\n[create_page notice(viewer)] isError=%s (true/403 기대)\n%s", denied.isError, denied.text.slice(0, 120));

// 페이지 트리 라운드트립: 생성(parent)/list(트리 표기)/move/순환 거부
const parentPage = await call("create_page", { space: "eng", title: "MCP 트리 부모", content: "부모" });
const parentSlug = JSON.parse(parentPage.text).slug;
const childPage = await call("create_page", { space: "eng", title: "MCP 트리 자식", content: "자식", parent: parentSlug });
const childSlug = JSON.parse(childPage.text).slug;
const treeList = await call("list_pages", { space: "eng" });
console.log("\n[list_pages tree] isError=%s\n%s", treeList.isError, treeList.text.slice(0, 400));
const moved = await call("move_page", { space: "eng", slug: childSlug });
console.log("\n[move_page → 최상위] isError=%s\n%s", moved.isError, moved.text);
const cycle = await call("move_page", { space: "eng", slug: parentSlug, parent: parentSlug });
console.log("\n[move_page 순환] isError=%s (true 기대)\n%s", cycle.isError, cycle.text.slice(0, 120));
await call("delete_page", { space: "eng", slug: childSlug });
await call("delete_page", { space: "eng", slug: parentSlug });

// 정리: 방금 만든 테스트 문서 삭제
const del = await call("delete_page", { space: "eng", slug });
console.log("\n[delete_page] isError=%s\n%s", del.isError, del.text);

const { trashId } = JSON.parse(del.text);
assert.ok(trashId);
const trash = await call("list_trashed_pages", { space: "eng" });
assert.ok(JSON.parse(trash.text).pages.some(page => page.id === trashId && page.slug === slug));
const recovered = await call("restore_trashed_page", { space: "eng", id: trashId });
assert.equal(JSON.parse(recovered.text).slug, slug);
const recoveredPage = await call("get_page", { space: "eng", slug });
assert.ok(!recoveredPage.isError);
assert.ok(recoveredPage.text.includes("수정"));
await call("delete_page", { space: "eng", slug });
console.log("[trash] 삭제·목록·복원·본문 확인 통과");

await client.close();
console.log("\n=== smoke test done ===");
