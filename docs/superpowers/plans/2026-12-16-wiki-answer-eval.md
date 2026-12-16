# 위키 답변 정확도 측정 틀 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 한 스페이스의 질문 세트를 실제 MCP 서버를 통해 LLM이 세 가지 방식으로 풀게 하고, 채점해 점수표를 내는 `scripts/wiki-eval/eval.mjs`를 만든다.

**Architecture:** Node 스크립트가 OpenAI 호환 `/chat/completions` 엔드포인트와 위키 MCP 서버 사이에서 도구 호출을 중계한다. 규칙(질문 검증, 방식별 제한, 판정, 집계, 점수표)은 입출력이 없는 순수 함수로 두고, LLM과 MCP는 주입받는 객체로 다뤄서 테스트가 네트워크 없이 돈다. 결과는 실행 폴더의 jsonl 파일에 덧붙이고, 점수표는 그 파일에서 다시 만들 수 있다.

**Tech Stack:** Node 내장 모듈만(`node:test`, `node:assert`, `node:http`, `fetch`)과 `mcp-server/node_modules`의 MCP SDK. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-16-wiki-answer-eval-design.md`

## Global Constraints

- 새 npm 의존성과 외부 네트워크를 쓰지 않는다. MCP SDK는 `scripts/wiki-llm-run/wiki-mcp.mjs`처럼 `mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client`에서 불러온다.
- 측정은 읽기만 한다. 코드가 부를 수 있는 MCP 도구는 `list_spaces`, `list_pages`, `search_pages`, `get_page`, `get_page_history`, `list_wiki_pages`, `get_wiki_page` 일곱 개이고 목록을 코드에 고정한다.
- LLM 키와 위키 토큰은 파일로만 읽는다. 값을 출력, 기록, 오류 메시지 어디에도 넣지 않는다.
- 실행 결과는 `scripts/wiki-eval/.run/` 아래에만 쓴다(git이 무시).
- 도구 결과를 자르거나 줄이지 않는다.
- slug는 NFC로 정규화한 뒤 비교한다.
- 사용자에게 보이는 글(오류, 점수표)은 한국어다.
- 테스트는 `node --test "scripts/wiki-eval/tests/*.test.mjs"`로 돌고, `node_modules` 없이도 통과해야 한다.
- 커밋 메시지는 저장소 관례대로 한국어 한 줄이고 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`를 붙인다. push하지 않는다.

## Review Focus

설계가 요구하지만 놓치기 쉬운 입력 다섯 가지다. 각각의 테스트는 괄호 안 작업에 들어 있다.

1. 모델이 한 번에 도구 호출 여러 개를 보내고 그 사이에 `submit_answer`가 섞여 있다. 순서대로 실행하다 `submit_answer`에서 멈춘다(작업 7).
2. 도구 호출 인자가 JSON이 아니다. 실행이 죽지 않고 모델에게 오류 글을 돌려준다(작업 7).
3. 밤 시간이 끝나 `answers.jsonl`의 마지막 줄이 쓰다 만 채로 남았다. `--resume`이 그 줄을 버리고 이어서 돈다(작업 9).
4. LLM 엔드포인트가 200으로 `error` 본문이나 빈 `choices`를 돌려준다. 모델의 오답이 아니라 기반 오류로 센다(작업 6).
5. 키 파일이나 토큰 파일이 없거나 비어 있다. 한 줄로 알리고, 메시지에 파일 내용이 들어가지 않는다(작업 6).

## 파일 구조

```
scripts/wiki-eval/
  eval.mjs              명령 진입점(check, run, report, audit, audit-score)
  testbed.sh            시험대 준비(DB 복사, 읽기 전용 토큰, 위키가 뒤처진 상태 만들기)
  README.md
  .gitignore            .run/
  examples/release-lab.questions.json
  lib/questions.mjs     질문 파일 검증, 근거 원문이 없어지거나 바뀐 질문 가려내기
  lib/arms.mjs          방식별 도구 목록, 호출 제한, 검색 결과 걸러 내기
  lib/verdict.mjs       판정 규칙, 비율
  lib/stats.mjs         Wilson 구간
  lib/metrics.mjs       첫 선택, 경로, 원인, 뒤처진 위키 질문, 요약
  lib/report.mjs        점수표
  lib/config.mjs        환경 변수와 키·토큰 파일
  lib/llm.mjs           /chat/completions 클라이언트와 재시도
  lib/mcp.mjs           MCP 연결과 재시도
  lib/solve.mjs         질문 하나 × 방식 하나 풀기
  lib/judge.mjs         채점 호출
  lib/run.mjs           실행 조립(준비, 동시 실행, 이어 돌리기, 파일 쓰기)
  lib/ledger.mjs        누적 파일
  lib/audit.mjs         사람 검수 표본과 일치율
  tests/fakes.mjs       가짜 LLM 엔드포인트, 가짜 MCP
  tests/*.test.mjs
```

## 공통 자료 모양

모든 작업이 이 모양을 쓴다.

```js
// Question: 질문 파일의 한 항목
{ id, question, expect: "answer" | "absent", points?: string[], sources?: [{ slug, version }], holdout?: boolean }

// Arm: "source" | "wiki" | "wiki-first"

// Ctx: 실행을 시작할 때 한 번 만든다
{ space,                        // 질문 파일의 스페이스 키
  wikiSources: Map<wikiSlug, [{ slug, changed }]>,  // 위키 페이지마다 근거 원문. wikiSlug는 list_wiki_pages의 slug
  wikiPageSlugs: Set<string>,   // 같은 페이지를 get_page로 읽을 때의 slug = "wiki-" + wikiSlug
  roleSlugs: Set<string>,       // 개요·작성 규칙 페이지의 wikiSlug
  changedSources: Set<string>,  // wikiSources에서 changed가 참인 원문 slug
  sourceDocs: Map<slug, { title, content, version } | null> }  // 질문 sources의 현재 상태. 없으면 null

// Call: 도구 호출 한 번
{ name, args, ms, chars, isError, denied?: true,
  read?: { kind: "document" | "wiki", slug, version, sources?: [{ slug, changed }] } }
// read는 get_page, get_wiki_page가 성공했을 때만 붙는다. 위키 페이지의 slug는 wikiSlug로 적는다.
// sources는 get_wiki_page 응답일 때만 붙는다.

// Record: answers.jsonl의 한 줄(질문 하나 × 방식 하나)
{ qid, arm, status: "answered" | "declined" | "failed" | "infra",
  failure?: "limit" | "format" | "context", infra?: string,
  answer?: string, citations?: string[], calls: Call[],
  contextChars?: number, largestCall?: { name, chars },
  usage?: { prompt_tokens, completion_tokens }, model, at, ms }

// Verdict: verdicts.jsonl의 한 줄
{ qid, arm, verdict, points?: boolean[], contradicts?: boolean, note?: string, judgeModel?: string }
// verdict: "correct" | "incomplete" | "wrong" | "declined" | "absent_correct" | "fabricated"
//        | "failed" | "infra" | "unjudged"
```

실제 MCP 응답 모양(2026-12-16에 확인):

- `list_wiki_pages` → `{ pages: [{ slug, title, role, version, sourceCount, changedSourceCount, … }], nextOffset, overview: "<slug>", rules: "<slug>" }`. `limit` 최대 100.
- `get_wiki_page` → `{ slug, title, role, content, version, sources: [{ slug, title, citedVersion, currentVersion, changed, trashed }], linkedFrom }`
- `get_page` → `{ space: { key, name }, pageId, slug, title, content, version, updatedAt }`. 위키 페이지는 `wiki-<wikiSlug>`로 읽힌다.
- `search_pages` → `{ query, page, pageSize, total, totalPages, results: [{ spaceKey, spaceName, slug, title, snippet, kind }] }`. `kind`는 `"document"` 또는 `"wiki"`이고, 위키 결과의 slug는 `wiki-<wikiSlug>`다.
- `list_spaces` → 스페이스 목록의 각 항목에 `key`와 `role`이 있다. 읽기 전용 토큰의 `role`은 `"viewer"`다.
- 위키 API가 실패하면 도구 결과가 `isError: true`이고 글 첫 줄이 `요청 실패 (HTTP <코드>)`다. 404의 본문은 `{ "error": "페이지가 없습니다." }`다. 429의 `Retry-After` 헤더는 MCP를 거치며 사라진다.

---

### Task 1: 작업 가지와 질문 파일 검증

**Files:**
- Create: `scripts/wiki-eval/lib/questions.mjs`, `scripts/wiki-eval/tests/questions.test.mjs`, `scripts/wiki-eval/.gitignore`
- Modify: `package.json` (scripts에 한 줄)

