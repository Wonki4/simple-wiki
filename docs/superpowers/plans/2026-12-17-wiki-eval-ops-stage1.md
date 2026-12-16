# 답변 측정 운영 화면 1단계(기록과 이력 화면) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 측정 도구로 돌린 실행을 위키에 올리고, 전체 관리자가 `/eval` 화면에서 실행 이력과 점수, 틀린 답을 본다.

**Architecture:** 측정 도구(`scripts/wiki-eval/`)가 점수표를 화면용 데이터로도 만들어 위키의 측정 API(`/api/eval/runs…`)에 올린다. 위키는 새 표 두 개에 받은 글자를 그대로 저장하고, 서버 컴포넌트 화면이 그것을 찍는다. 위키는 정확도나 구간을 다시 계산하지 않는다.

**Tech Stack:** Next.js 15 서버 컴포넌트와 route handler, Prisma 6 + PostgreSQL, vitest(위키 쪽), Node 내장 모듈과 `node --test`(측정 도구 쪽). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-17-wiki-eval-ops-screen-design.md` ("만드는 순서"의 1번까지). 2단계(설정 화면, 질문 세트, `next`, `serve`, 배포)는 1단계가 끝난 뒤 따로 계획한다.

## Global Constraints

- 새 npm 의존성과 바깥 네트워크를 쓰지 않는다.
- DB 변경은 **새 표 추가만** 한다. 있는 표와 열은 건드리지 않는다. (`Space` 모델에는 Prisma 역방향 관계 줄 하나만 더한다. DB의 `Space` 표는 그대로다.)
- `scripts/wiki-eval/`의 테스트는 `node_modules` 없이 돈다: `npm run test:wiki-eval`. 위키 쪽은 `npm test`와 `npx tsc --noEmit`.
- 측정 API와 `/eval` 화면은 **전체 관리자만** 쓴다. 전체 관리자가 아닌 사람은 질문, 정답 요점, 모델이 낸 답을 볼 수 없다.
- 측정 API는 전체 관리자의 **읽기 전용 토큰도 받는다**. 스페이스 하나로 한정된 토큰은 그 스페이스의 기록에만 쓸 수 있다.
- LLM 키와 위키 토큰은 파일로만 읽는다. 값을 DB, 화면, 로그, 오류 메시지 어디에도 남기지 않는다.
- 화면의 숫자는 측정 도구가 올린 글자를 그대로 찍는다. 터미널 점수표와 달라지면 안 된다.
- `--publish`가 없는 `run`은 지금과 똑같고 위키 API를 부르지 않는다.
- 화면은 지금 관리자 화면의 틀과 클래스만 쓴다(`WikiShell`, `SettingsPage`, `settings-section`, `section-title`, `settings-table-wrap`, `dtable settings-table`, `notice`, `muted`, `search-pagination`, `btn`). 새 색, 새 글꼴, 그림자, 장식을 더하지 않는다. 숫자 칸은 Tailwind 유틸리티 `text-right tabular-nums`로 줄을 맞춘다.
- 화면에 "지금 돌리기" 버튼과 실행 취소 버튼을 두지 않는다.
- 사용자에게 보이는 글은 한국어다.
- 모델이 낸 답의 글은 실행 시작 **90일** 뒤에 비운다. 숫자와 판정은 남는다.
- 시각은 환경 변수 `EVAL_TIME_ZONE`(없으면 `Asia/Seoul`) 기준으로 찍는다.
- 원본 DB와 `:3000` 서버는 건드리지 않는다. 마이그레이션을 실제 DB에 적용해 보는 일은 작업 9에서 시험대 복사본 DB에만 한다. `prisma migrate dev`를 쓰지 않는다.
- 커밋은 가지 `wiki-eval-ops`에 작업마다 한다. 메시지는 한국어 한 줄 `답변 측정 화면: …`이고 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`를 붙인다. push하지 않는다.

## Review Focus

설계가 말하지 않았지만 쓰는 사람이 먼저 부딪힐 다섯 가지다. 각각의 테스트는 괄호 안 작업에 들어 있다.

1. 올리는 중에 위키에 닿지 못한다. 측정은 끝까지 가고 결과 파일은 남으며, 다시 올리는 명령을 알려 준다(작업 8).
2. 응답을 받지 못해 같은 실행을 다시 올린다. 이력에 줄이 둘 생기지 않는다(작업 5, 8).
3. 늦게 도착한 진행 알림이 끝난 실행을 "도는 중"으로 되돌리지 않는다(작업 5).
4. 틀린 답이 아주 많거나 답이 아주 길다. 올리는 내용이 한도 안에 들어가고, 못 실은 만큼을 화면이 알린다(작업 3, 4, 7).
5. `EVAL_TIME_ZONE` 값이 틀렸다. 화면이 죽지 않고 `Asia/Seoul`로 찍는다(작업 6).

## 파일 구조

| 파일 | 맡는 일 |
|---|---|
| `scripts/wiki-eval/lib/report.mjs` (수정) | 점수표를 화면용 데이터(`scoreboardView`)로도 낸다 |
| `scripts/wiki-eval/lib/ledger.mjs`, `lib/run.mjs` (수정) | 회복 표시를 같은 답 모델끼리만. 실행 함수에 시작·진행 알림 자리 |
| `scripts/wiki-eval/lib/publish.mjs` (새로) | 올릴 내용 만들기, 위키 API 부르기 |
| `scripts/wiki-eval/tests/fixtures/publish-contract.json` (새로) | 도구와 서버가 함께 읽는 요청 모양의 예 |
| `scripts/wiki-eval/eval.mjs`, `lib/config.mjs`, `README.md` (수정) | `run --publish`, `publish <실행 폴더>`, `EVAL_WIKI_URL` |
| `prisma/schema.prisma`, `prisma/migrations/20261217000000_eval_runs/` | 표 `EvalRun`, `EvalWrongAnswer` |
| `src/lib/eval-input.ts` (새로) | 요청 본문 검증(순수 함수) |
| `src/lib/eval-auth.ts`, `src/lib/eval-store.ts` (새로) | 전체 관리자 확인, 기록 쓰기 |
| `src/app/api/eval/runs/route.ts`, `…/[id]/progress/route.ts`, `…/[id]/result/route.ts` (새로) | 측정 API |
| `src/lib/eval-time.ts`, `src/lib/eval-history.ts` (새로) | 시각 표시, 이력 읽기 |
| `src/app/eval/page.tsx`, `src/components/EvalHistory.tsx` (새로), `src/components/SettingsPage.tsx` (수정) | 실행 이력 화면과 관리 메뉴 |

---

### Task 1: 점수표를 화면용 데이터로도 내기

**Files:**
- Modify: `scripts/wiki-eval/lib/report.mjs`
- Test: `scripts/wiki-eval/tests/report.test.mjs`

**Interfaces:**
- Produces: `scoreboardView(summary) → Board`

```js
// Board
{
  warning: string | null,   // "주의: (질문, 방식) n개를 아직 풀지 않았습니다." (summary.pending > 0일 때만)
  title: string,            // "스페이스 … · 모델 … · 채점 …"
  counts: string,           // "질문 …개(답 있음 …, 답 없음 …) · 그중 보류 문항 …개"
  removed: string[],        // "뺀 질문: …" 줄들
  columns: string[],        // 열 머리 9개
  rows: { sub: boolean, cells: string[] }[],  // 방식 줄(sub: false, 칸 9개)과 경로 줄(sub: true, 칸 2개, 들여쓰기 없음)
  notes: string[],          // 보류 문항만, 뒤처진 위키 질문만, 틀린 답의 원인, 채점 실패, 컨텍스트 초과 줄(있는 것만, 이 순서)
  list: { arm, label, accuracy, k, n, fabricated } | null,
}
```

- `list`의 방식은 지금 점수표가 보류·원인 줄에 쓰는 방식과 같다(`wiki-first`를 돌렸으면 그것, 아니면 돌린 방식 가운데 마지막). `accuracy`는 그 방식 줄의 정확도 칸 글자, `k`·`n`은 `summary.arms[arm].accuracy`의 값, `fabricated`는 `summary.wrong`에서 그 방식이고 판정이 `fabricated`인 것의 수. 돌린 방식이 없으면 `null`.
- `renderScoreboard(summary)`는 `scoreboardView`의 결과로 줄을 만든다. 출력은 지금과 한 글자도 다르지 않아야 한다(있는 테스트를 고치지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`report.test.mjs`, import에 `scoreboardView` 추가)

