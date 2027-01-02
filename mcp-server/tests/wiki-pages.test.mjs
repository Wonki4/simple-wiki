import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../dist/tools.js";

const base = "http://wiki.internal";
const citedBy = [{ slug: "배포-롤백", title: "배포 롤백", citedVersion: 1 }];
const savedDoc = space => ({ space: { key: space }, pageId: "p1", slug: "t", title: "t", version: 3, url: `/s/${space}/t` });

// 가짜 위키: 스페이스 키로 응답을 고른다.
//  with-wiki / no-wiki: 문서 쓰기 응답의 wiki가 있거나 null
//  roles / empty: 목록의 overview·rules가 있거나 null
//  bad: 위키 페이지 저장이 인용 불일치로 400
function wiki(req) {
  const [, , , space, kind, ...rest] = req.path.split("/");
  if (kind === "pages") {
    if (rest[0] === "wiki-배포-롤백") {
      return Response.json({ error: "LLM Wiki 페이지입니다. 위키 페이지 도구(save_wiki_page, delete_wiki_page)로 고치세요.", wikiPage: "배포-롤백" }, { status: 409 });
    }
    return Response.json({ ...savedDoc(space), wiki: space === "with-wiki" ? { citedBy } : null }, { status: req.method === "POST" && !rest.length ? 201 : 200 });
  }
  if (kind === "wiki-pages") {
    if (space === "bad" && req.method === "POST") {
      return Response.json({ error: "본문이 인용한 문서와 sources가 같아야 합니다.", notInSources: ["배포-회의록"], notInBody: [] }, { status: 400 });
    }
    if (req.method === "GET" && !rest.length) {
      const roles = space === "roles";
      return Response.json({ pages: [], nextOffset: null, overview: roles ? "개요" : null, rules: roles ? "작성-규칙" : null });
    }
    return Response.json({ slug: rest[0] ?? "새-페이지", version: 1, link: "[[wiki/배포 롤백]]" });
  }
  return Response.json({});
}

async function connect(t) {
  const server = createWikiMcpServer("wiki-pages-pat", base);
  const client = new Client({ name: "wiki-pages-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer wiki-pages-pat");
    const parsed = new URL(url);
    const req = {
      method: init.method ?? "GET", path: decodeURIComponent(parsed.pathname), query: Object.fromEntries(parsed.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    requests.push(req);
    return wiki(req);
  });
  const tools = (await client.listTools()).tools;
  return {
    requests,
    toolNames: tools.map(tool => tool.name),
    schemaOf: name => tools.find(tool => tool.name === name).inputSchema,
    descriptionOf: name => tools.find(tool => tool.name === name).description,
    call: (name, args) => client.callTool({ name, arguments: args }),
    lastRequest: () => { const { method, path } = requests.at(-1); return { method, path }; },
    instructions: client.getInstructions(),
  };
}

const textOf = result => result.content[0].text;
const parse = result => JSON.parse(textOf(result));
const docWrites = [
  ["create_page", { title: "t", content: "c" }, "POST", "/pages"],
  ["update_page", { slug: "t", title: "t", content: "c", expectedVersion: 2 }, "PUT", "/pages/t"],
  ["append_to_page", { slug: "t", content: "c", expectedVersion: 2 }, "POST", "/pages/t/append"],
  ["replace_in_page", { slug: "t", old_string: "a", new_string: "b", expectedVersion: 2 }, "POST", "/pages/t/replace"],
  ["revert_page", { slug: "t", version: 1, expectedVersion: 2 }, "POST", "/pages/t/revert"],
];

test("주제 도구 대신 위키 페이지 도구 여섯 개가 있고 문서 쓰기 도구에 주제 인자가 없다", async t => {
  const { toolNames, schemaOf } = await connect(t);
  assert.deepEqual(toolNames.filter(n => n.includes("wiki")).sort(),
    ["delete_wiki_page", "get_wiki_page", "get_wiki_status", "list_wiki_pages", "mark_wiki_sources_reviewed", "save_wiki_page"]);
  for (const [name] of docWrites) assert.ok(!("wikiTopics" in schemaOf(name).properties), name);
});

test("문서 쓰기는 위키가 있는 스페이스에서만 pending을 붙인다", async t => {
  const { call, requests } = await connect(t);
  assert.equal(parse(await call("create_page", { space: "with-wiki", title: "t", content: "c" })).llmWiki.status, "pending");
  assert.equal(parse(await call("create_page", { space: "no-wiki", title: "t", content: "c" })).llmWiki, undefined);

  for (const [name, args, method, suffix] of docWrites) {
    requests.length = 0;
    const result = await call(name, { space: "with-wiki", ...args });
    assert.equal(result.isError, false, name);
    const { llmWiki, ...saved } = parse(result);
    assert.deepEqual(saved, savedDoc("with-wiki"), name);
    assert.deepEqual(llmWiki.source, { space: "with-wiki", slug: "t", version: 3 });
    assert.deepEqual(llmWiki.citedBy, citedBy);
    assert.match(llmWiki.message, /citedBy/);
    assert.match(llmWiki.message, /mark_wiki_sources_reviewed/);
    assert.match(llmWiki.message, /원문만 저장/);
    // 순서와 쓰는 법은 이 두 도구의 설명에 있다. 고치기 전에 읽게 한다.
    assert.match(llmWiki.message, /고치기 전에 mark_wiki_sources_reviewed.*save_wiki_page.*도구 설명/);
    assert.equal(requests.length, 1, name);
    assert.equal(requests[0].method, method);
    assert.equal(requests[0].path, "/api/spaces/with-wiki" + suffix);

    const plain = parse(await call(name, { space: "no-wiki", ...args }));
    assert.deepEqual(plain, savedDoc("no-wiki"), name);
  }
});

// 전체 본문을 바꾸는 저장은 읽은 버전이 없으면 남의 수정을 조용히 덮어쓴다. 위키로 보내기 전에 막는다.
test("update_page는 expectedVersion이 없으면 저장을 보내지 않고 읽은 버전을 넘기라고 알린다", async t => {
  const { call, requests, schemaOf } = await connect(t);
  const refused = await call("update_page", { space: "no-wiki", slug: "t", title: "t", content: "c" });
  assert.equal(refused.isError, true);
  assert.deepEqual(requests, []);
  assert.match(textOf(refused), /get_page로 읽은 version을 expectedVersion으로 넘기세요/);
  assert.ok(schemaOf("update_page").required.includes("expectedVersion"));
});

test("문서 도구가 위키 페이지를 거절한 응답을 그대로 전달한다", async t => {
  const { call } = await connect(t);
  const refused = await call("update_page", { space: "with-wiki", slug: "wiki-배포-롤백", title: "배포 롤백", content: "x", expectedVersion: 1 });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /HTTP 409/);
  assert.match(textOf(refused), /"wikiPage": "배포-롤백"/);
  assert.match(textOf(refused), /save_wiki_page/);
});

