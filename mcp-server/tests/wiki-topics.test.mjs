import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../dist/tools.js";

const base = "http://wiki.internal";
const space = "eng";
const page = { pageId: "original-page-id", slug: "회의록", title: "회의록", version: 8, url: "/s/eng/회의록" };
const source = { space, slug: page.slug, version: page.version, pageId: page.pageId };
const pagesPath = "/api/spaces/eng/pages";
const pagePath = pagesPath + "/" + encodeURIComponent(page.slug);
const quote = "오류율 1%를 롤백 기준으로 채택했다.";
const topics = [{
  key: "배포-롤백", title: "배포와 롤백", expectedVersion: 2,
  changes: [{ key: "오류율", kind: "current", text: "오류율 기준은 1%다.", evidence: quote }],
}, {
  key: "배포-모니터링", title: "배포 모니터링", expectedVersion: 0,
  changes: [{ key: "오류율-측정", kind: "current", text: "롤백 판단에 오류율을 사용한다.", evidence: quote }],
}];
const written = { version: 8, topics: [{ key: "배포-롤백", version: 3 }, { key: "배포-모니터링", version: 1 }] };

function assertArticleReview(work) {
  assert.equal(work.status, "article_review");
  assert.deepEqual(work.topicKeys, written.topics.map(topic => topic.key));
  assert.equal(work.nextTool, "get_wiki_topic");
  assert.equal(work.thenTool, "save_wiki_topic_article");
  assert.match(work.message, /staleArticle/);
  assert.match(work.message, /changedKeys/);
}

async function connect(t, handle) {
  const server = createWikiMcpServer("wiki-topics-pat", base);
  const client = new Client({ name: "wiki-topics-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer wiki-topics-pat");
    const request = {
      url: new URL(url), method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    return handle(request);
  });
  return { client, requests };
}

test("다섯 원문 저장 도구가 실제로 저장된 버전에 관련 주제만 이어서 반영한다", async t => {
  const { client, requests } = await connect(t, req => Response.json(req.url.pathname.endsWith("/llm-wiki") ? written : page));
  const edits = [
    ["create_page", "POST", "", { title: page.title, content: quote, parent: "meetings" }],
    ["update_page", "PUT", "", { title: page.title, content: quote, expectedVersion: 7 }],
    ["append_to_page", "POST", "/append", { content: quote, expectedVersion: 7 }],
    ["replace_in_page", "POST", "/replace", { old_string: "2%", new_string: "1%", expectedVersion: 7 }],
    ["revert_page", "POST", "/revert", { version: 3, expectedVersion: 7 }],
  ];
  for (const [name, method, suffix, body] of edits) {
    requests.length = 0;
    const address = name === "create_page" ? { space } : { space, slug: page.slug };
    const result = await client.callTool({ name, arguments: { ...address, ...body, wikiTopics: topics } });
    assert.equal(result.isError, false, name);
    const { llmWiki, ...saved } = JSON.parse(result.content[0].text);
    assert.deepEqual(saved, page);
    assert.deepEqual(llmWiki.result, written);
    assertArticleReview(llmWiki);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url.pathname, name === "create_page" ? pagesPath : pagePath + suffix);
    assert.equal(requests[0].method, method);
    assert.deepEqual(requests[0].body, body);
    assert.equal(requests[1].url.pathname, pagePath + "/llm-wiki");
    assert.equal(requests[1].method, "PUT");
    assert.deepEqual(requests[1].body, { version: 8, topics, pageId: page.pageId });
  }
});