```js
test("화면용 점수표는 터미널 점수표와 같은 글자를 낸다", () => {
  const s = fixture({ wrong: [
    { qid: "q9", arm: "wiki-first", verdict: "fabricated", cause: null, holdout: false },
    { qid: "q9", arm: "wiki", verdict: "fabricated", cause: null, holdout: false },
    { qid: "q1", arm: "wiki-first", verdict: "wrong", cause: "not_found", holdout: false },
  ] });
  const v = scoreboardView(s);
  assert.equal(v.warning, null);
  assert.equal(v.title, "스페이스 release-lab · 모델 m · 채점 j");
  assert.equal(v.counts, "질문 30개(답 있음 24, 답 없음 6) · 그중 보류 문항 6개");
  assert.deepEqual(v.removed, ["뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0"]);
  assert.deepEqual(v.columns, ["방식", "정확도 (95% 구간)", "불완전", "답한 비율", "없음 판별", "첫 선택", "호출/질문", "실패", "기반 오류"]);
  assert.deepEqual(v.rows[0], { sub: false, cells: ["원문만", "83.3% 20/24 (64~94%)", "2", "23/24", "5/6", "-", "6.2", "0", "0"] });
  assert.deepEqual(v.rows.slice(-2), [
    { sub: true, cells: ["위키에서 답함", "83.3% 10/12 (55~96%)"] },
    { sub: true, cells: ["원문까지 감", "66.7% 8/12 (39~87%)"] },
  ]);
  assert.deepEqual(v.list, { arm: "wiki-first", label: "위키 먼저", accuracy: v.rows[2].cells[1], k: 18, n: 24, fabricated: 1 });
  assert.equal(v.notes.length, 3);
  const out = renderScoreboard(s);
  for (const line of [v.title, v.counts, ...v.removed, ...v.notes]) assert.ok(out.includes(`${line}\n`), line);
});

test("화면용 점수표: 덜 푼 실행, 위키 먼저가 없는 실행, 방식이 없는 실행", () => {
  assert.equal(scoreboardView(fixture({ pending: 2 })).warning, "주의: (질문, 방식) 2개를 아직 풀지 않았습니다.");
  const s = fixture();
  delete s.arms["wiki-first"];
  assert.equal(scoreboardView(s).list.arm, "wiki");
  assert.equal(scoreboardView(fixture({ arms: {}, stale: { questionIds: [], arms: {} } })).list, null);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `node --test scripts/wiki-eval/tests/report.test.mjs`
Expected: 새 테스트 둘이 `scoreboardView is not a function`류로 실패, 나머지는 통과.

- [ ] **Step 3: `scoreboardView`를 만들고 `renderScoreboard`가 그것을 쓰게 바꾼다**

지금 `renderScoreboard` 안에서 줄을 만드는 부분을 `scoreboardView`로 옮기고, `renderScoreboard`는 `warning` → 빈 줄 → `title`, `counts`, `removed` → 빈 줄 → 표(`columns`와 `rows`, 경로 줄은 첫 칸 앞에 공백 두 칸) → 빈 줄 → `notes` 순서로 잇는다.

- [ ] **Step 4: 통과를 확인한다**

Run: `npm run test:wiki-eval`
Expected: 전부 통과(기존 162개 + 새 2개).

- [ ] **Step 5: 커밋**

```bash
git add scripts/wiki-eval/lib/report.mjs scripts/wiki-eval/tests/report.test.mjs
git commit -m "답변 측정 화면: 점수표를 화면용 데이터로도 내기"
```

---

### Task 2: 회복 표시를 같은 답 모델끼리만

**Files:**
- Modify: `scripts/wiki-eval/lib/ledger.mjs` (`readLedgerState`), `scripts/wiki-eval/lib/run.mjs` (누적 파일을 읽는 한 줄)
- Test: `scripts/wiki-eval/tests/ledger.test.mjs`, `scripts/wiki-eval/tests/run.test.mjs`

**Interfaces:**
- Produces: `readLedgerState(file, model) → Map<"qid|arm", verdict>`. 줄의 `model`이 넘긴 `model`과 같은 것만 본다. `runEval`은 `meta.model`을 넘긴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`ledger.test.mjs`:

```js
test("앞 판정은 같은 답 모델의 줄에서만 읽는다", () => {
  const file = join(TMP, "per-model.jsonl");
  const row = (model, qid) => ({ runId: "r0", at: "t", model, qid, arm: "wiki", verdict: "wrong", cause: "not_found", path: null, read: [] });
  appendLedger(file, [row("a", "q1"), row("b", "q2")]);
  assert.deepEqual([...readLedgerState(file, "a")], [["q1|wiki", "wrong"]]);
  assert.deepEqual([...readLedgerState(file, "b")], [["q2|wiki", "wrong"]]);
  assert.deepEqual([...readLedgerState(file, "c")], []);
});
```

`run.test.mjs` (`ledgerFile` 정의 아래에 둔다. 답 모델 `a`가 틀리고, `b`가 맞히고, 다시 `a`가 맞힌다):

```js
test("다른 답 모델로 맞힌 것은 회복으로 적지 않는다", async () => {
  const qf = questionFile([Q1]);
  const runRoot = tempRoot();
  const go = (model, judgeLlm) => run({ qf, runRoot, llm: Object.assign(solver(), { model }), judgeLlm, args: { arms: ["source"] } });
  await go("a", judge({ contradicts: true }));
  await go("b", judge());
  await go("a", judge());
  const rows = readJsonl(ledgerFile(runRoot));
  assert.deepEqual(rows.map((r) => [r.model, r.verdict, r.recovered === true]), [["a", "wrong", false], ["a", "correct", true]]);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `node --test scripts/wiki-eval/tests/ledger.test.mjs scripts/wiki-eval/tests/run.test.mjs`
Expected: 새 테스트 둘이 실패(지금은 `b`가 맞힌 줄이 회복으로 적힌다).

- [ ] **Step 3: `readLedgerState(file, model)`로 바꾸고 `run.mjs`의 호출에 `meta.model`을 넘긴다.** 이 함수를 부르는 기존 테스트에는 그 테스트가 쓰는 모델 이름을 넘기도록 고친다.

- [ ] **Step 4: 통과를 확인한다**

Run: `npm run test:wiki-eval`
Expected: 전부 통과.

- [ ] **Step 5: 커밋**

```bash
git add scripts/wiki-eval/lib/ledger.mjs scripts/wiki-eval/lib/run.mjs scripts/wiki-eval/tests/ledger.test.mjs scripts/wiki-eval/tests/run.test.mjs
git commit -m "답변 측정 화면: 회복 표시를 같은 답 모델끼리만 견주기"
```

---

### Task 3: 위키에 올릴 내용 만들기

**Files:**
- Create: `scripts/wiki-eval/lib/publish.mjs`, `scripts/wiki-eval/tests/publish.test.mjs`, `scripts/wiki-eval/tests/fixtures/publish-contract.json`

**Interfaces:**
- Consumes: `scoreboardView(summary)` (작업 1), `rebuildReport(runDir)`·`readMeta`·`readJsonl`·`latestByPair`·`pairKey`, `ARM_LABELS`, `VERDICT_LABELS`, `CAUSE_LABELS`.
- Produces (모두 입출력은 실행 폴더 읽기뿐, 네트워크 없음):

```js
export const ANSWER_CHARS = 4000;      // 답 글 한도. 넘으면 자르고 끝에 "…"
export const QUESTION_CHARS = 500;     // 질문 글 한도. 같은 방식
export const WRONG_MAX = 2000;         // 한 번에 싣는 틀린 답의 수
export const PAYLOAD_BYTES = 6_000_000; // 결과 요청 본문의 한도(UTF-8 바이트)

runStatus({ summary, stopped }) → "done" | "partial"
// partial: stopped이거나, summary.pending > 0이거나, 어느 방식이든 infra > 0 또는 unjudged > 0

startPayload({ key, meta, total, done }) →
  { key, space, trigger: "manual", runId, startedAt, model, judgeModel, arms, questionCount, questionSha256, total, done }
// questionCount = meta.questions.length, questionSha256 = meta.questionFileSha256

resultPayload({ runDir, summary, status }) →
  { status, failure: null, done, total, summary, board, wrong, wrongTotal, usage }
// total = 질문 수 × 방식 수, done = total - summary.pending, board = scoreboardView(summary)
// wrong[i] = { qid, question, arm, armLabel, verdict, verdictLabel, cause, causeLabel, answer }
//   summary.wrong의 순서 그대로. 라벨이 없는 값은 값 그대로, cause가 없으면 cause·causeLabel 모두 null,
//   answer는 answers.jsonl에서 그 쌍의 마지막 줄의 answer(없으면 null)
// wrongTotal = summary.wrong.length
// usage = { promptTokens, completionTokens }: 쌍마다 마지막 줄의 usage.prompt_tokens, completion_tokens 합. usage가 하나도 없으면 null

failedPayload({ failure, done, total }) →
  { status: "failed", failure, done, total, summary: null, board: null, wrong: [], wrongTotal: 0, usage: null }
// failure는 줄바꿈을 공백으로 바꾸고 500자에서 자른다
```

- 크기 규칙: `wrong`은 앞에서 `WRONG_MAX`개까지만 싣는다. 그래도 `JSON.stringify(payload)`의 UTF-8 길이가 `PAYLOAD_BYTES`를 넘으면 **뒤쪽 항목부터** `answer`를 `null`로 바꿔 한도 안에 넣는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`publish.test.mjs`)

임시 폴더에 실행 폴더를 손으로 만든다(`cli.test.mjs`의 `outsideRunDir`와 같은 방식). 내용:

- `meta.json`: `runId: "20261217-000246"`, `space: "s"`, `model: "m"`, `judgeModel: "j"`, `arms: ["wiki"]`, `limit: null`, `maxToolCalls: 20`, `questionFile: "q.json"`, `questionFileSha256: "a".repeat(64)`, `startedAt: "2026-12-16T15:02:46.000Z"`, `removed: { missing: [], changed: [] }`, `ctx: { space: "s", wikiSources: [], wikiPageSlugs: [], roleSlugs: [], changedSources: [], sourceDocs: [{ slug: "d1", title: "D1", version: 1 }] }`, 질문 셋:
  - `{ id: "q1", question: "질문 하나", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] }`
  - `{ id: "q2", question: "질문 둘", expect: "absent" }`
  - `{ id: "q3", question: "질문 셋", expect: "answer", points: ["p"], sources: [{ slug: "d1", version: 1 }] }`
- `answers.jsonl`: `q1`(`status: "answered"`, `answer: "틀린 답"`, `calls: []`, `usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }`), `q2`(`status: "answered"`, `answer: "지어낸 답"`, `calls: []`, `usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }`). 둘 다 `arm: "wiki"`. `q3`은 줄이 없다.
- `verdicts.jsonl`: `q1` → `wrong`, `q2` → `fabricated`.

```js
test("올릴 내용: 시작, 결과, 상태", () => {
  const dir = runFolder();
  const summary = rebuildReport(dir);
  const meta = readMeta(dir);
  assert.deepEqual(startPayload({ key: "k-12345678", meta, total: 3, done: 2 }), {
    key: "k-12345678", space: "s", trigger: "manual", runId: "20261217-000246", startedAt: "2026-12-16T15:02:46.000Z",
    model: "m", judgeModel: "j", arms: ["wiki"], questionCount: 3, questionSha256: "a".repeat(64), total: 3, done: 2,
  });
  assert.equal(runStatus({ summary, stopped: false }), "partial"); // q3을 아직 안 풀었다
  const p = resultPayload({ runDir: dir, summary, status: "partial" });
  assert.deepEqual([p.status, p.failure, p.done, p.total, p.wrongTotal], ["partial", null, 2, 3, 2]);
  assert.deepEqual(p.summary, summary);
  assert.deepEqual(p.board, scoreboardView(summary));
  assert.equal(p.board.warning, "주의: (질문, 방식) 1개를 아직 풀지 않았습니다.");
  assert.deepEqual(p.board.list, { arm: "wiki", label: "위키만", accuracy: p.board.rows[0].cells[1], k: 0, n: 2, fabricated: 1 });
  assert.deepEqual(p.wrong, [
    { qid: "q1", question: "질문 하나", arm: "wiki", armLabel: "위키만", verdict: "wrong", verdictLabel: "오답", cause: "not_found", causeLabel: "못 찾음", answer: "틀린 답" },
    { qid: "q2", question: "질문 둘", arm: "wiki", armLabel: "위키만", verdict: "fabricated", verdictLabel: "지어냄", cause: null, causeLabel: null, answer: "지어낸 답" },
  ]);
  assert.deepEqual(p.usage, { promptTokens: 30, completionTokens: 12 });
});

test("상태: 다 풀고 남은 오류가 없으면 done, 끝 시각에 멈췄으면 partial", () => {
  const done = { pending: 0, arms: { wiki: { infra: 0, unjudged: 0 } } };
  assert.equal(runStatus({ summary: done, stopped: false }), "done");
  assert.equal(runStatus({ summary: done, stopped: true }), "partial");
  assert.equal(runStatus({ summary: { pending: 0, arms: { wiki: { infra: 1, unjudged: 0 } } }, stopped: false }), "partial");
  assert.equal(runStatus({ summary: { pending: 0, arms: { wiki: { infra: 0, unjudged: 1 } } }, stopped: false }), "partial");
});

test("실패한 실행의 내용은 이유 한 줄만 싣는다", () => {
  const p = failedPayload({ failure: `첫 줄\n둘째 줄 ${"가".repeat(600)}`, done: 1, total: 3 });
  assert.deepEqual([p.status, p.done, p.total, p.summary, p.board, p.wrong, p.wrongTotal, p.usage], ["failed", 1, 3, null, null, [], 0, null]);
  assert.ok(!p.failure.includes("\n") && p.failure.startsWith("첫 줄 둘째 줄") && [...p.failure].length <= 500);
});

test("틀린 답이 많고 길어도 한도 안에 싣는다", () => {
  // 답 없음 질문 2,500개가 모두 지어냄이고, 답은 한글 5,000자씩이다.
  const dir = bigRunFolder(2500, "가".repeat(5000));
  const p = resultPayload({ runDir: dir, summary: rebuildReport(dir), status: "done" });
  assert.equal(p.wrongTotal, 2500);
  assert.equal(p.wrong.length, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 6_000_000);
  assert.equal([...p.wrong[0].answer].length, 4001); // 4,000자 + "…"
  assert.ok(p.wrong[0].answer.endsWith("…"));
  assert.equal(p.wrong.at(-1).answer, null);
});

test("계약 파일이 지금의 올릴 내용과 같다", () => {
  const contract = JSON.parse(readFileSync(new URL("./fixtures/publish-contract.json", import.meta.url), "utf8"));
  const dir = runFolder();
  const summary = rebuildReport(dir);
  assert.deepEqual(contract.start, startPayload({ key: "k-12345678", meta: readMeta(dir), total: 3, done: 2 }));
  assert.deepEqual(contract.progress, { done: 2, total: 3 });
  assert.deepEqual(contract.result, resultPayload({ runDir: dir, summary, status: "partial" }));
  assert.deepEqual(contract.failed, failedPayload({ failure: "모델이 도구 호출을 돌려주지 않았습니다.", done: 0, total: 3 }));
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `node --test scripts/wiki-eval/tests/publish.test.mjs`
Expected: 모듈이 없어 실패.

- [ ] **Step 3: `lib/publish.mjs`에 위 네 함수를 만든다.**

- [ ] **Step 4: 계약 파일을 만든다.** 테스트의 `runFolder()`로 만든 폴더에서 위 네 값을 구해 `{ "start": …, "progress": { "done": 2, "total": 3 }, "result": …, "failed": … }`를 들여쓰기 2칸 JSON으로 `scripts/wiki-eval/tests/fixtures/publish-contract.json`에 쓴다. 이 파일은 작업 4의 서버 테스트도 읽는다.

- [ ] **Step 5: 통과를 확인한다**

Run: `npm run test:wiki-eval`
Expected: 전부 통과.

- [ ] **Step 6: 커밋**

```bash
git add scripts/wiki-eval/lib/publish.mjs scripts/wiki-eval/tests/publish.test.mjs scripts/wiki-eval/tests/fixtures/publish-contract.json
git commit -m "답변 측정 화면: 위키에 올릴 내용 만들기"
```

---

### Task 4: 기록 표와 요청 검증

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261217000000_eval_runs/migration.sql`, `src/lib/eval-input.ts`
- Test: `tests/eval-input.test.ts`

**Interfaces:**
- Consumes: `scripts/wiki-eval/tests/fixtures/publish-contract.json` (작업 3). 테스트는 `readFileSync`로 읽는다.
- Produces:

```prisma
// 답변 측정 실행 한 번. 측정 도구(scripts/wiki-eval)가 /api/eval/runs로 올린다.
// 목록에 쓰는 글자와 숫자는 측정 도구가 만든 것을 그대로 둔다(서버가 다시 계산하지 않는다).
model EvalRun {
  id               String    @id @default(cuid())
  spaceId          String
  space            Space     @relation(fields: [spaceId], references: [id], onDelete: Cascade)
  clientKey        String    @unique
  clientRunId      String
  trigger          String
  status           String
  model            String
  judgeModel       String
  arms             String
  questionCount    Int
  questionSha256   String
  total            Int
  done             Int       @default(0)
  focusArm         String?
  focusLabel       String?
  accuracyK        Int?
  accuracyN        Int?
  accuracyText     String?
  fabricated       Int?
  wrongTotal       Int?
  promptTokens     BigInt?
  completionTokens BigInt?
  failure          String?
  summary          Json?
  board            Json?
  startedAt        DateTime
  heartbeatAt      DateTime
  finishedAt       DateTime?
  createdAt        DateTime  @default(now())
  wrongAnswers     EvalWrongAnswer[]

  @@index([spaceId, startedAt])
  @@index([spaceId, model, startedAt])
}

// 실행 하나의 틀린 답. answer는 실행 시작 90일 뒤에 비운다.
model EvalWrongAnswer {
  id           String  @id @default(cuid())
  runId        String
  run          EvalRun @relation(fields: [runId], references: [id], onDelete: Cascade)
  position     Int
  qid          String
  question     String
  arm          String
  armLabel     String
  verdict      String
  verdictLabel String
  cause        String?
  causeLabel   String?
  answer       String?

  @@index([runId, position])
}
```

`Space` 모델에 `evalRuns   EvalRun[]` 한 줄을 더한다. `arms`는 쉼표로 이은 글자다. `status`는 `running | done | partial | failed` 가운데 하나, `trigger`는 `manual`이다.

```ts
// src/lib/eval-input.ts
export const EVAL_BODY_LIMIT = 8 * 1024 * 1024;
export class EvalInputError extends Error { constructor(message: string, readonly status = 400) }

export type Board = {
  warning: string | null; title: string; counts: string; removed: string[]; columns: string[];
  rows: { sub: boolean; cells: string[] }[]; notes: string[];
  list: { arm: string; label: string; accuracy: string; k: number; n: number; fabricated: number } | null;
};
export type WrongInput = {
  qid: string; question: string; arm: string; armLabel: string; verdict: string; verdictLabel: string;
  cause: string | null; causeLabel: string | null; answer: string | null;
};
export type RunStart = {
  key: string; space: string; trigger: "manual"; runId: string; startedAt: Date; model: string; judgeModel: string;
  arms: string[]; questionCount: number; questionSha256: string; total: number; done: number;
};
export type RunProgress = { done: number; total: number };
export type RunResult = {
  status: "done" | "partial" | "failed"; failure: string | null; done: number; total: number;
  summary: Record<string, unknown> | null; board: Board | null; wrong: WrongInput[]; wrongTotal: number;
  promptTokens: number | null; completionTokens: number | null;
};
export function parseRunStart(body: unknown): RunStart;
export function parseRunProgress(body: unknown): RunProgress;
export function parseRunResult(body: unknown): RunResult;
```

검증 규칙(어기면 `EvalInputError`, 메시지는 어느 칸이 왜 틀렸는지 한국어 한 줄):

- `key`: `/^[A-Za-z0-9-]{8,100}$/`. `space`, `runId`: 비지 않은 글자, 200자 이하. `model`, `judgeModel`: 앞뒤 공백을 뗀 뒤 1~200자.
- `trigger`: `"manual"`만. 다른 값은 `"아직 받지 않는 시작 방식입니다."`
- `startedAt`: 날짜로 읽히는 글자. `arms`: `source`, `wiki`, `wiki-first` 가운데 하나 이상, 중복 없음. `questionSha256`: `/^[0-9a-f]{64}$/`.
- `questionCount`, `total`, `done`: 0 이상 1,000,000 이하의 정수이고 `done <= total`.
- `status`: `done`, `partial`, `failed`. `failed`면 `failure`가 비지 않은 글자여야 하고(500자에서 자르고 줄바꿈은 공백으로), `summary`와 `board`는 `null`이어도 된다. `done`·`partial`이면 `summary`가 객체이고 `board`가 위 `Board` 모양이어야 한다.
- `board`: 글자 칸은 모두 글자, `rows`는 2,000줄 이하, 칸마다 500자 이하. `list`는 `null`이거나 `k`, `n`, `fabricated`가 0 이상의 정수.
- `wrong`: 2,000개 이하. 각 항목의 `qid`, `arm`, `armLabel`, `verdict`, `verdictLabel`은 200자 이하의 글자, `question`은 글자(2,000자에서 자름), `cause`·`causeLabel`·`answer`는 글자 또는 `null`(`answer`는 8,000자에서 자름). `wrongTotal`: `wrong.length` 이상의 정수.
- `usage`: `null`이거나 두 값이 0 이상의 안전한 정수. `null`이면 두 토큰 값 모두 `null`.
- 본문이 객체가 아니면 `"JSON 객체가 필요합니다."`

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`tests/eval-input.test.ts`)

