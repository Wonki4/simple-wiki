# LLM Wiki 페이지 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** LLM Wiki의 항목·주제를 없애고, LLM이 자유 형식 마크다운으로 쓰는 "위키 페이지"로 바꾼다.

**Architecture:** 위키 페이지는 `Page` 행(`kind = wiki`, slug `wiki-…`)이라 버전 이력·링크 색인·휴지통을 재사용하고, LLM Wiki 탭에서만 보인다. 근거 원문과 읽은 버전은 `WikiPageSource`에, 원문이 위키에 반영된 버전은 `WikiSourceReview`에 둔다. MCP 서버는 새 REST 경로 `/api/spaces/[spaceKey]/wiki-pages`를 1:1로 감싼다.

**Tech Stack:** Next.js 15 App Router, Prisma 6 + PostgreSQL, vitest, Playwright, `mcp-server/`(TypeScript, `node --test`).

**Spec:** `docs/superpowers/specs/2026-11-30-llm-wiki-pages-design.md` — 구현 전에 끝까지 읽는다. 이 계획은 스펙의 결정을 반복하지 않고 파일·이름·테스트만 정한다.

## Global Constraints

- 위키 페이지 slug는 `wiki-` + `slugify(제목)`. API·화면 주소의 `[slug]`는 접두사를 뺀 값(이하 **path**).
- `[[제목]]`은 원문 문서만, `[[wiki/제목]]`은 위키 페이지만 가리킨다. 서버 링크 파서(`walkWikiLinks`)와 `PageLink` 색인은 바꾸지 않는다.
- 기존 문서 동작(링크 해석, 검색 순위, 트리, 고아 문서, 끊긴 링크)은 달라지면 안 된다.
- 위키 페이지 저장 요청 본문은 1MiB까지(`readBoundedJson`). `sources`는 0~100개.
- 권한: 읽기 `viewer`, 쓰기 `editor`. 읽기 전용 토큰은 쓰기 403. restricted 스페이스는 404 은닉 그대로.
- 빌드·런타임에 외부 네트워크 의존 금지. 새 폰트·외부 리소스 금지. 화면은 기존 스타일(`topics.module.css`, 문서 화면)을 따르고 정렬을 맞춘다.
- 사용자에게 보이는 문구는 한국어. 커밋 메시지는 한국어 한 줄 + `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- 실패하는 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다.
- 테스트 명령
  - 단위: `npx vitest run tests/<파일>`; 전체 `npx vitest run`; 타입 `npx tsc --noEmit`
  - MCP: `cd mcp-server && npm test`
  - E2E는 임시 DB에서만 돌린다(개발 DB `wiki`를 쓰지 않는다):
    ```bash
    docker exec simple-wiki-postgres-1 psql -U wiki -d wiki -qc "CREATE DATABASE wiki_pages_e2e"
    set -a && source "$WIKI_ENV_FILE" && set +a && base="${DATABASE_URL%%\?*}" && export DATABASE_URL="${base%/*}/wiki_pages_e2e"   # WIKI_ENV_FILE = 메인 체크아웃의 .env
    npx prisma migrate deploy && npm run db:seed
    npx playwright test e2e/<spec>
    ```
    끝나면 `DROP DATABASE wiki_pages_e2e`. 스키마가 바뀐 Task 뒤에는 DB를 새로 만든다.
- `e2e/wiki.spec.ts:28`("alice: 페이지 생성 → … → 검색")은 main에서 이미 실패한다(검색 placeholder 중복). 이 작업과 무관하므로 고치지 않고, 보고할 때 이름을 적는다.

## Review Focus

스펙이 함의하지만 놓치기 쉬운 입력. 각 줄의 테스트는 표시한 Task에 들어 있다.

1. **제목이 바뀐 원문을 옛 제목으로 인용** — `[[옛 제목]]`도 그 문서를 인용한 것으로 쳐서 `sources`와 일치해야 한다(제목 문자열이 아니라 해석된 slug로 비교). → Task 4
2. **개요를 동시에 두 번 생성** — 하나는 201, 다른 하나는 500이 아니라 409. → Task 4
3. **`sources`에 위키 페이지나 다른 스페이스 문서를 넣음** — 400과 이유. 본문의 `[[다른스페이스:문서]]` 링크는 근거가 아니므로 저장을 막지 않는다. → Task 4
4. **기호만 있는 제목, `status`·`reviews`라는 제목** — 400(빈 slug, 경로 충돌). → Task 1, Task 4
5. **위키가 없는 스페이스의 상태 조회와 문서 쓰기** — 상태는 빈 목록 200, 문서 쓰기 응답의 `wiki`는 null. → Task 5

---

### Task 1: 스키마와 주소 규칙

**Files:**
- Modify: `prisma/schema.prisma` (`Page`, 새 enum 2개, 새 모델 2개)
- Create: `prisma/migrations/20261201000000_wiki_pages/migration.sql`
- Create: `src/lib/wiki-page-slug.ts`
- Test: `tests/wiki-page-slug.test.ts`

**Interfaces:**
- Produces:
  - `enum PageKind { document wiki }`, `enum WikiRole { overview rules }`
  - `Page.kind PageKind @default(document)`, `Page.wikiRole WikiRole?`, `@@index([spaceId, kind, deletedAt])`
  - `WikiPageSource`, `WikiSourceReview` — 필드는 스펙 "데이터 모델" 그대로. `Page`에 관계 `wikiSources`(`"WikiSources"`), `wikiCitedBy`(`"WikiCitedBy"`), `wikiReview` 추가.
  - `src/lib/wiki-page-slug.ts`:
    - `wikiSlug(title: string): string | null` — `"wiki-" + slugify(title)`. slugify 결과가 비었거나 `status`·`reviews`면 `null`.
    - `wikiPath(slug: string): string` — 접두사 제거. `wikiSlugOfPath(path: string): string` — 접두사 추가.
    - `isWikiLinkName(name: string): boolean` — 앞뒤 공백을 뺀 값이 대소문자 무시 `wiki/`로 시작.
    - `wikiTabUrl(spaceKey: string, slug?: string): string` — `/s/<key>/-/llm-wiki` 또는 `…/llm-wiki/<encodeURIComponent(path)>`.
    - `wikiLinkText(title: string): string` — `[[wiki/<제목>]]`. 제목에 `[ ] | # :`나 줄바꿈이 있으면 `[[<slug>|<제목>]]`.

- [ ] **Step 1: 실패하는 테스트 작성** — `tests/wiki-page-slug.test.ts`