**Interfaces:**
- Produces:
  - `parseQuestionFile(text: string): { space: string, questions: Question[] }`. 틀리면 `QuestionFileError`를 던지고 `.errors: string[]`에 틀린 곳을 모두 담는다.
  - `partitionBySources(questions: Question[], current: Map<string, number | null>): { runnable: Question[], removed: { missing: [{ id, slug }], changed: [{ id, slug, version, currentVersion }] } }`
  - `nfc(s: string): string`

- [ ] **Step 1: 작업 가지 준비**

`origin/main`에서 `wiki-answer-eval` 가지를 만든다(메인 체크아웃의 현재 가지에는 위키 페이지 코드와 `scripts/wiki-llm-run/`이 없다). 메인 체크아웃 `/Users/wongibaek/Documents/simple-wiki`에 커밋되지 않은 채 있는 두 문서를 같은 경로로 복사해 커밋한다: `docs/superpowers/specs/2026-12-16-wiki-answer-eval-design.md`, `docs/superpowers/plans/2026-12-16-wiki-answer-eval.md`.

- [ ] **Step 2: 실패하는 테스트 작성**

```js
test("올바른 파일을 읽는다", () => {
  const f = parseQuestionFile(JSON.stringify({ space: "release-lab", questions: [
    { id: "q1", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "a", version: 3 }] },
    { id: "q2", question: "?", expect: "absent", holdout: true } ] }));
  assert.equal(f.space, "release-lab"); assert.equal(f.questions.length, 2);
});
test("틀린 곳을 한 번에 모두 알려 준다", () => {
  const bad = { space: "", questions: [
    { id: "q1", question: "?", expect: "answer", points: [], sources: [{ slug: "a", version: 0 }] },
    { id: "q1", question: "", expect: "maybe" },
    { id: "q3", question: "?", expect: "absent", points: ["x"] },
    { id: "q4", question: "?", expect: "absent", source: [] } ] };
  assert.throws(() => parseQuestionFile(JSON.stringify(bad)), (e) => {
    assert.ok(e instanceof QuestionFileError);
    for (const re of [/space/, /q1.*points/, /q1.*version/, /q1.*중복/, /expect/, /q3.*points/, /q4.*source/])
      assert.ok(e.errors.some((m) => re.test(m)), String(re));
    return true; });
});
test("JSON이 아니면 한 줄로 알린다", () =>
  assert.throws(() => parseQuestionFile("{"), (e) => e instanceof QuestionFileError && e.errors.length === 1));
test("근거 원문이 없어지거나 바뀐 질문을 가려낸다", () => {
  const q = (id, sources) => ({ id, question: "?", expect: "answer", points: ["p"], sources });
  const qs = [q("qa", [{ slug: "a", version: 1 }]), q("qb", [{ slug: "b", version: 1 }]),
    q("qc", [{ slug: "c", version: 2 }, { slug: "a", version: 1 }]), { id: "qd", question: "?", expect: "absent" }];
  const r = partitionBySources(qs, new Map([["a", 1], ["b", null], ["c", 3]]));
  assert.deepEqual(r.runnable.map((x) => x.id), ["qa", "qd"]);
  assert.deepEqual(r.removed.missing, [{ id: "qb", slug: "b" }]);
  assert.deepEqual(r.removed.changed, [{ id: "qc", slug: "c", version: 2, currentVersion: 3 }]);
});
test("slug는 NFC로 맞춰 비교한다", () => {
  const r = partitionBySources([{ id: "q", question: "?", expect: "answer", points: ["p"],
    sources: [{ slug: "회의록".normalize("NFD"), version: 1 }] }], new Map([["회의록".normalize("NFC"), 1]]));
  assert.equal(r.runnable.length, 1);
});
```

- [ ] **Step 3: 실패 확인**

Run: `node --test "scripts/wiki-eval/tests/*.test.mjs"`
Expected: FAIL (모듈 없음)

- [ ] **Step 4: `questions.mjs` 구현**

검증 규칙은 설계 "질문 파일" 절 그대로다. 더 정한 것:
- 오류 한 줄의 형식은 `<id 또는 #순번>: <필드 이름> <문제>`다. 최상위 문제는 필드 이름으로 시작한다.
- 모르는 키는 오류다(오타 `source`를 잡기 위해서).
- `version`은 1 이상의 정수다.
- 현재 버전이 적힌 버전과 **다르면** `removed.changed`다. 설계는 "큰 경우"만 말하지만, 작아도 요점을 쓴 글이 지금 글과 다르다는 뜻은 같다.
- 한 질문이 양쪽에 해당하면 `missing`에만 넣는다.

- [ ] **Step 5: 통과 확인, 테스트 명령 등록, 커밋**

`package.json`의 scripts에 `"test:wiki-eval": "node --test \"scripts/wiki-eval/tests/*.test.mjs\""`를 더하고, `.gitignore`에 `.run/`을 쓴다.

Run: `npm run test:wiki-eval` → PASS

```bash
git add scripts/wiki-eval package.json docs/superpowers
git commit -m "위키 답변 측정: 질문 파일 검증과 근거 원문 확인 추가"
```

---

### Task 2: 방식별 도구 제한

**Files:**
- Create: `scripts/wiki-eval/lib/arms.mjs`, `scripts/wiki-eval/tests/arms.test.mjs`

**Interfaces:**
- Consumes: `nfc` (Task 1), `Ctx`
- Produces:
  - `ARM_TOOLS: { source: string[], wiki: string[], "wiki-first": string[] }`
  - `ARM_LABELS = { source: "원문만", wiki: "위키만", "wiki-first": "위키 먼저" }`
  - `armTools(arm, mcpTools: [{ name, description, inputSchema }]): OpenAITool[]`
  - `prepareCall(arm, name, args, ctx): { args } | { denied: string }`
  - `filterResult(arm, name, text: string): string`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
const ctx = { space: "release-lab", wikiPageSlugs: new Set(["wiki-개요"]) };
const mcpTools = ["list_pages","search_pages","get_page","get_page_history","list_wiki_pages","get_wiki_page","save_wiki_page","update_page"]
  .map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } }));