test("위키 페이지 저장은 slug가 없으면 생성, 있으면 수정 경로로 가고 오류 상세를 그대로 전달한다", async t => {
  const { call, lastRequest, requests } = await connect(t);
  const sources = [{ slug: "배포-회의록", version: 2 }];
  await call("save_wiki_page", { space: "s", title: "배포 롤백", content: "x", expectedVersion: 0, sources: [] });
  assert.deepEqual(lastRequest(), { method: "POST", path: "/api/spaces/s/wiki-pages" });
  assert.deepEqual(requests.at(-1).body, { title: "배포 롤백", content: "x", expectedVersion: 0, sources: [] });

  await call("save_wiki_page", { space: "s", title: "작성 규칙", content: "규칙", expectedVersion: 0, sources: [], role: "rules" });
  assert.deepEqual(requests.at(-1).body, { title: "작성 규칙", content: "규칙", expectedVersion: 0, sources: [], role: "rules" });

  const updated = await call("save_wiki_page", { space: "s", slug: "배포-롤백", title: "배포 롤백", content: "x", expectedVersion: 1, sources });
  assert.equal(lastRequest().method, "PUT");
  assert.deepEqual(lastRequest(), { method: "PUT", path: "/api/spaces/s/wiki-pages/배포-롤백" });
  assert.deepEqual(requests.at(-1).body, { title: "배포 롤백", content: "x", expectedVersion: 1, sources });
  assert.equal(parse(updated).link, "[[wiki/배포 롤백]]");

  const refused = await call("save_wiki_page", { space: "bad", title: "배포 롤백", content: "[[배포 회의록]]", expectedVersion: 0, sources: [] });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /notInSources/);
  assert.match(textOf(refused), /배포-회의록/);
});

