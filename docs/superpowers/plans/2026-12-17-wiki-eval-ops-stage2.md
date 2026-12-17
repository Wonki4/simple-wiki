# 답변 측정 운영 화면 2단계(주기와 실행기) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 운영자가 `/eval/settings`에서 정한 시간대·요일·모델·스페이스별 주기대로 실행기(`eval.mjs serve`)가 알아서 측정을 돌리고, 결과가 1단계의 이력 화면에 쌓인다.

**Architecture:** 위키 서버가 "지금 할 일 하나"를 순수 함수로 계산해 `GET /api/eval/next`로 준다. 실행기는 1분마다 묻고, 질문 세트를 받아 지금의 `runEval`로 돌린 뒤 1단계의 올리기 API로 결과를 올린다. 실행기는 위키 DB에 닿지 않는다. 설정·스페이스별 주기·질문 세트는 새 표 세 개에 둔다.

**Tech Stack:** Next.js 15 서버 컴포넌트·서버 액션·route handler, Prisma 6 + PostgreSQL, vitest(위키 쪽), Node 내장 모듈과 `node --test`(측정 도구 쪽), 헬름 차트와 compose. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-17-wiki-eval-ops-screen-design.md` ("만드는 순서"의 2번). 1단계는 `docs/superpowers/plans/2026-12-17-wiki-eval-ops-stage1.md`로 끝났고 가지 `wiki-eval-ops`에 있다. 이 계획은 그 위에 가지 `wiki-eval-ops-stage2`로 쌓는다.

## Global Constraints

- 새 npm 의존성과 바깥 네트워크를 쓰지 않는다.
- DB 변경은 **새 표 세 개**(`EvalSettings`, `EvalSpaceSchedule`, `EvalQuestionSet`)와, 1단계에서 이 기능이 만든 `EvalRun`에 **빈 값이 되는 열 두 개와 인덱스 하나**를 더하는 것뿐이다. 그 밖의 있는 표와 열은 건드리지 않는다(`Space` 모델에는 Prisma 역방향 관계 줄만 더한다).
- 마이그레이션은 `prisma migrate dev`로 만들지 않는다. DB에 붙지 않는 `prisma migrate diff --from-schema-datamodel … --to-schema-datamodel … --script`로 뽑아 파일로 둔다. 원본 DB와 `:3000` 서버는 건드리지 않는다. 실제 DB에 적용해 보는 일은 작업 11에서 시험대 복사본에만 한다.
- 실행기는 위키 DB에 닿지 않는다. 위키와는 `/api/eval/*`와 MCP(읽기 도구)로만 주고받는다. 실행기는 위키 문서를 고칠 수 없다.
- 측정 API와 `/eval`, `/eval/settings`는 **전체 관리자만** 쓴다. 측정 API는 전체 관리자의 읽기 전용 토큰도 받는다. 스페이스 하나로 한정된 토큰은 그 스페이스의 기록·질문 세트·할 일에만 닿는다.
- LLM 키와 위키 토큰은 파일로만 읽는다. 값을 DB, 화면, 로그, 오류 메시지 어디에도 남기지 않는다. 질문과 답의 글도 로그에 남기지 않는다.
- 자동 실행은 정한 시간대 밖에서 시작하지 않고, 끝 시각이 지나면 새 쌍을 시작하지 않는다. 같은 실행이 두 번 시작되면 안 된다.
- **명령으로 돌린 실행(`trigger: "manual"`)은 할 일 계산에 들어가지 않는다.** 도는 중으로 세지 않고, 이어 돌리라고 하지 않으며, 이미 시도한 조합으로도 치지 않는다.
- 모델 이름은 어디에도 미리 박아 두지 않는다. `serve`는 모델 이름을 환경 변수로 받지 않고 서버가 준 값을 쓴다.
- 값의 이름: `trigger`는 `manual`·`auto`, `status`는 `running`·`done`·`partial`·`failed`·`abandoned`. 화면의 말은 차례로 `도는 중 n/m`·`끝남`·`덜 풀림`·`실패`·`중단됨`이다.
- 시각의 기준은 환경 변수 `EVAL_TIME_ZONE`(없거나 틀리면 `Asia/Seoul`)이다. 요일은 `0`=일 … `6`=토이고 **시간대가 시작하는 날**의 요일이다.
- 소식이 **5분**(`STALE_MS`) 넘게 끊긴 "도는 중"은 끊긴 것으로 본다. 덜 풀린 실행은 마지막 소식에서 **10분**(`RESUME_GAP_MS`)이 지났거나 그 소식이 이번 시간대가 시작하기 전일 때만 다시 잇는다.
- 화면에 "지금 돌리기" 버튼과 실행 취소 버튼을 두지 않는다. 추세 그래프와 알림도 없다.
- 화면은 지금 관리자 화면의 틀과 클래스만 쓴다(`WikiShell`, `SettingsPage`, `settings-section`, `section-title`, `settings-help`, `field`, `input`, `select`, `btn`, `notice`, `muted`, `tabs`·`tab`·`tab--active`, 표는 `dtable settings-table eval-table`). 새 색, 새 글꼴, 그림자, 장식을 더하지 않는다. 숫자가 든 칸은 `tabular-nums`, 오른쪽으로 맞출 칸은 머리 칸과 함께 `num`(1단계 규칙)이다. 표의 칸마다 `data-label`을 단다(좁은 화면의 카드 배치).
- 사용자에게 보이는 글은 한국어다.
- `--publish`가 없는 `run`은 지금과 똑같고 위키 API를 부르지 않는다. `meta.json`의 모양과 `--resume`의 동작은 바꾸지 않는다.
- `scripts/wiki-eval/`의 테스트는 `node_modules` 없이 돈다: `npm run test:wiki-eval`. 위키 쪽은 `npx vitest run --testTimeout=30000`과 `npx tsc --noEmit`.
- 커밋은 가지 `wiki-eval-ops-stage2`에 작업마다 한다. 메시지는 한국어 한 줄 `답변 측정 2단계: …`이고 끝에 작업자 환경이 알려 주는 귀속 줄을 붙인다. push하지 않는다.

## Review Focus

설계가 말하지 않았지만 쓰는 사람이 먼저 부딪힐 다섯 가지다. 각각의 테스트는 괄호 안 작업에 들어 있다.

1. 실행기가 일하는 중에 죽었다가 다시 뜬다. 같은 조합의 실행이 새로 생기지 않고, 끊긴 실행이 `덜 풀림`이 되어 10분 뒤 같은 줄에서 이어진다(작업 3, 9).
2. 모델 이름을 잘못 적었다. 밤새 되풀이하지 않고 그 조합은 그 시간대에 `실패` 한 줄만 남기며, 다른 조합은 계속 돈다(작업 3, 9).
3. 결과 올리기가 계속 거절된다(4xx). 끝없이 다시 올리지 않고 그 실행을 `중단됨`으로 닫고 다음 일로 간다(작업 8, 9).
4. 시간대가 자정을 넘고 서버 시계는 UTC다. 요일은 시작한 날 기준이고 끝 시각은 다음 날이다(작업 2).
5. 설정 화면에 틀린 값을 넣는다(시각 형식, 시작과 끝이 같음, 켰는데 모델이 없음, 동시 수 0, 형식이 틀리거나 너무 큰 질문 파일). 저장하지 않고 이유를 화면에 보인다(작업 1, 4, 6).

## 정해 둔 것 (설계가 구현자에게 맡긴 것 가운데 이 계획이 고른 것)

- **질문 세트의 내용은 올린 글자 그대로** 문자열 열에 둔다. 실행기는 받은 글자를 그대로 파일로 써서 `runEval`에 넘긴다. 그래야 해시가 올릴 때·돌릴 때·이어 돌릴 때 모두 같다.
- **자동 실행과 질문 세트의 연결**은 `EvalRun.questionSetId`·`questionSetVersion`으로 둔다.
- **`abandoned`는 저장되는 상태**다. 서버가 닫을 때(조합이 설정에서 빠짐, 질문 세트가 바뀜)와 실행기가 알릴 때(실행 폴더 없음, 결과 올리기 거절) 쓴다. 닫아도 그때까지의 요약과 틀린 답은 남긴다. 그래서 결과 API가 아니라 `POST runs/<id>/abandon`을 따로 둔다.
- **이번 시간대에 이미 시도한 조합**은 "그 조합의 자동 실행 가운데 시작 시각이나 마지막 소식이 이번 시간대 시작 뒤인 것이 있다"로 센다. 앞 시간대에서 넘어와 오늘 이어 돌린 실행도 오늘의 시도로 친다(같은 조합을 하룻밤에 두 번 재지 않는다).
- **순서**는 이어 돌릴 것(시작이 이른 것부터), 그다음 새 조합(그 조합의 자동 실행 가운데 마지막 소식이 가장 오래된 것부터, 한 번도 안 돈 것이 맨 앞), 같으면 스페이스 키, 모델 이름(코드 포인트 순).
- **실행 폴더와 서버 실행 id의 연결**은 1단계의 `publish.json`(`{ key, id }`)을 그대로 쓴다.
- **시작도 못 한 일**(모델이 도구 호출을 못 함, 질문 세트를 못 읽음)은 실행 줄을 하나 열고 곧바로 `실패`로 닫아 이력에 남긴다. 그 줄 때문에 그 조합은 이번 시간대에 다시 시작되지 않는다.
- **실행기 이미지**는 저장소 루트에서 `Dockerfile.eval-runner`로 따로 만든다(`scripts/wiki-eval`과 `mcp-server`의 실행 의존성만 담는다).

## 파일 구조

| 파일 | 맡는 일 |
|---|---|
| `src/lib/eval-question-set.ts` (새로) | 올린 질문 파일 검증. 측정 도구의 `parseQuestionFile`을 그대로 쓴다 |
| `src/lib/eval-constants.ts` (새로) | `STALE_MS`, `RESUME_GAP_MS` |
| `src/lib/eval-window.ts` (새로) | 기준 시간대의 실행 시간대 계산(순수) |
| `src/lib/eval-plan.ts` (새로) | 할 일 계산(순수) |
| `prisma/schema.prisma`, `prisma/migrations/20261217010000_eval_schedule/` | 새 표 셋, `EvalRun` 열 둘 |
| `src/lib/eval-settings.ts` (새로) | 설정 폼 검증, 설정·주기·질문 세트 읽고 쓰기 |
| `src/lib/eval-next.ts` (새로) | DB에서 할 일 계산의 입력을 모으고 결과를 적용 |
| `src/lib/eval-input.ts`, `src/lib/eval-store.ts`, `src/lib/eval-history.ts` (수정) | 자동 실행 시작, 중단 알림, 상태 말 |
| `src/app/api/eval/next/route.ts`, `…/question-sets/[id]/route.ts`, `…/runs/[id]/abandon/route.ts` (새로) | 측정 API |
| `src/actions/eval.ts` (새로) | 설정·주기 저장, 질문 세트 올리기(서버 액션) |
| `src/app/eval/settings/page.tsx`, `src/components/EvalSettings.tsx`, `EvalQuestionSetForm.tsx`, `EvalTabs.tsx` (새로) | 실행 설정 화면 |
| `src/app/eval/page.tsx`, `src/components/EvalHistory.tsx` (수정) | 갈래, 설정에 없는 모델 흐리게, 자동/명령, 질문 세트 버전 |
| `scripts/wiki-eval/lib/publish.mjs`, `run.mjs`, `check.mjs`, `config.mjs` (수정) | 자동 실행 올리기, 한 번만 올리기, 멈춤 신호, 사전 확인 내보내기, `serve` 설정 |
| `scripts/wiki-eval/lib/serve.mjs` (새로), `eval.mjs`, `README.md` (수정) | `serve` 명령 |
| `scripts/wiki-eval/tests/fixtures/publish-contract.json` (수정) | 도구와 서버가 함께 읽는 요청·응답의 예 |
| `Dockerfile.eval-runner`(+`.dockerignore`), `docker-compose.prod.yml`, `deploy/helm/simple-wiki/…` | 실행기 배포 항목, `EVAL_TIME_ZONE` |

---

### Task 1: 올린 질문 파일 검증

**Files:**
- Create: `src/lib/eval-question-set.ts`
- Test: `tests/eval-question-set.test.ts`

**Interfaces:**
- Consumes: `parseQuestionFile(text)`, `QuestionFileError`(`.errors: string[]`) from `scripts/wiki-eval/lib/questions.mjs`. 위키의 배포용 빌드가 이 파일을 묶어 넣는 것은 계획을 쓰며 확인했다(임시 경로를 만들어 `next build`가 통과하고 결과물에 검증 글자가 들어감).
- Produces:

```ts
export const QUESTION_SET_MAX_BYTES = 800 * 1024;
export type QuestionSetCheck =
  | { ok: true; space: string; questionCount: number; sha256: string }
  | { ok: false; errors: string[] };
export function checkQuestionSet(text: string, spaceKey: string): QuestionSetCheck;
```

`sha256`은 `text`의 UTF-8 바이트를 그대로 해시한 16진수다(다듬거나 다시 직렬화하지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { QUESTION_SET_MAX_BYTES, checkQuestionSet } from "@/lib/eval-question-set";

const example = readFileSync(new URL("../scripts/wiki-eval/examples/release-lab.questions.json", import.meta.url), "utf8");

describe("checkQuestionSet", () => {
  it("측정 도구의 예시 파일을 받아들이고 글자 그대로의 해시를 낸다", () => {
    const out = checkQuestionSet(example, "release-lab");
    expect(out).toEqual({
      ok: true, space: "release-lab", questionCount: JSON.parse(example).questions.length,
      sha256: createHash("sha256").update(Buffer.from(example, "utf8")).digest("hex"),
    });
  });
  it("파일의 스페이스 키가 다르면 거절한다", () => {
    expect(checkQuestionSet(example, "other")).toEqual({
      ok: false, errors: ["파일의 스페이스 키(release-lab)가 올리는 스페이스(other)와 다릅니다."],
    });
  });
  it("형식 오류는 측정 도구가 내는 이유를 그대로 돌려준다", () => {
    const bad = JSON.stringify({ space: "s", questions: [{ id: "q1", question: "?", expect: "maybe", extra: 1 }] });
    const out = checkQuestionSet(bad, "s");
    expect(out).toEqual({ ok: false, errors: ["q1: 알 수 없는 키입니다: extra", 'q1: expect 값은 "answer" 또는 "absent"여야 합니다'] });
  });
  it("JSON이 아니면 이유 한 줄", () => {
    const out = checkQuestionSet("{", "s");
    expect(out.ok).toBe(false);
    expect(!out.ok && out.errors).toHaveLength(1);
    expect(!out.ok && out.errors[0]).toMatch(/^파일이 JSON이 아닙니다/);
  });
  it("800KB를 넘으면 읽지 않고 거절한다", () => {
    const big = " ".repeat(QUESTION_SET_MAX_BYTES + 1);
    expect(checkQuestionSet(big, "s")).toEqual({ ok: false, errors: ["질문 파일이 너무 큽니다(800KB까지)."] });
  });
});
```

- [ ] **Step 2: 돌려서 실패를 본다** — `npx vitest run tests/eval-question-set.test.ts --testTimeout=30000` → 모듈이 없어 실패.
- [ ] **Step 3: `checkQuestionSet`을 만든다.** 크기는 UTF-8 바이트로 잰다. `QuestionFileError`가 아닌 오류는 그대로 던진다.
- [ ] **Step 4: 통과를 본다** — 같은 명령, `npx tsc --noEmit`.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 올린 질문 파일 검증`

### Task 2: 실행 시간대 계산

**Files:**
- Create: `src/lib/eval-window.ts`
- Test: `tests/eval-window.test.ts`

**Interfaces:**
- Produces:

```ts
export type WindowSettings = { windowStart: string; windowEnd: string; weekdays: number[] }; // "HH:MM", 0=일 … 6=토
export type EvalWindow = { start: Date; end: Date; weekday: number }; // weekday: 시작한 날의 요일(기준 시간대)
export function parseClock(text: string): { hour: number; minute: number } | null; // "00:00"~"23:59"만. 아니면 null
// 지금이 들어 있는 시간대. [start, end)이고, 시작한 날의 요일이 켜져 있어야 한다. 없으면 null.
export function currentWindow(now: Date, timeZone: string, s: WindowSettings): EvalWindow | null;
// 지금보다 뒤에 시작하는 첫 시간대의 시작. 요일이 하나도 없거나 시각이 틀리면 null.
export function nextWindowStart(now: Date, timeZone: string, s: WindowSettings): Date | null;
```

규칙: 끝이 시작보다 늦으면 같은 날 끝나고, 이르면 다음 날 끝난다. 시작과 끝이 같거나 시각이 틀리면 시간대가 없다(둘 다 null). `currentWindow`는 오늘 시작한 시간대와 어제 시작한 시간대를 모두 본다. 날짜와 요일은 `timeZone`의 달력으로 센다.

기준 시간대의 벽시계 시각을 순간으로 바꾸는 법(시그니처로는 정해지지 않으므로 적는다): `guess = Date.UTC(년, 월-1, 일, 시, 분)`에서 그 순간의 시간대 차이(`Intl.DateTimeFormat`의 `formatToParts`로 얻은 벽시계를 UTC로 읽은 값 − 순간)를 뺀다. 뺀 뒤의 순간에서 차이를 다시 구해 다르면 그 값으로 한 번 더 뺀다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
import { describe, expect, it } from "vitest";
import { currentWindow, nextWindowStart, parseClock } from "@/lib/eval-window";

const KST = "Asia/Seoul";
const night = { windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 2, 3, 4, 5] }; // 월~금에 시작
const at = (iso: string) => new Date(iso);

describe("parseClock", () => {
  it("HH:MM만 받는다", () => {
    expect(parseClock("22:00")).toEqual({ hour: 22, minute: 0 });
    expect(parseClock("00:05")).toEqual({ hour: 0, minute: 5 });
    for (const bad of ["24:00", "9:00", "09:60", "0900", "", " 09:00"]) expect(parseClock(bad)).toBeNull();
  });
});

describe("currentWindow", () => {
  it("자정을 넘는 시간대: 금요일 밤에 시작해 토요일 새벽에 있다", () => {
    // 2026-12-19(토) 00:30 KST. 시간대는 12-18(금) 22:00 ~ 12-19 06:00 KST
    expect(currentWindow(at("2026-12-18T15:30:00Z"), KST, night)).toEqual({
      start: at("2026-12-18T13:00:00Z"), end: at("2026-12-18T21:00:00Z"), weekday: 5,
    });
  });
  it("요일은 시작한 날로 본다: 토요일 밤에 시작한 시간대는 꺼져 있다", () => {
    expect(currentWindow(at("2026-12-19T15:30:00Z"), KST, night)).toBeNull(); // 12-20(일) 00:30 KST
  });
  it("시작 1초 전은 밖이고, 끝 시각은 밖이다", () => {
    expect(currentWindow(at("2026-12-18T12:59:59Z"), KST, night)).toBeNull();
    expect(currentWindow(at("2026-12-18T13:00:00Z"), KST, night)?.weekday).toBe(5);
    expect(currentWindow(at("2026-12-18T21:00:00Z"), KST, night)).toBeNull();
  });
  it("같은 날 끝나는 시간대", () => {
    const day = { windowStart: "09:00", windowEnd: "17:00", weekdays: [0, 1, 2, 3, 4, 5, 6] };
    expect(currentWindow(at("2026-12-17T10:00:00Z"), "UTC", day)).toEqual({
      start: at("2026-12-17T09:00:00Z"), end: at("2026-12-17T17:00:00Z"), weekday: 4,
    });
  });
  it("서버 시계의 날짜가 아니라 기준 시간대의 날짜로 요일을 센다", () => {
    // UTC로는 12-16(수) 17:00, KST로는 12-17(목) 02:00
    const thu = { windowStart: "01:00", windowEnd: "05:00", weekdays: [4] };
    expect(currentWindow(at("2026-12-16T17:00:00Z"), KST, thu)).toEqual({
      start: at("2026-12-16T16:00:00Z"), end: at("2026-12-16T20:00:00Z"), weekday: 4,
    });
  });
  it("서머타임이 바뀌는 밤에도 벽시계 시각을 따른다", () => {
    // 뉴욕 2026-03-07(토) 22:00 EST ~ 03-08(일) 06:00 EDT
    const sat = { windowStart: "22:00", windowEnd: "06:00", weekdays: [6] };
    expect(currentWindow(at("2026-03-08T07:30:00Z"), "America/New_York", sat)).toEqual({
      start: at("2026-03-08T03:00:00Z"), end: at("2026-03-08T10:00:00Z"), weekday: 6,
    });
  });
  it("시작과 끝이 같거나, 시각이 틀렸거나, 요일이 없으면 시간대가 없다", () => {
    const now = at("2026-12-18T15:30:00Z");
    expect(currentWindow(now, KST, { ...night, windowEnd: "22:00" })).toBeNull();
    expect(currentWindow(now, KST, { ...night, windowStart: "25:00" })).toBeNull();
    expect(currentWindow(now, KST, { ...night, weekdays: [] })).toBeNull();
    expect(nextWindowStart(now, KST, { ...night, windowEnd: "22:00" })).toBeNull();
    expect(nextWindowStart(now, KST, { ...night, weekdays: [] })).toBeNull();
  });
});

describe("nextWindowStart", () => {
  it("오늘 밤 시작이 아직 안 왔으면 그 시각", () => {
    expect(nextWindowStart(at("2026-12-18T12:59:59Z"), KST, night)).toEqual(at("2026-12-18T13:00:00Z"));
  });
  it("시간대 안에서는 그다음 시간대의 시작. 꺼진 요일은 건너뛴다", () => {
    // 금요일 밤 시간대 안 → 토·일은 꺼져 있으니 12-21(월) 22:00 KST
    expect(nextWindowStart(at("2026-12-18T15:30:00Z"), KST, night)).toEqual(at("2026-12-21T13:00:00Z"));
  });
});
```

- [ ] **Step 2: 실패를 본다** — `npx vitest run tests/eval-window.test.ts --testTimeout=30000`
- [ ] **Step 3: 세 함수를 만든다.** DB도 `process.env`도 읽지 않는다.
- [ ] **Step 4: 통과를 본다**, `npx tsc --noEmit`.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 실행 시간대 계산`

### Task 3: 할 일 계산

**Files:**
- Create: `src/lib/eval-constants.ts`, `src/lib/eval-plan.ts`
- Modify: `src/lib/eval-history.ts` (`STALE_MS`를 `eval-constants`에서 가져와 다시 내보낸다. 값과 쓰는 곳은 그대로)
- Test: `tests/eval-plan.test.ts`

**Interfaces:**
- Consumes: `currentWindow`, `EvalWindow` (Task 2).
- Produces:

```ts
// src/lib/eval-constants.ts
export const STALE_MS = 5 * 60_000;
export const RESUME_GAP_MS = 10 * 60_000;

// src/lib/eval-plan.ts
export type PlanSettings = {
  autoRun: boolean; windowStart: string; windowEnd: string; weekdays: number[];
  models: string[]; judgeModel: string | null; concurrency: number;
};
export type PlanSchedule = { spaceId: string; spaceKey: string; enabled: boolean; cadence: "daily" | "weekly"; weekday: number | null };
export type PlanQuestionSet = { id: string; spaceId: string; version: number; sha256: string }; // 스페이스마다 가장 높은 버전 하나
export type PlanRun = {            // 자동 실행만 넘긴다
  id: string; spaceId: string; model: string; judgeModel: string; status: string;
  questionSetId: string | null; startedAt: Date; heartbeatAt: Date;
};
export type PlanJob = {
  kind: "new" | "resume"; runId: string | null; spaceId: string; spaceKey: string;
  model: string; judgeModel: string; concurrency: number; questionSet: PlanQuestionSet;
};
export type Plan = {
  reason: "off" | "outside" | "busy" | "job" | "none";
  window: EvalWindow | null;
  job: PlanJob | null;
  close: { runId: string; status: "partial" | "abandoned" }[]; // 부른 쪽이 DB에 적용할 상태 바꿈
  remaining: number;                                            // 이번 시간대에 남은 일의 수
};
export function planNext(input: {
  now: Date; timeZone: string; settings: PlanSettings; schedules: PlanSchedule[]; questionSets: PlanQuestionSet[];
  runs: PlanRun[];
  lastRunAt: { spaceId: string; model: string; at: Date }[]; // 조합마다 자동 실행의 가장 늦은 소식
  scopeSpaceId?: string | null;
}): Plan;
```

규칙(이 순서대로):

1. `window = currentWindow(now, timeZone, settings)`. 자동 실행이 꺼져 있으면 `reason: "off"`, 시간대 밖이면 `"outside"`. 둘 다 `job: null, close: [], remaining: 0`이고 `"off"`일 때도 `window`는 계산한 값을 돌려준다.
2. `status === "running"`이고 `now - heartbeatAt > STALE_MS`인 실행은 `close`에 `partial`로 넣고, 아래에서는 `partial`로 다룬다.
3. `partial`인 실행마다 조합이 아직 유효한지 본다. 유효하려면 모두 참이어야 한다: 그 스페이스의 주기가 있고 켜져 있다, `settings.models`에 그 모델이 있다, `run.judgeModel === (settings.judgeModel ?? run.model)`, 그 스페이스의 질문 세트가 있고 그 `id`가 `run.questionSetId`와 같다. 아니면 `close`에 `abandoned`로 넣는다(같은 실행이 2번에서 `partial`로 들어갔으면 `abandoned` 하나만 남긴다).
4. 유효한 `partial`은 이어 돌릴 것이다. `heartbeatAt < window.start`이거나 `now - heartbeatAt >= RESUME_GAP_MS`이면 지금 이을 수 있다. 아니면 기다린다(남은 일에는 센다).
5. 새 조합의 후보는 "켜진 주기 × `settings.models`"이고 그 스페이스에 질문 세트가 있어야 한다. `weekly`는 `window.weekday === schedule.weekday`일 때만이다. 그 조합의 자동 실행 가운데 `startedAt >= window.start`이거나 `heartbeatAt >= window.start`인 것이 하나라도 있으면(상태가 무엇이든) 이미 시도한 것이라 뺀다. 4번의 이어 돌릴 것(유효한 `partial`)이 있는 조합도 뺀다(이어 돌리기로 이미 세었다).
6. `scopeSpaceId`가 있으면 이어 돌릴 것, 새 후보, `close`를 그 스페이스의 것만 남긴다.
7. `remaining` = 이어 돌릴 것(기다리는 것 포함) + 새 후보의 수.
8. 소식이 끊기지 않은 `running`이 하나라도 있으면(스페이스가 무엇이든) `reason: "busy"`, `job: null`.
9. 아니면 일 하나를 고른다. 지금 이을 수 있는 것 가운데 `startedAt`이 가장 이른 것(같으면 `id` 순). 없으면 새 후보 가운데 `lastRunAt`이 없는 것 먼저, 그다음 `at`이 이른 것, 같으면 `spaceKey`, `model`의 코드 포인트 순. 고른 것이 있으면 `"job"`, 없으면 `"none"`.

일의 값: 새 조합은 `kind: "new", runId: null`, 이어 돌리기는 `kind: "resume", runId: run.id, model: run.model`. `judgeModel`은 `settings.judgeModel ?? model`, `concurrency`는 `settings.concurrency`, `questionSet`은 그 스페이스의 것.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
import { describe, expect, it } from "vitest";
import { planNext, type PlanRun } from "@/lib/eval-plan";

const at = (iso: string) => new Date(iso);
// 시간대: 2026-12-18(금) 22:00 ~ 12-19 06:00 KST = 13:00Z ~ 21:00Z. 지금은 그 안(15:00Z).
const NOW = at("2026-12-18T15:00:00Z");
const qs1 = { id: "qs1", spaceId: "s1", version: 2, sha256: "a".repeat(64) };
const qs2 = { id: "qs2", spaceId: "s2", version: 1, sha256: "b".repeat(64) };
const base = () => ({
  now: NOW, timeZone: "Asia/Seoul",
  settings: { autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [0, 1, 2, 3, 4, 5, 6], models: ["m-a", "m-b"], judgeModel: null as string | null, concurrency: 4 },
  schedules: [
    { spaceId: "s1", spaceKey: "alpha", enabled: true, cadence: "daily" as const, weekday: null as number | null },
    { spaceId: "s2", spaceKey: "beta", enabled: true, cadence: "weekly" as const, weekday: 5 as number | null },
  ],
  questionSets: [qs1, qs2], runs: [] as PlanRun[], lastRunAt: [] as { spaceId: string; model: string; at: Date }[],
});
const run = (over: Partial<PlanRun>): PlanRun => ({
  id: "r1", spaceId: "s1", model: "m-a", judgeModel: "m-a", status: "running", questionSetId: "qs1",
  startedAt: at("2026-12-18T14:00:00Z"), heartbeatAt: at("2026-12-18T14:58:00Z"), ...over,
});

describe("planNext", () => {
  it("아무것도 안 돌았으면 스페이스 키, 모델 순으로 첫 조합", () => {
    const p = planNext(base());
    expect(p.reason).toBe("job");
    expect(p.window).toEqual({ start: at("2026-12-18T13:00:00Z"), end: at("2026-12-18T21:00:00Z"), weekday: 5 });
    expect(p.job).toEqual({ kind: "new", runId: null, spaceId: "s1", spaceKey: "alpha", model: "m-a", judgeModel: "m-a", concurrency: 4, questionSet: qs1 });
    expect(p.remaining).toBe(4);
    expect(p.close).toEqual([]);
  });
  it("자동 실행이 꺼져 있으면 할 일이 없다", () => {
    const i = base(); i.settings.autoRun = false;
    expect(planNext(i)).toMatchObject({ reason: "off", job: null, remaining: 0, close: [] });
  });
  it("시간대 밖이면 할 일이 없다", () => {
    expect(planNext({ ...base(), now: at("2026-12-18T12:00:00Z") })).toMatchObject({ reason: "outside", window: null, job: null, remaining: 0 });
  });
  it("매주는 정한 요일에 시작한 시간대에서만", () => {
    const i = base(); i.schedules[1].weekday = 1;
    const p = planNext(i);
    expect(p.remaining).toBe(2);
    expect(p.job?.spaceKey).toBe("alpha");
  });
  it("꺼진 스페이스와 질문 세트가 없는 스페이스는 후보가 아니다", () => {
    const i = base(); i.schedules[0].enabled = false; i.questionSets = [qs1];
    expect(planNext(i)).toMatchObject({ reason: "none", job: null, remaining: 0 });
  });
  it("채점 모델과 동시 수는 설정 값을 쓴다", () => {
    const i = base(); i.settings.judgeModel = "j-1"; i.settings.concurrency = 2;
    expect(planNext(i).job).toMatchObject({ judgeModel: "j-1", concurrency: 2 });
  });
  it("도는 중인 실행이 있으면 한 번에 하나", () => {
    const p = planNext({ ...base(), runs: [run({})] });
    expect(p).toMatchObject({ reason: "busy", job: null, close: [] });
    expect(p.remaining).toBe(3);
  });
  it("소식이 10분 끊긴 실행은 덜 풀림으로 바꾸고 같은 줄을 잇는다", () => {
    const p = planNext({ ...base(), runs: [run({ heartbeatAt: at("2026-12-18T14:50:00Z") })] });
    expect(p.close).toEqual([{ runId: "r1", status: "partial" }]);
    expect(p.job).toMatchObject({ kind: "resume", runId: "r1", spaceKey: "alpha", model: "m-a", questionSet: qs1 });
    expect(p.remaining).toBe(4);
  });
  it("소식이 6분 끊긴 실행은 덜 풀림으로 바꾸되 아직 잇지 않고, 같은 조합을 새로 시작하지도 않는다", () => {
    const p = planNext({ ...base(), runs: [run({ heartbeatAt: at("2026-12-18T14:54:00Z") })] });
    expect(p.close).toEqual([{ runId: "r1", status: "partial" }]);
    expect(p.job).toMatchObject({ kind: "new", spaceKey: "alpha", model: "m-b" });
    expect(p.remaining).toBe(4);
  });
  it("앞 시간대에서 덜 풀린 실행이 새 조합보다 먼저다", () => {
    const left = run({ id: "r0", spaceId: "s2", status: "partial", questionSetId: "qs2", startedAt: at("2026-12-17T14:00:00Z"), heartbeatAt: at("2026-12-17T21:00:00Z") });
    const p = planNext({ ...base(), runs: [left] });
    expect(p.job).toMatchObject({ kind: "resume", runId: "r0", spaceKey: "beta", model: "m-a", questionSet: qs2 });
    expect(p.close).toEqual([]);
    expect(p.remaining).toBe(4); // 이어 돌릴 것 1 + 새 조합 3(beta × m-a는 두 번 세지 않는다)
  });
  it.each([
    ["설정에서 빠진 모델", { model: "m-old", judgeModel: "m-old" }, (i: ReturnType<typeof base>) => i],
    ["새로 올라온 질문 세트", { questionSetId: "qs0" }, (i: ReturnType<typeof base>) => i],
    ["바뀐 채점 모델", {}, (i: ReturnType<typeof base>) => { i.settings.judgeModel = "j-new"; return i; }],
    ["꺼진 스페이스", {}, (i: ReturnType<typeof base>) => { i.schedules[0].enabled = false; return i; }],
  ])("%s의 덜 풀린 실행은 잇지 않고 닫는다", (_name, over, change) => {
    const left = run({ status: "partial", startedAt: at("2026-12-17T14:00:00Z"), heartbeatAt: at("2026-12-17T21:00:00Z"), ...over });
    const p = planNext({ ...change(base()), runs: [left] });
    expect(p.close).toEqual([{ runId: "r1", status: "abandoned" }]);
    expect(p.job?.kind === "resume").toBe(false);
  });
  it("실패한 조합은 같은 시간대에 다시 시작하지 않는다", () => {
    const failed = run({ status: "failed", heartbeatAt: at("2026-12-18T14:01:00Z") });
    const p = planNext({ ...base(), runs: [failed] });
    expect(p.job).toMatchObject({ kind: "new", spaceKey: "alpha", model: "m-b" });
    expect(p.remaining).toBe(3);
  });
  it("앞 시간대에 시작해 오늘 이어서 끝낸 조합도 오늘 시도한 것이다", () => {
    const done = run({ status: "done", startedAt: at("2026-12-17T14:00:00Z"), heartbeatAt: at("2026-12-18T14:30:00Z") });
    expect(planNext({ ...base(), runs: [done] }).job).toMatchObject({ spaceKey: "alpha", model: "m-b" });
  });
  it("오래 못 돈 조합이 먼저, 한 번도 안 돈 조합이 맨 앞", () => {
    const i = base(); i.schedules = [i.schedules[0]];
    i.lastRunAt = [{ spaceId: "s1", model: "m-a", at: at("2026-12-17T15:00:00Z") }, { spaceId: "s1", model: "m-b", at: at("2026-12-16T15:00:00Z") }];
    expect(planNext(i).job?.model).toBe("m-b");
    i.lastRunAt = [{ spaceId: "s1", model: "m-a", at: at("2026-12-17T15:00:00Z") }];
    expect(planNext(i).job?.model).toBe("m-b");
  });
  it("스페이스 하나로 한정되면 그 스페이스의 일만 주지만, 다른 스페이스가 도는 중이면 기다린다", () => {
    expect(planNext({ ...base(), scopeSpaceId: "s2" })).toMatchObject({ reason: "job", remaining: 2, job: { spaceKey: "beta", model: "m-a" } });
    expect(planNext({ ...base(), scopeSpaceId: "s2", runs: [run({})] })).toMatchObject({ reason: "busy", job: null, remaining: 2 });
  });
  it("한정된 토큰은 다른 스페이스의 실행을 닫지 않는다", () => {
    const stale = run({ heartbeatAt: at("2026-12-18T14:50:00Z") });
    expect(planNext({ ...base(), scopeSpaceId: "s2", runs: [stale] }).close).toEqual([]);
  });
});
```

- [ ] **Step 2: 실패를 본다** — `npx vitest run tests/eval-plan.test.ts --testTimeout=30000`
- [ ] **Step 3: `eval-constants.ts`와 `planNext`를 만든다.** `eval-plan.ts`는 DB를 가져오지 않는다. `eval-history.ts`는 `export { STALE_MS } from "@/lib/eval-constants"`로 바꾼다.
- [ ] **Step 4: 통과를 본다** — 이 파일과 `tests/eval-history.test.ts`, `tests/eval-page.test.tsx`, `npx tsc --noEmit`.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 할 일 계산`

### Task 4: 표와 설정·주기·질문 세트 저장

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261217010000_eval_schedule/migration.sql`, `src/lib/eval-settings.ts`
- Test: `tests/eval-settings.test.ts`

**Interfaces:**
- Consumes: `checkQuestionSet` (Task 1).
- Produces (스키마):

```prisma
model EvalSettings {
  id           String    @id                      // 늘 "default"
  autoRun      Boolean   @default(false)
  windowStart  String    @default("22:00")
  windowEnd    String    @default("06:00")
  weekdays     Int[]     @default([0, 1, 2, 3, 4, 5, 6])
  models       String[]  @default([])
  judgeModel   String?
  concurrency  Int       @default(4)
  runnerSeenAt DateTime?
}

model EvalSpaceSchedule {
  spaceId   String   @id
  space     Space    @relation(fields: [spaceId], references: [id], onDelete: Cascade)
  enabled   Boolean  @default(false)
  cadence   String   @default("daily")            // daily | weekly
  weekday   Int?                                   // weekly일 때 0=일 … 6=토
  updatedAt DateTime @updatedAt
}

model EvalQuestionSet {
  id             String    @id @default(cuid())
  spaceId        String
  space          Space     @relation(fields: [spaceId], references: [id], onDelete: Cascade)
  version        Int
  content        String                            // 올린 글자 그대로
  sha256         String
  questionCount  Int
  uploadedById   String
  uploadedByName String
  createdAt      DateTime  @default(now())
  runs           EvalRun[]

  @@unique([spaceId, version])
}
```

`EvalRun`에 더한다: `questionSetId String?`, `questionSet EvalQuestionSet? @relation(fields: [questionSetId], references: [id], onDelete: SetNull)`, `questionSetVersion Int?`, `@@index([trigger, status])`. `Space`에는 역방향 관계 줄 둘(`evalSchedule EvalSpaceSchedule?`, `evalQuestionSets EvalQuestionSet[]`)만 더한다.

- Produces (`src/lib/eval-settings.ts`):

```ts
export type EvalSettingsValue = {
  autoRun: boolean; windowStart: string; windowEnd: string; weekdays: number[];
  models: string[]; judgeModel: string | null; concurrency: number;
};
export const DEFAULT_EVAL_SETTINGS: EvalSettingsValue; // 꺼짐, 22:00~06:00, 요일 0~6, 모델 없음, 채점 모델 null, 4
export const MODEL_NAME_MAX = 200;
export const MODELS_MAX = 20;
export const CONCURRENCY_MAX = 16;
export type ScheduleValue = { enabled: boolean; cadence: "daily" | "weekly"; weekday: number | null };
export type FormResult<T> = { ok: true; value: T } | { ok: false; error: string };

// 폼 칸 이름: autoRun("on"), windowStart, windowEnd, weekday(여러 개, "0"~"6"), models(쉼표로 여러 개), judgeModel, concurrency
export function parseSettingsForm(form: FormData): FormResult<EvalSettingsValue>;
// 폼 칸 이름: enabled("on"), cadence("daily"|"weekly"), weekday("0"~"6")
export function parseScheduleForm(form: FormData): FormResult<ScheduleValue>;

export async function getEvalSettings(): Promise<EvalSettingsValue & { runnerSeenAt: Date | null }>; // 줄이 없으면 기본값
export async function saveEvalSettings(value: EvalSettingsValue): Promise<void>;                     // id "default"로 upsert. runnerSeenAt은 건드리지 않는다
export type ScheduleRow = ScheduleValue & {
  spaceId: string; spaceKey: string; spaceName: string;
  questionSet: { id: string; version: number; questionCount: number; sha256: string; createdAt: Date };
};
export async function listSchedules(): Promise<ScheduleRow[]>;  // 질문 세트가 있는 스페이스마다 한 줄, 스페이스 키 순. 주기 줄이 없으면 꺼짐·매일
export async function saveSchedule(spaceId: string, value: ScheduleValue): Promise<boolean>; // 질문 세트가 없는 스페이스면 저장하지 않고 false
export async function saveQuestionSet(p: { spaceKey: string; text: string; byUserId: string }):
  Promise<{ ok: true; version: number; questionCount: number } | { ok: false; errors: string[] }>;
export async function getQuestionSet(id: string): Promise<
  { id: string; spaceId: string; spaceKey: string; version: number; sha256: string; questionCount: number; content: string } | null>;
```

검증의 문구(그대로 쓴다):

| 경우 | `error` |
|---|---|
| 시작이나 끝이 `HH:MM`이 아님 | `실행 시간대의 시작과 끝은 HH:MM(00:00~23:59) 형식이어야 합니다.` |
| 시작과 끝이 같음 | `실행 시간대의 시작과 끝이 같을 수 없습니다.` |
| 요일 값이 0~6의 정수가 아님 | `요일 값이 올바르지 않습니다.` |
| 켰는데 요일이 없음 | `자동 실행을 켜려면 요일을 하나 이상 고르세요.` |
| 모델 이름이 200자를 넘음 | `모델 이름은 200자까지입니다.` |
| 모델이 20개를 넘음 | `답 모델은 20개까지입니다.` |
| 켰는데 답 모델이 없음 | `자동 실행을 켜려면 답 모델을 하나 이상 적으세요.` |
| 동시 수가 1~16의 정수가 아님 | `동시에 푸는 수는 1~16의 정수여야 합니다.` |
| 주기가 둘 중 하나가 아님 | `주기는 매일 또는 매주여야 합니다.` |
| 매주인데 요일이 없거나 틀림 | `매주로 하려면 요일을 고르세요.` |

모델 이름은 쉼표로 나눠 앞뒤 공백을 떼고, 빈 것은 버리고, 처음 나온 순서를 지키며 겹친 것을 뺀다. 이름 안의 `/`와 빈칸은 그대로 둔다. `\u0000`은 지운다. 요일은 오름차순으로 겹침 없이 둔다. 채점 모델은 비면 `null`이다. 매일이면 `weekday`는 `null`이다.

`saveQuestionSet`: 스페이스를 키로 찾는다(없으면 `["스페이스가 없습니다: <키>"]`). `checkQuestionSet`의 이유는 그대로 돌려준다. 그 스페이스의 가장 높은 버전과 해시가 같으면 저장하지 않고 `["지금 올라와 있는 질문 세트(버전 N)와 내용이 같습니다."]`. 아니면 한 트랜잭션에서 버전을 하나 올려 만들고, 주기 줄이 없으면 꺼진 채(매일)로 만든다. 올린 사람의 이름(`uploadedByName`)은 `User`의 `name`, 비어 있으면 `username`, 그것도 없으면 사용자 id를 그때의 글자로 적어 둔다. 버전이 겹쳐 `P2002`가 나면 `["방금 같은 스페이스에 다른 질문 세트가 올라왔습니다. 다시 올려 주세요."]`.

- [ ] **Step 1: 스키마를 고치고 마이그레이션 SQL을 뽑는다.** 고치기 전 스키마를 `git show HEAD:prisma/schema.prisma`로 임시 파일에 두고, `DATABASE_URL=postgresql://x:x@localhost:1/x npx prisma migrate diff --from-schema-datamodel <임시 파일> --to-schema-datamodel prisma/schema.prisma --script`의 출력을 `migration.sql`로 둔다. 파일에는 `CREATE TABLE` 셋, `ALTER TABLE "EvalRun" ADD COLUMN` 둘, 인덱스, 외래 키만 있어야 한다. `DROP`이나 다른 표의 `ALTER`가 나오면 스키마를 잘못 고친 것이다. `npx prisma validate`, `npx prisma generate`.
- [ ] **Step 2: 실패하는 테스트를 쓴다** (`tests/eval-settings.test.ts`, `@/lib/db`는 1단계 `tests/eval-api.test.ts`처럼 `vi.hoisted` 가짜로 바꾼다)

```ts
const form = (entries: [string, string][]) => { const f = new FormData(); for (const [k, v] of entries) f.append(k, v); return f; };
const good: [string, string][] = [["autoRun", "on"], ["windowStart", "22:00"], ["windowEnd", "06:00"],
  ["weekday", "5"], ["weekday", "1"], ["weekday", "1"], ["models", " m-a , org/m b ,, m-a "], ["judgeModel", " "], ["concurrency", "4"]];

it("폼을 설정 값으로 읽는다", () => {
  expect(parseSettingsForm(form(good))).toEqual({ ok: true, value: {
    autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 5], models: ["m-a", "org/m b"], judgeModel: null, concurrency: 4,
  } });
});
it("꺼 둘 때는 모델과 요일이 없어도 저장된다", () => {
  const off = good.filter(([k]) => !["autoRun", "weekday", "models"].includes(k));
  expect(parseSettingsForm(form([...off, ["models", ""]]))).toMatchObject({ ok: true, value: { autoRun: false, weekdays: [], models: [] } });
});
it.each([
  [[["windowStart", "9:00"]], "실행 시간대의 시작과 끝은 HH:MM(00:00~23:59) 형식이어야 합니다."],
  [[["windowEnd", "22:00"]], "실행 시간대의 시작과 끝이 같을 수 없습니다."],
  [[["weekday", "7"]], "요일 값이 올바르지 않습니다."],
  [[["models", "x".repeat(201)]], "모델 이름은 200자까지입니다."],
  [[["models", Array.from({ length: 21 }, (_, i) => `m${i}`).join(",")]], "답 모델은 20개까지입니다."],
  [[["models", " , "]], "자동 실행을 켜려면 답 모델을 하나 이상 적으세요."],
  [[["concurrency", "0"]], "동시에 푸는 수는 1~16의 정수여야 합니다."],
  [[["concurrency", "17"]], "동시에 푸는 수는 1~16의 정수여야 합니다."],
  [[["concurrency", "2.5"]], "동시에 푸는 수는 1~16의 정수여야 합니다."],
] as [[string, string][], string][])("틀린 값은 이유와 함께 거절한다: %j", (change, error) => {
  const keys = new Set(change.map(([k]) => k));
  const entries = [...good.filter(([k]) => !keys.has(k) || (k === "weekday" && change[0][0] === "weekday")), ...change];
  expect(parseSettingsForm(form(entries))).toEqual({ ok: false, error });
});
it("켰는데 요일이 없으면 거절한다", () => {
  expect(parseSettingsForm(form(good.filter(([k]) => k !== "weekday")))).toEqual({ ok: false, error: "자동 실행을 켜려면 요일을 하나 이상 고르세요." });
});
it("모델 이름의 \\u0000은 지운다", () => {
  const out = parseSettingsForm(form([...good.filter(([k]) => k !== "models"), ["models", "m\u0000-a"]]));
  expect(out).toMatchObject({ ok: true, value: { models: ["m-a"] } });
});
it("주기 폼", () => {
  expect(parseScheduleForm(form([["enabled", "on"], ["cadence", "weekly"], ["weekday", "3"]]))).toEqual({ ok: true, value: { enabled: true, cadence: "weekly", weekday: 3 } });
  expect(parseScheduleForm(form([["cadence", "daily"], ["weekday", "3"]]))).toEqual({ ok: true, value: { enabled: false, cadence: "daily", weekday: null } });
  expect(parseScheduleForm(form([["cadence", "monthly"]]))).toEqual({ ok: false, error: "주기는 매일 또는 매주여야 합니다." });
  expect(parseScheduleForm(form([["cadence", "weekly"]]))).toEqual({ ok: false, error: "매주로 하려면 요일을 고르세요." });
});
```

DB를 쓰는 함수의 테스트(가짜 `prisma`로):

| 테스트 | 기대 |
|---|---|
| 설정 줄이 없다 | `getEvalSettings()`가 `{ ...DEFAULT_EVAL_SETTINGS, runnerSeenAt: null }` |
| `saveEvalSettings(value)` | `evalSettings.upsert`의 `where`가 `{ id: "default" }`이고 `create`·`update` 어디에도 `runnerSeenAt`이 없다 |
| 질문 세트를 처음 올린다 | `{ ok: true, version: 1, questionCount: <예시 파일의 문항 수> }`. `create`의 `data`가 `content`(올린 글자 그대로), `sha256`, `version: 1`, `uploadedById: "u1"`, `uploadedByName: "홍길동"`(가짜 `user.findUnique`가 준 이름)을 품는다. 주기 줄이 없으면 `enabled: false, cadence: "daily"`로 만든다 |
| 같은 스페이스에 다른 내용을 다시 올린다(가장 높은 버전 3) | `version: 4` |
| 가장 높은 버전과 같은 내용 | `{ ok: false, errors: ["지금 올라와 있는 질문 세트(버전 3)와 내용이 같습니다."] }`, `create`를 부르지 않는다 |
| 없는 스페이스 키 `nope` | `{ ok: false, errors: ["스페이스가 없습니다: nope"] }` |
| 파일의 스페이스 키가 다르다 | `checkQuestionSet`의 이유 그대로, `create`를 부르지 않는다 |
| `create`가 `P2002`로 던진다 | `{ ok: false, errors: ["방금 같은 스페이스에 다른 질문 세트가 올라왔습니다. 다시 올려 주세요."] }` |
| 질문 세트가 없는 스페이스에 `saveSchedule` | `false`, upsert를 부르지 않는다 |
| `listSchedules()` — 세트가 있는 스페이스 둘, 한쪽만 주기 줄이 있다 | 두 줄, 스페이스 키 순. 주기 줄이 없는 쪽은 `enabled: false, cadence: "daily", weekday: null`. `questionSet`은 그 스페이스의 가장 높은 버전 |

- [ ] **Step 3: 실패를 본다** — `npx vitest run tests/eval-settings.test.ts --testTimeout=30000`
- [ ] **Step 4: `eval-settings.ts`를 만든다.**
- [ ] **Step 5: 통과를 본다** — 위키 테스트 전체와 `npx tsc --noEmit`.
- [ ] **Step 6: 커밋** — `답변 측정 2단계: 설정·주기·질문 세트 표와 저장`

### Task 5: 측정 API — 할 일 묻기, 질문 세트 받기, 자동 실행 시작, 중단 알림

**Files:**
- Create: `src/lib/eval-next.ts`, `src/app/api/eval/next/route.ts`, `src/app/api/eval/question-sets/[id]/route.ts`, `src/app/api/eval/runs/[id]/abandon/route.ts`
- Modify: `src/lib/eval-input.ts`, `src/lib/eval-store.ts`, `src/lib/eval-history.ts`, `scripts/wiki-eval/tests/fixtures/publish-contract.json`
- Test: `tests/eval-next.test.ts`, `tests/eval-api.test.ts`, `tests/eval-input.test.ts`, `tests/eval-history.test.ts`

**Interfaces:**
- Consumes: `planNext`와 그 타입들(Task 3), `getEvalSettings`, `getQuestionSet`(Task 4), `requireEvalActor`, `canTouchSpace`, `evalServerError`, `evalTimeZone`(1단계).
- Produces:

```ts
// src/lib/eval-input.ts
export type RunStart = { /* 1단계의 칸 */ trigger: "manual" | "auto"; questionSetId: string | null };
export function parseAbandon(body: unknown): { reason: string }; // reason: 다듬고 1~500자(넘으면 400)