```ts
expect(wikiSlug("장애 대응")).toBe("wiki-장애-대응");
expect(wikiSlug("!!!")).toBeNull();
expect(wikiSlug("Status")).toBeNull();
expect(wikiSlug("reviews")).toBeNull();
expect(slugify("wiki/장애 대응")).toBe(wikiSlug("장애 대응")); // [[wiki/…]]가 파서 변경 없이 연결되는 근거
expect(wikiPath("wiki-장애-대응")).toBe("장애-대응");
expect(wikiSlugOfPath("장애-대응")).toBe("wiki-장애-대응");
expect(isWikiLinkName(" Wiki/개요")).toBe(true);
expect(isWikiLinkName("위키/개요")).toBe(false);
expect(wikiTabUrl("eng", "wiki-장애-대응")).toBe(`/s/eng/-/llm-wiki/${encodeURIComponent("장애-대응")}`);
expect(wikiLinkText("장애 대응")).toBe("[[wiki/장애 대응]]");
expect(wikiLinkText("A: B")).toBe("[[wiki-a-b|A: B]]");
```

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/wiki-page-slug.test.ts` → 모듈 없음으로 FAIL
- [ ] **Step 3: `src/lib/wiki-page-slug.ts` 구현**
- [ ] **Step 4: 스키마와 마이그레이션** — `npx prisma migrate dev --create-only --name wiki_pages`로 만든 뒤 디렉터리 이름을 `20261201000000_wiki_pages`로 맞추고, SQL 끝에 Prisma가 표현하지 못하는 부분 유니크 인덱스를 손으로 추가한다:

```sql
CREATE UNIQUE INDEX "Page_spaceId_wikiRole_live_key" ON "Page" ("spaceId", "wikiRole")
  WHERE "deletedAt" IS NULL AND "wikiRole" IS NOT NULL;