test("주제를 생략한 기존 호출은 후속 도구와 원문을 안내하고 빈 변경도 처리한다", async t => {
  const { client, requests } = await connect(t, req => Response.json(req.url.pathname === pagesPath ? page : { version: 8, topics: [] }));
  const args = { space, title: page.title };
  const result = await client.callTool({ name: "create_page", arguments: args });
  const { llmWiki, ...saved } = JSON.parse(result.content[0].text);
  assert.equal(result.isError, false);
  assert.deepEqual(saved, page);
  assert.equal(llmWiki.status, "pending");
  assert.deepEqual(llmWiki.source, source);
  assert.equal(llmWiki.nextTool, "save_page_wiki_topics");
  assert.equal(requests.length, 1);
  const followup = await client.callTool({ name: llmWiki.nextTool, arguments: { ...llmWiki.source, topics: [] } });
  assert.equal(followup.isError, false);
  assert.deepEqual(JSON.parse(followup.content[0].text), { version: 8, topics: [], llmWiki: { status: "complete" } });
  assert.equal(requests[1].url.pathname, pagePath + "/llm-wiki");
  assert.deepEqual(requests[1].body, { version: 8, topics: [], pageId: page.pageId });
  const noop = await client.callTool({ name: "create_page", arguments: { ...args, wikiTopics: [] } });
  assert.equal(JSON.parse(noop.content[0].text).llmWiki.status, "complete");
  assert.deepEqual(requests[3].body, { version: 8, topics: [], pageId: page.pageId });
});

test("원문 저장 실패 시 멈추고 주제만 실패하면 원문을 다시 쓰지 않고 재시도할 수 있다", async t => {
  let failPage = true;
  let topicStatus = 409;
  const { client, requests } = await connect(t, req => {
    if (req.url.pathname === pagesPath) return Response.json(failPage ? { error: "conflict" } : page, { status: failPage ? 409 : 201 });
    if (topicStatus === 0) throw new Error("offline");
    return Response.json(topicStatus === 200 ? written : { error: "conflict" }, { status: topicStatus });
  });
  const args = { space, title: page.title, wikiTopics: topics };
  const failed = await client.callTool({ name: "create_page", arguments: args });
  assert.equal(failed.isError, true);
  assert.equal(requests.length, 1);
  failPage = false;
  for (const status of [409, 0]) {
    topicStatus = status;
    const partial = await client.callTool({ name: "create_page", arguments: args });
    const saved = JSON.parse(partial.content[0].text);
    assert.equal(partial.isError, false);
    assert.equal(saved.version, page.version);
    assert.equal(saved.llmWiki.status, "pending");
    assert.equal(saved.llmWiki.httpStatus, status || undefined);
    assert.ok(saved.llmWiki.error);
    topicStatus = 200;
    const count = requests.length;
    const retry = await client.callTool({ name: saved.llmWiki.nextTool, arguments: { ...saved.llmWiki.source, topics } });
    assert.equal(retry.isError, false);
    const { llmWiki, ...result } = JSON.parse(retry.content[0].text);
    assert.deepEqual(result, written);
    assertArticleReview(llmWiki);
    assert.equal(requests.length, count + 1);
    assert.equal(requests.at(-1).url.pathname, pagePath + "/llm-wiki");
  }
});

test("한두 글자뿐인 근거는 원문을 저장하기 전에 거부한다", async t => {
  const { client, requests } = await connect(t, () => Response.json(page));
  const short = [{ ...topics[0], changes: [{ ...topics[0].changes[0], evidence: "채 택 했 다 ." }] }];
  const inline = await client.callTool({ name: "create_page", arguments: { space, title: page.title, content: quote, wikiTopics: short } });
  assert.equal(inline.isError, true);
  const followup = await client.callTool({ name: "save_page_wiki_topics", arguments: { ...source, topics: short } });
  assert.equal(followup.isError, true);
  assert.equal(requests.length, 0);
});