// src/lib/eval-store.ts
export async function abandonRun(actor: ApiActor, id: string, reason: string, now?: Date): Promise<Outcome<{}>>;

// src/lib/eval-next.ts
export type NextAnswer = {
  job: null | {
    kind: "new" | "resume"; runId: string | null; space: string; model: string; judgeModel: string; concurrency: number;
    questionSet: { id: string; version: number; sha256: string };
  };
  windowEnd: string | null;                             // ISO. 시간대 밖이면 null
  reason: "off" | "outside" | "busy" | "job" | "none";
};
export async function loadPlan(now: Date, scopeSpaceId: string | null): Promise<Plan>; // DB를 읽어 planNext를 부른다. 아무것도 쓰지 않는다
export async function answerNext(actor: ApiActor, now?: Date): Promise<NextAnswer>;    // loadPlan + 상태 바꿈 적용 + 실행기 응답 시각
```

API의 모양:

| 길 | 응답 |
|---|---|
| `GET /api/eval/next` | 200 `NextAnswer`. 인증·권한은 1단계와 같다(401, 403) |
| `GET /api/eval/question-sets/<id>` | 200 `{ id, space, version, sha256, questionCount, content }`. 없으면 404 `{ "error": "질문 세트가 없습니다." }`. 다른 스페이스로 한정된 토큰은 403 |
| `POST /api/eval/runs` (`trigger: "auto"`) | 201 `{ id }`(같은 key로 다시 부르면 200). 아래의 409들 |
| `POST /api/eval/runs/<id>/abandon` | 본문 `{ "reason": "…" }` → 200 `{ "ok": true }`. 없는 실행 404, 다른 스페이스로 한정된 토큰 403 |

`parseRunStart`: `trigger`가 `"auto"`면 `questionSetId`(글자, 1~100자)가 있어야 한다(없으면 400 `자동 실행에는 questionSetId가 필요합니다.`). `"manual"`이면 `questionSetId`가 있으면 안 된다(400 `명령 실행에는 questionSetId를 쓰지 않습니다.`). 그 밖의 `trigger`는 지금처럼 400이다.

`openRun`에서 `trigger`가 `"auto"`일 때(명령 실행의 길은 그대로다):

- 질문 세트를 찾는다. 없으면 404 `질문 세트가 없습니다.` 그 스페이스의 것이 아니면 409 `질문 세트가 이 스페이스의 것이 아닙니다.` 해시가 `questionSha256`과 다르면 409 `질문 세트의 내용이 다릅니다.`
- 같은 key의 줄이 이미 있으면 1단계처럼 다시 연다.
- 새로 만들 때는 한 트랜잭션에서 먼저 `SELECT pg_advisory_xact_lock(7420117)`을 `$executeRaw`로 잡고, `trigger: "auto"`이고 `status: "running"`이며 `heartbeatAt`이 `now - STALE_MS`보다 뒤인 **다른** 줄이 있으면 409 `다른 자동 실행이 도는 중입니다.` 없으면 `questionSetId`와 `questionSetVersion`을 넣어 만든다. 같은 key를 다시 열 때도 다른 자동 실행이 도는 중이면 같은 409다.

`abandonRun`: `status`가 `running`이나 `partial`인 줄만 `status: "abandoned", failure: reason, finishedAt: now`로 바꾼다(`heartbeatAt`은 건드리지 않는다 — 건드리면 폴더를 잃고 닫힌 앞 시간대의 실행이 "이 시간대에 시도한 것"으로 세어져 그 조합이 다시 돌지 않는다)(`updateMany`로 가려서). 요약, 점수표, 틀린 답은 건드리지 않는다. 이미 끝난 실행이어도 200이다.

`answerNext`:

- 읽는 것: 설정, 주기(스페이스 키와 함께), 스페이스마다 가장 높은 버전의 질문 세트, 자동 실행 가운데 `running`·`partial`이거나 시작이나 마지막 소식이 이번 시간대 시작 뒤인 것(시간대 밖이면 `running`·`partial`만), 조합마다 자동 실행의 가장 늦은 `heartbeatAt`. **모든 실행 질의의 `where`에 `trigger: "auto"`가 있어야 한다.**
- `scopeSpaceId`는 `actor.tokenScope?.spaceId ?? null`.
- `plan.close`를 적용한다. `partial`은 `where: { id, trigger: "auto", status: "running" }`, `abandoned`는 `where: { id, trigger: "auto", status: { in: ["running", "partial"] } }`에 `failure: "설정이나 질문 세트가 바뀌어 이어 돌리지 않습니다."`, `finishedAt: now`.
- 설정 줄의 `runnerSeenAt`을 `now`로 적는다(줄이 없으면 기본값으로 만든다).
- `windowEnd`는 자동 실행이 켜져 있고 시간대 안일 때만 `plan.window.end`의 ISO 글자다.

`eval-history.ts`의 `statusLabel`은 `abandoned`를 `중단됨`으로 찍는다.

계약 파일 `publish-contract.json`에 더한다(1단계의 열쇠는 그대로 둔다):

```json
"startAuto": { "…start와 같은 칸…": "", "trigger": "auto", "questionSetId": "qs-1" },
"abandon": { "reason": "실행 폴더가 없어 이어 돌릴 수 없습니다." },
"next": { "job": { "kind": "new", "runId": null, "space": "release-lab", "model": "m-a", "judgeModel": "m-a", "concurrency": 4,
                   "questionSet": { "id": "qs-1", "version": 3, "sha256": "<questionSet.content의 sha256>" } },
          "windowEnd": "2026-12-18T21:00:00.000Z", "reason": "job" },
