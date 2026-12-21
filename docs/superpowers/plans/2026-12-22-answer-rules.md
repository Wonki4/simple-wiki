# 답변 규칙 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** MCP로 질문을 받은 LLM이 LLM Wiki로 찾고 원문에서 확인한 뒤 답하게 한다.

**Architecture:** MCP 서버가 안내문 맨 앞쪽에 답변 규칙을 두고, 필요한 순간에만 도구 응답 JSON의 첫 항목 `notice`로 안내를 넣는다. 안내를 만드는 코드는 I/O 없는 함수로 `mcp-server/src/notices.ts`에 두고 `tools.ts`의 읽기 도구 세 개가 쓴다. 위키 서버는 문서 읽기 응답에 `kind`만 더한다.

**Tech Stack:** TypeScript, MCP SDK(`mcp-server/`), node:test, Next.js route handler, vitest, Playwright(API 테스트).

**Spec:** `docs/superpowers/specs/2026-12-22-answer-rules-design.md`

## Global Constraints

- 새 npm 의존성을 넣지 않는다. 빌드와 실행에서 외부 네트워크를 쓰지 않는다.
- 도구 응답은 지금처럼 JSON 글 하나다. `notice`는 JSON의 **첫 항목**이고 글의 배열이다. 붙일 안내가 없으면 `notice` 키 자체가 없다.
- 오류 응답은 지금 그대로다. 첫 줄 `요청 실패 (HTTP <코드>)`를 바꾸지 않는다(측정 도구가 이 줄로 오류를 가린다).
- 안내문의 "LLM Wiki" 쓰는 법 절들은 고치지 않는다. 고치는 곳은 "권장 흐름" 2번과 "질문에 답할 때"뿐이다.
- 안내문, 도구 설명, 안내 문구는 기존 문체(존댓말, 쉬운 말)로 쓴다. 이 계획에 적힌 문구는 그대로 쓴다.
- 모든 명령은 `cd /Users/wongibaek/Documents/simple-wiki/.claude/worktrees/wiki-answer-eval || exit 1`로 시작한다.
- 가지는 `wiki-answer-rules`다. 작업마다 커밋한다. 커밋 메시지는 한국어이고 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`으로 끝난다. 푸시하지 않는다.
- 원본 데이터베이스와 3000번 서버는 건드리지 않는다. 실제 서버 확인은 복사본 `wiki_eval_demo`와 3192번 포트에서만 한다(작업 4, 조정자).

## Review Focus

- API가 예상과 다른 모양을 돌려줄 때(`sources`가 배열이 아님, `content`가 글이 아님): 안내 없이 원래 응답을 그대로 전달하고 예외를 내지 않는다. → 작업 2
- 휴지통에 있으면서 바뀐 원문: 휴지통 안내에만 나오고 "get_page로 확인하세요" 안내에는 나오지 않는다(읽으면 404다). → 작업 2
- 검색어에 같은 낱말이 되풀이되거나 낱말이 여섯 개 이상일 때: 낱말 목록은 중복 없이 다섯 개까지다. → 작업 2
- slug가 `wiki-`로 시작하는 일반 문서(`kind: "document"`): get_page 안내도 `wikiSlug`도 붙지 않는다. → 작업 2
- 오류 응답(404, 400): `notice` 없이 `요청 실패 (HTTP …)`로 시작한다. → 작업 2

---

### Task 1: 문서 읽기 API가 kind를 돌려준다

**Files:**
- Modify: `src/app/api/spaces/[spaceKey]/pages/[slug]/route.ts` (GET, 14~62행)
- Create: `tests/page-api-kind.test.ts`
- Modify: `e2e/wiki-pages-read-api.spec.ts` ("2. 문서 B, C와 위키 페이지" 블록 끝, `await save("개요", …)` 다음)

**Interfaces:**
- Produces: `GET /api/spaces/{space}/pages/{slug}` 응답(최신, `?version=N` 모두)에 `kind: "document" | "wiki"`.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `tests/page-api-kind.test.ts`

`@/lib/api-auth`, `@/lib/pages`, `@/lib/page-trash`, `@/lib/wiki-pages` 모의는 `tests/page-api-slug.test.ts`와 같은 모양으로 둔다.
`@/lib/db` 모의는 `select`에 있는 항목만 돌려줘야 한다(route가 `kind`를 select하지 않으면 테스트가 실패해야 한다).

```ts
const rows = vi.hoisted(() => ({
  "배포-회의록": { id: "p1", slug: "배포-회의록", title: "배포 회의록", content: "본문", version: 2, updatedAt: new Date(0), kind: "document" },
  "wiki-배포-롤백": { id: "p2", slug: "wiki-배포-롤백", title: "배포 롤백", content: "정리", version: 3, updatedAt: new Date(0), kind: "wiki" },
}) as Record<string, Record<string, unknown>>);