```ts
const contract = JSON.parse(readFileSync("scripts/wiki-eval/tests/fixtures/publish-contract.json", "utf8"));

it("측정 도구가 만든 요청을 그대로 받는다", () => {
  const start = parseRunStart(contract.start);
  expect(start).toMatchObject({ key: "k-12345678", space: "s", trigger: "manual", model: "m", arms: ["wiki"], total: 3, done: 2 });
  expect(start.startedAt.toISOString()).toBe("2026-12-16T15:02:46.000Z");
  expect(parseRunProgress(contract.progress)).toEqual({ done: 2, total: 3 });
  const result = parseRunResult(contract.result);
  expect(result.status).toBe("partial");
  expect(result.board).toEqual(contract.result.board);
  expect(result.wrong).toEqual(contract.result.wrong);
  expect([result.wrongTotal, result.promptTokens, result.completionTokens]).toEqual([2, 30, 12]);
  expect(parseRunResult(contract.failed)).toMatchObject({ status: "failed", summary: null, board: null, wrong: [], promptTokens: null });
});

it.each([
  ["객체가 아님", () => parseRunStart([])],
  ["짧은 key", () => parseRunStart({ ...contract.start, key: "abc" })],
  ["자동 실행", () => parseRunStart({ ...contract.start, trigger: "auto" })],
  ["모르는 방식", () => parseRunStart({ ...contract.start, arms: ["wiki", "x"] })],
  ["읽히지 않는 시각", () => parseRunStart({ ...contract.start, startedAt: "어제" })],
  ["done이 total보다 큼", () => parseRunProgress({ done: 4, total: 3 })],
  ["소수", () => parseRunProgress({ done: 1.5, total: 3 })],
  ["모르는 상태", () => parseRunResult({ ...contract.result, status: "running" })],
  ["점수표 없는 끝난 실행", () => parseRunResult({ ...contract.result, board: null })],
  ["이유 없는 실패", () => parseRunResult({ ...contract.failed, failure: "" })],
  ["틀린 답 2,001개", () => parseRunResult({ ...contract.result, wrong: Array(2001).fill(contract.result.wrong[0]), wrongTotal: 2001 })],
  ["wrongTotal이 실은 수보다 작음", () => parseRunResult({ ...contract.result, wrongTotal: 1 })],
])("거절: %s", (_name, call) => {
  expect(call).toThrow(EvalInputError);
});

it("긴 글은 잘라서 받는다", () => {
  const long = { ...contract.result.wrong[0], answer: "가".repeat(9000), question: "나".repeat(3000) };
  const r = parseRunResult({ ...contract.result, wrong: [long], wrongTotal: 1 });
  expect([...r.wrong[0].answer!].length).toBe(8000);
  expect([...r.wrong[0].question].length).toBe(2000);
  const f = parseRunResult({ ...contract.failed, failure: `한 줄\n두 줄 ${"다".repeat(600)}` });
  expect(f.failure!.includes("\n")).toBe(false);
  expect([...f.failure!].length).toBe(500);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npx vitest run tests/eval-input.test.ts`