"nextIdle": { "job": null, "windowEnd": null, "reason": "outside" },
"questionSet": { "id": "qs-1", "space": "release-lab", "version": 3, "sha256": "<content의 sha256>", "questionCount": 1,
                 "content": "{\"space\":\"release-lab\",\"questions\":[{\"id\":\"q1\",\"question\":\"배포 창은 언제인가요?\",\"expect\":\"absent\"}]}" }
```

`startAuto`는 `start`의 칸을 그대로 복사하고 두 칸만 바꾼다. `sha256` 자리는 실제로 계산한 값을 적는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다.**

`tests/eval-input.test.ts`:

| 테스트 | 기대 |
|---|---|
| `parseRunStart(contract.startAuto)` | `trigger: "auto"`, `questionSetId: "qs-1"` |
| `parseRunStart(contract.start)` | `trigger: "manual"`, `questionSetId: null` |
| 자동인데 `questionSetId`가 없다 / 명령인데 있다 | 400, 위의 문구 |
| `parseAbandon(contract.abandon)` | `{ reason: "실행 폴더가 없어 이어 돌릴 수 없습니다." }` |
| `parseAbandon({ reason: "" })`, 501자, 글자가 아님 | 400 |

`tests/eval-api.test.ts` (가짜 `prisma`에 `evalQuestionSet`, `evalSettings`, `evalSpaceSchedule`, `$executeRaw`를 더한다):

| 테스트 | 기대 |
|---|---|
| 자동 실행을 연다 | 201. `create`의 `data`가 `trigger: "auto"`, `questionSetId: "qs-1"`, `questionSetVersion: 3`을 품는다. `$executeRaw`를 한 번 불렀다 |
| 다른 자동 실행이 도는 중(소식 1분 전) | 409 `다른 자동 실행이 도는 중입니다.`, `create`를 부르지 않는다 |
| 다른 자동 실행의 소식이 6분 전 | 201 |
| 명령 실행은 자동 실행이 도는 중이어도 열린다 | 201, `$executeRaw`를 부르지 않는다 |
| 질문 세트가 없다 / 다른 스페이스의 것 / 해시가 다르다 | 404 / 409 / 409, 위의 문구 |
| `abandon` | 200 `{ ok: true }`. `updateMany`의 `where`가 `{ id: "run-1", status: { in: ["running", "partial"] } }`, `data`가 `status: "abandoned"`, `failure`를 품고 `summary`·`board`는 없다 |
| `abandon` — 없는 실행 / 다른 스페이스로 한정된 토큰 | 404 / 403 |
| `GET question-sets/qs-1` | 200, 본문이 `contract.questionSet`과 같다 |
| `GET question-sets/…` — 없음 / 다른 스페이스로 한정된 토큰 / 토큰 없음 / 전체 관리자가 아님 | 404 / 403 / 401 / 403. 뒤의 둘은 DB를 부르지 않는다 |
| `GET next` — 토큰 없음 / 전체 관리자가 아님 | 401 / 403, DB를 부르지 않는다 |
| `GET next` — 읽기 전용 토큰 | 200 |

`tests/eval-next.test.ts` (가짜 `prisma`, `EVAL_TIME_ZONE`은 `Asia/Seoul`, `now`는 `2026-12-18T15:00:00Z`):

| 테스트 | 기대 |
|---|---|
| 켜진 설정, 주기 하나, 질문 세트 하나, 실행 없음 | 답이 `{ job: { kind: "new", runId: null, space: <키>, model, judgeModel, concurrency, questionSet: { id, version, sha256 } }, windowEnd: "2026-12-18T21:00:00.000Z", reason: "job" }` — 열쇠가 `contract.next`와 같다 |
| 설정 줄이 없다 | `{ job: null, windowEnd: null, reason: "off" }`, 그래도 `runnerSeenAt`을 적는다 |
| 부를 때마다 | `evalSettings.upsert`의 `update`가 `{ runnerSeenAt: now }`뿐이다 |
| 소식이 10분 끊긴 자동 실행이 있다 | `updateMany`를 `where: { id, trigger: "auto", status: "running" }`, `data: { status: "partial" }`로 부르고, 답의 일은 그 실행의 `resume` |
| 설정에서 빠진 모델의 덜 풀린 실행 | `updateMany`의 `data`가 `status: "abandoned"`, 위의 `failure` 문구, `finishedAt: now` |
| 모든 `evalRun.findMany`·`groupBy` | `where.trigger === "auto"` |
| 스페이스 하나로 한정된 토큰 | 그 스페이스의 일만 온다(다른 스페이스의 후보가 더 앞이어도) |
| `loadPlan` | `updateMany`와 `upsert`를 부르지 않는다 |

`tests/eval-history.test.ts`: `statusLabel({ status: "abandoned", … })`가 `중단됨`.

- [ ] **Step 2: 실패를 본다.**
- [ ] **Step 3: 만든다.** 세 경로 모두 1단계 경로와 같은 틀(`requireEvalActor` → 알려진 오류는 그 상태 코드 → 나머지는 `evalServerError`)을 쓴다. `GET` 경로에는 `export const dynamic = "force-dynamic"`을 둔다.
- [ ] **Step 4: 통과를 본다** — 위키 테스트 전체, `npx tsc --noEmit`, `npm run test:wiki-eval`(계약 파일을 고쳤으므로).
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 할 일 묻기·질문 세트·자동 실행 시작·중단 알림 API`