```

  이 마이그레이션은 **추가만** 한다. 기존 주제 테이블 드롭은 Task 9다(스펙의 "마이그레이션 하나"는 한 배포라는 뜻이고 파일은 둘로 나눈다. 중간 Task에서 옛 코드가 컴파일돼야 한다).
- [ ] **Step 5: 통과 확인** — `npx vitest run tests/wiki-page-slug.test.ts` PASS, `npx prisma migrate deploy`(임시 DB) 성공, `npx tsc --noEmit` 통과
- [ ] **Step 6: 커밋** — `LLM Wiki 페이지용 스키마와 주소 규칙 추가`

---

### Task 2: 문서 쪽 목록·링크·검색이 위키 페이지를 구분

**Files:**
- Modify: `src/lib/space-tree.ts`, `src/app/s/[spaceKey]/page.tsx`, `src/app/api/spaces/[spaceKey]/pages/route.ts`(GET), `src/app/api/spaces/[spaceKey]/wiki-links/route.ts`, `src/lib/wiki-link-destinations.ts`, `src/lib/orphan-pages.ts`, `src/lib/broken-wiki-links.ts`, `src/lib/space-timeline.ts`, `src/lib/timeline-write.ts`, `src/lib/search.ts`, `src/app/search/page.tsx`, `src/app/api/search/route.ts`, `src/app/s/[spaceKey]/new/page.tsx`
- Test: `e2e/wiki-pages-documents.spec.ts`

**Interfaces:**
- Consumes: `Page.kind` (Task 1)
- Produces: `SearchResult.kind: "document" | "wiki"`; `/api/search` 결과 항목에 `kind`.

바꾸는 내용(각각 `kind = 'document'` 조건 추가):
- 트리(`getSpaceTree`), 스페이스 홈 목록, 문서 목록 API, 새 문서의 상위 문서 선택, 링크 자동완성 목록(`wiki-links/route.ts`의 `findMany`).
- `getWikiDestinations`: **제목(우선순위 1)과 과거 제목(2) 줄에만** 조건을 넣는다. slug(0) 줄은 위키 페이지를 그대로 포함해야 `[[wiki/…]]`가 해석된다. 캐시 키를 `"wiki-destinations-v2"`로 올린다.
- 고아 문서·끊긴 링크의 **대상 문서 목록**(각 파일의 첫 `findMany`). 링크를 찾는 쪽 쿼리는 그대로 둔다(위키 페이지가 링크한 문서는 고아가 아니다).
- 변경 이력: `space-timeline.ts:33`, `timeline-write.ts:56`.
- 검색: 결과에 `p.kind`를 싣는다. 순위·조건은 바꾸지 않는다. `src/app/search/page.tsx`는 `kind === "wiki"`인 결과에 "LLM Wiki" 표시를 붙인다(링크는 그대로 문서 주소, Task 6의 리다이렉트가 처리).

- [ ] **Step 1: 실패하는 테스트 작성** — `e2e/wiki-pages-documents.spec.ts`. `e2e/wiki-topic-delete.spec.ts`의 `issue()`와 스페이스 생성 방식을 그대로 쓴다. Prisma로 원문 문서 "장애 대응 절차"와 위키 페이지(`kind: "wiki"`, `slug: "wiki-장애-대응"`, `title: "장애 대응"`, 리비전 1개)를 직접 넣고:

```ts
const list = await (await request.get(`${api}/pages`, { headers: read })).json();
expect(JSON.stringify(list)).not.toContain("wiki-장애-대응");
const links = await (await request.get(`${api}/wiki-links?q=${encodeURIComponent("장애")}`, { headers: read })).json();
expect(JSON.stringify(links)).not.toContain("wiki-장애-대응");
const search = await (await request.get(`/api/search?q=${encodeURIComponent("장애 대응")}&space=${space.key}`, { headers: read })).json();
expect(search.results.find((r: { slug: string }) => r.slug === "wiki-장애-대응").kind).toBe("wiki");
expect(search.results.find((r: { slug: string }) => r.slug === "장애-대응-절차").kind).toBe("document");
// 제목으로는 위키 페이지에 닿지 않고, wiki/ 경로로는 닿는다
const doc = await request.post(`${api}/pages`, { headers: write, data: { title: "링크 확인", content: "[[장애 대응]] [[wiki/장애 대응]]" } });
expect(doc.status()).toBe(201);
const rows = await db.pageLink.findMany({ where: { fromPage: { slug: "링크-확인", spaceId: space.id } }, select: { toSlug: true } });
expect(rows.map(r => r.toSlug).sort()).toEqual(["wiki-장애-대응", "장애-대응"].sort());
```

  브라우저 테스트 하나: 편집자로 로그인해 사이드바 트리와 스페이스 홈에 "장애 대응 절차"는 보이고 위키 페이지 제목 "장애 대응"(정확히 일치)은 보이지 않는다. 문서 "링크 확인"을 열면 `[[장애 대응]]`은 없는 링크(`.wiki-link-missing`), `[[wiki/장애 대응]]`은 일반 링크다.
- [ ] **Step 2: 실패 확인** — `npx playwright test e2e/wiki-pages-documents.spec.ts` FAIL(목록에 위키 페이지가 나옴, `kind` 없음)
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과와 회귀 확인** — 위 spec PASS. `npx playwright test e2e/orphan-pages.spec.ts e2e/broken-wiki-links.spec.ts e2e/wiki-link-completion.spec.ts e2e/search-exact-title.spec.ts e2e/space-timeline.spec.ts e2e/markdown-backlinks.spec.ts` PASS. `npx vitest run` PASS.
- [ ] **Step 5: 커밋** — `문서 목록·링크 해석·검색에서 LLM Wiki 페이지 구분`

---

### Task 3: 문서 경로의 보호 장치

**Files:**
- Create: `src/lib/wiki-page-guard.ts`
- Modify: `src/lib/pages.ts`(`createPageInSpace`), `src/lib/wiki-links.ts`(`remarkWikiLinks`), `src/app/s/[spaceKey]/[slug]/page.tsx`(없는 문서 안내), `src/lib/page-trash.ts`(`restoreTrashedPage`), 문서 쓰기 라우트 8곳: `pages/[slug]/route.ts`(PUT, DELETE), `append`, `replace`, `revert`, `move`, `html`, `timeline`
- Test: `tests/wiki-links.test.ts`(추가), `e2e/wiki-pages-guards.spec.ts`

**Interfaces:**
- Consumes: `isWikiLinkName`, `wikiSlugOfPath`, `wikiPath` (Task 1)
- Produces: `rejectWikiPage(spaceId: string, slug: string): Promise<Response | null>` — 그 slug의 살아 있는 페이지가 `kind = wiki`면 `409 { error: "LLM Wiki 페이지입니다. 위키 페이지 도구(save_wiki_page, delete_wiki_page)로 고치세요.", wikiPage: <path> }`, 아니면 `null`.

결정:
- `createPageInSpace`는 문서를 만들 때 `isWikiLinkName(title)`이면 `Error("'wiki/'로 시작하는 제목은 LLM Wiki 페이지 링크에 쓰입니다. 다른 제목을 쓰세요.")`를 던진다(웹·API 모두 기존 400 경로로 나간다).
- `remarkWikiLinks`: 대상이 없고 `isWikiLinkName(target.title)`이면 만들기 링크 대신 `<span class="wiki-link wiki-link-missing">`(href 없음, `title="아직 없는 LLM Wiki 페이지"`)을 낸다. `markdownSchema`가 `span`의 `className`·`title`을 통과시키는지 확인하고 필요하면 허용한다.
- 문서 보기 화면의 "이 제목으로 페이지 만들기"는 slug가 `wiki-`로 시작하면 숨긴다.
- `restoreTrashedPage`: 복원하는 페이지가 위키 페이지면 다른 주소 입력값에 `wikiSlugOfPath`를 적용한다. `wikiRole`이 있고 같은 역할의 살아 있는 페이지가 있으면 `wikiRole`을 null로 복원한다.
- 라우트 8곳은 권한 확인 직후 `rejectWikiPage`를 호출한다. `GET`과 `revisions`는 막지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성**

`tests/wiki-links.test.ts`에 추가:

```ts
const html = (await renderMarkdown("[[wiki/없는 페이지]] [[없는 문서]]", { spaceKey: "eng", destinations: new Map() })).html;
expect(html).not.toContain("new?title=wiki");
expect(html).toContain("아직 없는 LLM Wiki 페이지");
expect(html).toContain(`/s/eng/new?title=${encodeURIComponent("없는 문서")}`);
```

`e2e/wiki-pages-guards.spec.ts` (Task 2와 같은 준비로 위키 페이지 하나를 직접 넣고):

```ts
expect((await request.post(`${api}/pages`, { headers: write, data: { title: "wiki/장애 대응", content: "" } })).status()).toBe(400);
for (const [method, path, data] of [
  ["put", "", { title: "x", content: "x" }], ["delete", "", undefined],
  ["post", "/append", { content: "x" }], ["post", "/replace", { old_string: "a", new_string: "b" }],
  ["post", "/revert", { version: 1 }], ["post", "/move", { parent: null }],
  ["put", "/html", { baseVersion: 1, html: "<p>x</p>" }], ["put", "/timeline", { version: 1, entries: [] }],
] as const) {
  const res = await request[method](`${api}/pages/${encodeURIComponent("wiki-장애-대응")}${path}`, { headers: write, data });
  expect(res.status(), `${method} ${path}`).toBe(409);
  expect((await res.json()).wikiPage).toBe("장애-대응");
}
expect((await request.get(`${api}/pages/${encodeURIComponent("wiki-장애-대응")}`, { headers: read })).status()).toBe(200);
```

  각 라우트의 실제 본문 필드 이름은 해당 `route.ts`에서 확인해 맞춘다. 휴지통: 위키 페이지를 Prisma로 휴지통 상태(`deletedAt`, `deletedSlug`)로 만들고 `restoreTrashedPage(space.id, id, "새 주소")`를 서버 액션 경로(휴지통 화면의 폼)로 실행해 slug가 `wiki-새-주소`인지 확인한다.
- [ ] **Step 2: 실패 확인** — 두 테스트 FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 두 테스트 PASS, `npx playwright test e2e/trash-and-diff.spec.ts e2e/page-html.spec.ts` PASS
- [ ] **Step 5: 커밋** — `문서 쓰기 경로가 LLM Wiki 페이지를 거절하고 wiki/ 제목을 예약`

---

### Task 4: 위키 페이지 저장·삭제 (라이브러리와 API)

**Files:**
- Create: `src/lib/wiki-page-sources.ts`, `src/lib/wiki-pages-input.ts`, `src/lib/wiki-pages-write.ts`
- Create: `src/app/api/spaces/[spaceKey]/wiki-pages/route.ts`(POST), `src/app/api/spaces/[spaceKey]/wiki-pages/[slug]/route.ts`(PUT, DELETE)
- Modify: `src/lib/pages.ts` — `commitRevision`과 `createPageInSpace`의 트랜잭션에 훅 추가, `updatePageInSpace`·`revertPage`가 위키 페이지면 근거를 다시 계산
- Test: `tests/wiki-page-sources.test.ts`, `e2e/wiki-pages-write-api.spec.ts`

**Interfaces:**
- Consumes: Task 1의 slug 함수, `getWikiDestinations`(Task 2), `PageConflictError`, `deletePageInSpace`
- Produces:
  - `src/lib/wiki-page-sources.ts`
    - `type SourceRef = { slug: string; version: number }`
    - `citedDocuments(content: string, spaceKey: string, names: Map<string, string>, wikiSlugs: Set<string>): { cited: Set<string>; missing: string[] }` — `extractWikiLinks`로 같은 스페이스 링크만 보고 `names`로 slug를 해석한다. 해석된 slug가 `wikiSlugs`에 있으면 무시, 해석되지 않고 `isWikiLinkName`이면 무시, 해석되지 않는 나머지는 `missing`. 섹션 링크(`[[문서#절]]`)도 그 문서를 인용한 것이다. 다른 스페이스 링크(`[[key:문서]]`)는 무시한다.
    - `diffSources(cited: Set<string>, sources: SourceRef[]): { notInSources: string[]; notInBody: string[] }`
    - `rewriteWikiSources(tx: Prisma.TransactionClient, wikiPageId: string, rows: { sourcePageId: string; sourceVersion: number }[]): Promise<void>`
    - `humanWikiSources(tx, page: { id: string; spaceId: string }, content: string): Promise<{ sourcePageId: string; sourceVersion: number }[]>` — 스펙 "사람이 웹에서 고칠 때" 규칙. 스페이스 key는 안에서 조회한다(`updatePageInSpace`·`revertPage`는 key를 모른다).
  - `src/lib/wiki-pages-input.ts`: `readWikiPageInput(request): Promise<{ title: string; content: string; expectedVersion: number; sources: SourceRef[]; role?: "overview" | "rules" }>`. 잘못된 입력은 `JsonInputError`(400).
  - `src/lib/wiki-pages-write.ts`
    - `class WikiPageError extends JsonInputError { details: Record<string, unknown> }`
    - `createWikiPage(input: { spaceId: string; spaceKey: string; title: string; content: string; sources: SourceRef[]; role?: WikiRole; authorId: string; source: EditSource; viaLabel: string | null }): Promise<{ slug: string; version: number }>`
    - `updateWikiPage(input: 위와 같음 & { slug: string; expectedVersion: number }): Promise<{ slug: string; version: number } | null>` (`role`은 받지 않는다)
    - `deleteWikiPage(spaceId: string, slug: string, expectedVersion: number, userId: string): Promise<{ slug: string; version: number } | null>`
  - `pages.ts`: `WritePageInput`에 `kind?: PageKind; slug?: string; wikiRole?: WikiRole | null; inTransaction?: (tx: Prisma.TransactionClient, pageId: string) => Promise<void>` 추가. `commitRevision`도 같은 `inTransaction`을 받는다.
  - API 응답: 성공 `201/200 { slug: <path>, title, version, link }`. 오류 본문은 `{ error, ...details }`.

오류 표(전부 한국어 `error`와 함께):

| 경우 | 상태 | details |
|---|---|---|
| 제목에서 slug를 만들 수 없음, `status`·`reviews` | 400 | – |
| 같은 slug의 페이지가 있음 | 409 | `slug` |
| 새 slug가 원문 문서 이름으로 해석되고 있음(`names.get(newSlug)`가 다른 문서를 가리킴) | 409 | `conflictsWith: <문서 slug>` |
| `role`의 페이지가 이미 있음(사전 검사와 `P2002` 모두) | 409 | `slug: <그 페이지 path>` |
| `expectedVersion` 불일치 | 409 | `currentVersion` |
| 본문이 없는 문서를 인용 | 400 | `missing: [이름…]` |
| 본문 인용과 `sources` 불일치 | 400 | `notInSources`, `notInBody` |
| `sources` 항목이 없는 문서·휴지통 문서·위키 페이지·없는 버전 | 400 | `invalidSources: [{ slug, reason }]` |

- [ ] **Step 1: 단위 테스트 작성** — `tests/wiki-page-sources.test.ts`

```ts
const names = new Map([["회의록", "회의록"], ["옛-회의록", "회의록"], ["wiki-장애-대응", "wiki-장애-대응"]]);
const wiki = new Set(["wiki-장애-대응"]);
const r = citedDocuments("[[회의록]] [[옛 회의록#결정]] [[wiki/장애 대응]] [[wiki/아직 없음]] [[other:문서]] [[없는 문서]]", "eng", names, wiki);
expect([...r.cited]).toEqual(["회의록"]);          // 옛 제목과 섹션 링크도 같은 문서 (Review Focus 1)
expect(r.missing).toEqual(["없는 문서"]);
expect(diffSources(new Set(["a", "b"]), [{ slug: "b", version: 1 }, { slug: "c", version: 2 }]))
  .toEqual({ notInSources: ["a"], notInBody: ["c"] });
```

- [ ] **Step 2: API 테스트 작성** — `e2e/wiki-pages-write-api.spec.ts`. 원문 문서 "배포 회의록"(v2까지 수정), "롤백 기록"을 API로 만들고:

```ts
const page = (extra: object) => ({ title: "배포 롤백", content: "기준은 [[배포 회의록]]에서 정했다.[^1]\n\n[^1]: [[롤백 기록]]",
  expectedVersion: 0, sources: [{ slug: "배포-회의록", version: 2 }, { slug: "롤백-기록", version: 1 }], ...extra });
const created = await request.post(`${api}/wiki-pages`, { headers: write, data: page({}) });
expect(created.status()).toBe(201);
expect(await created.json()).toMatchObject({ slug: "배포-롤백", version: 1, link: "[[wiki/배포 롤백]]" });
expect(await db.wikiPageSource.count({ where: { wikiPage: { slug: "wiki-배포-롤백" } } })).toBe(2);
expect((await db.page.findFirstOrThrow({ where: { slug: "wiki-배포-롤백" } })).kind).toBe("wiki");
```

  이어서 위 오류 표의 각 줄을 한 번씩 확인한다(상태 코드와 details 키). 추가로:
  - `sources`에 위키 페이지 slug, 다른 스페이스 문서 → 400 `invalidSources` (Review Focus 3). 본문에 `[[other-space:문서]]`만 추가한 저장은 200.
  - 제목 `"!!!"`, `"status"` → 400 (Review Focus 4).
  - `role: "overview"` 생성 두 개를 `Promise.all`로 동시에 → 상태가 `[201, 409]`(순서 무관) (Review Focus 2).
  - 수정: `PUT …/wiki-pages/배포-롤백`에 `expectedVersion: 1` → 200 `version: 2`, 리비전의 `source`가 `"api"`. 틀린 버전 → 409 `currentVersion: 2`.
  - 사람 편집: Prisma로 편집자 세션 대신 `updatePageInSpace`가 타는 웹 경로를 브라우저 테스트로 — 편집기에서 본문을 `[[롤백 기록]]만 남기고` 저장하면 `WikiPageSource`가 1행이고 `sourceVersion`이 그대로 1. 휴지통에 있는 문서 링크를 넣어 저장해도 저장되고 근거에는 들어가지 않는다. 이력 화면의 "이 버전으로 복원" 뒤에도 `WikiPageSource`가 복원된 본문과 맞는다.
  - 삭제: `DELETE …?expectedVersion=<현재>` → 200, 페이지가 휴지통에 있고 `GET /api/spaces/…/pages/wiki-배포-롤백`은 404. viewer 토큰과 읽기 전용 토큰은 쓰기 403.
- [ ] **Step 3: 실패 확인** — 두 테스트 FAIL
- [ ] **Step 4: 구현** — 검사 순서는 입력 형식 → 권한 → 버전 → 인용/근거. 저장은 한 트랜잭션(스펙 "저장 규칙"). `createWikiPage`는 `createPageInSpace({ kind: "wiki", slug, wikiRole, parentId: null, inTransaction })`를 쓰고, `P2002`(역할 인덱스)를 409로 번역한다.
- [ ] **Step 5: 통과 확인** — 두 테스트 PASS, `npx vitest run tests/page-edits.test.ts` PASS, `npx tsc --noEmit`
- [ ] **Step 6: 커밋** — `LLM Wiki 페이지 저장·삭제 API 추가`

---

### Task 5: 위키 페이지 조회·상태·반영 표시

**Files:**
- Create: `src/lib/wiki-pages.ts`
- Create: `src/app/api/spaces/[spaceKey]/wiki-pages/status/route.ts`(GET), `…/wiki-pages/reviews/route.ts`(PUT)
- Modify: `src/app/api/spaces/[spaceKey]/wiki-pages/route.ts`(GET 추가), `…/wiki-pages/[slug]/route.ts`(GET 추가), `src/lib/wiki-pages-input.ts`(`readWikiReviewInput`), `src/lib/wiki-pages-write.ts`(`markSourcesReviewed`), 문서 쓰기 라우트 5곳의 성공 응답: `pages/route.ts`(POST), `pages/[slug]/route.ts`(PUT), `append`, `replace`, `revert`
- Test: `tests/wiki-pages-excerpt.test.ts`, `e2e/wiki-pages-read-api.spec.ts`

**Interfaces:**
- Produces (`src/lib/wiki-pages.ts`, slug 필드는 모두 path):
  - `wikiExcerpt(content: string): string` — 첫 문단을 평문으로(마크다운 기호·각주 표시·위키링크 괄호 제거), 160자 이내.
  - `hasWiki(spaceId: string): Promise<boolean>`
  - `listWikiPages(spaceId, opts: { q: string; offset: number; limit: number }): Promise<{ pages: { slug: string; title: string; role: WikiRole | null; link: string; excerpt: string; version: number; updatedAt: string; sourceCount: number; changedSourceCount: number }[]; nextOffset: number | null; overview: string | null; rules: string | null }>` — 제목순. `q`는 제목·본문 부분 일치.
  - `getWikiPage(spaceId, slug): Promise<{ slug; title; role; link; content: string; version: number; updatedAt: string; sources: { slug: string; title: string; citedVersion: number; currentVersion: number; changed: boolean; trashed: boolean }[]; linkedFrom: { slug: string; title: string }[] } | null>`
  - `wikiStatus(spaceId, opts: { offset: number; limit: number }): Promise<{ hasWiki: boolean; backlog: { slug: string; title: string; version: number; reviewedVersion: number | null; citedBy: { slug: string; title: string; citedVersion: number }[] }[]; backlogTotal: number; nextOffset: number | null; changedPages: { slug; title; sources: { slug; title; citedVersion; currentVersion }[] }[]; trashedSourcePages: { slug; title; sources: { slug; title }[] }[]; brokenLinks: { slug; title; targets: string[] }[]; orphanPages: { slug; title }[]; singleSourcePages: { slug; title; source: string }[] }>`
  - `wikiWriteNotice(spaceId: string, pageId: string): Promise<{ citedBy: { slug: string; title: string; citedVersion: number }[] } | null>` — 위키가 없으면 `null`.
  - `recentWikiChanges(spaceId: string, limit: number): Promise<{ slug; title; version; authorName: string | null; viaLabel: string | null; createdAt: string }[]>`
  - (`src/lib/wiki-pages-write.ts`에 둔다) `markSourcesReviewed(spaceId: string, sources: SourceRef[]): Promise<void>` — 전부 되거나 전부 안 됨. 없는 문서·위키 페이지·없는 버전·기록보다 작은 버전은 `WikiPageError` 400 `invalidSources`.
- 정의(스펙 "파생 상태"):
  - `changed` = `currentVersion > max(citedVersion, 반영 버전 또는 0)`
  - backlog = `hasWiki`일 때 살아 있는 원문 문서 중 `version > 반영 버전`(기록 없으면 전부). 최근 수정순, `offset`/`limit`(기본 30, 최대 100).
  - `brokenLinks`·`orphanPages`는 **`PageLink`로 계산**한다(`orphan-pages.ts`·`broken-wiki-links.ts`를 재사용하지 않는다). 끊긴 링크 = 위키 페이지에서 같은 스페이스로 나간 `PageLink` 중 살아 있는 페이지가 없는 `toSlug`. 고아 = 역할이 없는 위키 페이지 중 다른 위키 페이지의 `PageLink`가 없는 것.
  - `hasWiki`가 false면 모든 목록이 비어 있다.
- 문서 쓰기 응답: 성공 본문에 `wiki: await wikiWriteNotice(spaceId, pageId)`를 추가한다(위키 없으면 `null`).

- [ ] **Step 1: 단위 테스트** — `tests/wiki-pages-excerpt.test.ts`

```ts
expect(wikiExcerpt("# 제목\n\n**롤백** 기준은 [[배포 회의록|회의록]]에서 정했다.[^1]\n\n둘째 문단")).toBe("롤백 기준은 회의록에서 정했다.");
expect(wikiExcerpt("가".repeat(300)).length).toBeLessThanOrEqual(160);
expect(wikiExcerpt("")).toBe("");
```

- [ ] **Step 2: API 테스트** — `e2e/wiki-pages-read-api.spec.ts`. 순서대로:
  1. 위키 없는 스페이스: `GET wiki-pages/status` → 200 `{ hasWiki: false, backlog: [], … }`; 문서 생성 응답의 `wiki`는 `null` (Review Focus 5).
  2. 문서 A(v1), B(v1), C(v1)를 만들고 위키 페이지 P(A·B 인용), Q(A만 인용), 개요(P만 링크)를 만든다.
  3. `GET wiki-pages` → `pages` 3개, `overview`가 개요의 path, `rules`는 null, P의 `sourceCount` 2, `excerpt` 문자열, `link`가 `[[wiki/…]]`.
  4. `status`: `backlog`에 A·B·C 모두(반영 기록 없음), A의 `citedBy`에 P·Q. `orphanPages`에 Q(개요가 링크하지 않음). `singleSourcePages`에 Q.
  5. `PUT wiki-pages/reviews { sources: [A@1, B@1, C@1] }` → 200. `backlog` 비어 있음.
  6. A를 수정(v2). 응답의 `wiki.citedBy`에 P·Q와 `citedVersion: 1`. `status.changedPages`에 P·Q, `backlog`에 A. `GET wiki-pages/<P>`의 A 근거가 `{ citedVersion: 1, currentVersion: 2, changed: true }`.
  7. `reviews { sources: [A@2] }` → `changedPages` 비어 있음(반영할 것 없음 표시), P의 A 근거는 `changed: false`, `citedVersion`은 여전히 1.
  8. `reviews`에 `A@1`(작아짐), 없는 버전, 위키 페이지 slug → 각각 400 `invalidSources`, 그리고 함께 보낸 유효한 항목도 기록되지 않음.
  9. B를 휴지통으로 → `status.trashedSourcePages`에 P.
  10. P 본문에 `[[wiki/없는 페이지]]`를 넣어 저장 → `status.brokenLinks`에 P와 그 대상.
  11. viewer 토큰: GET들은 200, `reviews`는 403.
- [ ] **Step 3: 실패 확인** → FAIL
- [ ] **Step 4: 구현**
- [ ] **Step 5: 통과 확인** — 두 테스트와 Task 4의 spec PASS, `npx tsc --noEmit`
- [ ] **Step 6: 커밋** — `LLM Wiki 페이지 조회·상태·반영 표시 API 추가`

---

### Task 6: LLM Wiki 탭 화면

**Files:**
- Rewrite: `src/app/s/[spaceKey]/-/llm-wiki/page.tsx`
- Create: `src/app/s/[spaceKey]/-/llm-wiki/[slug]/page.tsx`, `src/app/s/[spaceKey]/-/llm-wiki/WikiCopyRequest.tsx`
- Delete: `src/app/s/[spaceKey]/-/llm-wiki/[topicKey]/`(전체)
- Modify: `src/app/s/[spaceKey]/-/llm-wiki/topics.module.css`(필요한 만큼), `src/actions/llm-wiki.ts`(`deleteTopic` → `deleteWikiPageAction`), `src/app/s/[spaceKey]/[slug]/page.tsx`(위키 페이지면 탭으로 `redirect`), `src/lib/wiki-link-destinations.ts`(`getBacklinks` 결과에 `kind`), `src/components/DocumentBacklinks.tsx`, `src/lib/page-trash.ts`(`listPageTrash`에 `kind`), `src/app/s/[spaceKey]/-/trash/page.tsx`
- Delete tests: `e2e/llm-wiki.spec.ts`, `e2e/wiki-topic-delete.spec.ts`
- Test: `e2e/wiki-pages-tab.spec.ts`

**Interfaces:**
- Consumes: `listWikiPages`, `getWikiPage`, `wikiStatus`, `recentWikiChanges`(Task 5), `deleteWikiPage`(Task 4), `getRenderedPage`, `WikiArticle`, `ArticleToc`, `DocumentLayout`, `EditSourceBadge`, `Disclosure`, `ConfirmSubmitButton`, `SpaceCollectionNav`
- Produces: `deleteWikiPageAction(spaceKey: string, slug: string, version: number)` — 버전이 다르면 `…/llm-wiki/<path>?changed=1`로, 성공하면 목록으로.

화면은 스펙 "화면 (LLM Wiki 탭)"을 따른다. 이 Task가 정하는 것:
- 목록 화면 순서: 제목 → `SpaceCollectionNav` → (편집 권한) 상태 한 줄과 요청 복사 → 검색 → 개요 본문 → "페이지 N" 목록 → "최근 변경". 검색어가 있으면 개요 본문과 최근 변경을 숨긴다.
- 상태 한 줄 문구: `반영 안 된 원문 N개 · 원문이 바뀐 페이지 M개`. 둘 다 0이면 줄을 그리지 않는다.
- `WikiCopyRequest`는 `TimelineCopyRequest`와 같은 동작(복사 성공/수동 복사 안내). 위키가 있을 때 문구: `위키 MCP로 <key> 스페이스의 LLM Wiki를 갱신해 줘. get_wiki_status로 반영 안 된 원문과 원문이 바뀐 페이지를 확인하고, 관련 위키 페이지를 고친 뒤 mark_wiki_sources_reviewed로 표시해 줘.` 위키가 없을 때: `위키 MCP로 <key> 스페이스의 LLM Wiki를 만들어 줘. 작성 규칙 페이지부터 만들고, 문서를 읽어 개요와 주제별 페이지를 써 줘.`
- 페이지 목록의 "원문 변경" 표시는 `changedSourceCount > 0`일 때. 개요·작성 규칙은 목록에서 빼고, 작성 규칙은 제목 옆 링크로 둔다.
- 페이지 화면의 알림 두 종류는 `role="status"`. 문구는 스펙 그대로("인용한 원문 N개가 바뀌었고 아직 반영되지 않았습니다: 제목(vA → vB), …", "인용한 원문 N개가 휴지통에 있습니다").
- "근거 문서"의 각 줄: 제목, `v<citedVersion>`, 링크 `/s/<key>/<slug>/history/<citedVersion>`, 최신과 다르면 "최신 v<currentVersion>".
- 더보기 메뉴: 편집(`/s/<key>/<wiki slug>/edit`), 이력(`…/history`), 삭제. 편집·이력 화면의 "돌아가기"는 문서 주소로 가고 리다이렉트가 탭으로 보낸다(그 화면들은 고치지 않는다).
- 문서 보기 주소의 리다이렉트는 권한 확인 뒤, 본문 렌더링 전에 한다. HTML Viewer 주소(`/s/<key>/<wiki slug>/html`)도 같은 탭 주소로 보낸다(`src/app/s/[spaceKey]/[slug]/html/page.tsx`).
- 역링크·휴지통의 위키 페이지에는 "LLM Wiki" 표시를 붙인다.
- 제목의 세로 위치가 목록 화면과 페이지 화면에서 같아야 한다(이전 작업에서 맞춘 `.collection .document-toolbar` 규칙을 유지).

- [ ] **Step 1: 실패하는 브라우저 테스트** — `e2e/wiki-pages-tab.spec.ts`. API로 문서 2개, 위키 페이지 "배포 롤백"(두 문서 인용), 개요(본문 "이 스페이스는 배포 운영을 다룬다. [[wiki/배포 롤백]]"), 작성 규칙을 만들고 문서 하나를 수정(v2)한 뒤, 편집자로 로그인:

```ts
await page.goto(`/s/${space.key}/-/llm-wiki`);
await expect(page.getByText("이 스페이스는 배포 운영을 다룬다.")).toBeVisible();          // 개요 렌더링
await expect(page.getByText("반영 안 된 원문 1개 · 원문이 바뀐 페이지 1개")).toBeVisible();
await expect(page.getByRole("link", { name: "작성 규칙", exact: true })).toBeVisible();
await page.getByRole("link", { name: "배포 롤백", exact: true }).first().click();
await expect(page).toHaveURL(new RegExp(`/-/llm-wiki/${encodeURIComponent("배포-롤백")}$`));
await expect(page.getByRole("status").filter({ hasText: "인용한 원문 1개가 바뀌었고 아직 반영되지 않았습니다" })).toBeVisible();
await expect(page.getByRole("link", { name: /배포 회의록/ }).last()).toHaveAttribute("href", new RegExp("/history/1$"));
await page.goto(`/s/${space.key}/${encodeURIComponent("wiki-배포-롤백")}`);
await expect(page).toHaveURL(new RegExp("/-/llm-wiki/"));                                   // 문서 주소 → 탭
```

  이어서: 검색 화면에서 "배포 롤백" 결과에 "LLM Wiki" 표시; 원문 문서 화면의 역링크에 위키 페이지와 표시; 더보기 → 삭제 → 확인 → 목록으로 돌아오고 휴지통에 표시와 함께 보이며 복원하면 다시 탭에 나온다; viewer 계정에는 상태 줄·더보기 메뉴가 없다; 위키가 없는 스페이스는 빈 상태 문구와 "위키 만들기 요청 복사" 버튼.
  목록 화면과 페이지 화면에서 `h1.document-title`의 `boundingBox().y`가 같은지 단정한다.
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 위 spec PASS, `npx playwright test e2e/space-navigation.spec.ts e2e/markdown-backlinks.spec.ts e2e/trash-and-diff.spec.ts e2e/mobile-wiki.spec.ts` PASS. 목록·페이지 화면을 데스크톱과 모바일 폭에서 스크린샷으로 확인(정렬, 줄바꿈, 다크 모드).
- [ ] **Step 5: 커밋** — `LLM Wiki 탭을 위키 페이지 목록과 본문으로 교체`

---

### Task 7: 편집기의 실시간 위키 링크

**Files:**
- Modify: `src/components/WikiShell.tsx`, `src/components/SpacePagesContext.tsx`, `src/components/useEditorWikiLinks.ts`, `src/lib/wiki-pages.ts`
- Test: `e2e/wiki-pages-editor.spec.ts`

**Interfaces:**
- Produces: `listWikiSlugs(spaceId: string): Promise<string[]>`(살아 있는 위키 페이지의 slug); `SpacePagesContext`에 `wikiSlugs: string[]`.

`useEditorWikiLinks`의 `destinations`에 `wikiSlugs`를 slug→slug로 추가한다. 사이드바 트리(`pages`)에는 넣지 않는다. 자동완성 목록은 바꾸지 않는다.

- [ ] **Step 1: 실패하는 테스트** — 위키 페이지 "배포 롤백"이 있는 스페이스에서 새 문서 편집기에 `[[wiki/배포 롤백]] [[wiki/없는 것]]`을 입력하면 미리보기에서 앞의 것은 `.wiki-link:not(.wiki-link-missing)`, 뒤의 것은 `.wiki-link-missing`이고 `href`가 없다.
- [ ] **Step 2: 실패 확인** → 앞의 링크가 없는 링크로 보여 FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 위 spec과 `e2e/markdown-preview.spec.ts e2e/wiki-link-completion.spec.ts` PASS
- [ ] **Step 5: 커밋** — `편집기 미리보기가 LLM Wiki 페이지 링크를 인식`

---

### Task 8: MCP 서버 2.0.0

**Files:**
- Modify: `mcp-server/src/tools.ts`, `mcp-server/package.json`(2.0.0), `mcp-server/README.md`
- Delete: `mcp-server/tests/wiki-topics.test.mjs`
- Test: `mcp-server/tests/wiki-pages.test.mjs`

**Interfaces:**
- Consumes: Task 4·5의 REST API.
- Produces: 도구 6개 — 이름과 인자는 스펙 "MCP 서버 (2.0.0)" 표 그대로. 각 도구는 REST 한 번을 부르고 `toResult`로 돌려준다.
  - `get_wiki_page`의 `role`은 `list` 응답의 `overview`/`rules`로 path를 얻어 조회한다(없으면 "아직 없습니다" 텍스트, 오류 아님).
  - `save_wiki_page`: `slug`가 있으면 `PUT …/wiki-pages/<slug>`, 없으면 `POST …/wiki-pages`.
- 없애는 것: 도구 5개(`list_wiki_topics`, `get_wiki_topic`, `delete_wiki_topic`, `save_wiki_topic_article`, `save_page_wiki_topics`), `topicPatches`/`inlineTopics` 스키마, 문서 쓰기 도구의 `wikiTopics` 인자, `wikiArticleReview`, `saveTopics`.
- `writeMarkdown`: 문서 쓰기 응답의 `wiki`가 null이 아니면 `llmWiki: { status: "pending", source: { space, slug, version }, citedBy, message }`를 붙이고, null이면 아무것도 붙이지 않는다. `message`: `"원문을 저장했습니다. 이 스페이스에는 LLM Wiki가 있습니다. 같은 작업에서 citedBy의 페이지와 관련 페이지를 읽어 고치고, 끝나면 mark_wiki_sources_reviewed로 이 원문을 표시하세요. 사용자가 원문만 저장하라고 했으면 건너뜁니다."`
- `SERVER_INSTRUCTIONS`의 "LLM Wiki" 문단을 스펙 "안내문" 목록의 내용으로 전부 바꾼다. 작성 규칙 페이지가 없을 때 LLM이 저장할 기본 규칙 문안(스펙의 세 문장)을 그대로 싣는다. 도구 설명에는 각 인자의 뜻과, `save_wiki_page`의 `sources`가 본문 인용과 정확히 일치해야 한다는 점, 400 응답의 `notInSources`/`notInBody`/`missing`을 보고 고쳐 다시 보내라는 점을 적는다.

- [ ] **Step 1: 실패하는 테스트** — `mcp-server/tests/wiki-pages.test.mjs`. 기존 `wiki-topics.test.mjs`의 가짜 위키 서버 방식을 따른다:

```js
assert.deepEqual(toolNames.filter(n => n.includes("wiki")).sort(),
  ["delete_wiki_page", "get_wiki_page", "get_wiki_status", "list_wiki_pages", "mark_wiki_sources_reviewed", "save_wiki_page"]);
assert.ok(!("wikiTopics" in schemaOf("create_page").properties));
// 위키가 있는 스페이스에서만 pending
assert.equal(parse(await call("create_page", { space: "with-wiki", title: "t", content: "c" })).llmWiki.status, "pending");
assert.equal(parse(await call("create_page", { space: "no-wiki", title: "t", content: "c" })).llmWiki, undefined);
// 생성과 수정이 올바른 경로로 간다
await call("save_wiki_page", { space: "s", title: "배포 롤백", content: "x", expectedVersion: 0, sources: [] });
assert.deepEqual(lastRequest(), { method: "POST", path: "/api/spaces/s/wiki-pages" });
await call("save_wiki_page", { space: "s", slug: "배포-롤백", title: "배포 롤백", content: "x", expectedVersion: 1, sources: [] });
assert.equal(lastRequest().method, "PUT");
// 400의 차이 목록이 그대로 LLM에 전달된다
assert.match(textOf(await call("save_wiki_page", { space: "bad", /* … */ })), /notInSources/);
for (const phrase of ["원문 하나를 요약한 페이지를 만들지 않", "mark_wiki_sources_reviewed", "[[wiki/", "작성 규칙", "원문 하나만 인용하는 페이지는 만들지 않고 가까운 페이지에 넣는다"])
  assert.ok(instructions.includes(phrase), phrase);
assert.ok(!instructions.includes("save_page_wiki_topics"));
```

- [ ] **Step 2: 실패 확인** — `cd mcp-server && npm test` FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm test` PASS(기존 `save-page-html`, `timeline` 테스트 포함)
- [ ] **Step 5: `mcp-server/README.md`** — LLM Wiki 절을 새 도구와 흐름(만들기, 원문 반영, 갱신, 점검)으로 다시 쓰고, 1.x에서 올릴 때 달라지는 점을 적는다.
- [ ] **Step 6: 커밋** — `MCP 서버 2.0.0: LLM Wiki 페이지 도구로 교체`

---

### Task 9: 옛 주제 기능 제거

**Files:**
- Delete: `src/lib/llm-wiki.ts`, `src/lib/llm-wiki-input.ts`, `src/lib/llm-wiki-write.ts`, `src/lib/llm-wiki-review.ts`, `src/lib/llm-wiki-article-write.ts`, `tests/llm-wiki-article.test.ts`, `tests/llm-wiki-input.test.ts`, `tests/llm-wiki-review.test.ts`, `e2e/wiki-topic-article-api.spec.ts`, `e2e/wiki-topic-create-review-api.spec.ts`, `e2e/wiki-topic-reapply-api.spec.ts`
- Rewrite as 410: `src/app/api/spaces/[spaceKey]/llm-wiki/route.ts`, `…/llm-wiki/[topicKey]/route.ts`, `…/llm-wiki/[topicKey]/article/route.ts`, `…/pages/[slug]/llm-wiki/route.ts`
- Create: `src/lib/llm-wiki-gone.ts`, `prisma/migrations/20261201010000_drop_wiki_topics/migration.sql`
- Modify: `prisma/schema.prisma`(주제 모델 4개, `WikiItemKind`, `PageRevision.wikiItems`/`wikiUpdates`, `Space`의 관계 제거), `README.md`
- Test: `e2e/llm-wiki-gone-api.spec.ts`

**Interfaces:**
- Produces: `llmWikiGone(): Response` — `410 { error: "LLM Wiki가 바뀌었습니다. 위키 MCP 서버를 2.0.0 이상으로 올리세요." }`. 네 라우트의 모든 메서드(GET, PUT, POST, DELETE)가 이것을 돌려준다. 인증을 확인하지 않는다(내용이 없으므로).

`validWikiKey`처럼 다른 곳에서 쓰는 것이 남아 있으면 지우기 전에 `grep -rn "llm-wiki" src`로 확인한다. `src/lib/bounded-json.ts`는 남긴다.

- [ ] **Step 1: 실패하는 테스트** — `e2e/llm-wiki-gone-api.spec.ts`

```ts
for (const [method, path] of [["get", "/llm-wiki"], ["get", "/llm-wiki/any"], ["delete", "/llm-wiki/any?expectedVersion=1"],
  ["put", "/llm-wiki/any/article"], ["put", "/pages/any/llm-wiki"]] as const) {
  const res = await request[method](`/api/spaces/${space.key}${path}`, { headers: write, data: {} });
  expect(res.status(), path).toBe(410);
  expect((await res.json()).error).toContain("2.0.0");
}
```

- [ ] **Step 2: 실패 확인** → FAIL(200/404/400)
- [ ] **Step 3: 구현** — 라우트 교체, 옛 파일 삭제, 스키마에서 모델 제거, 드롭 마이그레이션(`DROP TABLE` 4개 + `DROP TYPE "WikiItemKind"`).
- [ ] **Step 4: 전체 확인** — 새 임시 DB에서 `npx prisma migrate deploy`. `npx tsc --noEmit`, `npx vitest run`, `cd mcp-server && npm test`, `npx playwright test`(전체). 실패는 Global Constraints의 알려진 1건뿐이어야 한다. `grep -rn "WikiTopic\|wikiTopics\|save_page_wiki_topics" src mcp-server/src README.md mcp-server/README.md`가 비어 있다.
- [ ] **Step 5: `README.md`** — LLM Wiki 설명(23행 문단과 "새 주제 만들기", "주제 정리와 삭제" 절)을 새 구조로 다시 쓴다: 위키 페이지가 무엇인지, 탭에서 보이는 것, 근거와 "원문 변경" 표시, 작성 규칙, 요청 복사, 옛 주제 데이터가 삭제된다는 점과 배포 주의(웹과 원격 MCP 2.0.0을 함께, stdio 설치는 각자 올림).
- [ ] **Step 6: 커밋** — `LLM Wiki 주제·항목 기능 제거`

---

### Task 10: 실제 LLM 실행

**Files:**
- Create: `scripts/wiki-llm-run/README.md`, `scripts/wiki-llm-run/setup.sh`, `scripts/wiki-llm-run/wiki-mcp.mjs`, `scripts/wiki-llm-run/report.mjs`

**Interfaces:**
- Consumes: 배포 가능한 상태의 웹과 MCP 서버(Task 1~9).
- Produces: 사용자가 읽을 결과 보고와, 남겨 둔 복사본 DB.

스크립트가 하는 일:
- `setup.sh <복사본 DB 이름>` — `CREATE DATABASE … TEMPLATE wiki_llm_demo_20261126`, `prisma migrate deploy`, `release-lab-example-agent` 사용자의 테스트 토큰을 만들어 권한 `0600` 파일에 저장(값을 출력하지 않는다), 위키(포트 3190)와 MCP HTTP 서버(3334)를 띄우는 명령을 안내. 원본 데모 DB는 건드리지 않는다.
- `wiki-mcp.mjs info | call <tool>` — MCP SDK 클라이언트로 실제 MCP 서버를 호출하는 다리. `info`는 서버 안내문과 도구 목록을 출력하고, `call`은 표준입력 JSON을 인자로 호출하며 호출마다 `calls.jsonl`에 기록한다. **도구 오류일 때 종료 코드 1**로 끝낸다(지난 실행에서 오류가 종료 코드 0이라 지나칠 뻔했다).
- `report.mjs <복사본 DB>` — DB에서 직접 센다: 위키 페이지 수, 근거가 1개인 페이지 수, 페이지당 근거 문서 수(최소·중앙값·최대), 어떤 위키 페이지에도 인용되지 않은 원문 수, 남은 backlog 수, 그리고 `calls.jsonl`의 도구별 호출 수·오류 수·소요 시간.

- [ ] **Step 1: 스크립트 작성과 동작 확인** — `setup.sh`로 복사본을 만들고 `node wiki-mcp.mjs info`가 도구 6개를 포함한 목록을 출력하는지, `call get_wiki_status`가 `hasWiki: false`를 돌려주는지 확인.
- [ ] **Step 2: 위키 만들기 실행** — 설계와 이 계획을 모르는 LLM에게 한 줄만 준다: `"release-lab 스페이스의 LLM Wiki를 만들어 줘."` `claude` CLI가 로그인돼 있으면 `claude -p … --mcp-config --strict-mcp-config --allowedTools "mcp__wiki" --tools ""`로, 아니면 새 하위 에이전트에게 `wiki-mcp.mjs`만 쓰게 한다(저장소 코드·DB를 보지 않게 한다). 끝나면 `report.mjs`.
- [ ] **Step 3: 원문 변경 반영 실행** — 문서 하나를 실제로 내용이 바뀌게 고친 뒤(예: 롤백 기준 수치 변경) 같은 방식으로 `"release-lab 위키 갱신해 줘."` 고쳐진 위키 페이지가 무엇인지, 옛 수치가 남은 페이지가 없는지 확인.
- [ ] **Step 4: 화면 확인** — 복사본을 바라보는 위키에서 탭 목록과 페이지 두세 개를 스크린샷으로 남긴다.
- [ ] **Step 5: 사용자에게 보고** — `report.mjs` 숫자, 만들어진 페이지 제목 목록, 페이지 하나의 본문 전문, 실행 중 LLM이 헷갈린 점, 확인하지 못한 것. **합격 여부는 사용자가 위키를 읽고 판단한다.** 복사본 DB 이름과 여는 방법을 함께 적는다. 근거가 1개인 페이지가 많거나 인용되지 않은 원문이 많으면 안내문·작성 규칙 기본 문안을 고쳐 Step 2부터 다시 돌리고, 그 과정을 보고에 적는다.
- [ ] **Step 6: 커밋** — `LLM Wiki 실제 실행용 스크립트 추가`