Expected: 모듈이 없어 실패.

- [ ] **Step 3: `prisma/schema.prisma`에 위 두 모델과 `Space`의 한 줄을 더한다.**

- [ ] **Step 4: 마이그레이션 SQL을 DB 없이 만든다**

```bash
export DATABASE_URL="postgresql://none:none@127.0.0.1:1/none"   # 이 단계의 명령은 DB에 붙지 않는다. 실수로도 붙지 못하게 가짜 주소를 준다.
git show HEAD:prisma/schema.prisma > "$TMPDIR/eval-old.prisma"
mkdir -p prisma/migrations/20261217000000_eval_runs
npx prisma migrate diff --from-schema-datamodel "$TMPDIR/eval-old.prisma" --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/20261217000000_eval_runs/migration.sql
npx prisma validate && npx prisma generate
grep -n -E "DROP|ALTER TABLE \"(Space|Page|User|ApiToken)\"" prisma/migrations/20261217000000_eval_runs/migration.sql
```

Expected: `validate`와 `generate`가 성공하고, `grep`은 아무것도 찍지 않는다(새 표, 새 인덱스, 새 표의 외래 키만 있다). DB에는 붙지 않는다.

- [ ] **Step 5: `src/lib/eval-input.ts`를 만든다.**

- [ ] **Step 6: 통과를 확인한다**

Run: `npx vitest run tests/eval-input.test.ts && npx tsc --noEmit`
Expected: 통과, 타입 오류 없음.

- [ ] **Step 7: 커밋**

```bash
git add prisma/schema.prisma prisma/migrations/20261217000000_eval_runs src/lib/eval-input.ts tests/eval-input.test.ts
git commit -m "답변 측정 화면: 실행 기록 표와 요청 검증"
```

---

### Task 5: 기록 저장과 측정 API

**Files:**
- Create: `src/lib/eval-auth.ts`, `src/lib/eval-store.ts`, `src/app/api/eval/runs/route.ts`, `src/app/api/eval/runs/[id]/progress/route.ts`, `src/app/api/eval/runs/[id]/result/route.ts`
- Test: `tests/eval-api.test.ts`

**Interfaces:**
- Consumes: 작업 4의 `parseRunStart`, `parseRunProgress`, `parseRunResult`, `EvalInputError`, `EVAL_BODY_LIMIT`, Prisma 모델 `EvalRun`·`EvalWrongAnswer`. 기존 `resolveApiActor`·`rateLimitResponse`(`@/lib/api-auth`), `readBoundedJson`·`JsonInputError`(`@/lib/bounded-json`), `prisma`(`@/lib/db`).
- Produces:

```ts
// src/lib/eval-auth.ts
export async function requireEvalActor(req: NextRequest): Promise<{ ok: true; actor: ApiActor } | { ok: false; response: Response }>;
// 인증 없음 401 {error:"인증이 필요합니다."} · 전체 관리자 아님 403 {error:"권한이 부족합니다."} · 한도 초과는 rateLimitResponse 그대로
// 읽기 전용 토큰도 통과한다(여기서 쓰는 것은 측정 기록이지 위키 문서가 아니다).
export function canTouchSpace(actor: ApiActor, spaceId: string): boolean; // actor.tokenScope?.spaceId가 있으면 같아야 true

// src/lib/eval-store.ts
export const ANSWER_RETENTION_DAYS = 90;
type Outcome<T> = ({ ok: true } & T) | { ok: false; status: 403 | 404 | 409; error: string };
export async function openRun(actor: ApiActor, input: RunStart, now?: Date): Promise<Outcome<{ id: string; created: boolean }>>;
export async function recordProgress(actor: ApiActor, id: string, input: RunProgress, now?: Date): Promise<Outcome<{}>>;
export async function saveResult(actor: ApiActor, id: string, input: RunResult, now?: Date): Promise<Outcome<{}>>;
export async function purgeOldAnswers(now: Date): Promise<number>; // 비운 줄 수
```

API (모두 `POST`, JSON, 본문 한도 `EVAL_BODY_LIMIT`, 넘으면 413 `{error:"요청 본문이 너무 큽니다."}`, 검증 오류는 400 `{error}`):

| 길 | 성공 응답 |
|---|---|
| `/api/eval/runs` | 새로 만들면 201 `{ id }`, 같은 `key`의 실행을 다시 열면 200 `{ id }` |
| `/api/eval/runs/<id>/progress` | 200 `{ ok: true }` |
| `/api/eval/runs/<id>/result` | 200 `{ ok: true }` |

동작:

- `openRun`: 스페이스를 키로 찾는다. 없으면 404 `"스페이스가 없습니다."`. `canTouchSpace`가 거짓이면 403 `"권한이 부족합니다."`. 같은 `clientKey`의 실행이 있으면: 스페이스가 다르면 409 `"다른 실행에 이미 쓰인 키입니다."`, 같으면 `status: "running"`, `heartbeatAt: now`, `done`, `total`, `finishedAt: null`, `failure: null`로 고치고 `created: false`. 없으면 `status: "running"`, `heartbeatAt: now`로 만든다(`arms`는 쉼표로 잇는다).
- `recordProgress`: 실행이 없으면 404 `"실행 기록이 없습니다."`, 스페이스 한정에 걸리면 403. `updateMany({ where: { id, status: "running" }, data: { done, total, heartbeatAt: now } })`. **도는 중이 아닌 실행은 바꾸지 않고** 그대로 `ok`.
- `saveResult`: 404·403은 위와 같다. 한 트랜잭션(`prisma.$transaction(async (tx) => …)`)에서 실행 줄을 고치고(`status`, `failure`, `done`, `total`, `summary`, `board`, `board.list`에서 `focusArm`·`focusLabel`·`accuracyK`·`accuracyN`·`accuracyText`·`fabricated`, `wrongTotal`, 두 토큰 값, `heartbeatAt: now`, `finishedAt: now`), 그 실행의 틀린 답을 모두 지운 뒤 받은 순서대로 `position` 0부터 다시 넣는다. 트랜잭션이 끝나면 `purgeOldAnswers(now)`를 부른다. 비우기가 실패해도 요청은 성공이다(`console.error("[eval] …")` 한 줄, 답의 글은 찍지 않는다).
- `purgeOldAnswers`: `evalWrongAnswer.updateMany({ where: { answer: { not: null }, run: { startedAt: { lt: now - 90일 } } }, data: { answer: null } })`.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`tests/eval-api.test.ts`)