### Task 6: 실행 설정 화면

**Files:**
- Create: `src/actions/eval.ts`, `src/lib/eval-overview.ts`, `src/app/eval/settings/page.tsx`, `src/components/EvalSettings.tsx`, `src/components/EvalQuestionSetForm.tsx`, `src/components/EvalTabs.tsx`
- Test: `tests/eval-actions.test.ts`, `tests/eval-overview.test.ts`, `tests/eval-settings-page.test.tsx`

**Interfaces:**
- Consumes: `parseSettingsForm`, `parseScheduleForm`, `saveEvalSettings`, `saveSchedule`, `saveQuestionSet`, `getEvalSettings`, `listSchedules`(Task 4), `loadPlan`(Task 5), `currentWindow`, `nextWindowStart`(Task 2), `QUESTION_SET_MAX_BYTES`(Task 1), `STALE_MS`, `formatEvalTime`, `evalTimeZone`, `statusLabel`, `historyHref`.
- Produces:

```ts
// src/actions/eval.ts  ("use server")
export async function saveSettingsAction(formData: FormData): Promise<void>;
export async function saveScheduleAction(spaceId: string, formData: FormData): Promise<void>;
export type UploadState = { errors?: string[]; done?: string };
export async function uploadQuestionSetAction(prev: UploadState, formData: FormData): Promise<UploadState>;

// src/lib/eval-overview.ts
export type RunnerState =
  | { kind: "running"; spaceName: string; model: string; done: number; total: number }
  | { kind: "idle" }
  | { kind: "silent"; lastSeenAt: Date | null };
// 도는 중인 자동 실행의 소식이 5분 안이면 running. 아니면 실행기의 마지막 응답이 5분 안이면 idle. 아니면 silent.
export function runnerState(p: { now: Date; runnerSeenAt: Date | null;
  running: { spaceName: string; model: string; done: number; total: number; heartbeatAt: Date } | null }): RunnerState;
export type EvalOverview = {
  runner: RunnerState;
  next: { kind: "off" } | { kind: "inside"; end: Date } | { kind: "at"; start: Date } | { kind: "never" };
  lastAuto: { id: string; spaceKey: string; spaceName: string; model: string; startedAt: Date; label: string } | null;
  remaining: number | null;   // 켜져 있고 시간대 안일 때만 숫자
};
export async function getEvalOverview(now: Date): Promise<EvalOverview>;

// src/components/EvalTabs.tsx
export function EvalTabs({ current }: { current: "history" | "settings" }): JSX.Element;
// src/components/EvalSettings.tsx — 서버 컴포넌트. 훅과 핸들러가 없다
export function EvalSettings(props: { settings: EvalSettingsValue; schedules: ScheduleRow[]; overview: EvalOverview;
  timeZone: string; error: string | null; saved: boolean }): JSX.Element;
```