test("방식마다 정해진 도구만 준다", () => {
  assert.deepEqual(armTools("source", mcpTools).map((t) => t.function.name), ["list_pages","search_pages","get_page","get_page_history"]);
  assert.deepEqual(armTools("wiki", mcpTools).map((t) => t.function.name), ["list_wiki_pages","get_wiki_page","search_pages"]);
  assert.equal(armTools("wiki-first", mcpTools).length, 6);
  assert.deepEqual(armTools("wiki", mcpTools)[0], { type: "function", function: { name: "list_wiki_pages", description: "list_wiki_pages", parameters: { type: "object", properties: {} } } });
});
test("서버에 도구가 없으면 시작하지 않는다", () => assert.throws(() => armTools("wiki", mcpTools.slice(0, 2)), /list_wiki_pages/));
test("space를 고정한다", () => {
  assert.deepEqual(prepareCall("wiki-first", "search_pages", { query: "x" }, ctx), { args: { query: "x", space: "release-lab" } });
  assert.equal(prepareCall("source", "get_page", { space: "other", slug: "문서" }, ctx).args.space, "release-lab");
});
test("원문만 방식에서 위키 페이지를 막는다", () => {
  assert.equal(prepareCall("source", "get_page", { slug: "wiki-개요" }, ctx).denied, "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.equal(prepareCall("source", "get_page_history", { slug: "wiki-개요" }, ctx).denied, "이 실행에서는 읽을 수 없는 페이지입니다.");
  assert.ok(prepareCall("source", "get_page", { slug: "wiki-로-시작하는-원문" }, ctx).args);  // 접두사로 판단하지 않는다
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
});
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: `arms.mjs` 구현** — `results`만 걸러 내고 응답의 다른 값은 그대로 둔다. `wiki-first`는 받은 글을 그대로 돌려준다.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 방식별 도구 목록과 제한 추가"`

---

### Task 3: 판정 규칙과 비율

**Files:**
- Create: `scripts/wiki-eval/lib/verdict.mjs`, `scripts/wiki-eval/lib/stats.mjs`, `scripts/wiki-eval/tests/verdict.test.mjs`

**Interfaces:**
- Produces:
  - `verdictOf(question: Question, record: Record, judgment: { points: boolean[], contradicts: boolean } | null): string`
  - `needsJudge(question, record): boolean` — `expect`가 `answer`이고 `status`가 `answered`일 때만 참
  - `rates(items: [{ question, verdict }]): { accuracy: { k, n }, incomplete, answered: { k, n }, absentCorrect: { k, n }, failed, infra, unjudged }`
  - `wilson(k, n): { lo, hi } | null` (95%, z = 1.96, n이 0이면 null)

- [ ] **Step 1: 실패하는 테스트 작성**

```js
const A = { id: "a", question: "?", expect: "answer", points: ["p1", "p2"], sources: [{ slug: "s", version: 1 }] };
const N = { id: "n", question: "?", expect: "absent" };
const rec = (status, extra = {}) => ({ qid: "x", arm: "wiki", status, calls: [], ...extra });
test("판정 표", () => {
  assert.equal(verdictOf(A, rec("answered"), { points: [true, true], contradicts: false }), "correct");
  assert.equal(verdictOf(A, rec("answered"), { points: [true, false], contradicts: false }), "incomplete");
  assert.equal(verdictOf(A, rec("answered"), { points: [true, true], contradicts: true }), "wrong");
  assert.equal(verdictOf(A, rec("answered"), null), "unjudged");
  assert.equal(verdictOf(A, rec("declined"), null), "declined");
  assert.equal(verdictOf(N, rec("declined"), null), "absent_correct");
  assert.equal(verdictOf(N, rec("answered"), null), "fabricated");
});
test("실패는 없음 정답이 되지 않는다", () => {
  assert.equal(verdictOf(N, rec("failed", { failure: "limit" }), null), "failed");
  assert.equal(verdictOf(A, rec("failed", { failure: "context" }), null), "failed");
  assert.equal(verdictOf(N, rec("infra", { infra: "mcp_429" }), null), "infra");
});
test("설계 문서의 예: 질문 30개, 원문만", () => {
  const items = [...Array(20).fill([A, "correct"]), ...Array(2).fill([A, "incomplete"]), [A, "wrong"], [A, "declined"],
    [N, "fabricated"], ...Array(5).fill([N, "absent_correct"])].map(([question, verdict]) => ({ question, verdict }));
  const r = rates(items);
  assert.deepEqual(r.accuracy, { k: 20, n: 24 });   // 지어낸 답이 분모에 든다
  assert.equal(r.incomplete, 2);
  assert.deepEqual(r.answered, { k: 23, n: 24 });
  assert.deepEqual(r.absentCorrect, { k: 5, n: 6 });
});
test("기반 오류는 어떤 비율에도 들지 않는다", () => {
  const r = rates([{ question: A, verdict: "infra" }, { question: N, verdict: "infra" }, { question: A, verdict: "correct" }]);
  assert.deepEqual([r.accuracy, r.answered, r.absentCorrect, r.infra], [{ k: 1, n: 1 }, { k: 1, n: 1 }, { k: 0, n: 0 }, 2]);
});
test("Wilson 구간", () => {
  const w = wilson(20, 24); assert.equal(Math.round(w.lo * 100), 64); assert.equal(Math.round(w.hi * 100), 93);
  assert.equal(wilson(0, 0), null); assert.equal(wilson(3, 3).hi, 1); assert.equal(Math.round(wilson(3, 3).lo * 100), 44);
});
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**
  - 정확도: k는 `correct`, n은 `correct + incomplete + wrong + fabricated`.
  - 답한 비율: `answer` 질문 가운데 k는 `correct + incomplete + wrong + unjudged`, n은 `infra`를 뺀 전부.
  - 없음 판별: `absent` 질문 가운데 k는 `absent_correct`, n은 `infra`를 뺀 전부(`failed`와 `fabricated`는 분모에 든다).
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 판정 규칙과 비율, 신뢰 구간 추가"`

---

### Task 4: 로그에서 계산하는 것과 요약

**Files:**
- Create: `scripts/wiki-eval/lib/metrics.mjs`, `scripts/wiki-eval/tests/metrics.test.mjs`

**Interfaces:**
- Consumes: `rates`, `wilson` (Task 3), `ARM_LABELS` (Task 2), `nfc` (Task 1)
- Produces:
  - `firstPickHit(record, question, ctx): boolean`
  - `pathOf(record): "wiki" | "source"`
  - `causeOf(record, question, verdict, ctx): null | "not_found" | "stopped_at_wiki" | "stopped_at_stale_wiki" | "read_source" | "failed"`
  - `isStaleQuestion(question, ctx): boolean`
  - `summarize({ meta, questions, records, verdicts, ctx, removed }): Summary`

```js
// Summary (summary.json)
{ space, model, judgeModel, runId,
  counts: { total, answer, absent, holdout },
  removed: { missing: [...], changed: [...] },
  arms: { [arm]: { accuracy: { k, n, lo, hi }, incomplete, answered: { k, n }, absentCorrect: { k, n },
                   firstPick: { k, n } | null, callsPerQuestion, failed, infra, unjudged,
                   paths?: { wiki: { accuracy: { k, n, lo, hi } }, source: { accuracy: { k, n, lo, hi } } } } },
  holdout: { [arm]: { accuracy: { k, n, lo, hi }, answered: { k, n }, absentCorrect: { k, n } } },
  stale: { questionIds: string[], arms: { [arm]: { k, n, viaSource?: number } } },
  causes: { [arm]: { not_found, stopped_at_wiki, stopped_at_stale_wiki, read_source, failed } },
  wrong: [{ qid, arm, verdict, cause, holdout }],          // 답의 글은 넣지 않는다
  contextOverflow: { count, largest: { name, chars } | null } }
```

- [ ] **Step 1: 실패하는 테스트 작성**

테스트 파일 위에 `call(name, read)`와 `rec(qid, arm, calls, status = "answered")` 도우미를 둔다.

```js
const ctx = { space: "s", roleSlugs: new Set(["개요", "작성-규칙"]), changedSources: new Set(["d2"]),
  wikiSources: new Map([["개요", []], ["p1", [{ slug: "d1", changed: false }]], ["p2", [{ slug: "d2", changed: true }]]]) };
const Q1 = { id: "q1", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] };
const Q2 = { id: "q2", question: "?", expect: "answer", points: ["p"], sources: [{ slug: "d2", version: 2 }] };
const wiki = (slug) => call("get_wiki_page", { kind: "wiki", slug, version: 1, sources: ctx.wikiSources.get(slug) });
const doc = (slug) => call("get_page", { kind: "document", slug, version: 1 });

test("첫 선택: 개요와 작성 규칙은 건너뛴다", () => {
  assert.equal(firstPickHit(rec("q1", "wiki", [wiki("개요"), wiki("p1")]), Q1, ctx), true);
  assert.equal(firstPickHit(rec("q1", "wiki", [wiki("p2"), wiki("p1")]), Q1, ctx), false);
  assert.equal(firstPickHit(rec("q1", "wiki", [call("search_pages")]), Q1, ctx), false);   // 위키 페이지를 안 열었으면 빗나감
});
test("경로", () => {
  assert.equal(pathOf(rec("q1", "wiki-first", [wiki("p1")])), "wiki");
  assert.equal(pathOf(rec("q1", "wiki-first", [wiki("p1"), doc("d1")])), "source");
});
test("틀린 답의 원인", () => {
  assert.equal(causeOf(rec("q1", "wiki-first", [call("search_pages")]), Q1, "wrong", ctx), "not_found");
  assert.equal(causeOf(rec("q1", "wiki-first", [wiki("p1")]), Q1, "incomplete", ctx), "stopped_at_wiki");
  assert.equal(causeOf(rec("q2", "wiki-first", [wiki("p2")]), Q2, "wrong", ctx), "stopped_at_stale_wiki");
  assert.equal(causeOf(rec("q2", "wiki-first", [wiki("p2"), doc("d2")]), Q2, "wrong", ctx), "read_source");
  assert.equal(causeOf(rec("q1", "wiki-first", [], "failed"), Q1, "failed", ctx), "failed");
  assert.equal(causeOf(rec("q1", "wiki-first", [wiki("p1")]), Q1, "correct", ctx), null);
  // get_page로 위키 페이지를 읽은 경우(read.sources 없음)는 ctx.wikiSources로 찾는다
  assert.equal(causeOf(rec("q2", "wiki-first", [call("get_page", { kind: "wiki", slug: "p2", version: 1 })]), Q2, "wrong", ctx), "stopped_at_stale_wiki");
});
test("뒤처진 위키 질문", () => { assert.equal(isStaleQuestion(Q2, ctx), true); assert.equal(isStaleQuestion(Q1, ctx), false); });
test("요약: 뒤처진 위키 질문을 따로 집계한다", () => {
  const s = summarize({ meta: { space: "s", model: "m", judgeModel: "j", runId: "r" }, questions: [Q1, Q2], ctx, removed: { missing: [], changed: [] },
    records: [rec("q1", "wiki-first", [wiki("p1")]), rec("q2", "wiki-first", [wiki("p2"), doc("d2")]), rec("q1", "wiki", [wiki("p1")]), rec("q2", "wiki", [wiki("p2")])],
    verdicts: [{ qid: "q1", arm: "wiki-first", verdict: "correct" }, { qid: "q2", arm: "wiki-first", verdict: "correct" },
               { qid: "q1", arm: "wiki", verdict: "correct" }, { qid: "q2", arm: "wiki", verdict: "wrong" }] });
  assert.deepEqual(s.stale.questionIds, ["q2"]);
  assert.deepEqual(s.stale.arms["wiki-first"], { k: 1, n: 1, viaSource: 1 });
  assert.deepEqual(s.stale.arms.wiki, { k: 0, n: 1 });
  assert.equal(s.arms.wiki.accuracy.k, 1); assert.equal(s.arms.wiki.accuracy.n, 2);
  assert.deepEqual(s.arms["wiki-first"].firstPick, { k: 2, n: 2 });
  assert.equal(s.arms["wiki-first"].paths.source.accuracy.n, 1);
  assert.equal(s.causes.wiki.stopped_at_stale_wiki, 1);
  assert.deepEqual(s.wrong, [{ qid: "q2", arm: "wiki", verdict: "wrong", cause: "stopped_at_stale_wiki", holdout: false }]);
  assert.equal(s.arms.source, undefined);          // 돌리지 않은 방식은 넣지 않는다
});
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**
  - 첫 선택의 분모는 그 방식의 `answer` 질문 가운데 `infra`가 아닌 것이다. `source` 방식은 `firstPick: null`.
  - 원인은 `answer` 질문의 판정이 `incomplete`, `wrong`, `declined`, `failed`일 때만 낸다. 순서: 실패 → 질문의 근거 원문을 읽었으면 `read_source` → 그 원문을 인용한 위키 페이지를 읽었으면 `stopped_at_wiki`(그 페이지에서 질문의 근거 원문이 `changed`면 `stopped_at_stale_wiki`) → `not_found`.
  - `arms`의 숫자는 보류 문항을 포함한 전체이고, `holdout`은 보류 문항만이다.
  - `stale.arms[arm]`: n은 뒤처진 위키 질문 가운데 `infra`가 아닌 것, k는 `correct`, `viaSource`는 `wiki-first`에서 경로가 `source`인 수.
  - `callsPerQuestion`은 `infra`가 아닌 레코드의 `calls.length` 평균(소수 한 자리).
  - `contextOverflow.largest`는 `failure`가 `context`인 레코드의 `largestCall` 가운데 가장 큰 것.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 첫 선택·경로·원인 계산과 요약 추가"`

---

### Task 5: 점수표

**Files:**
- Create: `scripts/wiki-eval/lib/report.mjs`, `scripts/wiki-eval/tests/report.test.mjs`

**Interfaces:**
- Consumes: `Summary` (Task 4), `ARM_LABELS` (Task 2)
- Produces:
  - `renderScoreboard(summary): string` — 터미널에 찍는 표
  - `renderReport(summary, wrongAnswers: [{ qid, arm, verdict, cause, answer }]): string` — `report.md`. 표 아래에 틀린 답 목록을 붙인다.

- [ ] **Step 1: 실패하는 테스트 작성**

설계 "점수표" 절의 예와 같은 숫자를 가진 `Summary`를 고정값으로 만들고 다음 줄이 그대로 나오는지 본다.

```js
const out = renderScoreboard(fixture);
assert.match(out, /^스페이스 release-lab · 모델 m · 채점 j$/m);
assert.match(out, /^질문 30개\(답 있음 24, 답 없음 6\) · 그중 보류 문항 6개$/m);
assert.match(out, /^뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0$/m);
assert.match(out, /^원문만\s+83\.3% 20\/24 \(64~93%\)\s+2\s+23\/24\s+5\/6\s+-\s+6\.2\s+0\s+0$/m);
assert.match(out, /^  위키에서 답함\s+/m); assert.match(out, /^  원문까지 감\s+/m);
assert.match(out, /^뒤처진 위키 질문만: 원문만 3\/3 · 위키만 0\/3 · 위키 먼저 1\/3\(원문까지 감 1\)$/m);
assert.match(out, /^틀린 답의 원인\(위키 먼저\): 못 찾음 1 · 위키에서 멈춤 2\(뒤처진 위키 1\) · 원문을 읽고도 틀림 0 · 실패 0$/m);
```

그 밖에:
- 분모가 0인 칸은 `-`로 찍힌다(`정확도` n이 0인 요약으로 확인).
- 뺀 질문이 있으면 그 id 목록이 `뺀 질문` 줄 아래에 나온다.
- 뒤처진 위키 질문이 없으면 그 줄이 `뒤처진 위키 질문만: 없음`이다.
- `contextOverflow.count`가 1 이상이면 `컨텍스트 초과 1건 · 가장 컸던 도구 응답: list_pages 182340자` 줄이 나온다.
- `renderReport`는 `## 틀린 답` 아래에 질문 id, 방식, 판정, 원인, 답을 표로 붙이고, 보류 문항도 넣는다.

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현** — "위키에서 멈춤 2(뒤처진 위키 1)"의 2는 `stopped_at_wiki + stopped_at_stale_wiki`다. 판정과 원인은 한국어로 찍는다: 정답, 불완전, 오답, 답 안 함, 없음 정답, 지어냄, 실패, 기반 오류, 채점 실패 / 못 찾음, 위키에서 멈춤, 뒤처진 위키, 원문을 읽고도 틀림, 실패.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 점수표 추가"`

---

### Task 6: 설정, LLM·MCP 클라이언트, 재시도

**Files:**
- Create: `scripts/wiki-eval/lib/config.mjs`, `scripts/wiki-eval/lib/llm.mjs`, `scripts/wiki-eval/lib/mcp.mjs`, `scripts/wiki-eval/tests/fakes.mjs`, `scripts/wiki-eval/tests/clients.test.mjs`

**Interfaces:**
- Produces:
  - `loadConfig(env): { llmBaseUrl, llmModel, llmKey: string | null, judgeModel, mcpUrl, mcpToken }`. 문제가 있으면 `ConfigError`(`.problems: string[]`).
  - `createLlm({ baseUrl, model, key, sleep, maxAttempts = 5 }): { model, chat({ messages, tools }): Promise<{ message, usage }> }`
  - `LlmContextError`, `InfraError`(`.kind: "llm_429" | "llm_5xx" | "llm_conn" | "llm_bad_response" | "llm_4xx" | "mcp_429" | "mcp_5xx" | "mcp_conn"`)
  - `classifyToolError(text): "retry" | "model"`
  - `withRetry(mcp, { sleep, maxAttempts = 5 }): mcp` — `callTool`을 감싼 같은 모양의 객체
  - `connectMcp({ url, token }): Promise<{ instructions: string, tools: [{ name, description, inputSchema }], callTool(name, args): Promise<{ text, isError }>, close() }>`
  - `fakes.mjs`: `fakeLlmServer(script): Promise<{ url, requests: object[], close() }>`(`script`는 `(body, n) => ({ status, headers?, body })`), `fakeMcp({ instructions, tools, handler }): { instructions, tools, callTool, calls: [{ name, args }] }`, `toolCall(name, args)`, `assistant(...toolCalls)`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test("temperature 0과 도구 정의를 보낸다", ...);        // requests[0]: model, temperature === 0, tools 그대로, 경로 /chat/completions
test("키가 있을 때만 Authorization을 보낸다", ...);
test("429는 Retry-After만큼 기다린다", ...);            // 429(Retry-After: 2) → 200. sleep이 2000으로 한 번 불린다
test("5xx는 다섯 번까지 시도하고 기반 오류가 된다", ...);  // InfraError, kind "llm_5xx", requests.length === 5, 대기 1000·2000·4000·8000
test("컨텍스트 초과는 다시 시도하지 않는다", ...);        // 400 {"error":{"message":"This model's maximum context length is 8192 tokens","code":"context_length_exceeded"}} → LlmContextError, requests.length === 1
test("200인데 error 본문이거나 choices가 비면 기반 오류다", ...);  // 두 경우 모두 InfraError "llm_bad_response"
test("그 밖의 4xx는 다시 시도하지 않는 기반 오류다", ...);   // 401 → "llm_4xx", requests.length === 1
test("도구 오류 글을 가른다", () => {
  assert.equal(classifyToolError("요청 실패 (HTTP 429)\n{}"), "retry");
  assert.equal(classifyToolError("요청 실패 (HTTP 503)\n{}"), "retry");
  assert.equal(classifyToolError("요청 실패 (HTTP 404)\n{}"), "model");
  assert.equal(classifyToolError("slug와 role 중 하나만 지정하세요."), "model");
});
test("MCP 429는 기다렸다 다시 부른다", ...);             // 429, 429, 정상 → 정상 결과, sleep 두 번(1000, 2000)
test("MCP가 끝내 안 되면 기반 오류다", ...);             // 429×5 → "mcp_429", 503×5 → "mcp_5xx", 예외×5 → "mcp_conn"
test("404는 모델에게 그대로 간다", ...);                 // { text: "요청 실패 (HTTP 404)\n…", isError: true }, 재시도 없음
test("빠진 설정을 이름으로 모두 알린다", ...);            // {} → problems에 EVAL_LLM_BASE_URL, EVAL_LLM_MODEL
test("키·토큰 파일이 없거나 비면 경로로 알리고 내용은 넣지 않는다", ...);
  // 없는 경로 → 메시지에 경로. 내용이 "sk-secret-123"인 토큰 파일과 빈 키 파일 → 메시지에 "sk-secret-123"이 없다
test("기본값", ...);  // judgeModel === llmModel, mcpUrl === "http://localhost:3334/mcp", EVAL_LLM_KEY_FILE이 없으면 llmKey === null
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**
  - 요청: `POST ${baseUrl}/chat/completions`(baseUrl 끝의 `/`는 뗀다), 본문 `{ model, messages, tools, temperature: 0 }`.
  - 대기: 1초에서 시작해 두 배씩, 상한 30초. LLM 429에 `Retry-After`가 있으면 그 초만큼. MCP 429는 헤더가 없으므로 같은 배수 대기를 쓴다.
  - 컨텍스트 초과 판별: 상태 400 또는 413이고 본문이 `/context.{0,20}(length|window)|maximum context|too many tokens|prompt is too long/i`에 맞는다.
  - `connectMcp`는 `wiki-mcp.mjs`와 같은 방식으로 SDK를 불러온다(`Client`, `StreamableHTTPClientTransport`, `Authorization: Bearer`). `text`는 `content`의 `text`를 `\n`으로 이은 것이다. 이 함수는 단위 테스트하지 않고 작업 9의 `check`와 작업 13에서 실제 서버로 확인한다.
  - `WIKI_MCP_TOKEN_FILE`의 기본값은 `scripts/wiki-eval/.run/token`이다.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 설정, LLM·MCP 클라이언트와 재시도 추가"`

---

### Task 7: 풀기

**Files:**
- Create: `scripts/wiki-eval/lib/solve.mjs`, `scripts/wiki-eval/tests/solve.test.mjs`

**Interfaces:**
- Consumes: `armTools`, `prepareCall`, `filterResult` (Task 2), `LlmContextError`, `InfraError` (Task 6), 가짜들(Task 6)
- Produces:
  - `solveOne({ question, arm, ctx, llm, mcp, maxToolCalls = 20 }): Promise<Record>`
  - `SUBMIT_ANSWER_TOOL`, `systemPrompt(instructions, space): string`

- [ ] **Step 1: 실패하는 테스트 작성**

가짜 `llm`은 미리 정한 assistant 메시지를 차례로 돌려주고 받은 요청을 기록한다.

```js
test("위키를 읽고 답한다", ...);
  // [get_wiki_page {slug:"p"}] → [submit_answer {answered:true, answer:"A", citations:["p"]}]
  // status "answered", answer "A", calls[0].read 는 { kind:"wiki", slug:"p", version:2, sources:[{ slug:"d1", changed:true }] }
  // mcp가 받은 args.space === ctx.space, 첫 요청의 system 글은 mcp.instructions로 시작, user 글은 질문 그대로
test("answered: false면 declined", ...);
test("get_page로 읽은 것을 기록한다", ...);
  // 원문: read { kind:"document", slug, version }. slug가 ctx.wikiPageSlugs에 있으면 { kind:"wiki", slug: 접두사 뗀 것, version }
test("도구 호출이 20회를 넘으면 한도 초과", ...);       // 21번째 호출은 실행하지 않는다. failure "limit", calls.length === 20
test("글로만 끝내면 한 번 더 요청하고, 또 그러면 형식 오류", ...);
  // 두 번째 요청의 마지막 메시지가 { role:"user", content:"답은 submit_answer 도구로 제출하세요." }, failure "format"
test("컨텍스트 초과", ...);  // llm.chat이 LlmContextError → failure "context", contextChars는 그때까지 chars의 합, largestCall은 가장 큰 호출
test("기반 오류는 그대로 기록한다", ...);               // mcp가 InfraError("mcp_429") → status "infra", infra "mcp_429". llm도 같다
test("막힌 호출은 MCP에 가지 않는다", ...);             // source 방식에서 get_wiki_page → 모델은 거절 글을 받고, calls[0].denied === true, mcp.calls.length === 0
test("검색 결과를 걸러서 모델에게 준다", ...);          // source 방식: 모델이 받은 tool 메시지에 kind "wiki"가 없고, chars는 그 글의 길이
test("도구 결과를 자르지 않는다", ...);                 // 200000자 응답이 tool 메시지에 그대로 들어간다
test("404는 모델에게 그대로 돌려준다", ...);            // tool 메시지가 그 오류 글, calls[0].isError === true, 실행은 계속된다
test("한 메시지의 여러 호출은 순서대로, submit_answer에서 멈춘다", ...);
  // [get_page, submit_answer, get_page] → mcp.calls.length === 1, status "answered"
test("인자가 JSON이 아니면 오류 글을 돌려준다", ...);   // arguments "{not json" → tool 메시지 "인자가 올바른 JSON이 아닙니다.", 호출 수에 든다
test("토큰 사용량을 더한다", ...);                      // 요청 두 번의 usage 합
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**

시스템 프롬프트는 서버 안내문 뒤에 아래 글만 붙인다.

```
---
이 대화에서는 `<스페이스 키>` 스페이스에 대한 질문 하나에 답합니다.
- 쓸 수 있는 도구는 지금 제공된 것뿐입니다.
- 답은 글로 쓰지 말고 `submit_answer` 도구로 한 번 제출합니다.
- 읽은 내용에 답이 없으면 `answered`를 false로 제출합니다.
```

`submit_answer`의 설명은 "질문에 대한 최종 답을 제출합니다. 한 번만 부릅니다."이고 인자는 모두 필수다.
- `answered` (boolean): "읽은 내용에서 답을 찾았으면 true, 답이 없으면 false"
- `answer` (string): "답. answered가 false면 무엇이 없는지 한 문장"
- `citations` (string 배열): "답의 근거로 읽은 문서나 위키 페이지의 slug"

`submit_answer`는 호출 수에 넣지 않는다. 막힌 호출과 인자 오류는 넣는다. tool 메시지는 `{ role: "tool", tool_call_id, content }`다.

- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 질문 풀기 추가"`

---

### Task 8: 채점 호출

**Files:**
- Create: `scripts/wiki-eval/lib/judge.mjs`, `scripts/wiki-eval/tests/judge.test.mjs`

**Interfaces:**
- Consumes: `llm.chat` (Task 6)
- Produces:
  - `judgeOne({ question, answer, sources: [{ slug, title, content }], llm }): Promise<{ points: boolean[], contradicts: boolean, note: string }>`. 두 번 해도 형식이 틀리면 `JudgeFormatError`.
  - `SUBMIT_VERDICT_TOOL`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test("요점마다 판정을 받는다", ...);          // submit_verdict {points:[true,false], contradicts:false, note:""} → 그대로 돌려준다
test("질문, 번호 붙인 요점, 원문 본문, 답을 보낸다", ...);  // user 글에 "1. p1", "2. p2", 각 원문의 title과 content, 답이 들어 있다
test("요점 수가 안 맞으면 한 번 더 요청한다", ...);   // [true] → [true,true]: 두 번째 결과를 쓴다
test("두 번 다 형식이 틀리면 JudgeFormatError", ...); // 글로만 답한 경우와 수가 안 맞는 경우
test("기반 오류는 그대로 던진다", ...);         // llm.chat의 InfraError가 그대로 올라온다
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**

시스템 프롬프트:

```
당신은 채점자입니다. 아래 원문만을 기준으로 답을 채점하고 결과를 `submit_verdict` 도구로 제출합니다.
- points: 요점마다, 답에 그 요점이 들어 있으면 true입니다. 표현이 달라도 뜻이 같으면 true입니다.
- contradicts: 답에 원문과 어긋나는 내용이 있으면 true입니다. 원문에 없는 내용을 덧붙인 것만으로는 어긋남이 아닙니다.
- 원문에 값이 바뀐 이력이 적혀 있으면 지금 기준 값이 맞는 값입니다. 옛 값을 지금 값처럼 말했으면 어긋남입니다.
```

`submit_verdict`의 인자는 `points`(boolean 배열, 요점과 같은 순서와 개수), `contradicts`(boolean), `note`(string, 판정 이유 한 문장)이고 모두 필수다.

- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 채점 호출 추가"`

---

### Task 9: 실행 조립 (check, run, report)

**Files:**
- Create: `scripts/wiki-eval/lib/run.mjs`, `scripts/wiki-eval/eval.mjs`, `scripts/wiki-eval/tests/run.test.mjs`

**Interfaces:**
- Consumes: Task 1~8의 모든 함수
- Produces:
  - `buildCtx({ mcp, space, questions }): Promise<Ctx>`
  - `readJsonl(file): object[]` — 없는 파일은 `[]`, JSON이 아닌 줄은 버린다
  - `runEval({ questionFile, arms, limit, resumeDir, concurrency = 4, maxToolCalls = 20, runRoot, mcp, llm, judgeLlm, out, until = null, now = () => new Date() }): Promise<{ runDir, summary }>`. `out`은 한 줄을 찍는 함수 `(line: string) => void`, `until`은 끝 시각(`Date`)이다.
  - `parseUntil(text: string, now: Date): Date` — `HH:MM`(현지 시각)을 다음에 오는 그 시각으로 바꾼다. 형식이 틀리면 오류.
  - `rebuildReport(runDir): Summary` — `meta.json`, `answers.jsonl`, `verdicts.jsonl`만으로 `report.md`와 `summary.json`을 다시 쓴다
  - `checkSetup({ questionFile, mcp, llm, out }): Promise<boolean>`
  - `eval.mjs`의 명령: `check <질문 파일>`, `run <질문 파일> [--arms source,wiki,wiki-first] [--limit N] [--resume <실행 폴더>] [--until HH:MM] [--concurrency N] [--max-calls N]`, `report <실행 폴더>`

실행 폴더(`<runRoot>/<YYYYMMDD-HHmmss>/`)에 쓰는 파일:
- `meta.json`: `{ runId, space, model, judgeModel, arms, questionFile, questionFileSha256, startedAt, removed, ctx }`. `ctx`의 Map과 Set은 배열로 바꿔 적고, `sourceDocs`는 `content`를 빼고 `{ slug, title, version }`만 적는다.
- `answers.jsonl`, `verdicts.jsonl`: 끝난 것부터 한 줄씩 덧붙인다. 같은 (qid, arm)이 여러 줄이면 마지막 줄이 유효하다.
- `report.md`, `summary.json`

- [ ] **Step 1: 실패하는 테스트 작성**

`runRoot`는 `fs.mkdtempSync`로 만든 임시 폴더, `mcp`와 `llm`은 가짜다.

```js
test("준비: 위키 목록을 끝까지 읽고 근거를 모은다", ...);
  // list_wiki_pages가 nextOffset으로 두 번에 나눠 준다 → wikiSources.size가 전체 수, wikiPageSlugs는 "wiki-"가 붙은 slug,
  // roleSlugs는 overview·rules의 slug, changedSources는 changed가 참인 원문
test("준비: 질문의 근거 원문을 읽는다", ...);           // get_page 404 → sourceDocs.get(slug) === null, 같은 slug는 한 번만 부른다
test("읽기 전용 토큰이 아니면 시작하지 않는다", ...);
  // list_spaces의 role이 "editor" → "읽기 전용 토큰이 아닙니다(역할: editor). 측정은 읽기 전용 토큰으로만 돕니다."
  // 스페이스가 목록에 없으면 → "이 토큰으로는 <키> 스페이스를 읽을 수 없습니다."
test("질문 2개 × 방식 3개를 풀고 점수표를 쓴다", ...);
  // answers.jsonl 6줄, verdicts.jsonl 6줄, report.md와 summary.json과 meta.json이 있다. runRoot 밖에는 아무것도 생기지 않는다
test("읽기 도구만 부른다", ...);                        // 전체 실행 뒤 mcp.calls의 이름이 모두 Global Constraints의 일곱 개 안에 있다
test("뺀 질문은 풀지 않는다", ...);                     // 근거 원문이 바뀐 질문: answers.jsonl에 없고 meta.removed.changed와 summary.removed에 있다
test("채점은 답한 answer 질문만 한다", ...);            // declined, absent, failed 레코드에는 채점 요청이 가지 않는다
test("채점이 실패하면 unjudged로 남는다", ...);         // JudgeFormatError와 InfraError 모두
test("--limit은 앞에서부터 N개만 푼다", ...);
test("끝 시각을 다음에 오는 그 시각으로 읽는다", () => {
  const at = (s) => new Date(s);    // 현지 시각
  assert.deepEqual(parseUntil("07:00", at("2026-12-16T19:00:00")), at("2026-12-17T07:00:00"));
  assert.deepEqual(parseUntil("07:00", at("2026-12-16T06:50:00")), at("2026-12-16T07:00:00"));
  assert.throws(() => parseUntil("25:00", at("2026-12-16T19:00:00")), /HH:MM/);
});
test("끝 시각이 지나면 새 질문을 시작하지 않는다", ...);
  // now가 세 번째 (질문, 방식)부터 until을 넘긴다(concurrency 1) → answers.jsonl 2줄, summary.pending === 4,
  // report.md 첫 줄이 "주의: 끝 시각에 멈춰 (질문, 방식) 4개를 아직 풀지 않았습니다.",
  // 출력 마지막 줄에 "--resume <실행 폴더>"가 들어 있다. 같은 폴더로 --resume하면 나머지 4개만 풀고 pending이 0이 된다
test("이어 돌리기", ...);
  // answers.jsonl에 끝난 3줄, infra 1줄, 쓰다 만 마지막 줄이 있다 → 끝난 3개는 다시 풀지 않고, infra와 나머지만 푼다.
  // 실패(failed)는 끝난 것으로 본다. verdicts.jsonl의 unjudged는 다시 채점한다
test("점수표를 저장된 결과로 다시 만든다", ...);        // rebuildReport(runDir)의 결과가 실행 때의 summary와 deepEqual
test("check: 도구 호출이 안 되는 엔드포인트를 알린다", ...);
  // llm이 글만 돌려준다 → false, 출력에 "LLM 엔드포인트가 도구 호출을 돌려주지 않았습니다."
test("check: 다 되면 한 줄씩 알린다", ...);             // 질문 파일, MCP 연결과 읽기 전용, 도구 일곱 개, LLM 도구 호출
test("check: 뺀 질문과 뒤처진 위키 질문을 미리 알려 준다", ...);
  // 출력에 "뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 1"과 그 id, "뒤처진 위키 질문 2개: q2, q5"
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현**
  - `buildCtx` 순서: `list_spaces`로 역할 확인 → `list_wiki_pages`(`limit: 100`, `nextOffset`이 null일 때까지) → 페이지마다 `get_wiki_page` → 질문의 서로 다른 근거 원문마다 `get_page`. 이 호출들도 `withRetry`를 거친 `mcp`로 한다.
  - `--resume`일 때는 `meta.json`의 `ctx`를 다시 쓰지 않고 새로 만든다(위키가 그 사이 바뀌었을 수 있고, 레코드에 읽은 버전이 남는다). 질문 파일의 sha256이 `meta.json`과 다르면 시작하지 않는다.
  - 끝 시각은 새 (질문, 방식)을 꺼내기 직전에만 본다. 이미 돌고 있는 것은 끝까지 풀고 채점한다. 멈췄을 때도 점수표와 `summary.json`을 쓰며, `summary.pending`에 풀지 않은 수를 넣는다(멈추지 않았으면 0).
  - 동시 실행은 (질문, 방식) 쌍을 `concurrency`개씩 돌리는 작은 풀로 한다. 줄을 덧붙일 때는 `appendFileSync`로 한 줄을 한 번에 쓴다.
  - 채점에 주는 원문은 `ctx.sourceDocs`에서 질문의 `sources` 순서대로 꺼낸다. `report.md`의 틀린 답 목록은 `summary.wrong`에 레코드의 `answer`를 붙여 만든다.
  - `check`는 `buildCtx`까지 한 뒤 뺀 질문과 뒤처진 위키 질문의 id를 찍는다. 뺀 질문은 통과 여부에 영향을 주지 않는다.
  - `check`의 LLM 시험: 인자 없는 도구 `ping` 하나와 user 글 "ping 도구를 호출하세요."를 보내고, 응답에 `tool_calls`가 있으면 통과다. 이 시험은 다시 시도하지 않는 클라이언트(`maxAttempts: 1`)로 한다.
  - `eval.mjs`는 인자를 읽어 `loadConfig`, `connectMcp`, `createLlm`으로 실제 객체를 만들어 넘긴다. `judgeLlm`은 `judgeModel`로 만든 두 번째 클라이언트다. `runRoot`는 `scripts/wiki-eval/.run`. 종료 코드는 정상 0, 사용법·설정 오류 2, 실행 오류 1이다. `QuestionFileError`와 `ConfigError`는 스택 없이 한 줄씩 찍는다.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: check, run, report 명령과 이어 돌리기 추가"`

---

### Task 10: 누적 파일

**Files:**
- Create: `scripts/wiki-eval/lib/ledger.mjs`, `scripts/wiki-eval/tests/ledger.test.mjs`
- Modify: `scripts/wiki-eval/lib/run.mjs` (실행 끝에 덧붙이기)

**Interfaces:**
- Consumes: `causeOf`, `pathOf` (Task 4)
- Produces:
  - `readLedgerState(file): Map<"qid|arm", verdict>` — 파일의 (qid, arm)마다 마지막 판정
  - `ledgerLines({ runId, at, model, questions, records, verdicts, ctx, previous }): object[]`
  - `appendLedger(file, lines): void`
  - 한 줄: `{ runId, at, model, qid, arm, verdict, cause, path, recovered?: true, read: [{ kind, slug, version }] }`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test("정답이 아닌 것을 적는다", ...);                 // wrong → 한 줄. cause와 path가 있고, read는 calls의 read에서 kind·slug·version만
test("본문은 넣지 않는다", ...);                      // JSON.stringify(lines)에 답의 글, 질문 글, 도구 응답 글이 없다. 줄의 키가 위 목록뿐이다
test("보류 문항은 넣지 않는다", ...);                 // holdout: true인 질문은 틀려도 줄이 없다
test("전에 틀렸다가 이번에 맞으면 적는다", ...);       // previous가 "wrong", 이번이 "correct" → { verdict: "correct", recovered: true }
test("계속 맞는 것은 적지 않는다", ...);              // previous가 없거나 "correct"이고 이번도 "correct" → 줄 없음. absent_correct도 같다
test("기반 오류와 채점 실패는 적지 않는다", ...);
test("실행 뒤 누적 파일에 덧붙는다", ...);            // runEval 뒤 <runRoot>/ledger/<스페이스>.jsonl이 있고, 두 번째 실행은 그 뒤에 덧붙인다
test("이어 돌린 실행은 이미 적은 줄을 다시 쓰지 않는다", ...);  // 끝 시각에 멈춘 실행 → --resume: 같은 runId의 (qid, arm)이 파일에 한 번씩만 있다
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현** — "맞음"은 `correct`와 `absent_correct`다. `path`는 `wiki-first` 방식에만 적는다. 실행이 끝날 때마다(끝 시각에 멈춘 경우 포함) 덧붙이되, 같은 `runId`로 이미 적힌 (qid, arm)은 다시 쓰지 않는다. `--resume`으로 이어 돌린 실행이 앞서 쓴 줄을 겹쳐 쓰지 않게 하기 위해서다.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 실패 누적 파일 추가"`

---

### Task 11: 사람 검수

**Files:**
- Create: `scripts/wiki-eval/lib/audit.mjs`, `scripts/wiki-eval/tests/audit.test.mjs`
- Modify: `scripts/wiki-eval/eval.mjs` (`audit`, `audit-score` 명령)

**Interfaces:**
- Consumes: `readJsonl` (Task 9), `wilson` (Task 3)
- Produces:
  - `pickAuditSample(items, n = 50, seed = 1): items[]`
  - `auditEntries(sample, questionsById): [{ n, qid, arm, question, points, answer, judge, judgeNote, human: "" }]`
  - `auditAgreement(entries): { filled, agree, skipped, disagreements: [{ n, qid, arm, judge, human }] }`. `human` 값이 틀리면 오류.
  - `eval.mjs audit <실행 폴더> [--n 50] [--seed 1]` → `<실행 폴더>/audit.json`, `eval.mjs audit-score <검수 파일>`

- [ ] **Step 1: 실패하는 테스트 작성**

```js
test("채점된 것(correct, incomplete, wrong)만 표본에 든다", ...);
test("씨앗이 같으면 표본이 같다", ...);                // 같은 seed → 같은 순서, 다른 seed → 다른 표본
test("항목이 n보다 적으면 전부 낸다", ...);
test("일치율", ...);   // 채운 10개 중 9개 일치 → { filled: 10, agree: 9, skipped: 2 }, disagreements에 1건
test("human 값이 틀리면 번호와 함께 알린다", ...);      // "맞음" → 오류 메시지에 n과 허용 값 correct, incomplete, wrong
```

- [ ] **Step 2: 실패 확인** — Run: `npm run test:wiki-eval` → FAIL
- [ ] **Step 3: 구현** — 검수 파일은 보기 좋게 들여 쓴 JSON 배열이다. 사람은 `human`에 `correct`, `incomplete`, `wrong` 가운데 하나를 적는다. 무작위는 씨앗을 받는 작은 난수기(mulberry32)로 한다. `audit-score`는 `일치 47/50 (94.0%, 95% 구간 84~98%) · 안 채운 항목 0`을 찍고 어긋난 항목을 나열한다.
- [ ] **Step 4: 통과 확인** — Run: `npm run test:wiki-eval` → PASS
- [ ] **Step 5: 커밋** — `git commit -m "위키 답변 측정: 채점 검수 표본과 일치율 추가"`

---

### Task 12: 시험대, 데모 질문 세트, README

**Files:**
- Create: `scripts/wiki-eval/testbed.sh`, `scripts/wiki-eval/examples/release-lab.questions.json`, `scripts/wiki-eval/README.md`, `scripts/wiki-eval/tests/examples.test.mjs`

**Interfaces:**
- Consumes: `parseQuestionFile` (Task 1), `eval.mjs check` (Task 9), `scripts/wiki-llm-run/env.sh`, `scripts/wiki-llm-run/wiki-mcp.mjs`
- Produces: 실제 서버로 `check`가 통과하는 시험대와 질문 파일

- [ ] **Step 1: `node_modules` 준비**

새로 받지 않는다. 메인 체크아웃 `/Users/wongibaek/Documents/simple-wiki`의 `node_modules`와 `mcp-server/node_modules`를 작업 폴더로 복제한다(`cp -c -R`). 메인 체크아웃은 다른 가지라서 Prisma 클라이언트가 이 가지의 스키마와 다르므로 `npx prisma generate`를 한 번 돌린다. 확인: `node -e "import('./mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js').then(() => console.log('ok'))"` → `ok`

- [ ] **Step 2: `testbed.sh` 작성**

`scripts/wiki-llm-run/setup.sh`의 방식을 따르되 다음이 다르다.

`testbed.sh create <복사본 DB 이름> [--recreate]`
- 원본은 `wiki_pages_llm_run2`다(`EVAL_SRC_DB`로 바꿀 수 있다). 원본에 접속이 열려 있어도 되도록 `CREATE DATABASE` 뒤 컨테이너 `simple-wiki-postgres-1` 안에서 `pg_dump <원본> | psql <복사본>`으로 복사한다.
- 복사본 이름으로 `wiki`, `wiki_llm_demo_20261126`, `wiki_pages_llm_run`, `wiki_pages_llm_run2`, `wiki_topic_cleanup_run`, 그리고 원본과 같은 이름을 거부한다.
- `npx prisma migrate deploy`, `mcp-server` 빌드.
- `setup.sh`와 같은 사용자(`release-lab-example-agent`)로 `release-lab` 스페이스 한정 **읽기 전용** 토큰(`readOnly: true`, 이름 "위키 측정(읽기 전용)")을 만들어 `scripts/wiki-eval/.run/token`에 0600으로 쓴다. 값은 출력하지 않는다.
- 끝에 서버 시작 명령을 안내한다: 위키 `npx next dev -p 3192`, MCP `WIKI_BASE_URL=http://localhost:3192 PORT=3336 node mcp-server/dist/http.js`.

`testbed.sh stale <복사본 DB 이름>` (두 서버가 떠 있어야 한다)
- 복사본 DB에 임시 쓰기 토큰을 만들어 `.run/token.stale`에 0600으로 쓰고, `wiki-mcp.mjs call replace_in_page`(`WIKI_MCP_URL=http://localhost:3336/mcp`, `expectedVersion: 1`)로 아래 세 곳을 고친다. 끝나면 성공이든 실패든(`trap`) 토큰 행과 파일을 지운다.

| slug | old_string | new_string |
|---|---|---|
| `장애-예방-수정의-배포-예외` | `오류 예산 잔량이 20% 미만이면 비필수 결제 변경은 보류하고 장애 완화 수정은 당직 검토 후 배포한다.` | `오류 예산 잔량이 25% 미만이면 비필수 결제 변경은 보류하고 장애 완화 수정은 당직 검토 후 배포한다. 12월 15일 회의에서 보류 기준을 20%에서 25%로 올렸다.` |
| `고대비-모드의-결제-대기-상태-표시` | `회전 아이콘 옆에 ‘승인 확인 중’이라는 문구를 표시한다.` | `회전 아이콘 옆에 ‘결제를 확인하고 있습니다’라는 문구를 표시한다. 처음에는 ‘승인 확인 중’이었으나 12월 15일 점검에서 문구를 바꿨다.` |
| `결제-오류-요약의-초점-이동-기준-확정` | `결제 양식에 오류가 하나면 해당 입력란으로, 둘 이상이면 오류 요약으로 초점을 이동한다.` | `결제 양식에 오류가 둘 이하면 첫 오류 입력란으로, 셋 이상이면 오류 요약으로 초점을 이동한다. 12월 15일 재점검에서 기준을 하나/둘 이상에서 둘 이하/셋 이상으로 바꿨다.` |

- [ ] **Step 3: 시험대를 만들고 서버를 띄운다**

Run: `scripts/wiki-eval/testbed.sh create wiki_eval_demo` → 서버 둘을 백그라운드로 시작 → `scripts/wiki-eval/testbed.sh stale wiki_eval_demo`
Expected: 세 문서의 version이 2가 되고, 위키 페이지 두 쪽(`오류-예산-잔량과-배포-보류-기준`, `결제-화면-접근성-점검-기준`)의 근거에 `changed: true`가 생긴다. 위키 페이지와 그 밖의 문서는 그대로다.

- [ ] **Step 4: 데모 질문 세트 작성**

출발점은 `/Users/wongibaek/Documents/simple-wiki/output/wiki-eval-spike-20261216/key/questions-all.json`의 29문항이다(키: `id, type, question, answer, must, docs, quote`).

- `type`이 `absent`면 `{ id, question, expect: "absent" }`.
- 나머지는 `expect: "answer"`, `points`는 `must` 그대로, `sources`는 `docs`의 제목마다 시험대 DB에서 찾은 `{ slug, version }`이다(`SELECT slug, version FROM "Page" WHERE kind = 'document' AND title = …`).
- `answer`, `quote`, `type`은 옮기지 않는다.
- 보류 문항: `Q05`, `Q10`, `Q14`, `Q19`, `N03`, `N07`에 `holdout: true`.
- 새로 쓴다: `absent` 질문 1개 이상(지금 4개), 원문에만 있는 세부를 묻는 질문 3개 이상(지금 `N04`, `N05` 2개). id는 `N10`부터.
  - 세부 질문은 위키 페이지가 인용한 원문 하나를 읽고, 그 원문에는 있지만 어떤 위키 페이지 본문에도 없는 사실을 골라 묻는다. 요점의 핵심 어구가 위키 본문에 없는지 확인한다: `SELECT count(*) FROM "Page" WHERE kind = 'wiki' AND content LIKE '%<핵심 어구>%'` → 0.
  - `absent` 질문은 원문 어디에도 답이 없는 것을 묻는다. 핵심 어구로 `search_pages`를 불러 결과가 답을 담고 있지 않은지 확인한다.
- 기존 20문항(`Q01`~`Q20`)이 쓰는 문서는 `stale`이 고친 세 문서와 겹치지 않는다.

- [ ] **Step 5: 질문 세트 테스트 작성과 통과 확인**

```js
test("데모 질문 세트가 형식에 맞고 구성 기준을 채운다", () => {
  const f = parseQuestionFile(readFileSync(new URL("../examples/release-lab.questions.json", import.meta.url), "utf8"));
  assert.equal(f.space, "release-lab");
  assert.ok(f.questions.length >= 33);
  assert.ok(f.questions.filter((q) => q.expect === "absent").length >= 5);
  assert.ok(f.questions.filter((q) => q.holdout).length >= 5);
});
```

Run: `npm run test:wiki-eval` → PASS

- [ ] **Step 6: 실제 서버로 `check`**

Run: `WIKI_MCP_URL=http://localhost:3336/mcp EVAL_LLM_BASE_URL=http://127.0.0.1:9 EVAL_LLM_MODEL=none node scripts/wiki-eval/eval.mjs check scripts/wiki-eval/examples/release-lab.questions.json`
Expected: 질문 파일, MCP 연결, 읽기 전용, 도구 일곱 개는 통과로 찍히고 LLM 줄만 연결 실패로 찍힌다. 종료 코드 1.
`뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0`과 `뒤처진 위키 질문 3개: N01, N02, N03`이 나온다.

- [ ] **Step 7: README 작성**

담을 것: 무엇을 재는가(세 방식, 99%의 뜻 한 문단), 명령 다섯 개, 환경 변수 여섯 개, 끝 시각을 주고 돌리는 법과 스페이스 하나를 급히 다시 재는 법(예: `run <질문 파일> --arms wiki-first --until 07:00`), 시험대 만들기와 서버 시작·중지, 점수표 읽는 법(각 열, 보류 문항, 뒤처진 위키 질문, 원인), 실제 스페이스에서 돌릴 때(읽기 전용·스페이스 한정 토큰, 질문 파일은 저장소 밖 경로), 한계(설계 "이 조각으로 알 수 없는 것" 절). 데모 질문 세트에서 세부 질문과 뒤처진 위키 질문의 id를 적는다.

- [ ] **Step 8: 커밋** — `git commit -m "위키 답변 측정: 시험대 준비 스크립트, 데모 질문 세트, 안내 문서 추가"`

---

### Task 13: 실제 LLM으로 마지막 확인

**이 작업은 사용자가 로컬 LiteLLM 프록시의 모델 이름과 키 파일 경로를 알려 줘야 시작한다.** 받지 못했으면 작업 12까지 끝낸 상태로 보고하고 멈춘다. 키 값은 묻지 않고 경로만 받는다.

**Files:** 없음(실행과 확인). 고칠 것이 나오면 해당 작업의 파일과 테스트를 고친다.

- [ ] **Step 1: 쓰기가 없는지 볼 기준값을 잡는다**

Run: `docker exec simple-wiki-postgres-1 psql -U wiki -qAt -d wiki_eval_demo -c "SELECT count(*), sum(version), max(\"updatedAt\") FROM \"Page\"; SELECT count(*) FROM \"WikiSourceReview\""`

- [ ] **Step 2: `check`**

Run: `EVAL_LLM_BASE_URL=<주소> EVAL_LLM_MODEL=<이름> EVAL_LLM_KEY_FILE=<경로> WIKI_MCP_URL=http://localhost:3336/mcp node scripts/wiki-eval/eval.mjs check scripts/wiki-eval/examples/release-lab.questions.json`
Expected: 네 줄 모두 통과, 종료 코드 0

- [ ] **Step 3: 작게 돌린 뒤 전체를 돌린다**

Run: 같은 환경 변수로 `eval.mjs run … --limit 3`, 이어서 `eval.mjs run …`
Expected: 점수표가 찍히고, 세 방식의 줄, 보류 문항 줄, 뒤처진 위키 질문 줄(n = 3)이 있다. 기반 오류가 있으면 `--resume <실행 폴더>`로 0이 될 때까지 다시 돌린다.

- [ ] **Step 4: 중단과 이어 돌리기**

전체 실행을 중간에 끊고(Ctrl+C) `--resume`으로 이어서, 같은 (질문, 방식)이 두 번 풀리지 않고 끝나는지 본다.

- [ ] **Step 5: 채점 검수 표본**

Run: `eval.mjs audit <실행 폴더> --n 20` → `audit.json`에서 다섯 개를 직접 읽고 `human`을 채운 뒤 `eval.mjs audit-score <실행 폴더>/audit.json`
Expected: 일치율 줄이 찍힌다. 어긋난 항목이 있으면 사용자에게 그대로 보고한다.

- [ ] **Step 6: 쓰기가 없었는지, 저장소가 깨끗한지 확인**

Run: Step 1의 명령을 다시 실행 → 값이 모두 같다.
Run: `git status --short` → `scripts/wiki-eval/.run/`은 나오지 않고, 커밋되지 않은 변경이 없다.
Run: `grep -rn "swk_\|sk-" scripts/wiki-eval/.run/*/report.md scripts/wiki-eval/.run/ledger 2>/dev/null` → 없음

- [ ] **Step 7: 결과 보고**

점수표 전문, 모델 이름, 걸린 시간, 토큰 사용량, 기반 오류와 재시도 횟수, 검수 일치율을 사용자에게 보고한다. 숫자는 "데모 스페이스, 로컬 프록시의 모델" 기준이라는 것을 함께 적는다. 시험 서버는 내린다.