`tests/space-favorites.test.ts`처럼 route handler를 직접 부른다. `@/lib/api-auth`의 `resolveApiActor`와 `rateLimitResponse`(항상 `null`), `@/lib/db`의 `prisma`(`space.findUnique`, `evalRun.findUnique`·`create`·`update`·`updateMany`, `evalWrongAnswer.deleteMany`·`createMany`·`updateMany`, `$transaction: (fn) => fn(prisma)`)를 `vi.hoisted`로 만든 가짜로 바꾼다. 요청 본문은 계약 파일의 값을 쓴다.

행위자: `admin = { userId: "u1", groups: [], isWikiAdmin: true, via: "session", tokenName: null, tokenId: null }`, `readOnlyToken = { ...admin, via: "token", tokenScope: { readOnly: true, spaceId: null } }`, `scopedToken`은 `spaceId: "space-other"`, `member`는 `isWikiAdmin: false`.

테스트와 단언:

| 이름 | 단언 |
|---|---|
| 인증이 없으면 401 | 세 길 모두 401, `prisma` 호출 없음 |
| 전체 관리자가 아니면 403 | 세 길 모두 403 `{ error: "권한이 부족합니다." }`, `prisma` 호출 없음 |
| 전체 관리자 세션과 읽기 전용 토큰은 실행을 연다 | 둘 다 201 `{ id: "run-1" }`. `create`의 `data`가 `{ spaceId: "space-1", clientKey: "k-12345678", status: "running", trigger: "manual", arms: "wiki", total: 3, done: 2, … }`를 품는다 |
| 다른 스페이스로 한정된 토큰은 403 | `runs` 403, `create` 호출 없음. 그 실행의 `progress`·`result`도 403 |
| 없는 스페이스는 404 | `{ error: "스페이스가 없습니다." }` |
| 같은 key로 다시 열면 새 줄을 만들지 않는다 | 200 `{ id: "run-1" }`, `create` 호출 없음, `update`의 `data`가 `{ status: "running", finishedAt: null, failure: null }`를 품는다 |
| 다른 스페이스에서 쓴 key는 409 | `create`·`update` 호출 없음 |
| 늦은 진행 알림은 끝난 실행을 되돌리지 않는다 | `updateMany`의 `where`가 `{ id: "run-1", status: "running" }`과 같다. 응답 200 |
| 결과를 올리면 틀린 답을 통째로 바꾼다 | `deleteMany({ where: { runId: "run-1" } })` 뒤에 `createMany`. `data`의 `position`이 `[0, 1]`, 첫 줄의 `answer`가 `"틀린 답"`. `update`의 `data`가 `{ status: "partial", focusArm: "wiki", focusLabel: "위키만", accuracyK: 0, accuracyN: 2, accuracyText: contract.result.board.list.accuracy, fabricated: 1, wrongTotal: 2, promptTokens: 30n, completionTokens: 12n }`를 품는다 |
| 실패한 실행은 이유만 남긴다 | `update`의 `data`가 `{ status: "failed", failure: "모델이 도구 호출을 돌려주지 않았습니다.", accuracyText: null }`를 품고, `createMany`는 빈 목록으로 부르지 않는다 |
| 90일 넘은 실행의 답 글을 비운다 | `now = 2026-12-17T00:00:00Z`로 `saveResult`를 부르면 `evalWrongAnswer.updateMany`가 `{ where: { answer: { not: null }, run: { startedAt: { lt: new Date("2026-09-18T00:00:00Z") } } }, data: { answer: null } }`로 불린다 |
| 비우기가 실패해도 결과는 올라간다 | `updateMany`가 던져도 응답 200 |
| 본문이 한도를 넘으면 413 | `content-length`가 `EVAL_BODY_LIMIT + 1`인 요청 |
| 깨진 본문과 틀린 값은 400 | `"{"`와 `{ ...contract.start, trigger: "auto" }` |
| 없는 실행은 404 | `progress`·`result` 둘 다 `{ error: "실행 기록이 없습니다." }` |

- [ ] **Step 2: 실패를 확인한다**

Run: `npx vitest run tests/eval-api.test.ts`
Expected: route 모듈이 없어 실패.

- [ ] **Step 3: `eval-auth.ts`, `eval-store.ts`, route 셋을 만든다.** route는 `requireEvalActor` → `readBoundedJson` → `parse…` → store 함수 → 응답 순서다. `JsonInputError`와 `EvalInputError`는 `{ error: message }`와 그 `status`로 돌려준다.

- [ ] **Step 4: 통과를 확인한다**

Run: `npm test && npx tsc --noEmit`
Expected: 전부 통과, 타입 오류 없음.

- [ ] **Step 5: 커밋**

```bash
git add src/lib/eval-auth.ts src/lib/eval-store.ts src/app/api/eval tests/eval-api.test.ts
git commit -m "답변 측정 화면: 실행 기록을 받는 측정 API"
```

---

### Task 6: 이력 읽기와 시각 표시

**Files:**
- Create: `src/lib/eval-time.ts`, `src/lib/eval-history.ts`
- Test: `tests/eval-history.test.ts`

**Interfaces:**
- Consumes: Prisma 모델 `EvalRun`·`EvalWrongAnswer`(작업 4), `Board`(`@/lib/eval-input`).
- Produces:

```ts
// src/lib/eval-time.ts
export function evalTimeZone(env?: Record<string, string | undefined>): string; // EVAL_TIME_ZONE. 비었거나 Intl이 모르는 값이면 "Asia/Seoul"
export function formatEvalTime(date: Date, timeZone?: string): string;          // "2026-12-17 00:02"
export function formatDuration(ms: number): string;                             // "45초" · "12분" · "1시간 5분"

// src/lib/eval-history.ts
export const RUNS_PAGE_SIZE = 30;
export const STALE_MS = 5 * 60_000;
export type RunRow = {
  id: string; startedAt: Date; finishedAt: Date | null; heartbeatAt: Date; model: string; judgeModel: string;
  status: string; trigger: string; done: number; total: number; failure: string | null;
  focusArm: string | null; focusLabel: string | null; accuracyText: string | null; fabricated: number | null;
};
export type RunDetail = RunRow & {
  spaceId: string; clientRunId: string; arms: string; questionCount: number; questionSha256: string;
  wrongTotal: number | null; promptTokens: bigint | null; completionTokens: bigint | null; board: Board | null;
  wrongAnswers: { qid: string; question: string; armLabel: string; verdictLabel: string; causeLabel: string | null; answer: string | null }[];
};
export function statusLabel(run: Pick<RunRow, "status" | "done" | "total" | "heartbeatAt">, now: Date): string;
export function historyHref(p: { space?: string; model?: string | null; page?: number; run?: string }): string;
export async function listEvalSpaces(): Promise<{ id: string; key: string; name: string }[]>;
export async function latestByModel(spaceId: string): Promise<{ model: string; run: RunRow; previousAccuracy: string | null }[]>;
export async function listRuns(p: { spaceId: string; model: string | null; page: number }): Promise<{ runs: RunRow[]; page: number; totalPages: number; models: string[] }>;
export async function getRunDetail(id: string): Promise<RunDetail | null>;
```

동작:

- `statusLabel`: `running`이고 `now - heartbeatAt`이 5분을 넘으면 `"중단됨"`, 아니면 `"도는 중 n/m"`. `done` → `"끝남"`, `partial` → `"덜 풀림"`, `failed` → `"실패"`, 그 밖의 값은 값 그대로.
- `historyHref`: `/eval` 뒤에 `URLSearchParams`로 `space`, `model`, `page`, `run` 순서. 빈 값과 `page` 1은 뺀다. 아무것도 없으면 `/eval`.
- `listEvalSpaces`: 실행이 하나라도 있는 스페이스. 가장 최근에 시작한 실행이 있는 스페이스가 먼저.
- `latestByModel`: 그 스페이스의 `status: "done"` 실행을 `startedAt` 내림차순으로 1,000줄까지 읽어, 모델마다 첫 줄을 `run`, 둘째 줄의 `accuracyText`를 `previousAccuracy`(없으면 `null`)로 한다. 결과는 `run.startedAt` 내림차순.
- `listRuns`: `spaceId`(와 `model`)로 걸러 `startedAt` 내림차순 30줄. `totalPages = max(1, ceil(전체 / 30))`, 넘는 `page`는 마지막 쪽으로 맞춘다. `models`는 `evalRun.groupBy({ by: ["model"], where: { spaceId } })`로 읽은 그 스페이스의 모델 이름을 이름순으로(거르기 전 기준). 이 함수에서 `findMany`는 한 번만 부른다.
- `getRunDetail`: 틀린 답을 `position` 순으로 함께.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`tests/eval-history.test.ts`, `@/lib/db`는 `tests/wiki-pages-write.test.ts`처럼 가짜)