test("주제 검색·상세·원문 버전 조회가 올바른 읽기 경로를 사용한다", async t => {
  const { client, requests } = await connect(t, () => Response.json({}));
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of ["list_wiki_topics", "get_wiki_topic", "save_page_wiki_topics", "save_wiki_topic_article"]) {
    assert.ok(tools.includes(name));
    assert.ok(client.getInstructions().includes(name));
  }
  const reader = (await client.listTools()).tools.find(tool => tool.name === "get_wiki_topic");
  for (const field of ["staleArticle", "changedKeys"]) {
    assert.ok(reader.description.includes(field));
    assert.ok(client.getInstructions().includes(field));
  }
  await client.callTool({ name: "list_wiki_topics", arguments: { space, query: "배포 & 롤백", sourceSlug: page.slug, offset: 30, limit: 10 } });
  await client.callTool({ name: "get_wiki_topic", arguments: { space, key: topics[0].key } });
  await client.callTool({ name: "get_page", arguments: source });
  assert.equal(requests[0].url.pathname, "/api/spaces/eng/llm-wiki");
  assert.deepEqual(Object.fromEntries(requests[0].url.searchParams), { q: "배포 & 롤백", sourceSlug: page.slug, offset: "30", limit: "10" });
  assert.equal(requests[1].url.pathname, "/api/spaces/eng/llm-wiki/" + encodeURIComponent(topics[0].key));
  assert.equal(requests[2].url.pathname, pagePath);
  assert.equal(requests[2].url.searchParams.get("version"), "8");
  assert.ok(requests.every(req => req.method === "GET"));
});

test("주제 본문 저장은 주제 및 본문 버전과 문단별 근거를 전달한다", async t => {
  const { client, requests } = await connect(t, () => Response.json({ version: 3, articleVersion: 1 }));
  const key = topics[0].key;
  const body = { expectedVersion: 3, expectedArticleVersion: 0,
    sections: [{ heading: null, paragraphs: [{ text: "배포 오류율을 확인한다.", refs: ["오류율"] }] }],
  };
  const result = await client.callTool({ name: "save_wiki_topic_article", arguments: { space, key, ...body } });
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), { version: 3, articleVersion: 1 });
  assert.equal(requests[0].url.pathname, "/api/spaces/eng/llm-wiki/" + encodeURIComponent(key) + "/article");
  assert.equal(requests[0].method, "PUT");
  assert.deepEqual(requests[0].body, body);
});

test("같은 주소가 다른 문서에 재사용되면 원래의 pageId로 후속 요청해 충돌을 전달한다", async t => {
  const { client, requests } = await connect(t, req => {
    if (req.url.pathname === pagesPath) return Response.json(page);
    if (req.body.pageId !== "replacement-id") return Response.json({ error: "원문이 바뀌었습니다." }, { status: 409 });
    return Response.json(written);
  });
  const saved = await client.callTool({ name: "create_page", arguments: { space, title: page.title, wikiTopics: topics } });
  const pending = JSON.parse(saved.content[0].text).llmWiki;
  assert.equal(pending.status, "pending");
  assert.equal(pending.httpStatus, 409);
  const retried = await client.callTool({ name: pending.nextTool, arguments: { ...pending.source, topics } });
  assert.equal(retried.isError, true);
  assert.match(retried.content[0].text, /HTTP 409/);
  assert.deepEqual(requests.slice(1).map(req => req.body.pageId), [page.pageId, page.pageId]);
});