vi.mock("@/lib/db", () => ({
  prisma: {
    page: {
      findUnique: async ({ where, select }: { where: { spaceId_slug: { slug: string } }; select: Record<string, boolean> }) => {
        const row = rows[where.spaceId_slug.slug];
        return row ? Object.fromEntries(Object.keys(select).map(k => [k, row[k]])) : null;
      },
      findFirst: async () => null,
    },
    pageRevision: {
      findUnique: async () => ({ version: 1, title: "옛 제목", content: "옛 본문", source: "web", viaLabel: null, createdAt: new Date(0) }),
    },
  },
}));

const get = async (slug: string, qs = "") => {
  const res = await GET(new NextRequest(`http://wiki.test/api/spaces/eng/pages/${encodeURIComponent(slug)}${qs}`), { params: Promise.resolve({ spaceKey: "eng", slug }) });
  expect(res.status).toBe(200);
  return res.json();
};

it("문서 읽기 응답이 문서인지 LLM Wiki 페이지인지 알려 준다", async () => {
  expect(await get("배포-회의록")).toMatchObject({ slug: "배포-회의록", version: 2, kind: "document" });
  expect(await get("wiki-배포-롤백")).toMatchObject({ slug: "wiki-배포-롤백", version: 3, kind: "wiki" });
  expect(await get("wiki-배포-롤백", "?version=1")).toMatchObject({ version: 1, title: "옛 제목", kind: "wiki" });
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npx vitest run tests/page-api-kind.test.ts`
Expected: FAIL — 받은 객체에 `kind`가 없다.

- [ ] **Step 3: GET이 `kind`를 select하고 두 응답(최신, `?version=N`) 모두에 `kind: page.kind`를 넣는다**

- [ ] **Step 4: 통과를 확인한다**

Run: `npx vitest run tests/page-api-kind.test.ts tests/page-api-slug.test.ts`
Expected: PASS

- [ ] **Step 5: 실제 서버용 확인을 e2e에 더한다** — `e2e/wiki-pages-read-api.spec.ts`

```ts
    // 문서 읽기 응답의 kind
    const kindOf = async (slug: string, qs = "") =>
      (await (await request.get(`${api}/pages/${encodeURIComponent(slug)}${qs}`, { headers: viewer })).json()).kind;
    expect(await kindOf("원문-a")).toBe("document");
    expect(await kindOf(wikiSlugOfPath(P.slug))).toBe("wiki");
    expect(await kindOf(wikiSlugOfPath(P.slug), "?version=1")).toBe("wiki");
```

이 e2e는 서버가 떠 있어야 돈다. 실행은 작업 4에서 조정자가 한다.

- [ ] **Step 6: 커밋**

```bash
git add tests/page-api-kind.test.ts e2e/wiki-pages-read-api.spec.ts "src/app/api/spaces/[spaceKey]/pages/[slug]/route.ts"
git commit -m "문서 읽기 API 응답에 문서 종류(kind) 추가"
```

---

### Task 2: 도구 응답에 안내(notice)를 넣는다

**Files:**
- Create: `mcp-server/src/notices.ts`
- Modify: `mcp-server/src/tools.ts` (`search_pages`, `get_page`, `get_wiki_page` 핸들러)
- Create: `mcp-server/tests/answer-rules.test.mjs`

**Interfaces:**
- Consumes: 작업 1의 `kind`(get_page 응답).
- Produces (`mcp-server/src/notices.ts`, 모두 I/O 없음, 예상 밖 모양이면 `[]`이나 받은 값을 그대로 돌려준다):
  - `conflictLineCount(content: string): number` — 판별식 `/^(?:[\s>#*_+-]|\d+\.)*충돌(?:\*\*|__)?:/`을 줄마다 적용한 수.
  - `wikiPageNotices(page: unknown): string[]`
  - `searchNotices(query: string, body: unknown): string[]`
  - `documentReadNotices(body: unknown): string[]`
  - `withNotice(data: unknown, notices: string[]): unknown` — `notices`가 비면 `data` 그대로, 아니면 `{ notice: notices, ...data }`.
  - `withWikiSlugs(body: unknown): unknown` — `results`에서 `kind === "wiki"`이고 slug가 `wiki-`로 시작하는 항목에 `wikiSlug`를 더한다.

안내 문구(그대로 쓴다. `…`은 목록 자리):

| 함수 | 조건 | 문구 |
|---|---|---|
| wikiPageNotices | `changed && !trashed`인 근거가 N개 | `이 페이지가 인용한 원문 N개가 인용한 뒤 바뀌었습니다: …. 이 원문에 기댄 내용은 답에 쓰기 전에 get_page로 지금 원문을 확인하세요.` 항목은 `제목(slug: slug, v인용→v지금)` |
| wikiPageNotices | `trashed`인 근거가 N개 | `근거 원문 N개가 휴지통에 있습니다: …. 이 원문에만 기댄 내용은 지금도 맞는지 알 수 없다고 답에 밝히세요.` 항목은 `제목(slug: slug)` |
| wikiPageNotices | `conflictLineCount(content)`가 N > 0 | `이 페이지에는 "충돌:" 표시가 N곳 있습니다. 그 내용을 답에 쓸 때는 한쪽을 고르지 말고 양쪽을 근거와 함께 보여 주세요.` |
| searchNotices | `body.total === 0` | 아래 A + B + C를 빈칸 하나로 이은 글 하나 |
| documentReadNotices | `body.kind === "wiki"`이고 slug가 `wiki-`로 시작 | `이것은 LLM Wiki 페이지입니다. 근거 원문과 바뀐 근거 표시는 get_wiki_page(slug: "wiki-를 뗀 slug")로 읽어야 옵니다.` |

검색 0건 안내의 세 부분:

- A: `결과가 없습니다. 검색은 검색어의 낱말이 모두 그 모양 그대로 있는 페이지만 찾습니다.`
- B, 낱말이 둘 이상일 때: `"없다"고 답하기 전에 낱말 하나씩, 조사를 뗀 말로 다시 검색하세요: "낱말1", "낱말2".`
- B, 낱말이 하나 이하일 때: `"없다"고 답하기 전에 조사를 뗀 말이나 더 짧은 말로 다시 검색하세요.`
- C: `그래도 없으면 다른 말(같은 뜻의 말, 영문·한글 표기, 줄임말)로 찾고, 개요와 list_pages를 확인하세요. 끝내 못 찾으면 "찾지 못했습니다"라고 답하고 찾아본 말을 밝히세요.`

그 밖의 규칙:

- 안내 순서는 바뀐 근거, 휴지통 근거, 충돌이다.
- 목록 항목은 `, `로 잇고 열 개까지만 적는다. 넘으면 열 번째 뒤에 ` 외 M개`를 붙인다.
- 낱말은 `query.trim().split(/\s+/)`에서 빈 것과 중복을 빼고 앞의 다섯 개다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `mcp-server/tests/answer-rules.test.mjs`

```js
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../dist/tools.js";

const src = (slug, title, citedVersion, currentVersion, trashed = false) =>
  ({ slug, title, citedVersion, currentVersion, changed: currentVersion > citedVersion, trashed });
const wikiPage = (slug, content, sources) => ({ slug, title: slug, role: null, link: `[[wiki/${slug}]]`, content, version: 4, sources, linkedFrom: [] });
const wikiPages = {
  "카나리": wikiPage("카나리", [
    "첫 구간은 300건이다.[^1]",
    "충돌: 승격 기준이 문서마다 다르다.",
    "- **충돌:** 롤백 시한이 30분과 1시간으로 다르다.",
    "> 충돌: 담당 팀이 다르다.",
    "원문끼리 \"충돌:\"로 표시할 항목은 더 없다.",
  ].join("\n"), [src("배포-기준", "배포 기준", 1, 3), src("운영-회의록", "운영 회의록", 2, 2), src("옛-절차", "옛 절차", 1, 2, true)]),
  "깨끗": wikiPage("깨끗", "정리된 글.[^1]", [src("운영-회의록", "운영 회의록", 2, 2)]),
  "많음": wikiPage("많음", "글", Array.from({ length: 12 }, (_, i) => src(`문서-${i + 1}`, `문서 ${i + 1}`, 1, 2))),
  "이상함": { slug: "이상함", version: 1, content: 7, sources: "없음" },
};
const doc = (slug, title, kind) => ({ space: { key: "s", name: "S" }, pageId: slug, slug, title, content: "본문", version: 4, updatedAt: "2026-12-01T00:00:00.000Z", kind });
const docs = {
  "wiki-카나리": doc("wiki-카나리", "카나리 배포", "wiki"),
  "wiki-운영": doc("wiki-운영", "wiki 운영", "document"),
  "배포-기준": doc("배포-기준", "배포 기준", "document"),
};
const hit = (slug, title, kind) => ({ spaceKey: "s", spaceName: "S", slug, title, snippet: "…", kind });
const found = (query, results) => ({ query, page: 1, pageSize: 50, total: results.length, totalPages: 1, results });
const searches = {
  "카나리": found("카나리", [hit("wiki-카나리", "카나리 배포", "wiki"), hit("배포-기준", "배포 기준", "document"), hit("wiki-운영", "wiki 운영", "document")]),
  "기준": found("기준", [hit("배포-기준", "배포 기준", "document")]),
};

function wiki(req) {
  if (req.path === "/api/search") {
    if (req.query.q === "오류") return Response.json({ error: "page는 1 이상의 정수여야 합니다." }, { status: 400 });
    return Response.json(searches[req.query.q] ?? { query: req.query.q, page: 1, pageSize: 50, total: 0, totalPages: 0, results: [] });
  }
  const [, , , , kind, slug] = req.path.split("/");
  if (kind === "wiki-pages" && !slug) return Response.json({ pages: [], nextOffset: null, overview: "카나리", rules: null });
  const body = kind === "wiki-pages" ? wikiPages[slug] : kind === "pages" ? docs[slug] : undefined;
  return body ? Response.json(body) : Response.json({ error: "페이지가 없습니다." }, { status: 404 });
}

async function connect(t) {
  const server = createWikiMcpServer("answer-rules-pat", "http://wiki.internal");
  const client = new Client({ name: "answer-rules-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    return wiki({ method: init.method ?? "GET", path: decodeURIComponent(parsed.pathname), query: Object.fromEntries(parsed.searchParams) });
  });
  const tools = (await client.listTools()).tools;
  return {
    call: (name, args) => client.callTool({ name, arguments: args }),
    descriptionOf: name => tools.find(tool => tool.name === name).description,
    instructions: client.getInstructions(),
  };
}

const textOf = result => result.content[0].text;
const parse = result => JSON.parse(textOf(result));

test("바뀐 근거·휴지통 근거·충돌 표시가 있는 위키 페이지는 응답 맨 앞에 안내가 붙는다", async t => {
  const { call } = await connect(t);
  const body = parse(await call("get_wiki_page", { space: "s", slug: "카나리" }));
  assert.equal(Object.keys(body)[0], "notice");
  assert.equal(body.notice.length, 3);
  const [changed, trashed, conflict] = body.notice;
  assert.ok(changed.includes("원문 1개가 인용한 뒤 바뀌었습니다"), changed);
  assert.ok(changed.includes("배포 기준(slug: 배포-기준, v1→v3)"), changed);
  assert.ok(changed.includes("get_page"), changed);
  assert.ok(!changed.includes("옛 절차") && !changed.includes("운영 회의록"), changed);
  assert.ok(trashed.includes("근거 원문 1개가 휴지통에 있습니다") && trashed.includes("옛 절차(slug: 옛-절차)"), trashed);
  assert.ok(conflict.includes("\"충돌:\" 표시가 3곳"), conflict);
  const { notice, ...rest } = body;
  assert.deepEqual(rest, wikiPages["카나리"]);
});

test("역할로 읽은 위키 페이지에도 안내가 붙는다", async t => {
  const { call } = await connect(t);
  assert.equal(parse(await call("get_wiki_page", { space: "s", role: "overview" })).notice.length, 3);
});

test("바뀐 근거가 열 개를 넘으면 열 개만 적고 나머지는 수로 적는다", async t => {
  const { call } = await connect(t);
  const { notice } = parse(await call("get_wiki_page", { space: "s", slug: "많음" }));
  assert.equal(notice.length, 1);
  assert.ok(notice[0].includes("원문 12개가"), notice[0]);
  assert.ok(notice[0].includes("문서 10(slug: 문서-10, v1→v2)") && !notice[0].includes("문서 11("), notice[0]);
  assert.ok(notice[0].includes("외 2개"), notice[0]);
});

test("안내할 것이 없으면 응답은 위키가 준 그대로다", async t => {
  const { call } = await connect(t);
  assert.deepEqual(parse(await call("get_wiki_page", { space: "s", slug: "깨끗" })), wikiPages["깨끗"]);
  assert.deepEqual(parse(await call("get_wiki_page", { space: "s", slug: "이상함" })), wikiPages["이상함"]);
  assert.deepEqual(parse(await call("search_pages", { query: "기준" })), searches["기준"]);
  assert.deepEqual(parse(await call("get_page", { space: "s", slug: "배포-기준" })), docs["배포-기준"]);
  assert.deepEqual(parse(await call("get_page", { space: "s", slug: "wiki-운영" })), docs["wiki-운영"]);
});

test("검색 결과가 0건이면 다시 찾는 법을 안내한다", async t => {
  const { call } = await connect(t);
  const multi = parse(await call("search_pages", { query: "  카나리 승격  조건 카나리 하나 둘 셋 ", space: "s" }));
  assert.equal(Object.keys(multi)[0], "notice");
  assert.equal(multi.notice.length, 1);
  assert.ok(multi.notice[0].includes("\"카나리\", \"승격\", \"조건\", \"하나\", \"둘\"."), multi.notice[0]);
  assert.ok(!multi.notice[0].includes("\"셋\""), multi.notice[0]);
  for (const phrase of ["결과가 없습니다", "그 모양 그대로", "조사를 뗀 말", "list_pages", "\"찾지 못했습니다\""])
    assert.ok(multi.notice[0].includes(phrase), phrase);
  assert.equal(multi.total, 0);
  const single = parse(await call("search_pages", { query: "없는말" }));
  assert.ok(single.notice[0].includes("\"찾지 못했습니다\"") && !single.notice[0].includes("\"없는말\""), single.notice[0]);
});

test("검색 결과의 LLM Wiki 페이지에는 wikiSlug가 붙고 문서에는 붙지 않는다", async t => {
  const { call } = await connect(t);
  const body = parse(await call("search_pages", { query: "카나리" }));
  assert.ok(!("notice" in body));
  assert.deepEqual(body.results.map(r => [r.slug, r.wikiSlug]), [["wiki-카나리", "카나리"], ["배포-기준", undefined], ["wiki-운영", undefined]]);
});

test("LLM Wiki 페이지를 get_page로 읽으면 get_wiki_page로 읽으라고 안내한다", async t => {
  const { call } = await connect(t);
  const body = parse(await call("get_page", { space: "s", slug: "wiki-카나리" }));
  assert.equal(Object.keys(body)[0], "notice");
  assert.ok(body.notice[0].includes("get_wiki_page(slug: \"카나리\")"), body.notice[0]);
  assert.equal(body.kind, "wiki");
});

test("오류 응답은 안내 없이 그대로 전달한다", async t => {
  const { call } = await connect(t);
  for (const [name, args, status] of [
    ["get_wiki_page", { space: "s", slug: "없음" }, 404], ["get_page", { space: "s", slug: "없음" }, 404], ["search_pages", { query: "오류" }, 400],
  ]) {
    const result = await call(name, args);
    assert.equal(result.isError, true, name);
    assert.ok(textOf(result).startsWith(`요청 실패 (HTTP ${status})\n`), name);
    assert.ok(!textOf(result).includes("notice"), name);
  }
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd mcp-server && npm test`
Expected: FAIL — `answer-rules.test.mjs`에서 `notice`와 `wikiSlug`가 없다("안내할 것이 없으면…"과 "오류 응답은…"은 지금도 통과한다). 다른 테스트 파일은 통과한다.

- [ ] **Step 3: `mcp-server/src/notices.ts`를 Interfaces의 서명과 문구대로 만든다**

- [ ] **Step 4: `tools.ts`의 세 핸들러가 성공 응답에만 안내를 넣게 한다**

`toResult`에 넘기기 전에 `r.ok`일 때만 `data`를 바꾼다.
- `get_wiki_page`: `withNotice(r.data, wikiPageNotices(r.data))`. slug로 읽을 때와 role로 읽을 때 모두.
- `search_pages`: `withNotice(withWikiSlugs(r.data), searchNotices(query, r.data))`.
- `get_page`: `withNotice(r.data, documentReadNotices(r.data))`.

- [ ] **Step 5: 통과를 확인한다**

Run: `cd mcp-server && npm test`
Expected: PASS — 모든 테스트 파일.

- [ ] **Step 6: 커밋**

```bash
git add mcp-server/src/notices.ts mcp-server/src/tools.ts mcp-server/tests/answer-rules.test.mjs
git commit -m "MCP 읽기 도구 응답에 답변 안내(notice) 추가"
```

---

### Task 3: 안내문과 도구 설명에 답변 규칙을 넣는다

**Files:**
- Modify: `mcp-server/src/tools.ts` (`SERVER_INSTRUCTIONS`, `search_pages`·`get_page`·`get_wiki_page` 설명, 서버 버전)
- Modify: `mcp-server/tests/answer-rules.test.mjs`
- Modify: `mcp-server/package.json`, `mcp-server/package-lock.json` (버전 두 곳), `mcp-server/README.md`

**Interfaces:**
- Consumes: 작업 2의 `notice`, `wikiSlug`, 작업 1의 `kind`(설명에 적는다).

- [ ] **Step 1: 실패하는 테스트를 더한다** — `mcp-server/tests/answer-rules.test.mjs` 끝에

```js
test("안내문이 질문에 답하는 법을 LLM Wiki 쓰는 법보다 먼저 알려 준다", async t => {
  const { instructions } = await connect(t);
  const at = phrase => { const i = instructions.indexOf(phrase); assert.ok(i >= 0, phrase); return i; };
  assert.ok(at("권장 흐름") < at("질문에 답할 때"));
  assert.ok(at("질문에 답할 때") < at("\"위키\"라는 말"));
  assert.equal(instructions.split("질문에 답할 때").length, 2);
  for (const phrase of ["낱말 한두 개로 짧게", "문장으로 검색하면 결과가 없습니다", "각주가 가리키는 원문을 get_page로", "changed가 true인 원문은 반드시",
    "원문을 따르고", "어느 문서를 원문으로 확인했고", "한쪽을 고르지 않습니다", "조사를 뗀 말", "\"찾지 못했습니다\"", "어떤 말로 찾아봤는지",
    "근거로 읽은 문서의 제목", "자신의 지식으로", "notice가 있으면", "페이지로 남길지"])
    assert.ok(instructions.includes(phrase), phrase);
  for (const old of ["필요하면 근거 원문을 확인합니다", "추측하지 않고 없다고 답하며", "전문검색"]) assert.ok(!instructions.includes(old), old);
});

test("읽기 도구 설명이 답변 규칙을 알려 준다", async t => {
  const { descriptionOf } = await connect(t);
  for (const phrase of ["낱말 한두 개로", "wikiSlug", "notice"]) assert.ok(descriptionOf("search_pages").includes(phrase), phrase);
  for (const phrase of ["원문을 정리한 글", "get_page로 읽어 확인", "notice"]) assert.ok(descriptionOf("get_wiki_page").includes(phrase), phrase);
  for (const phrase of ["kind", "근거", "notice"]) assert.ok(descriptionOf("get_page").includes(phrase), phrase);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `cd mcp-server && npm test`
Expected: FAIL — 새 테스트 두 개.

- [ ] **Step 3: 안내문을 고친다**

"권장 흐름" 2번을 이렇게 바꾼다.

```
2. 특정 내용을 찾을 땐 search_pages(제목·본문 검색, 스니펫 반환)를 먼저 씁니다. 검색어는 낱말 한두 개로 짧게 씁니다.
```

안내문 맨 끝의 "질문에 답할 때" 절(제목과 두 줄)을 지우고, "권장 흐름" 다음, `"위키"라는 말` 앞에 아래를 넣는다.

```
질문에 답할 때
1. 찾기: search_pages는 낱말 한두 개로 짧게 검색합니다. 검색어의 낱말이 모두 그 모양 그대로 있는 페이지만 나오므로, 문장으로 검색하면 결과가 없습니다. 스페이스에 LLM Wiki가 있으면 개요(get_wiki_page의 role: "overview")와 list_wiki_pages(query)로 관련 페이지를 찾습니다.
2. 읽기: 위키 페이지로 전체 그림을 잡습니다. 위키 페이지는 원문을 정리한 글이라, 원문이 바뀐 뒤 고쳐지지 않았을 수 있습니다.
3. 확인: 답에 쓰는 수치, 날짜, 기준, 절차는 그 문장의 각주가 가리키는 원문을 get_page로 읽어 확인합니다. sources에서 changed가 true인 원문은 반드시 읽습니다. 위키 페이지와 원문이 다르면 원문을 따르고, 달랐다는 것을 답에 적습니다.
4. 원문으로 다 확인하지 못했으면, 어느 문서를 원문으로 확인했고 어느 부분이 위키 페이지 기준인지 답에 밝힙니다.
5. 문서끼리 내용이 다르거나 위키 페이지에 "충돌:" 표시가 있으면 한쪽을 고르지 않습니다. 양쪽 내용을 각각 문서 제목, 날짜와 함께 보여 줍니다. 어느 쪽이 나중인지 원문에서 분명하면 그것도 알립니다.
6. 못 찾았을 때: "없다"고 답하기 전에 낱말을 하나로 줄이거나 다른 말(같은 뜻의 말, 영문·한글 표기, 줄임말, 조사를 뗀 말)로 다시 검색하고, 개요와 list_wiki_pages에서 관련 주제를 찾고, list_pages로 문서 제목을 훑습니다. 그래도 없으면 추측하지 않고, "없습니다"가 아니라 "찾지 못했습니다"라고 답합니다. 어떤 말로 찾아봤는지 밝히고, 어떤 문서가 있으면 답할 수 있는지 말합니다.
7. 답 끝에 근거로 읽은 문서의 제목을 적습니다. 위키에 없는 내용을 자신의 지식으로 채웠으면 위키에 있는 내용과 구분해 적습니다.
- 도구 응답에 notice가 있으면 먼저 읽고 따릅니다.
- 여러 페이지를 종합한 답이 다시 쓸 만하면 페이지로 남길지 사용자에게 제안합니다.
```

- [ ] **Step 4: 도구 설명 세 개를 고친다**

- `search_pages`: `제목·본문 검색. 검색어의 낱말이 모두 그 모양 그대로 있는 페이지만 나오므로 낱말 한두 개로 짧게 검색하세요(문장으로 검색하면 결과가 없습니다). space를 생략하면 읽을 수 있는 전체 스페이스를 검색합니다. 페이지당 50건이며 page, totalPages, total과 결과를 반환합니다. kind가 "wiki"인 결과는 LLM Wiki 페이지이며 get_wiki_page(slug: wikiSlug)로 읽습니다. 응답에 notice가 있으면 먼저 읽고 따르세요.`
- `get_page`: `페이지의 마크다운 원문과 현재 version, kind(document 또는 wiki)를 반환합니다. 답의 근거는 이 도구로 읽은 원문입니다. version 인자를 주면 그 리비전의 원문을 반환합니다. slug는 list_pages/search_pages 결과의 slug를 사용하세요. 응답에 notice가 있으면 먼저 읽고 따르세요.`
- `get_wiki_page`: 지금 설명 끝에 ` 위키 페이지는 원문을 정리한 글입니다. 답에 쓰는 수치·날짜·기준은 sources의 원문을 get_page로 읽어 확인하세요. 응답에 notice가 있으면 먼저 읽고 따르세요.`를 붙인다.

- [ ] **Step 5: 버전을 2.1.0으로 올리고 README를 맞춘다**

- `mcp-server/src/tools.ts`의 `version: "2.0.0"`, `mcp-server/package.json`, `mcp-server/package-lock.json`(맨 위와 `packages[""]`)을 `2.1.0`으로.
- `mcp-server/README.md`: 도구 표의 `search_pages`, `get_page`, `get_wiki_page` 줄에 `wikiSlug`, `kind`, `notice`를 적고, 표 아래에 "질문에 답할 때" 소제목으로 일곱 규칙을 다섯 줄 안팎으로 요약한다.

- [ ] **Step 6: 통과를 확인한다**

Run: `cd mcp-server && npm test`
Expected: PASS — 모든 테스트 파일(`wiki-pages.test.mjs`의 안내문 테스트 포함).

- [ ] **Step 7: 커밋**

```bash
git add mcp-server/src/tools.ts mcp-server/tests/answer-rules.test.mjs mcp-server/package.json mcp-server/package-lock.json mcp-server/README.md
git commit -m "MCP 안내문과 읽기 도구 설명에 답변 규칙 추가"
```

---

### Task 4: 측정 도구와 실제 서버에서 확인한다 (조정자가 직접)

**Files:**
- Modify: `scripts/wiki-eval/tests/arms.test.mjs`, `scripts/wiki-eval/tests/solve.test.mjs`

**Interfaces:**
- Consumes: 작업 1~3 전부.

- [ ] **Step 1: 측정 도구가 안내가 붙은 응답을 그대로 읽는지 고정하는 테스트를 더한다**

측정 도구 코드는 바꾸지 않는다. 이 테스트는 지금도 통과해야 하고, 통과하지 않으면 작업 2의 응답 모양이 잘못된 것이다.

`scripts/wiki-eval/tests/arms.test.mjs`:

```js
test("안내(notice)가 붙은 검색 응답도 걸러 내고 안내는 남긴다", () => {
  const text = JSON.stringify({ notice: ["결과가 없습니다."], query: "x", total: 0, results: [] });
  for (const arm of ["source", "wiki"]) {
    const body = JSON.parse(filterResult(arm, "search_pages", text));
    assert.deepEqual(body.notice, ["결과가 없습니다."]);
    assert.deepEqual(body.results, []);
  }
});
```

`scripts/wiki-eval/tests/solve.test.mjs`:

```js
test("안내(notice)가 맨 앞에 붙은 위키 페이지 응답도 읽은 것으로 기록한다", async () => {
  const wikiPage = { notice: ["원문 1개가 바뀌었습니다."], slug: "p", title: "P", content: "본문", version: 2, sources: [{ slug: "d1", title: "T", citedVersion: 1, currentVersion: 2, changed: true, trashed: false }] };
  const { run } = setup({
    script: [assistant(toolCall("get_wiki_page", { slug: "p" })), assistant(okSubmit())],
    handler: () => json(wikiPage),
  });
  const rec = await run();
  assert.deepEqual(rec.calls[0].read, { kind: "wiki", slug: "p", version: 2, sources: [{ slug: "d1", changed: true }] });
});
```

Run: `npm run test:wiki-eval`
Expected: PASS — 244개.

- [ ] **Step 2: 전체 확인**

Run: `npx tsc --noEmit` → exit 0
Run: `npx vitest run` → 모두 통과. `tests/markdown.test.ts`, `tests/wiki-links.test.ts`의 5초 시간 초과는 부하 때문에 나는 일이 있다. 나면 `npx vitest run --testTimeout=30000`으로 다시 돌려 가리고, 보고에 이름을 적는다.
Run: `cd mcp-server && npm test` → 모두 통과.

- [ ] **Step 3: 실제 서버에서 확인**

1. 복사본 `wiki_eval_demo`에 `npx next dev -p 3192 -H 127.0.0.1`을 띄운다(`source scripts/wiki-llm-run/env.sh`로 `.env`를 읽고 `DATABASE_URL`의 데이터베이스 이름만 바꾼다).
2. `scripts/wiki-eval/.run/` 아래 임시 Playwright 설정(baseURL `http://127.0.0.1:3192`)으로 `e2e/wiki-pages-read-api.spec.ts`의 "위키 페이지 조회·상태·반영 표시"를 돌린다. Expected: 1 passed.
3. 스크래치 폴더의 일회용 스크립트로 확인한다. 임시 스페이스와 토큰을 복사본 데이터베이스에 만들고, API로 문서 둘과 위키 페이지 하나("충돌:" 줄 포함)를 만든 뒤 문서 하나를 고친다. `mcp-server/dist/tools.js`의 `createWikiMcpServer(token, "http://127.0.0.1:3192")`에 메모리 전송으로 붙어 `get_wiki_page`, `search_pages`(낱말 여럿, 0건), `get_page`(위키 slug)를 부르고 `notice`를 찍는다. 토큰 값은 찍지 않는다. 끝나면 임시 스페이스와 사용자를 지운다.
   Expected: 세 호출 모두 `notice`가 첫 항목으로 오고, 바뀐 문서의 제목과 `v1→v2`가 들어 있다.
4. 내가 띄운 서버를 끄고 3192번 포트가 비었는지 확인한다. 임시 Playwright 설정을 지운다.

- [ ] **Step 4: 커밋**

```bash
git add scripts/wiki-eval/tests/arms.test.mjs scripts/wiki-eval/tests/solve.test.mjs
git commit -m "측정 도구가 안내가 붙은 응답을 그대로 읽는지 테스트로 고정"
```

**이 계획으로 확인할 수 없는 것:** 규칙이 정확도를 얼마나 올리는지. 실제 LLM으로 재야 한다(방향 문서의 3번).