```ts
it("시각은 정한 시간대로 찍고, 틀린 시간대 값은 Asia/Seoul로 본다", () => {
  const at = new Date("2026-12-16T15:02:00Z");
  expect(formatEvalTime(at, "Asia/Seoul")).toBe("2026-12-17 00:02");
  expect(formatEvalTime(at, "UTC")).toBe("2026-12-16 15:02");
  expect(evalTimeZone({ EVAL_TIME_ZONE: "America/New_York" })).toBe("America/New_York");
  expect(evalTimeZone({ EVAL_TIME_ZONE: "Seoul/Nowhere" })).toBe("Asia/Seoul");
  expect(evalTimeZone({ EVAL_TIME_ZONE: "  " })).toBe("Asia/Seoul");
  expect(evalTimeZone({})).toBe("Asia/Seoul");
});

it("걸린 시간", () => {
  expect([45_000, 12 * 60_000 + 20_000, 65 * 60_000, 0].map(formatDuration)).toEqual(["45초", "12분", "1시간 5분", "0초"]);
});

it("상태 글자", () => {
  const now = new Date("2026-12-17T00:10:00Z");
  const run = (status: string, heartbeat: string) => ({ status, done: 12, total: 99, heartbeatAt: new Date(heartbeat) });
  expect(statusLabel(run("running", "2026-12-17T00:06:00Z"), now)).toBe("도는 중 12/99");
  expect(statusLabel(run("running", "2026-12-17T00:04:59Z"), now)).toBe("중단됨");
  expect(["done", "partial", "failed"].map((s) => statusLabel(run(s, "2026-12-16T00:00:00Z"), now))).toEqual(["끝남", "덜 풀림", "실패"]);
});

it("주소는 모델 이름을 그대로 실어 나른다", () => {
  expect(historyHref({})).toBe("/eval");
  expect(historyHref({ space: "release-lab", page: 1 })).toBe("/eval?space=release-lab");
  expect(historyHref({ space: "release-lab", model: "org/모델 v2", page: 2 })).toBe("/eval?space=release-lab&model=org%2F%EB%AA%A8%EB%8D%B8+v2&page=2");
  expect(historyHref({ run: "run-1" })).toBe("/eval?run=run-1");
});

it("모델마다 가장 최근에 끝난 실행과 그 앞 실행의 정확도", async () => {
  // findMany가 돌려줄 줄: a(12-17, "90.0% 9/10 (59~99%)"), b(12-16, "50.0% 5/10 (23~77%)"), a(12-15, "80.0% 8/10 (49~95%)")
  const rows = await latestByModel("space-1");
  expect(rows.map((r) => [r.model, r.run.accuracyText, r.previousAccuracy])).toEqual([
    ["a", "90.0% 9/10 (59~99%)", "80.0% 8/10 (49~95%)"],
    ["b", "50.0% 5/10 (23~77%)", null],
  ]);
  expect(db.runFindMany.mock.calls[0][0]).toMatchObject({ where: { spaceId: "space-1", status: "done" }, orderBy: { startedAt: "desc" }, take: 1000 });
});

it("쪽 넘김", async () => {
  // count는 61을 돌려준다
  const r = await listRuns({ spaceId: "space-1", model: "a", page: 9 });
  expect([r.page, r.totalPages]).toEqual([3, 3]);
  expect(db.runFindMany.mock.calls.at(-1)![0]).toMatchObject({ where: { spaceId: "space-1", model: "a" }, skip: 60, take: 30 });
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npx vitest run tests/eval-history.test.ts`
Expected: 모듈이 없어 실패.

- [ ] **Step 3: 두 파일을 만든다.** 시각은 `Intl.DateTimeFormat`의 `formatToParts`로 만든다(`hourCycle: "h23"`).

- [ ] **Step 4: 통과를 확인한다**

Run: `npm test && npx tsc --noEmit`
Expected: 전부 통과, 타입 오류 없음.

- [ ] **Step 5: 커밋**

```bash
git add src/lib/eval-time.ts src/lib/eval-history.ts tests/eval-history.test.ts
git commit -m "답변 측정 화면: 이력 읽기와 시각 표시"
```

---

### Task 7: 실행 이력 화면 `/eval`

**Files:**
- Create: `src/app/eval/page.tsx`, `src/components/EvalHistory.tsx`, `tests/eval-page.test.tsx`
- Modify: `src/components/SettingsPage.tsx`, `vitest.config.ts`, `e2e/admin-settings.spec.ts`

**Interfaces:**
- Consumes: 작업 6의 모든 것, `requireSession`·`listReadableSpaces`(`@/lib/access`), `WikiShell`, `SettingsPage`, `parseSearchPage`(`@/lib/search`). 틀은 `src/app/groups/page.tsx`, 표는 `src/app/settings/tokens/page.tsx`, 쪽 넘김은 `src/app/search/page.tsx`를 본뜬다.
- Produces: 데이터는 props로만 받는다(안에서 DB를 읽지 않는다).

```ts
type SpaceRef = { id: string; key: string; name: string };
export function EvalHistory(props: {
  spaces: SpaceRef[]; space: SpaceRef | null;
  scores: Awaited<ReturnType<typeof latestByModel>>; list: Awaited<ReturnType<typeof listRuns>>;
  model: string | null; detail: RunDetail | null; missingRun: boolean; now: Date; timeZone: string;
}): React.ReactElement;
export default async function EvalPage(props: { searchParams: Promise<Partial<Record<"space" | "model" | "page" | "run", string | string[]>>> }); // src/app/eval/page.tsx
```

화면(위에서 아래로, 사용자가 본 시안 그대로):

1. `SettingsPage`: `section="eval"`, `title="답변 측정"`, `description="LLM이 위키로 얼마나 정확히 답하는지 잰 기록입니다."`. 관리 메뉴에 `{ section: "eval", href: "/eval", label: "답변 측정" }`을 **세 번째로** 더하고, `section`이 `"eval"`일 때도 메뉴를 보인다.
2. 실행이 하나도 없으면 `<p className="muted">아직 올라온 실행이 없습니다.</p>`와 그 아래 올리는 명령 한 줄(`node scripts/wiki-eval/eval.mjs run <질문 파일> --publish`)만 보이고 끝난다.
3. **스페이스 고르기**: `<form method="get" action="/eval">` 안에 `<label>스페이스</label>`, `<select name="space">`(키와 이름), `<button className="btn">보기</button>`. 자바스크립트 없이 동작한다.
4. **모델별 최근 점수** (`section-title`): 표의 칸은 `답 모델 | 마지막 실행 | 정확도 (95% 구간) | 같은 모델의 앞 실행 | 지어냄`. 앞 실행이 없으면 `첫 실행`. 차이를 화살표, 색, 굵기로 나타내지 않는다. 줄이 없으면 `끝난 실행이 없습니다.`
5. **실행 이력** (`section-title`): 모델 거르기 `<form method="get">`(숨은 칸 `space`, `<select name="model">`의 첫 항목 `모든 모델`, 버튼 `거르기`). 표의 칸은 `시각 | 답 모델 | 채점 모델 | 정확도 | 지어냄 | 상태`. 시각 칸은 그 실행의 상세로 가는 링크(`historyHref({ space, model, page, run })`). 정확도는 `accuracyText`, 없으면 `-`. `focusArm`이 `wiki-first`가 아니면 정확도 뒤에 ` (focusLabel)`을 `muted`로 붙인다. 상태는 `statusLabel`, `failed`이고 `failure`가 있으면 그 아래 `muted`로 이유. 쪽 넘김은 `search-pagination`(이전 / `n / m 페이지` / 다음), 한 쪽뿐이면 없다.
6. **실행 상세** (`?run=`이 있을 때만, `section-title`): `missingRun`이면 `<div className="notice notice-warn" role="alert">실행 기록이 없습니다.</div>`. 있으면
   - 머리(`<dl>`): 스페이스, 시작 시각, 답 모델, 채점 모델, 질문(`n문항 · 파일 해시 앞 12자`), 걸린 시간(`finishedAt - startedAt`, 끝나지 않았으면 `-`), 토큰(`입력 n · 출력 n`, 천 단위 쉼표, 없으면 `-`), 시작 방식(`manual` → `명령`), 진행(`n/m`), 실행 폴더(`clientRunId`).
   - `board.warning`이 있으면 `notice notice-warn`으로.
   - 점수표: `board.columns`가 열 머리, `board.rows`가 줄. **칸의 글자를 그대로 찍는다.** `sub` 줄은 첫 칸을 들여 쓰고(`pl-6`) 나머지 칸은 비운다. 표 아래에 `board.counts`, `board.removed`, `board.notes`를 한 줄씩(`muted`).
   - 틀린 답: 칸은 `질문 | 방식 | 판정 | 원인 | 답`. 질문 칸은 `qid`와 질문 글. 원인·답이 없으면 `-`. `wrongTotal`이 보이는 줄 수보다 크면 표 위에 `틀린 답 {wrongTotal}개 가운데 {보이는 수}개를 보입니다. 나머지는 실행 폴더의 report.md에 있습니다.` 틀린 답이 없으면 `없음`.
7. 화면 맨 아래 한 줄(`muted`): `시각은 {timeZone} 기준입니다.`

`page.tsx`의 순서: `requireSession()` → 전체 관리자가 아니면 `redirect("/denied")` → 그 뒤에야 데이터를 읽는다. `?run=`이 있으면 `getRunDetail`로 읽고, 실행이 있으면 그 실행의 스페이스를 고른다. 없으면 `?space=`의 키, 그것도 없거나 모르는 키면 `listEvalSpaces()`의 첫 스페이스. 쪽 번호는 `parseSearchPage(…) ?? 1`.

- [ ] **Step 1: `vitest.config.ts`가 `.tsx` 테스트를 돌리게 한다**

```ts
export default defineConfig({
  test: { environment: "node", include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
```

- [ ] **Step 2: 실패하는 테스트를 쓴다** (`tests/eval-page.test.tsx`)