서버 액션의 동작:

- 셋 다 맨 먼저 `requireSession()`으로 전체 관리자인지 본다. 아니면 `redirect("/denied")`이고 아무것도 저장하지 않는다(`src/actions/groups.ts`의 `requireWikiAdmin`과 같은 방식).
- `saveSettingsAction`: `parseSettingsForm`이 틀리면 `redirect("/eval/settings?error=" + encodeURIComponent(error))`. 맞으면 저장하고 `revalidatePath("/eval/settings")`, `redirect("/eval/settings?saved=1")`.
- `saveScheduleAction`: 같은 방식. `saveSchedule`이 `false`면 `error`는 `질문 세트가 올라온 스페이스만 정할 수 있습니다.` 성공하면 `redirect("/eval/settings?saved=1#spaces")`.
- `uploadQuestionSetAction`: 폼 칸은 `spaceKey`(글자)와 `file`(파일). 스페이스 키가 비면 `{ errors: ["스페이스 키를 적으세요."] }`, 파일이 없거나 비면 `{ errors: ["질문 파일을 고르세요."] }`, `file.size > QUESTION_SET_MAX_BYTES`면 `{ errors: ["질문 파일이 너무 큽니다(800KB까지)."] }`(파일을 읽지 않는다). 아니면 `saveQuestionSet({ spaceKey, text: await file.text(), byUserId: session.userId })`. 이유가 20개를 넘으면 앞의 20개와 `외 N건`을 돌려준다. 성공하면 `revalidatePath("/eval/settings")`, `{ done: "<키> 질문 세트 버전 N을 올렸습니다(M문항)." }`.