test("새 주제가 기존 주제 확인으로 거절되면 목록과 토큰을 안내하고, 토큰을 붙인 재요청을 그대로 전달한다", async t => {
  const review = {
    error: "이 스페이스에는 이미 주제가 있습니다.", newTopicKeys: ["배포-모니터링"], createToken: "0123456789abcdef",
    existingTopics: [{ key: "배포-관측", title: "배포 관측", itemCount: 4 }], omittedTopics: 2,
  };
  const { client, requests } = await connect(t, req => {
    if (req.url.pathname === pagesPath) return Response.json(page, { status: 201 });
    const confirmed = req.body.topics.every(topic => topic.expectedVersion !== 0 || topic.createToken === review.createToken);
    return confirmed ? Response.json(written) : Response.json(review, { status: 409 });
  });

  const saved = await client.callTool({ name: "create_page", arguments: { space, title: page.title, content: quote, wikiTopics: topics } });
  assert.equal(saved.isError, false);
  const { llmWiki } = JSON.parse(saved.content[0].text);
  assert.equal(llmWiki.status, "topic_review");
  assert.equal(llmWiki.nextTool, "save_page_wiki_topics");
  assert.deepEqual(llmWiki.source, source);
  assert.deepEqual(llmWiki.newTopicKeys, review.newTopicKeys);
  assert.deepEqual(llmWiki.existingTopics, review.existingTopics);
  assert.equal(llmWiki.createToken, review.createToken);
  assert.equal(llmWiki.omittedTopics, 2);
  for (const word of ["get_wiki_topic", "createToken", "list_wiki_topics"]) assert.ok(llmWiki.message.includes(word));

  // The follow-up tool reports the same refusal as an error and passes the confirmed request through.
  const refused = await client.callTool({ name: "save_page_wiki_topics", arguments: { ...source, topics } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /existingTopics/);
  const confirmed = [topics[0], { ...topics[1], createToken: review.createToken }];
  const retried = await client.callTool({ name: "save_page_wiki_topics", arguments: { ...source, topics: confirmed } });
  assert.equal(retried.isError, false);
  assert.deepEqual(requests.at(-1).body.topics, confirmed);
  assertArticleReview(JSON.parse(retried.content[0].text).llmWiki);
});

test("안내문과 입력 설명이 주제의 크기와 새 주제 확인 절차를 알려 준다", async t => {
  const { client } = await connect(t, () => Response.json({}));
  const instructions = client.getInstructions();
  for (const phrase of ["여러 문서", "문서 제목", "createToken", "existingTopics"]) assert.ok(instructions.includes(phrase), phrase);
  const tools = (await client.listTools()).tools;
  for (const [name, path] of [["save_page_wiki_topics", "topics"], ["create_page", "wikiTopics"]]) {
    const patch = tools.find(tool => tool.name === name).inputSchema.properties[path].items.properties;
    assert.match(patch.title.description, /여러 문서/);
    assert.match(patch.createToken.description, /existingTopics/);
    assert.match(patch.expectedVersion.description, /createToken/);
  }
  assert.match(tools.find(tool => tool.name === "list_wiki_topics").description, /항목/);
});

test("주제 삭제는 읽은 버전을 붙여 삭제 경로를 호출하고 충돌을 그대로 전달한다", async t => {
  const key = topics[0].key;
  const { client, requests } = await connect(t, req =>
    req.url.searchParams.get("expectedVersion") === "3"
      ? Response.json({ key, version: 3 })
      : Response.json({ error: "현재 버전은 v3입니다.", topicKey: key, currentVersion: 3 }, { status: 409 }));
  const removed = await client.callTool({ name: "delete_wiki_topic", arguments: { space, key, expectedVersion: 3 } });
  assert.equal(removed.isError, false);
  assert.deepEqual(JSON.parse(removed.content[0].text), { key, version: 3 });
  assert.equal(requests[0].method, "DELETE");
  assert.equal(requests[0].url.pathname, "/api/spaces/eng/llm-wiki/" + encodeURIComponent(key));
  assert.equal(requests[0].body, undefined);
  const stale = await client.callTool({ name: "delete_wiki_topic", arguments: { space, key, expectedVersion: 2 } });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /currentVersion/);
  const missing = await client.callTool({ name: "delete_wiki_topic", arguments: { space, key } });
  assert.equal(missing.isError, true);
  assert.equal(requests.length, 2);

  const tool = (await client.listTools()).tools.find(tool => tool.name === "delete_wiki_topic");
  for (const phrase of ["원문", "되돌릴 수 없"]) assert.ok(tool.description.includes(phrase), phrase);
  for (const phrase of ["delete_wiki_topic", "주제 정리"]) assert.ok(client.getInstructions().includes(phrase), phrase);
});