`renderToStaticMarkup`(`react-dom/server`)으로 찍는다. `next/link`는 `vi.mock("next/link", () => ({ default: ({ href, children, ...rest }) => createElement("a", { href, ...rest }, children) }))`로 바꾼다. 쪽 테스트에서는 `@/lib/access`, `@/lib/eval-history`, `@/components/WikiShell`(children만 돌려주는 가짜), `next/navigation`(`redirect`는 `` new Error(`redirect:${to}`) ``를 던진다)을 가짜로 바꾼다.

| 이름 | 단언 |
|---|---|
| 전체 관리자가 아니면 /denied로 보내고 아무것도 읽지 않는다 | `EvalPage({ searchParams: Promise.resolve({}) })`가 `redirect:/denied`로 거절되고, `listEvalSpaces`·`getRunDetail`·`listReadableSpaces`가 불리지 않는다 |
| 점수와 점수표의 글자를 그대로 찍는다 | `EvalHistory`에 `accuracyText: "84.8% 28/33 (69~94%)"`인 실행과 `board.rows`의 칸 `"66.7% 8/12 (39~87%)"`, `board.notes: ["뒤처진 위키 질문만: 없음"]`을 주면 결과 글에 세 글자가 그대로 있다. `"첫 실행"`도 있다 |
| 틀린 답과 상세 머리 | 답 글 `"틀린 답"`, 질문 글, `명령`, `입력 1,234,567 · 출력 89`(`promptTokens: 1234567n`, `completionTokens: 89n`)가 있다. `answer: null`인 줄의 답 칸은 `-`다 |
| 못 실은 틀린 답을 알린다 | `wrongTotal: 2500`, 틀린 답 2줄 → `틀린 답 2500개 가운데 2개를 보입니다.` |
| 실패한 실행은 이유를 보인다 | `status: "failed"`, `failure: "모델이 도구 호출을 돌려주지 않았습니다."` → `실패`와 이유가 있다 |
| 없는 실행 | `missingRun: true` → `실행 기록이 없습니다.` |
| 실행이 하나도 없을 때 | `spaces: []` → `아직 올라온 실행이 없습니다.`가 있고 `<table`이 없다 |
| 버튼이 없다 | 어느 경우에도 결과 글에 `지금 돌리기`와 `취소`가 없다 |
| 모델 이름이 든 링크 | 모델 `org/모델 v2`인 줄의 시각 링크 `href`에 `model=org%2F%EB%AA%A8%EB%8D%B8+v2`가 있다(모델로 거른 상태에서) |

- [ ] **Step 3: 실패를 확인한다**

Run: `npx vitest run tests/eval-page.test.tsx`
Expected: 모듈이 없어 실패(문법 오류가 아니라 import 실패여야 한다).

- [ ] **Step 4: `EvalHistory.tsx`, `page.tsx`를 만들고 `SettingsPage.tsx`를 고친다.** `e2e/admin-settings.spec.ts`의 메뉴 글자 단언을 `["그룹 관리", "새 스페이스", "답변 측정"]`으로 고친다(e2e는 `:3000` 서버가 필요해 여기서는 돌리지 않는다).

- [ ] **Step 5: 통과를 확인한다**

Run: `npm test && npx tsc --noEmit && npm run test:wiki-eval`
Expected: 전부 통과, 타입 오류 없음.

- [ ] **Step 6: 커밋**

```bash
git add src/app/eval src/components/EvalHistory.tsx src/components/SettingsPage.tsx vitest.config.ts tests/eval-page.test.tsx e2e/admin-settings.spec.ts
git commit -m "답변 측정 화면: 실행 이력 화면"
```

---

### Task 8: 실행을 위키에 올리기 (`run --publish`, `publish`)

**Files:**
- Modify: `scripts/wiki-eval/lib/publish.mjs`, `scripts/wiki-eval/lib/run.mjs`, `scripts/wiki-eval/lib/config.mjs`, `scripts/wiki-eval/eval.mjs`, `scripts/wiki-eval/README.md`
- Test: `scripts/wiki-eval/tests/publish.test.mjs`, `scripts/wiki-eval/tests/run.test.mjs`, `scripts/wiki-eval/tests/cli.test.mjs`, `scripts/wiki-eval/tests/clients.test.mjs`, `scripts/wiki-eval/tests/fakes.mjs`(가짜 위키 API)

**Interfaces:**
- Consumes: 작업 3의 `startPayload`, `resultPayload`, `failedPayload`, `runStatus`. 작업 5의 API(`POST <위키>/api/eval/runs` → 201 또는 200 `{ id }`, `POST …/runs/<id>/progress`, `POST …/runs/<id>/result` → 200 `{ ok: true }`, 오류는 `{ error }`). 인증은 `Authorization: Bearer <토큰>`.
- Produces:

```js
// run.mjs
runEval({ …, onStart, onProgress }) → { runDir, summary, stopped }
// onStart({ runDir, meta, total, done }): 풀기 직전에 한 번, 기다린다. total = 쌍의 수, done = 이미 끝난 쌍의 수.
// onProgress({ done, total }): 쌍 하나가 끝날 때마다, 기다리지 않는다.
// 둘 다 없어도 되고, 던져도 실행은 계속된다(onStart가 던지면 out으로 한 줄 알린다).

// config.mjs
loadConfig(env, { publish = false } = {}) → { …지금 값, wikiUrl }   // publish가 참이면 EVAL_WIKI_URL이 필요하다. 아니면 wikiUrl은 null
loadPublishConfig(env) → { wikiUrl, mcpToken }                      // EVAL_WIKI_URL과 토큰 파일만 본다(LLM 설정은 보지 않는다)
// EVAL_WIKI_URL: http(s) 주소. 끝의 "/"는 뗀다. 아니면 "EVAL_WIKI_URL: http(s) 주소여야 합니다"

// publish.mjs
createPublisher({ wikiUrl, token, out, fetchImpl = fetch, now = Date.now, minIntervalMs = 10_000, attempts = 3, retryDelayMs = 2_000 }) → {
  start({ runDir, meta, total, done }): Promise<void>,
  progress({ done, total }): void,
  finish({ runDir, summary, status }): Promise<boolean>,
  fail(failure): Promise<void>,
}
```

동작:

- 실행 폴더의 `publish.json`에 `{ key, id }`를 둔다. `start`는 파일이 없으면 `key = randomUUID()`, `id = null`로 **요청보다 먼저** 쓰고, 있으면 그 `key`를 다시 쓴다. `runs`가 성공하면 `id`를 적는다. `meta.json`은 건드리지 않는다.
- `start`가 실패하면 던지지 않고 `out("이력에 올리지 못했습니다(시작): <이유>")` 한 줄만 낸다.
- `progress`는 `id`가 없으면 아무것도 하지 않는다. 마지막으로 보낸 지 `minIntervalMs`가 지나야 보낸다. 실패해도 아무것도 찍지 않는다.
- `finish`는 `id`가 없으면 먼저 `runs`를 다시 부른다. 결과 올리기는 `attempts`번까지, 사이에 `retryDelayMs`만큼 쉰다(4xx 응답은 다시 하지 않는다). 성공하면 `out("이력에 올림: <wikiUrl>/eval?run=<id>")`과 `true`. 끝내 실패하면 `out("이력에 올리지 못했습니다: <이유>")`, `out("다시 올리려면: node scripts/wiki-eval/eval.mjs publish <runDir>")`, `false`.
- `fail`은 `start`가 성공한 적이 있을 때만 `failedPayload`를 한 번 올린다. 실패해도 조용하다.
- 요청마다 30초 제한(`AbortSignal.timeout`). `<이유>`는 `HTTP <상태> <응답의 error 글>` 또는 `연결 실패`이고 **토큰을 넣지 않는다.**
- `eval.mjs run … --publish`: 설정에 `EVAL_WIKI_URL`이 없으면 시작하지 않는다(종료 코드 2). 끝나면 `finish`의 결과가 `true`면 0, `false`면 1. `runEval`이 던지면 `fail(메시지)`를 부르고 그대로 다시 던진다. `--resume`과 함께 쓰면 같은 `publish.json`을 써서 같은 실행 줄에 다시 올라간다.
- `eval.mjs publish <실행 폴더>`: 실행 루트 밖이면 거절(지금의 `report`와 같은 메시지, 종료 코드 2). `rebuildReport`로 요약을 만들고 `start` → `finish`. 상태는 `runStatus({ summary, stopped: false })`. LLM 설정 없이 돈다. 종료 코드는 0 또는 1.
- `--publish`가 없는 `run`은 `loadConfig(env)`로 설정을 읽어 `wikiUrl`이 `null`이고, `createPublisher`를 만들지 않는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`publish.test.mjs`에 가짜 위키(`node:http`, `fakes.mjs`의 `fakeLlmServer`와 같은 모양으로 `fakeWikiApi(script)`를 `fakes.mjs`에 더한다. `requests`에 `{ method, path, headers, body }`를 모은다)를 띄워 쓴다. 실행 폴더는 작업 3의 `runFolder()`.