화면(`/eval/settings`, 전체 관리자가 아니면 `/denied`). `SettingsPage`의 `section="eval"`, 제목 `답변 측정`, 설명은 `/eval`과 같다. 위에서 아래로:

1. **갈래**: `<EvalTabs current="settings" />`. `nav.tabs` 안에 `Link.tab` 둘(`실행 이력` → `/eval`, `실행 설정` → `/eval/settings`), 지금 것에 `tab--active`와 `aria-current="page"`.
2. **알림**: `error`가 있으면 `div.notice.notice-warn[role=alert]`, `saved`면 `div.notice[role=status]`에 `저장했습니다.`
3. **상태** (`section.settings-section`, 제목 `상태`): `dl` 네 줄.
   - `실행기`: `도는 중: <스페이스 이름> · <모델> · n/m` / `대기 중` / `응답 없음: 마지막 응답 <시각>` / `응답 없음: 아직 응답한 적이 없습니다`
   - `다음 실행`: `자동 실행이 꺼져 있습니다` / `지금 시간대 안 (끝 <시각>)` / `<시각>` / `요일이나 시각이 정해지지 않았습니다`
   - `마지막 자동 실행`: `<시각> · <스페이스 이름> · <모델> · <상태 말>`을 `/eval?run=<id>#run-detail` 링크로. 없으면 `없음`
   - `이번 시간대에 남은 일`: `N개`, 숫자가 아니면 `-`
4. **자동 실행** (제목 `자동 실행`, `form action={saveSettingsAction}`): 칸을 위에서 아래로 쌓는다(`settings-form` 격자는 쓰지 않는다. `flex flex-col gap-4`에 폭 `max-w-xl`).
   - 체크박스 `autoRun` — 글 `자동 실행 켜기`
   - `실행 시간대`: `input[type=time]` 둘(`windowStart`, `windowEnd`)을 한 줄에. 도움말 `끝이 시작보다 이르면 다음 날 끝납니다. 시각은 <기준 시간대> 기준입니다.`
   - `요일`: 체크박스 일곱 개(`name="weekday"`, 값 `0`~`6`, 글 `일 월 화 수 목 금 토`)를 한 줄에. 도움말 `시간대가 시작하는 날의 요일입니다.`
   - `답 모델`: `input.input[name=models]`, 값은 `, `로 이은 모델 이름. 도움말 `쉼표로 여러 개 적습니다. 스페이스마다 모델별로 한 번씩 잽니다.`
   - `채점 모델`: `input.input[name=judgeModel]`. 도움말 `비우면 답 모델이 채점도 합니다.`
   - `동시에 푸는 수`: `input.input[type=number][name=concurrency][min=1][max=16]`
   - `button.btn.btn-primary` — `저장`
5. **대상 스페이스** (`section#spaces`, 제목 `대상 스페이스`): 표 `dtable settings-table eval-table`. 칸은 `스페이스`(이름과 키), `질문 세트`(`버전 N · M문항 · <올린 날>`), `주기`(`select[name=cadence]`: 매일/매주, `select[name=weekday]`: 일~토), `돌리기`(체크박스 `enabled`), 마지막 칸에 `저장` 버튼. 줄마다 폼 하나를 마지막 칸에 두고(`<form id="schedule-<spaceId>" action={saveScheduleAction.bind(null, spaceId)}>`), 다른 칸의 입력은 `form="schedule-<spaceId>"`로 잇는다. 줄이 없으면 `p.muted` — `질문 세트가 올라온 스페이스가 없습니다. 아래에서 질문 세트를 올리세요.`
6. **질문 세트 올리기** (제목 `질문 세트 올리기`): `<EvalQuestionSetForm />`(`"use client"`, `useActionState(uploadQuestionSetAction, {})`). 칸은 `스페이스 키`(`input.input[name=spaceKey]`), `질문 파일`(`input[type=file][name=file][accept=".json,application/json"]`), `button.btn` — `올리기`. `errors`는 `div.notice.notice-warn[role=alert]` 안의 목록으로, `done`은 `div.notice[role=status]`로 보인다. 도움말 `형식은 측정 도구의 질문 파일과 같습니다. 같은 스페이스에 다시 올리면 버전이 하나 오릅니다.`
7. 맨 아래 `p.muted` — `시각은 <기준 시간대> 기준입니다.`

- [ ] **Step 1: 실패하는 테스트를 쓴다.**

`tests/eval-overview.test.ts` (`runnerState`, 지금은 `2026-12-18T15:00:00Z`):

| 넣는 것 | 기대 |
|---|---|
| 도는 중인 실행의 소식 1분 전, 실행기 응답 30분 전 | `{ kind: "running", spaceName, model, done, total }` |
| 도는 중인 실행의 소식 6분 전, 실행기 응답 1분 전 | `{ kind: "idle" }` |
| 도는 중 없음, 실행기 응답 4분 59초 전 | `{ kind: "idle" }` |
| 도는 중 없음, 실행기 응답 5분 1초 전 | `{ kind: "silent", lastSeenAt: <그 시각> }` |
| 도는 중 없음, 응답한 적 없음 | `{ kind: "silent", lastSeenAt: null }` |

`tests/eval-actions.test.ts` (`@/lib/access`, `@/lib/eval-settings`, `next/cache`, `next/navigation`을 가짜로. `redirect`는 던지는 가짜로 둬 그 뒤가 실행되지 않게 한다):

| 테스트 | 기대 |
|---|---|
| 전체 관리자가 아닌 세션으로 세 액션 | `redirect("/denied")`, 저장 함수를 하나도 부르지 않는다 |
| 틀린 설정 폼(시작과 끝이 같음) | `redirect("/eval/settings?error=" + encodeURIComponent("실행 시간대의 시작과 끝이 같을 수 없습니다."))`, `saveEvalSettings`를 부르지 않는다 |
| 맞는 설정 폼 | `saveEvalSettings`를 읽은 값으로 한 번, `revalidatePath("/eval/settings")`, `redirect("/eval/settings?saved=1")` |
| 주기 저장 — `saveSchedule`이 `false` | `error`가 `질문 세트가 올라온 스페이스만 정할 수 있습니다.` |
| 올리기 — 스페이스 키 없음 / 파일 없음 / 큰 파일 | 위의 문구, `saveQuestionSet`을 부르지 않는다 |
| 올리기 — 이유 25개 | `errors`가 21줄이고 마지막이 `외 5건` |
| 올리기 — 성공(버전 2, 33문항, 키 `release-lab`) | `{ done: "release-lab 질문 세트 버전 2를 올렸습니다(33문항)." }`, `saveQuestionSet`이 받은 `text`가 파일의 글자와 같다 |

`tests/eval-settings-page.test.tsx` (`renderToStaticMarkup`으로 `EvalSettings`를 그린다. `EvalQuestionSetForm`은 가짜로 바꾼다):

| 테스트 | 기대 |
|---|---|
| 설정 값이 폼에 들어 있다 | `name="windowStart"`의 값 `22:00`, `name="models"`의 값 `m-a, org/m b`, 켜진 요일의 체크박스만 `checked`, `name="concurrency"`의 값 `4` |
| 상태의 네 가지 실행기 글 | 위 3번의 글자 그대로 |
| 다음 실행의 네 가지 글 | 위 3번의 글자 그대로 |
| 대상 스페이스 두 줄 | 줄마다 `form="schedule-<id>"`를 가진 입력이 셋, 칸마다 `data-label` |
| 대상 스페이스가 없다 | 위 5번의 빈 문구 |
| `error`가 있다 / `saved`다 | `role="alert"`에 그 글 / `role="status"`에 `저장했습니다.` |
| 어디에도 | `지금 돌리기`라는 글자와 `"use client"` 표시(이 컴포넌트 파일)가 없다 |
| 갈래 | `aria-current="page"`가 `실행 설정`에만 있다 |

- [ ] **Step 2: 실패를 본다.**
- [ ] **Step 3: 만든다.** `getEvalOverview`는 `loadPlan(now, null)`의 `window`와 `remaining`, `nextWindowStart`, 가장 최근에 시작한 자동 실행 한 줄을 모은다. DB에 쓰지 않는다.
- [ ] **Step 4: 통과를 본다** — 위키 테스트 전체, `npx tsc --noEmit`.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 실행 설정 화면`

### Task 7: 이력 화면 보완

**Files:**
- Modify: `src/app/eval/page.tsx`, `src/components/EvalHistory.tsx`, `src/lib/eval-history.ts`, `src/lib/eval-constants.ts`, `src/lib/eval-store.ts`
- Test: `tests/eval-page.test.tsx`, `tests/eval-history.test.ts`

**Interfaces:**
- Consumes: `EvalTabs`(Task 6), `getEvalSettings`(Task 4), `ANSWER_RETENTION_DAYS`. 이 상수의 정의는 `src/lib/eval-constants.ts`로 옮기고 `eval-store.ts`는 그것을 다시 내보낸다(값 90, 쓰는 곳 그대로). `eval-history.ts`는 `eval-constants`에서 가져오며 `eval-store`를 가져오지 않는다(화면 쪽 모듈이 상수 하나 때문에 인증 모듈을 끌어오지 않게).
- Produces: `EvalHistory`에 속성 `activeModels: string[]`이 더해진다. `RunRow`에 `questionSetVersion: number | null`이 더해진다. `getRunDetail(id, now = new Date())`.

바꾸는 것:

- 화면 맨 위에 `<EvalTabs current="history" />`. 실행이 하나도 없을 때의 빈 화면에도 나오고, 빈 문구 아래에 `p.muted` — `정해진 시간에 알아서 돌리려면 실행 설정에서 자동 실행을 켜세요.`
- **모델별 최근 점수**: `activeModels`가 비어 있지 않을 때, 거기에 없는 모델의 줄(`tr`)에 `muted`를 단다. 그런 줄이 하나라도 있으면 표 아래에 `p.muted` — `흐린 줄은 지금 설정의 답 모델에 없는 모델입니다.`
- **상세의 머리**: `시작 방식`은 `manual` → `명령`, `auto` → `자동`. `질문`은 버전이 있으면 `버전 3 · 33문항 · <해시 앞 12자>`, 없으면 지금처럼.
- **상태**: `abandoned`는 `중단됨`이고, `실패`처럼 이유(`failure`)가 있으면 같이 보인다.
- **틀린 답**: 표 아래에 `p.muted` — `답이 -인 줄은 답이 없었거나, 90일이 지나 비웠거나, 크기 한도 때문에 싣지 못한 것입니다.`(답이 `-`인 줄이 하나라도 있을 때만)
- **90일**: `getRunDetail`은 실행의 `startedAt`이 `now`보다 90일 넘게 앞이면 틀린 답의 `answer`를 모두 `null`로 돌려준다(DB의 글이 아직 비워지지 않았어도 화면에는 나오지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다.**

| 테스트 | 기대 |
|---|---|
| `activeModels: ["m-a"]`, 점수 줄 `m-a`·`m-old` | `m-old` 줄의 `tr`에만 `muted`, 아래 문구가 있다 |
| `activeModels: []` | `muted`가 붙은 점수 줄이 없고 그 문구도 없다 |
| `trigger: "auto"`, `questionSetVersion: 3` | `자동`과 `버전 3 · 33문항 · ` + 해시 앞 12자 |
| `trigger: "manual"` | `명령`, `버전`이라는 글자가 질문 줄에 없다 |
| 이력 줄 `status: "abandoned"`, `failure: "실행 폴더가 없어 이어 돌릴 수 없습니다."` | `중단됨`과 그 이유 |
| 틀린 답 가운데 `answer: null`이 있다 / 없다 | `-` 안내 문구가 있다 / 없다 |
| 갈래 | `aria-current="page"`가 `실행 이력`에만 있다. 빈 화면에도 갈래와 새 문구가 있다 |
| `getRunDetail` — 시작이 91일 전, DB의 `answer`는 글자 | 모든 `answer`가 `null` |
| `getRunDetail` — 시작이 89일 전 | `answer`가 그대로 |

- [ ] **Step 2: 실패를 본다.**
- [ ] **Step 3: 만든다.** `page.tsx`는 `getEvalSettings()`의 `models`를 `activeModels`로 넘긴다. `EvalHistory`는 여전히 서버 컴포넌트다.
- [ ] **Step 4: 통과를 본다** — 위키 테스트 전체, `npx tsc --noEmit`.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 이력 화면에 갈래·자동 실행·설정에 없는 모델 표시`

### Task 8: 측정 도구 — 자동 실행 올리기, 한 번만 올리기, 멈춤 신호