test("위키 페이지를 slug나 역할로 읽고, 역할 페이지가 없으면 오류 없이 알린다", async t => {
  const { call, requests } = await connect(t);
  await call("get_wiki_page", { space: "s", slug: "배포-롤백" });
  assert.deepEqual(requests.map(r => [r.method, r.path]), [["GET", "/api/spaces/s/wiki-pages/배포-롤백"]]);

  requests.length = 0;
  await call("get_wiki_page", { space: "roles", role: "rules" });
  assert.deepEqual(requests.map(r => r.path), ["/api/spaces/roles/wiki-pages", "/api/spaces/roles/wiki-pages/작성-규칙"]);
  assert.ok(requests.every(r => r.method === "GET"));

  requests.length = 0;
  const noRules = await call("get_wiki_page", { space: "empty", role: "rules" });
  assert.notEqual(noRules.isError, true);
  assert.match(textOf(noRules), /아직/);
  assert.ok(textOf(noRules).includes("원문 하나만 인용하는 페이지는 만들지 않고 가까운 페이지에 넣는다"));
  assert.match(textOf(noRules), /role/);
  const noOverview = await call("get_wiki_page", { space: "empty", role: "overview" });
  assert.notEqual(noOverview.isError, true);
  assert.match(textOf(noOverview), /아직/);
  assert.equal(requests.length, 2);

  for (const args of [{ space: "s" }, { space: "s", slug: "배포-롤백", role: "overview" }]) {
    const wrong = await call("get_wiki_page", args);
    assert.equal(wrong.isError, true, JSON.stringify(args));
  }
  assert.equal(requests.length, 2);
});

test("목록·상태·삭제·반영 표시가 올바른 경로와 인자로 간다", async t => {
  const { call, requests } = await connect(t);
  await call("list_wiki_pages", { space: "s", query: "배포 롤백", offset: 30, limit: 10 });
  await call("list_wiki_pages", { space: "s" });
  await call("get_wiki_status", { space: "s", offset: 100, limit: 50 });
  await call("delete_wiki_page", { space: "s", slug: "배포-롤백", expectedVersion: 3 });
  await call("mark_wiki_sources_reviewed", { space: "s", sources: [{ slug: "배포-회의록", version: 2 }, { slug: "롤백-기록", version: 1 }] });
  assert.deepEqual(requests.map(({ method, path, query, body }) => ({ method, path, query, body })), [
    { method: "GET", path: "/api/spaces/s/wiki-pages", query: { q: "배포 롤백", offset: "30", limit: "10" }, body: undefined },
    { method: "GET", path: "/api/spaces/s/wiki-pages", query: {}, body: undefined },
    { method: "GET", path: "/api/spaces/s/wiki-pages/status", query: { offset: "100", limit: "50" }, body: undefined },
    { method: "DELETE", path: "/api/spaces/s/wiki-pages/배포-롤백", query: { expectedVersion: "3" }, body: undefined },
    { method: "PUT", path: "/api/spaces/s/wiki-pages/reviews", query: {},
      body: { sources: [{ slug: "배포-회의록", version: 2 }, { slug: "롤백-기록", version: 1 }] } },
  ]);
  const empty = await call("mark_wiki_sources_reviewed", { space: "s", sources: [] });
  assert.equal(empty.isError, true);
  assert.equal(requests.length, 5);
});

// 쓰는 법과 작업 순서는 도구 설명에 있다(guidance.test.mjs). 안내문에는 도구를 불러오기 전에 알아야 할 것만 남긴다.
test("안내문이 LLM Wiki 작업을 시작하는 법을 알려 준다", async t => {
  const { instructions } = await connect(t);
  for (const phrase of ["원문 하나를 요약한 페이지를 만들지 않", "get_wiki_page(space, role: \"rules\")로 작성 규칙", "list_wiki_pages", "사용자가 요청했을 때만 시작", "pending", "원문만 저장"])
    assert.ok(instructions.includes(phrase), phrase);
  for (const old of ["save_page_wiki_topics", "list_wiki_topics", "get_wiki_topic", "save_wiki_topic_article", "delete_wiki_topic", "wikiTopics"])
    assert.ok(!instructions.includes(old), old);
});

// 서비스 이름이 위키라서 "위키에 올려 줘"를 LLM Wiki에 쓰라는 말로 알아듣고 원문 없이 위키 페이지만 만드는 일이 있었다.
test("안내문과 도구 설명이 새 내용은 문서로 먼저 저장하라고 알려 준다", async t => {
  const { instructions, descriptionOf } = await connect(t);
  for (const phrase of ["\"위키에 올려 줘\"", "문서를 만들라는 뜻"]) assert.ok(instructions.includes(phrase), phrase);
  for (const phrase of ["원문을 하나 이상 인용", "먼저 문서로 저장한 뒤(create_page)"]) assert.ok(descriptionOf("save_wiki_page").includes(phrase), phrase);
  for (const phrase of ["\"위키에 올려 줘\"", "LLM Wiki 페이지가 아니라"]) assert.ok(descriptionOf("create_page").includes(phrase), phrase);
});