| 이름 | 단언 |
|---|---|
| 시작, 진행, 결과를 차례로 올린다 | 요청의 길이 `["/api/eval/runs", "/api/eval/runs/run-1/progress", "/api/eval/runs/run-1/result"]`, 모두 `authorization: "Bearer swk_test"`. `publish.json`이 `{ key: <시작 요청의 key>, id: "run-1" }`. `finish`가 `true`, `out`에 `이력에 올림: <주소>/eval?run=run-1` |
| 진행 알림은 10초에 한 번을 넘지 않는다 | `now`를 0, 3000, 9999, 10000으로 바꿔 가며 `progress`를 네 번 부르면 진행 요청은 둘(첫 번째와 네 번째) |
| 같은 실행 폴더는 같은 key를 다시 쓴다 | `start`를 새 publisher로 두 번 → 두 시작 요청의 `key`가 같다 |
| 위키에 닿지 못해도 던지지 않고 다시 올리는 법을 알린다 | 닫힌 포트로 `start` → 던지지 않음. `finish`(`attempts: 2`, `retryDelayMs: 0`) → `false`. `out`의 마지막 줄이 `` `다시 올리려면: node scripts/wiki-eval/eval.mjs publish ${dir}` ``. `out` 어디에도 `swk_test`가 없다 |
| 결과 올리기는 다시 시도한다 | `result`에 500, 500, 200을 차례로 주면 `finish`가 `true`, 결과 요청은 셋(`retryDelayMs: 0`) |
| 4xx는 다시 하지 않는다 | `result`에 403 `{ error: "권한이 부족합니다." }` → 결과 요청 하나, `out`에 `이력에 올리지 못했습니다: HTTP 403 권한이 부족합니다.` |
| 시작을 못 올렸어도 끝에 다시 연다 | 첫 `runs`에 500, 그다음부터 201 → `finish` 뒤 요청의 길이 `[runs, runs, result]` |
| 실패를 알린다 | `start` 뒤 `fail("질문 파일이 …")` → `result` 요청의 본문 `status`가 `"failed"`. `start` 없이 `fail`이면 요청이 없다 |

`run.test.mjs` (`run()` 도우미를 쓴다. 동시 수는 1이라 진행 알림의 순서가 정해져 있다):

```js
test("시작과 진행을 알린다", async () => {
  const seen = [];
  const r = await run({ args: {
    arms: ["source", "wiki"],
    onStart: (s) => { seen.push(["start", s.total, s.done]); },
    onProgress: (p) => { seen.push(["progress", p.done, p.total]); },
  } });
  assert.deepEqual(seen[0], ["start", 4, 0]); // Q1, Q2 × 방식 둘
  assert.deepEqual(seen.slice(1), [["progress", 1, 4], ["progress", 2, 4], ["progress", 3, 4], ["progress", 4, 4]]);
  assert.equal(r.stopped, false);
});

test("알림이 던져도 실행은 끝난다", async () => {
  const boom = () => { throw new Error("닿지 않음"); };
  const r = await run({ args: { onStart: boom, onProgress: boom } });
  assert.equal(r.summary.pending, 0);
  assert.equal(r.answers.length, 6);
});
```

`"끝 시각이 지나면 새 질문을 시작하지 않는다"` 테스트에 `assert.equal(r.stopped, true)`와 `assert.equal(again.stopped, false)`를 더한다.

`clients.test.mjs` (`loadConfig` 테스트 옆. `file()`은 그 파일의 도우미다):

```js
test("위키 주소는 올릴 때만 읽는다", () => {
  const env = { EVAL_LLM_BASE_URL: "http://x", EVAL_LLM_MODEL: "m", WIKI_MCP_TOKEN_FILE: file("tok-w", "tok-1\n"), EVAL_WIKI_URL: "http://wiki.test:3000/" };
  assert.equal(loadConfig(env).wikiUrl, null);
  assert.equal(loadConfig(env, { publish: true }).wikiUrl, "http://wiki.test:3000");
  assert.deepEqual(loadPublishConfig({ WIKI_MCP_TOKEN_FILE: env.WIKI_MCP_TOKEN_FILE, EVAL_WIKI_URL: "https://wiki.test" }), { wikiUrl: "https://wiki.test", mcpToken: "tok-1" });
  assert.deepEqual(problemsOf2(() => loadConfig({ ...env, EVAL_WIKI_URL: "wiki.test" }, { publish: true })), ["EVAL_WIKI_URL: http(s) 주소여야 합니다"]);
  assert.deepEqual(problemsOf2(() => loadPublishConfig({ WIKI_MCP_TOKEN_FILE: env.WIKI_MCP_TOKEN_FILE })), ["EVAL_WIKI_URL: 값이 필요합니다"]);
});
```

`problemsOf2(call)`는 `call`이 던진 `ConfigError`의 `problems`를 돌려주는 작은 도우미다(그 파일의 `problemsOf`와 같은 방식).

`cli.test.mjs`:

```js
test("--publish는 위키 주소가 없으면 시작하지 않는다", () => {
  const r = cli("run", "q.json", "--publish");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^- EVAL_WIKI_URL: 값이 필요합니다$/m);
});

test("publish는 실행 루트 밖의 폴더를 거절한다", () => {
  const dir = outsideRunDir();
  const r = cli("publish", dir);
  assert.equal(r.status, 2);
  assert.equal(r.stderr.trim(), `실행 폴더는 ${RUN_ROOT} 아래에 있어야 합니다: ${dir}`);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npm run test:wiki-eval`
Expected: 새 테스트들이 실패, 나머지는 통과.

- [ ] **Step 3: `run.mjs`에 `onStart`·`onProgress`와 `stopped` 반환을, `config.mjs`에 `EVAL_WIKI_URL`을, `publish.mjs`에 `createPublisher`를, `eval.mjs`에 `--publish` 옵션과 `publish` 명령(사용법 글 포함)을 더한다.**

- [ ] **Step 4: `README.md`를 고친다.** "명령"에 `run … [--publish]`와 `publish <실행 폴더>`를, "환경 변수"에 `EVAL_WIKI_URL`(위키 주소. 올릴 때만 필요)을 더하고, "돌리는 법" 아래에 `### 이력 화면에 올리기`를 더한다. 담을 것: 토큰은 **전체 관리자 계정의 토큰**이어야 한다(읽기 전용이어도 된다), `run … --publish`의 예, 멈춘 실행은 `--resume <실행 폴더> --publish`로 같은 줄에 다시 올라간다, 올리지 못했을 때의 `publish <실행 폴더>`, 위키에는 답의 글이 4,000자·틀린 답 2,000개까지만 올라가고 90일 뒤 글이 지워진다, 화면은 위키의 `/eval`.

- [ ] **Step 5: 통과를 확인한다**

Run: `npm run test:wiki-eval && npm test`
Expected: 전부 통과.

- [ ] **Step 6: 커밋**

```bash
git add scripts/wiki-eval
git commit -m "답변 측정 화면: 실행을 위키에 올리는 --publish와 publish 명령"
```

---

### Task 9: 시험대에서 끝까지 돌려 보고 화면 보여 주기

조정자가 직접 한다(구현 하위 작업자에게 맡기지 않는다). 코드를 고치지 않으며, 고칠 것이 나오면 그 작업으로 돌아간다.

**Files:** 없음(커밋 없음).

- [ ] **Step 1: 복사본 DB에만 새 표를 만든다.** `DATABASE_URL`이 시험대 복사본 `wiki_eval_demo`(포트 5433)를 가리키는지 먼저 찍어 확인한 뒤 `npx prisma migrate status`, `npx prisma migrate deploy`. 복사본의 기록이 이 가지와 달라 거절되면 `npx prisma db execute --file prisma/migrations/20261217000000_eval_runs/migration.sql`로 그 SQL만 넣고 그 사실을 적는다. 원본 DB에는 아무것도 하지 않는다.
- [ ] **Step 2: 문서 기준선을 적는다.** 복사본의 `Page`·`PageRevision` 줄 수와 가장 최근 수정 시각(지난번 값 `126|139|2026-12-16 11:34:56.957`).
- [ ] **Step 3: 시험대 토큰의 계정이 전체 관리자인지 본다.** 아니면 복사본에서만 그 계정의 `isWikiAdmin`을 참으로 바꾼다.
- [ ] **Step 4: 서버를 띄운다.** 위키(3192), MCP(3336), 가짜 LLM(4517). README의 시험대 절차 그대로.
- [ ] **Step 5: 올리며 돌린다.** `EVAL_WIKI_URL=http://localhost:3192`로 `run scripts/wiki-eval/examples/<데모 질문 파일> --limit 3 --publish`, 이어서 전체. 기대: 끝에 `이력에 올림: http://localhost:3192/eval?run=…`, 종료 코드 0. 모델 이름을 바꿔 한 번 더 돌려 모델이 둘이 되게 한다.
- [ ] **Step 6: 권한을 확인한다.** 같은 요청을 토큰 없이(401), 전체 관리자가 아닌 계정의 토큰으로(403) 보내 본다.
- [ ] **Step 7: 위키를 끄고 올려 본다.** `publish <실행 폴더>`가 종료 코드 1과 다시 올리는 명령을 찍는지, 위키를 다시 켠 뒤 같은 명령으로 같은 줄에 올라가는지(이력의 줄 수가 늘지 않는지) 본다.
- [ ] **Step 8: 화면을 본다.** 전체 관리자로 로그인한 브라우저에서 `http://localhost:3192/eval`을 열어 모델별 최근 점수, 실행 이력, 상세의 점수표와 틀린 답을 터미널 점수표와 나란히 견준다. 폭 1440과 390에서 표의 줄이 맞는지 본다. 화면을 캡처해 사용자에게 보인다. 로그인에 사용자의 손이 필요하면 그때 한 번 청한다.
- [ ] **Step 9: 문서가 그대로인지 확인하고 정리한다.** Step 2의 값이 같아야 한다. 내가 띄운 서버만 끈다.

## 2단계로 미룬 것

- 실행 설정 화면과 "실행 이력 | 실행 설정" 갈래, 질문 세트 올리기, 할 일 계산, `next`·`question-sets` API, `serve`, 헬름·compose 항목(`EVAL_TIME_ZONE` 포함).
- "모델별 최근 점수"에서 설정에 없는 모델을 흐리게 하는 것(설정 표가 2단계에 생긴다).
- 자동 실행의 "도는 중이면 거절"과, 소식 끊긴 자동 실행을 "덜 풀림"으로 바꾸는 것. 1단계의 실행은 모두 `manual`이고, 소식이 5분 넘게 끊긴 "도는 중"은 화면에서 "중단됨"으로 보인다.
- 채점 호출의 토큰. 지금 기록에는 답을 푸는 호출의 토큰만 있어, 화면의 토큰도 그 합이다.