**Files:**
- Modify: `scripts/wiki-eval/lib/publish.mjs`, `lib/run.mjs`, `lib/check.mjs`, `lib/config.mjs`, `eval.mjs`
- Test: `scripts/wiki-eval/tests/publish.test.mjs`, `tests/run.test.mjs`, `tests/clients.test.mjs`(설정 테스트가 있는 파일)

**Interfaces:**
- Consumes: 계약 파일의 `startAuto`(Task 5).
- Produces:

```js
// publish.mjs
export function startPayload({ key, meta, total, done, trigger = "manual", questionSetId = null });
//   manual이면 1단계와 한 글자도 다르지 않다. auto면 trigger: "auto"와 questionSetId가 들어간다.
export function createPublisher({ /* 1단계의 인자 */, trigger = "manual", questionSetId = null });
//   돌려주는 것에 더해지는 것:
//   finishOnce({ runDir, summary, status }) -> { ok: true } | { ok: false, retryable: boolean, message: string }
//     필요하면 실행 줄을 열고 결과를 꼭 한 번 올린다. 아무 글도 찍지 않고 던지지 않는다.
//   beat()   -> 마지막으로 아는 진행 수를 progress로 다시 보낸다(올린 줄이 없으면 아무것도 안 한다)
//   runId()  -> 서버의 실행 id, 없으면 null
//   finish, start, progress, fail의 동작과 찍는 글은 1단계와 같다.

// run.mjs
export async function runEval({ /* 1단계의 인자 */, shouldStop });
//   shouldStop()이 참이면 끝 시각이 된 것처럼 새 쌍을 꺼내지 않는다. 풀던 쌍은 마무리하고 stopped: true.

// check.mjs
export async function probeToolCalling(llm);            // null(도구 호출이 옴) | { noTools: true } | { error }
export function probeFailureText(model, result);        // "도구 호출을 돌려주지 않았습니다 (m-a)" | "엔드포인트 오류 (…): … (m-a)"

// config.mjs
export function loadServeConfig(env);  // { wikiUrl, mcpUrl, mcpToken, llmBaseUrl, llmKey }
//   EVAL_WIKI_URL, EVAL_LLM_BASE_URL이 꼭 있어야 한다. EVAL_LLM_MODEL과 EVAL_JUDGE_MODEL은 있어도 읽지 않는다.
```

`eval.mjs`의 `run --publish`는 도는 동안 60초마다 `publisher.beat()`를 부른다(`setInterval`에 `unref()`, 끝나면 `clearInterval`). 한 쌍이 오래 걸려도 이력에서 `중단됨`으로 보이지 않게 하기 위해서다.

- [ ] **Step 1: 실패하는 테스트를 쓴다.**

| 테스트 | 기대 |
|---|---|
| `startPayload({ …, trigger: "auto", questionSetId: "qs-1" })` | `contract.startAuto`와 같다 |
| `startPayload({ … })` | `contract.start`와 같다(`questionSetId`라는 열쇠가 없다) |
| `createPublisher({ trigger: "auto", questionSetId: "qs-1" })`의 `start` | 가짜 위키가 받은 본문의 `trigger`가 `auto`, `questionSetId`가 `qs-1` |
| `finishOnce` — 위키가 200 | `{ ok: true }`, 요청은 `/result` 한 번, 찍은 글이 없다 |
| `finishOnce` — 위키가 500 | `{ ok: false, retryable: true, message: "HTTP 500 …" }`, 요청은 한 번(다시 하지 않는다) |
| `finishOnce` — 위키가 400 `{ error: "board.rows이(가) 너무 많습니다." }` | `{ ok: false, retryable: false, message: "HTTP 400 board.rows이(가) 너무 많습니다." }` |
| `finishOnce` — 위키에 닿지 못한다 | `{ ok: false, retryable: true, message: "연결 실패" }`, 토큰이 `message`에 없다 |
| `finishOnce` — 시작을 못 올렸던 경우 | 먼저 `/api/eval/runs`를 열고 그다음 `/result` |
| `beat()` — 진행 `{ done: 3, total: 9 }`를 알린 뒤 `minIntervalMs`가 지나 부른다 | `/progress`가 `{ done: 3, total: 9 }`로 한 번 더 간다 |
| `beat()` — 시작을 올린 적이 없다 | 요청이 없다 |
| `runId()` | 시작 전 `null`, 시작 뒤 `"run-1"` |
| `runEval({ shouldStop })` — 첫 쌍이 끝난 뒤 참 | `stopped: true`, 남은 쌍을 풀지 않았다, `summary.pending > 0` |
| `runEval` — `shouldStop`을 주지 않는다 | 1단계와 같다(있던 테스트가 그대로 통과) |
| `probeToolCalling` — 도구 호출이 온다 / 글만 온다 / 던진다 | `null` / `{ noTools: true }` / `{ error }` |
| `checkSetup` | 있던 테스트가 그대로 통과(찍는 글이 같다) |
| `loadServeConfig` — 값이 다 있다 | 다섯 값. `EVAL_LLM_MODEL`을 줘도 결과에 모델이 없다 |
| `loadServeConfig` — `EVAL_WIKI_URL`이나 `EVAL_LLM_BASE_URL`이 없다 | `ConfigError`, 문제 목록에 그 이름 |

- [ ] **Step 2: 실패를 본다** — `npm run test:wiki-eval`
- [ ] **Step 3: 만든다.**
- [ ] **Step 4: 통과를 본다** — `npm run test:wiki-eval` 전체.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: 자동 실행 올리기와 멈춤 신호`

### Task 9: `serve` 명령

**Files:**
- Create: `scripts/wiki-eval/lib/serve.mjs`
- Modify: `scripts/wiki-eval/eval.mjs`, `scripts/wiki-eval/README.md`, `scripts/wiki-eval/tests/fakes.mjs`
- Test: `scripts/wiki-eval/tests/serve.test.mjs`, `tests/cli.test.mjs`

**Interfaces:**
- Consumes: `createPublisher`(`finishOnce`, `beat`, `runId`), `runStatus`, `failedPayload`, `runEval`(`shouldStop`), `probeToolCalling`, `probeFailureText`, `loadServeConfig`(Task 8), 계약 파일의 `next`, `nextIdle`, `questionSet`, `abandon`, `startAuto`(Task 5).
- Produces:

```js
// lib/serve.mjs
// 위키의 측정 API를 부른다. 토큰과 주소는 오류 글에 넣지 않는다.
export function createEvalApi({ wikiUrl, token, fetchImpl = fetch });
//   next()                      -> NextAnswer            (GET /api/eval/next)
//   questionSet(id)             -> { id, space, version, sha256, questionCount, content }
//   abandon(runId, reason)      -> POST /api/eval/runs/<id>/abandon
//   failStart({ job, questionCount, failure, now }) -> 실행 줄을 하나 열고 곧바로 실패로 닫는다
//   넷 다 실패하면 EvalApiError(message, retryable)를 던진다.

export function findRunDir(runRoot, serverRunId);   // <runRoot>/*/publish.json의 id가 같은 폴더, 없으면 null
// 일 하나를 끝까지 한다. 던지지 않는다.
export function createJobRunner({ runRoot, wikiUrl, token, api, connect, llmFor, out, shouldStop,
  sleep, now = () => new Date(), pollMs = 60_000, beatMs = 60_000 });   // -> async (job, windowEnd) => void
// 종료 신호가 올 때까지 묻고 돌린다.
export async function serveLoop({ api, runJob, out, sleep, shouldStop, pollMs = 60_000 });
```

`eval.mjs`: `serve`는 인자를 받지 않는다(있으면 사용법 오류, 종료 코드 2). `loadServeConfig`로 설정을 읽고, `SIGTERM`과 `SIGINT`를 받으면 멈춤 표시를 켠다(두 번째 신호는 곧바로 끝낸다). `serveLoop`가 끝나면 종료 코드 0.

동작(하나하나에 테스트가 있다):

1. `next`의 답에 일이 없으면 `pollMs`를 쉬고 다시 묻는다. `next`가 실패하면 `위키에 닿지 못했습니다: <이유>`를 찍고 `pollMs`를 쉰다.
2. 일을 받으면 질문 세트를 받는다. 받은 `content`의 sha256(UTF-8 바이트)이 일의 `questionSet.sha256`과 다르면 `failStart`(이유 `질문 세트의 내용이 서버가 알려 준 것과 다릅니다.`)로 끝낸다. 같으면 `<runRoot>/question-sets/<id>.json`에 글자 그대로 쓴다(이미 같은 내용이 있으면 그대로 둔다).
3. 답 모델이 도구 호출을 돌려주는지 `probeToolCalling`으로 한 번 본다. 채점 모델이 다르면 그것도 본다. 안 되면 돌리지 않고 `failStart`(이유는 `probeFailureText`)로 끝낸다. 이어 돌리기에서는 `failStart` 대신 아무 줄도 만들지 않고 끝낸다(다음에 다시 물으면 같은 실행이 다시 온다).
4. MCP에 붙는다. 붙지 못하면 `MCP 서버에 붙지 못했습니다`로 시작하는 한 줄을 찍고 아무 줄도 만들지 않은 채 끝낸다(루프가 `pollMs` 뒤 다시 묻는다).
5. 새 일은 `runEval({ questionFile: <2에서 쓴 파일>, concurrency: job.concurrency, until: new Date(windowEnd), runRoot, mcp, llm, judgeLlm, out, shouldStop, onStart, onProgress })`로 돌린다. 방식은 주지 않는다(셋 다). 올리는 쪽은 `createPublisher({ trigger: "auto", questionSetId })`다. 도는 동안 `beatMs`마다 `publisher.beat()`.
6. 이어 돌리기는 `findRunDir(runRoot, job.runId)`로 폴더를 찾아 `resumeDir`로 넘긴다. 폴더가 없으면 `api.abandon(job.runId, "실행 폴더가 없어 이어 돌릴 수 없습니다.")`로 끝낸다.
7. `runEval`이 끝나면 `runStatus`로 상태를 정해 `finishOnce`로 올린다. `retryable`이면 `pollMs`를 쉬고 다시 올린다(멈춤 표시가 켜지면 그만둔다). `retryable`이 아니면 `결과를 올리지 못했습니다: <이유>`를 찍고 `api.abandon(runId, "결과를 올리지 못했습니다: <이유>")`를 한 번 해 본다.
8. `runEval`이 던지면: 시작을 올린 뒤였으면 `publisher.fail(<글>)`, 이어 돌리기였으면 `api.abandon(job.runId, <글>)`, 시작도 못 올렸으면 `failStart`.
9. 일 하나가 끝나면 쉬지 않고 바로 다시 묻는다. 단, 4번처럼 아무 줄도 만들지 못하고 끝난 일 뒤에는 `pollMs`를 쉰다(곧바로 같은 일을 되풀이하지 않게).
10. 멈춤 표시가 켜지면 새 일을 받지 않는다. 풀던 쌍은 마무리하고 `덜 풀림`으로 올린 뒤 루프가 끝난다.
11. 어떤 줄에도 토큰과 LLM 키가 찍히지 않는다.

`failStart`가 여는 줄: `key`는 새 UUID, `runId`는 `preflight-` + 시각(초까지, 숫자만), `startedAt`은 지금, `arms`는 셋 다, `questionCount`는 질문 세트의 값, `questionSha256`은 질문 세트의 해시, `total`은 `questionCount × 3`, `done`은 0, `trigger: "auto"`, `questionSetId`. 이어서 `failedPayload({ failure, done: 0, total })`를 올린다.

`README.md`에 `## 정해진 시간에 알아서 돌리기 (serve)`를 더한다. 담을 것: 하는 일 세 줄, 환경 변수 표(`EVAL_WIKI_URL`, `WIKI_MCP_URL`, `WIKI_MCP_TOKEN_FILE`, `EVAL_LLM_BASE_URL`, `EVAL_LLM_KEY_FILE` — 모델 이름은 위키의 실행 설정 화면에서 정한다는 말), 토큰은 **전체 관리자 계정의 읽기 전용 토큰**이어야 한다는 것, 실행기는 한 개만 띄운다는 것, 실행 폴더(`scripts/wiki-eval/.run/`)를 보존해야 멈춘 실행을 잇는다는 것, 멈추는 법(`SIGTERM`, 풀던 쌍을 마무리하고 `덜 풀림`으로 올린다). "명령"의 표와 사용법 글에도 `serve`를 더한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`tests/serve.test.mjs`. 가짜 위키 API, 가짜 MCP, 가짜 LLM, 임시 실행 루트. `sleep`은 곧바로 돌아오는 가짜이고 부른 횟수를 센다. `fakeWikiApi`의 기본 응답에 `GET /api/eval/next` → `contract.nextIdle`을 더한다.)

| 테스트 | 기대 |
|---|---|
| 일이 없다 → 세 번째에 멈춤 표시 | `next`를 세 번 묻고 `sleep(pollMs)`를 그 사이에 불렀다 |
| `next`가 500 | `위키에 닿지 못했습니다`로 시작하는 줄, `sleep` 뒤 다시 묻는다 |
| 새 일 하나(`contract.next`, `contract.questionSet`) | 요청 순서가 `GET next` → `GET question-sets/qs-1` → `POST runs`(본문이 `trigger: "auto"`, `questionSetId: "qs-1"`) → `POST runs/run-1/result`(`status: "done"`) → `GET next`. 마지막 `GET next` 앞에 `sleep`이 없다. `<runRoot>/question-sets/qs-1.json`의 내용이 `contract.questionSet.content`와 글자까지 같다 |
| 받은 내용의 해시가 다르다 | `runEval`을 부르지 않는다. `POST runs` 다음에 `result`가 `status: "failed"`, `failure: "질문 세트의 내용이 서버가 알려 준 것과 다릅니다."` |
| 답 모델이 도구 호출을 돌려주지 않는다 | `runEval`을 부르지 않는다. `result`가 `failed`이고 이유에 모델 이름이 있다. 연 줄의 `total`이 `questionCount × 3` |
| 끝 시각이 이미 지났다(`windowEnd`가 과거) | `result`의 `status`가 `partial` |
| 이어 돌리기 — 폴더가 있다(`publish.json`의 `id`가 `job.runId`) | 그 폴더로 `runEval`을 이어 돌리고 `POST runs`의 `key`가 그 폴더의 것과 같다 |
| 이어 돌리기 — 폴더가 없다 | `POST runs/<id>/abandon`의 본문이 `contract.abandon`과 같다. `runEval`을 부르지 않는다 |
| 결과 올리기가 500, 500, 200 | `result`를 세 번 보내고 사이에 `sleep(pollMs)` 두 번 |
| 결과 올리기가 400 | `result`는 한 번, 그다음 `abandon`의 `reason`이 `결과를 올리지 못했습니다: HTTP 400`으로 시작한다. 루프는 다음 `next`로 간다 |
| MCP에 붙지 못한다 | `POST`가 하나도 없다. 그 일 뒤에 `sleep(pollMs)`를 불렀다 |
| 도는 중에 멈춤 표시 | `result`의 `status`가 `partial`, 그 뒤 `next`를 다시 묻지 않고 `serveLoop`가 끝난다 |
| 찍힌 모든 줄 | 토큰 글자와 LLM 키 글자가 없다 |
| `findRunDir` | 맞는 폴더의 경로 / 없으면 `null` / `publish.json`이 깨진 폴더는 건너뛴다 |

`tests/cli.test.mjs`: `serve`에 인자를 주면 종료 코드 2와 사용법. 설정 없이 `serve`를 띄우면 종료 코드 2와 `EVAL_WIKI_URL: 값이 필요합니다`.

- [ ] **Step 2: 실패를 본다** — `npm run test:wiki-eval`
- [ ] **Step 3: 만든다.**
- [ ] **Step 4: 통과를 본다** — `npm run test:wiki-eval` 전체.
- [ ] **Step 5: 커밋** — `답변 측정 2단계: serve 명령`

### Task 10: 배포 항목

**Files:**
- Create: `Dockerfile.eval-runner`, `Dockerfile.eval-runner.dockerignore`, `deploy/helm/simple-wiki/templates/eval-runner-deployment.yaml`, `deploy/helm/simple-wiki/templates/eval-runner-pvc.yaml`
- Modify: `docker-compose.prod.yml`, `deploy/helm/simple-wiki/values.yaml`, `deploy/helm/simple-wiki/templates/_helpers.tpl`, `deploy/README.md`(있으면)

**Interfaces:**
- Consumes: `node scripts/wiki-eval/eval.mjs serve`와 그 환경 변수(Task 9).
- Produces: 헬름 값 `config.evalTimeZone`(기본 `"Asia/Seoul"`), `evalRunner.*`. compose 서비스 `eval-runner`(프로필 `eval`).

정한 것:

- **이미지**: `Dockerfile.eval-runner`는 저장소 루트를 빌드 맥락으로 쓴다. `mcp-server/package.json`과 잠금 파일로 실행 의존성만 깔고(`mcp-server/Dockerfile`과 같은 방식, `--ignore-scripts`, 개발 의존성 없음), `scripts/wiki-eval/`의 `eval.mjs`와 `lib/`만 담는다. 이미지 안의 자리는 `/app/scripts/wiki-eval/…`와 `/app/mcp-server/node_modules/…`다(측정 도구가 그 상대 경로로 MCP 클라이언트를 불러온다). 루트의 `.dockerignore`가 `mcp-server`를 빼므로 `Dockerfile.eval-runner.dockerignore`를 따로 둔다(`.run`, `tests`, `node_modules` 가운데 `mcp-server/node_modules`가 아닌 것, `.next`, `.git`, `.env*`는 뺀다). 사용자는 `node`(uid 1000), `WORKDIR /app`, `CMD ["node", "scripts/wiki-eval/eval.mjs", "serve"]`.
- **헬름**: `evalRunner.enabled`의 기본은 `false`. 켜면 Deployment 하나가 나온다. `replicas: 1`은 값으로 받지 않고 글자로 박는다. `strategy.type: Recreate`. 자동 확장 리소스를 만들지 않는다. `terminationGracePeriodSeconds: 900`(풀던 쌍을 마무리할 시간).
  - 값: `evalRunner.image.{repository,tag,pullPolicy}`(기본 저장소 이름 `simple-wiki-eval-runner`), `evalRunner.wikiUrl`(비우면 클러스터 안의 앱 서비스 주소), `evalRunner.mcpUrl`(비우면 클러스터 안의 MCP 서비스 주소 + `/mcp`), `evalRunner.llmBaseUrl`(켰을 때 필수), `evalRunner.existingSecret`(켰을 때 필수), `evalRunner.secretKeys.wikiToken`(기본 `wiki-token`), `evalRunner.secretKeys.llmKey`(기본 빈 값 = 키 파일 없음), `evalRunner.persistence.{enabled,size,storageClass,accessMode}`(기본 꺼짐, 1Gi), `evalRunner.resources`.
  - 비밀값은 Secret을 `/secrets`에 읽기 전용으로 붙이고 `WIKI_MCP_TOKEN_FILE=/secrets/<키>`, `EVAL_LLM_KEY_FILE=/secrets/<키>`로 넘긴다. 값을 환경 변수로 넣지 않는다.
  - 실행 폴더 `/app/scripts/wiki-eval/.run`에는 `persistence.enabled`면 PVC를, 아니면 `emptyDir`를 붙인다.
  - 위키 앱의 환경 변수(`simple-wiki.appEnv`)에 `EVAL_TIME_ZONE`을 `config.evalTimeZone`으로 더한다. 실행기에는 넣지 않는다(실행기는 시각을 스스로 계산하지 않는다).
- **compose**(`docker-compose.prod.yml`): 서비스 `eval-runner`를 `profiles: ["eval"]`로 더한다(기본으로는 뜨지 않는다). `build: { context: ., dockerfile: Dockerfile.eval-runner }`, `stop_grace_period: 15m`, 환경 변수는 `EVAL_WIKI_URL: http://app:3000`, `WIKI_MCP_URL: http://mcp:3333/mcp`, `EVAL_LLM_BASE_URL: ${EVAL_LLM_BASE_URL:-}`, `WIKI_MCP_TOKEN_FILE: /secrets/wiki-token`. 토큰 파일은 `${EVAL_WIKI_TOKEN_FILE:-./.eval-wiki-token}:/secrets/wiki-token:ro`로 붙인다. 실행 폴더는 이름 붙은 볼륨 `eval-runs`. `app` 서비스에는 `EVAL_TIME_ZONE: ${EVAL_TIME_ZONE:-Asia/Seoul}`을 더한다.
- `deploy/README.md`가 있으면 "답변 측정 실행기" 절을 더한다: 켜는 법, Secret의 키, 전체 관리자의 읽기 전용 토큰을 쓴다는 것, 한 개만 띄운다는 것.

- [ ] **Step 1: 파일을 만든다.**
- [ ] **Step 2: 헬름으로 확인한다** (바깥 네트워크 없이 돈다)

```bash
C=deploy/helm/simple-wiki; S="--set secrets.authSecret=x --set secrets.databaseUrl=x --set secrets.keycloakSecret=x"
helm lint $C $S
helm template t $C $S | grep -c "eval-runner"                       # 0
helm template t $C $S | grep -A1 "name: EVAL_TIME_ZONE"             # value: "Asia/Seoul"
R="$S --set evalRunner.enabled=true --set evalRunner.llmBaseUrl=http://llm:4000 --set evalRunner.existingSecret=eval-secrets"
helm template t $C $R --show-only templates/eval-runner-deployment.yaml   # replicas: 1, type: Recreate, /secrets 읽기 전용, emptyDir
helm template t $C $R --set evalRunner.persistence.enabled=true | grep -c "kind: PersistentVolumeClaim"   # 실행기 것이 하나 늘어난다
helm template t $C $S --set evalRunner.enabled=true 2>&1 | tail -1   # llmBaseUrl·existingSecret이 필요하다는 오류
helm template t $C $R | grep -B2 -A8 "HorizontalPodAutoscaler" | grep -c "eval-runner"   # 0
```

- [ ] **Step 3: compose로 확인한다**

```bash
AUTH_SECRET=x docker compose -f docker-compose.prod.yml config --services | grep -c eval-runner                 # 0
AUTH_SECRET=x docker compose -f docker-compose.prod.yml --profile eval config --services | grep -c eval-runner  # 1
AUTH_SECRET=x docker compose -f docker-compose.prod.yml config | grep -c "EVAL_TIME_ZONE"                       # 1
```

이미지를 실제로 빌드해 보지는 않는다(기반 이미지와 npm 저장소가 필요하다). 보고에 그렇게 적는다.

- [ ] **Step 4: 커밋** — `답변 측정 2단계: 실행기 배포 항목과 기준 시간대 값`

### Task 11: 시험대에서 끝에서 끝까지 (조정자가 직접)

작업자에게 맡기지 않는다. 원본 DB와 `:3000` 서버는 건드리지 않고, 1단계에서 쓴 시험대 복사본(`wiki_eval_demo`)과 시험 서버만 쓴다. 가짜 LLM의 숫자는 정확도로서 의미가 없다.

- [ ] **Step 1:** 문서 기준선(문서 수, 판 수, 마지막 수정 시각)을 적어 둔다.
- [ ] **Step 2:** 복사본에만 `prisma migrate deploy`. `prisma migrate status`가 깨끗한지, 복사본과 스키마의 차이(`migrate diff --from-url <복사본> --to-schema-datamodel`)가 없는지 본다. 원본에는 새 표가 없어야 한다.
- [ ] **Step 3:** 시험 위키 서버, MCP 서버, 가짜 LLM을 띄운다.
- [ ] **Step 4:** `/eval/settings`를 연다. 전체 관리자가 아닌 세션은 거절되는지 본다. 예시 질문 파일을 화면에서 올리고, 같은 파일을 다시 올리면 거절되는지, 스페이스 키가 틀린 파일의 이유가 화면에 나오는지 본다.
- [ ] **Step 5:** 시간대를 지금을 품게 맞추고, 답 모델 둘을 적고, 스페이스를 켠다. 틀린 값(시작과 끝이 같음)이 저장되지 않는지 본다.
- [ ] **Step 6:** `eval.mjs serve`를 띄운다. 설정 화면의 실행기 상태가 `응답 없음` → `대기 중`/`도는 중`으로 바뀌는지, 두 모델의 실행이 차례로 이력에 `자동`으로 올라오는지, 같은 시간대에 같은 조합이 다시 시작되지 않는지 본다.
- [ ] **Step 7:** 끝 시각을 몇 분 뒤로 맞춰 도는 중에 끝 시각이 오게 한다. `덜 풀림`으로 올라오는지, 시간대를 다시 열면 **같은 줄**이 이어져 `끝남`이 되는지 본다.
- [ ] **Step 8:** 도구 호출을 돌려주지 않는 모델 이름을 하나 더해, 그 조합이 `실패` 한 줄만 남기고 다른 조합은 계속 도는지 본다.
- [ ] **Step 9:** 도는 중에 실행기에 `SIGTERM`을 보낸다. 풀던 쌍을 마무리하고 `덜 풀림`으로 올린 뒤 끝나는지 본다.
- [ ] **Step 10:** 명령으로 `run --publish`를 한 번 돌려, 자동 실행의 계산에 끼어들지 않는지(그날 조합이 "시도한 것"이 되지 않는지) `GET next`의 답으로 본다.
- [ ] **Step 11:** 폭 1440과 390에서 `/eval/settings`와 `/eval`을 캡처해 직접 연다. 가로 넘침, 콘솔 오류, 칸의 줄 맞춤, 폼의 정렬을 본다.
- [ ] **Step 12:** 문서 기준선이 Step 1과 같은지 본다. 내가 띄운 프로그램만 끈다.

## 이 계획에 없는 것

- 실제 도구 호출 LLM으로 돌려 보는 일(이 환경에 키가 없다). 처음 붙일 때 볼 것은 `scripts/wiki-eval/README.md`에 있다.
- 실행기 이미지의 실제 빌드와 클러스터 배포.
- 측정 올리기 전용 권한(지금은 전체 관리자의 읽기 전용 토큰이 측정 기록을 쓸 수 있다). 있는 토큰 표를 바꿔야 해서 설계의 "새 표만"과 "새 토큰 종류를 만들지 않는다"에 걸린다. 사용자가 정할 일로 남긴다.
- "같은 모델의 앞 실행"을 같은 질문 세트끼리만 견주는 것. 설계는 같은 스페이스·같은 모델의 바로 앞 끝난 실행이라고만 했다.
- 채점 호출의 토큰 합계, 실행 수천 건일 때의 "모델별 최근 점수" 읽기, 1단계 장부에 미뤄 둔 작은 지적들.
