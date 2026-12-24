# 틀린 답·못 찾은 질문 기록 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude가 틀린 답과 못 찾은 질문을 질문한 사람과 함께 위키에 남기고, 스페이스 사람이 한 화면에서 보고 처리한다.

**Architecture:** MCP 도구 `report_answer`가 `POST /api/answer-reports`를 부르고, 서버가 권한과 문서를 확인해 `AnswerReport`로 저장한다. 볼 수 있는 기록을 가리는 조건은 `visibleReportWhere` 한 곳에서 만들고 목록, 개수, 처리가 모두 그것을 쓴다. 스페이스 화면과 운영자 화면은 같은 목록 컴포넌트를 쓰며, 처리는 서버 액션으로 한다.

**Tech Stack:** Next.js 15 route handler·server action, Prisma 6, PostgreSQL 16, vitest, Playwright(DB 테스트), MCP SDK(`mcp-server/`), node:test.

**Spec:** `docs/superpowers/specs/2026-12-24-answer-reports-design.md`

## Global Constraints

- 새 npm 의존성을 넣지 않는다. 빌드와 실행에서 외부 네트워크를 쓰지 않는다.
- 비공개 보호: 기록은 그 스페이스와 `readSpaceIds`의 스페이스를 모두 읽을 수 있는 사람에게만 나간다. 질문한 사람의 이름은 스페이스 관리자와 운영자에게만 나간다. 볼 수 없는 값은 DB에서 읽는 단계나 서버에서 빼고, 화면에서 가리지 않는다.
- 질문, 답, 맞다고 한 내용, 메모는 서버 로그에 남기지 않는다. 화면에는 글자 그대로 그린다(마크다운, `dangerouslySetInnerHTML` 금지).
- 화면 글, 도구 설명, 안내문은 존댓말과 쉬운 말로 쓴다. 이 계획과 설계에 적힌 문구는 그대로 쓴다.
- 모든 명령은 `cd /Users/wongibaek/Documents/simple-wiki/.claude/worktrees/wiki-answer-eval || exit 1`로 시작한다.
- 가지는 `answer-reports`다. 작업마다 커밋한다. 커밋 메시지는 한국어이고 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`으로 끝난다. 푸시하지 않는다.
- DB를 쓰는 명령은 앞에 `source scripts/wiki-eval/.run/copy-db.sh`를 붙인다. 복사본 `wiki_eval_demo`만 가리킨다. 원본 DB와 3000번 서버는 건드리지 않는다. 비밀 값은 찍지 않는다.
- DB 테스트는 `npx playwright test -c scripts/wiki-eval/.run/pw.config.ts <이름>`으로 돌린다. 테스트가 만든 스페이스와 사용자는 `finally`에서 지운다.

## Review Focus

- 같은 것을 동시에 두 번 보냄(MCP 프로그램의 재시도): 한 줄만 남는다. → 작업 2
- 내용을 지운 기록과 같은 것을 다시 보냄: 지운 줄은 빈 채로 있고 새 줄이 남는다. → 작업 4
- 처리 화면을 열어 둔 사이 볼 수 없게 된 기록을 처리하려 함: 바뀌지 않고 "기록이 없거나 볼 수 없습니다."가 나온다. → 작업 4
- 문서 slug가 `wiki-`로 시작하는 일반 문서와, 제목이 "wiki"로 시작하는 LLM Wiki 페이지: 다른 페이지로 잘못 잇지 않는다. → 작업 2
- 없는 상태나 쪽 번호로 연 주소(`?status=x&page=999`): 오류 없이 "처리 안 됨"과 마지막 쪽이 나온다. → 작업 3, 5

## 파일

| 파일 | 맡는 일 |
|---|---|
| `prisma/schema.prisma`, `prisma/migrations/20261224000000_answer_reports/migration.sql` | 표 |
| `src/lib/answer-report-input.ts` | 요청 본문 검증(순수 함수) |
| `src/lib/answer-report-write.ts` | 저장 |
| `src/lib/answer-report-read.ts` | 볼 수 있는 조건, 목록, 개수 |
| `src/lib/answer-report-handle.ts` | 처리, 다시 열기, 내용 지우기, 스페이스로 보내기 |
| `src/app/api/answer-reports/route.ts` | 저장 API |
| `src/actions/answer-reports.ts` | 화면의 서버 액션 |
| `src/components/AnswerReportList.tsx`, `.module.css` | 두 화면이 함께 쓰는 목록 |
| `src/app/s/[spaceKey]/-/answer-reports/page.tsx`, `src/app/eval/reports/page.tsx` | 스페이스 화면, 운영자 화면 |
| `mcp-server/src/tools.ts`, `mcp-server/src/notices.ts` | 도구, 안내 |

---

### Task 1: 표와 요청 본문 검증

**Files:**
- Modify: `prisma/schema.prisma` (`User`, `Space`, `Page`에 관계 추가, 파일 끝에 모델 추가)
- Create: `prisma/migrations/20261224000000_answer_reports/migration.sql`
- Create: `src/lib/answer-report-input.ts`
- Modify: `src/lib/eval-input.ts` (`clean`, `len`을 `export`)
- Test: `tests/answer-report-input.test.ts`

**Interfaces:**
- Produces:

```ts
export const REPORT_BODY_LIMIT = 512 * 1024;
export class AnswerReportInputError extends Error {}
export type ReportDocumentInput = { space: string; slug: string; version: number | null; kind: "document" | "wiki" };
export type AnswerReportInput = {
  kind: "wrong" | "not_found"; question: string; answer: string;
  space: string | null; correction: string | null; documents: ReportDocumentInput[];
};
export function parseAnswerReport(body: unknown): AnswerReportInput;          // 틀리면 AnswerReportInputError
export function reportFingerprint(p: Pick<AnswerReportInput, "kind" | "question" | "answer">): string; // sha256 hex
```

- [ ] **Step 1: 스키마를 더한다**

```prisma
enum AnswerReportKind {
  wrong
  not_found
}

enum AnswerReportStatus {
  open
  done
}

enum AnswerReportResult {
  document
  llm
  dismissed
}

// 사용자가 틀렸다고 한 답과 답할 문서를 못 찾은 질문. LLM이 MCP로 남기고 사람이 처리한다.
model AnswerReport {
  id           String                 @id @default(cuid())
  kind         AnswerReportKind
  // 어느 스페이스의 질문인지 모르면 null. 운영자만 본다.
  spaceId      String?
  space        Space?                 @relation(fields: [spaceId], references: [id], onDelete: Cascade)
  askerId      String?
  asker        User?                  @relation("AnswerReportAsker", fields: [askerId], references: [id], onDelete: SetNull)
  question     String
  answer       String
  correction   String?
  // 답에 쓴 문서가 있는 스페이스 id. 모두 읽을 수 있는 사람에게만 기록을 보인다.
  // 스페이스가 지워져도 남아야 하므로 외래 키로 두지 않는다.
  readSpaceIds String[]
  // 종류·질문·답의 해시. 같은 것을 다시 보냈는지 가린다. 내용을 지우면 빈 글이 된다.
  fingerprint  String
  status       AnswerReportStatus     @default(open)
  result       AnswerReportResult?
  note         String?
  handledById  String?
  handledBy    User?                  @relation("AnswerReportHandler", fields: [handledById], references: [id], onDelete: SetNull)
  handledAt    DateTime?
  clearedAt    DateTime?
  createdAt    DateTime               @default(now())
  documents    AnswerReportDocument[]

  @@index([spaceId, status, createdAt])
  @@index([status, createdAt])
  @@index([askerId, createdAt])
}

// 답에 쓴 문서와 그때 읽은 버전. 열어 보기만 한 문서는 없다.
model AnswerReportDocument {
  reportId String
  report   AnswerReport @relation(fields: [reportId], references: [id], onDelete: Cascade)
  pageId   String
  page     Page         @relation(fields: [pageId], references: [id], onDelete: Cascade)
  version  Int

  @@id([reportId, pageId, version])
  @@index([pageId])
}
```

`User`에는 `askedReports AnswerReport[] @relation("AnswerReportAsker")`와 `handledReports AnswerReport[] @relation("AnswerReportHandler")`,
`Space`에는 `answerReports AnswerReport[]`, `Page`에는 `answerReportDocuments AnswerReportDocument[]`를 더한다.

- [ ] **Step 2: 마이그레이션을 만들고 복사본 DB에 적용한다**

```bash
mkdir -p prisma/migrations/20261224000000_answer_reports
git show HEAD:prisma/schema.prisma > scripts/wiki-eval/.run/schema-before.prisma
npx prisma migrate diff --from-schema-datamodel scripts/wiki-eval/.run/schema-before.prisma \
  --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/20261224000000_answer_reports/migration.sql
source scripts/wiki-eval/.run/copy-db.sh && npx prisma migrate deploy && npx prisma generate
```

Expected: SQL에는 새 enum 3개, 새 표 2개, 그 인덱스와 외래 키만 있다. 있는 표를 고치거나 인덱스를 지우는 줄(`ALTER TABLE "Page"`, `DROP`)이 있으면 지운다. `migrate deploy`는 마이그레이션 1개를 적용한다.

- [ ] **Step 3: 실패하는 테스트를 쓴다** — `tests/answer-report-input.test.ts`

```ts
const base = { kind: "wrong", question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.", documents: [] };

it("있어야 할 것만 보내면 나머지는 null과 기본값이 된다", () => {
  expect(parseAnswerReport({ ...base, documents: [{ space: "hr", slug: "출장비-규정" }] })).toEqual({
    kind: "wrong", question: base.question, answer: base.answer, space: null, correction: null,
    documents: [{ space: "hr", slug: "출장비-규정", version: null, kind: "document" }],
  });
});
it("앞뒤 공백과 NUL을 떼고, 빈 space와 correction은 null로 본다", () => {
  const r = parseAnswerReport({ ...base, question: "  질\u0000문  ", space: " ", correction: "" });
  expect([r.question, r.space, r.correction]).toEqual(["질문", null, null]);
});
it("본문에 사람을 적어 보내도 결과에 없다", () => {
  expect(Object.keys(parseAnswerReport({ ...base, askerId: "u9", asker: "남" })).sort())
    .toEqual(["answer", "correction", "documents", "kind", "question", "space"]);
});
it.each([
  ["본문이 객체가 아님", []], ["모르는 kind", { ...base, kind: "bad" }],
  ["빈 질문", { ...base, question: " \u0000 " }], ["질문 2,001자", { ...base, question: "가".repeat(2001) }],
  ["빈 답", { ...base, answer: "" }], ["답 20,001자", { ...base, answer: "가".repeat(20001) }],
  ["correction 5,001자", { ...base, correction: "가".repeat(5001) }],
  ["documents 없음", { ...base, documents: undefined }],
  ["문서 51개", { ...base, documents: Array(51).fill({ space: "a", slug: "b", version: 1 }) }],
  ["버전 0", { ...base, documents: [{ space: "a", slug: "b", version: 0 }] }],
  ["버전이 int4를 넘음", { ...base, documents: [{ space: "a", slug: "b", version: 2147483648 }] }],
  ["문서 kind가 이상함", { ...base, documents: [{ space: "a", slug: "b", kind: "x" }] }],
])("%s이면 거절한다", (_name, body) => {
  expect(() => parseAnswerReport(body)).toThrow(AnswerReportInputError);
});
it("한도는 글자 수로 세고 꼭 맞으면 받는다", () => {
  expect(parseAnswerReport({ ...base, question: "😀".repeat(2000) }).question).toHaveLength(4000);
});
it("해시는 공백 차이를 무시하고 종류·질문·답이 다르면 다르다", () => {
  const h = (o = {}) => reportFingerprint({ ...base, kind: "wrong", ...o });
  expect(h({ question: " 숙박비  한도가\n얼마야? " })).toBe(h());
  expect(new Set([h(), h({ kind: "not_found" }), h({ question: "다른 질문" }), h({ answer: "12만 원입니다." })]).size).toBe(4);
  expect(reportFingerprint({ kind: "wrong", question: "a b", answer: "c" })).not.toBe(reportFingerprint({ kind: "wrong", question: "a", answer: "b c" }));
});
```

- [ ] **Step 4: 실패를 확인한다** — `npx vitest run tests/answer-report-input.test.ts` → FAIL(모듈 없음)
- [ ] **Step 5: `src/lib/answer-report-input.ts`를 쓴다.** 거절 글은 어느 항목이 왜 틀렸는지 말한다(예: `question은 2,000자까지입니다.`). 거절 글에 받은 값을 넣지 않는다. `space`와 `slug`는 300자까지다.
- [ ] **Step 6: 통과를 확인한다** — 같은 명령 PASS, `npx tsc --noEmit` exit 0, `npx vitest run tests/eval-input.test.ts` PASS
- [ ] **Step 7: 커밋** — `기록 저장용 표와 요청 본문 검증 추가`

---

### Task 2: 저장과 API

**Files:**
- Create: `src/lib/answer-report-write.ts`, `src/app/api/answer-reports/route.ts`
- Modify: `src/lib/eval-errors.ts` (`evalServerError(error, label = "eval")`: 로그 앞의 `[eval]`만 바꿀 수 있게)
- Test: `e2e/answer-reports-db.spec.ts`(DB), `tests/answer-report-api.test.ts`(route)

**Interfaces:**
- Consumes: 작업 1의 `parseAnswerReport`, `reportFingerprint`, `REPORT_BODY_LIMIT`, `AnswerReportInputError`
- Produces:

```ts
export type InvalidDocument = { space: string; slug: string; version: number | null; reason: string };
export type SaveReportResult =
  | { ok: true; id: string; status: "recorded" | "updated" }
  | { ok: false; status: 404 | 429; error: string }
  | { ok: false; status: 400; error: string; invalidDocuments: InvalidDocument[] };
export async function saveAnswerReport(actor: ApiActor, input: AnswerReportInput, now: Date): Promise<SaveReportResult>;
```

`POST /api/answer-reports` → 201 `{ id, status: "recorded", message }`, 200 `{ id, status: "updated", message }`. `message`는 `기록했습니다. 사용자에게 한 줄로 알리세요.`
오류 글: 404 `스페이스가 없습니다.`, 429 `하루에 남길 수 있는 기록(100개)을 넘었습니다.`, 400 `답에 쓴 문서 목록에 고칠 것이 있습니다.`
`reason`: `문서를 찾을 수 없습니다.` 또는 `그 버전이 없습니다.`

- [ ] **Step 1: 실패하는 DB 테스트를 쓴다** — `e2e/answer-reports-db.spec.ts`

`setup()`은 `restricted` 스페이스 a와 b, 사용자 `asker`(a, b viewer), `aViewer`(a viewer), `aEditor`(a editor), `aAdmin`(a admin)을 만들고, a와 b에 문서를 하나씩(`doc-a` v1·v2, `doc-b` v1) 만든다. `actor(userId, over = {})`는 `{ userId, groups: [], isWikiAdmin: false, via: "token", tokenName: "t", tokenId: "t", tokenScope: { readOnly: true, spaceId: null }, ...over }`다. `input(over)`는 `space: a.key`, `documents: [{ space: a.key, slug: "doc-a", version: 1, kind: "document" }]`인 `wrong` 입력이다.

| 테스트 이름 | 단언 |
|---|---|
| 읽기 전용 토큰의 읽기 권한자도 남기고 질문한 사람은 토큰의 사용자다 | `recorded`, 줄의 `askerId === asker`, `readSpaceIds === [a.id]`, 문서 `(doc-a, 1)` |
| 읽을 수 없거나 없는 스페이스는 404이고 저장되지 않는다 | `aViewer`가 b로: 404. 없는 키: 같은 404와 같은 글. 줄 0개 |
| 없는 문서, 읽을 수 없는 문서, 휴지통 문서는 이유가 같다 | `aViewer`가 셋을 함께 보냄: 400, `invalidDocuments` 3개, `reason`이 모두 `문서를 찾을 수 없습니다.`, 줄 0개 |
| 읽을 수 있는 문서의 없는 버전은 그렇다고 알린다 | `doc-a` v9: `그 버전이 없습니다.` |
| version이 없으면 지금 버전으로 적는다 | `(doc-a, 2)` |
| 스페이스로 한정된 토큰은 스페이스가 채워지고, 아니면 모름으로 남는다 | `tokenScope.spaceId = a.id`, `space: null` → `spaceId === a.id`. 한정 없음 → `null` |
| LLM Wiki 페이지는 뗀 slug와 붙은 slug를 모두 받고 문서와 헷갈리지 않는다 | a에 LLM Wiki 페이지 `wiki-운영`, 일반 문서 `wiki-안내`를 둔다. `{kind:"wiki", slug:"운영"}`과 `{kind:"wiki", slug:"wiki-운영"}`, `{kind:"document", slug:"wiki-운영"}`은 그 위키 페이지. `{kind:"document", slug:"wiki-안내"}`는 그 문서. `{kind:"wiki", slug:"안내"}`는 `문서를 찾을 수 없습니다.` |
| 답에 쓴 문서가 없어도 남는다 | `not_found`, `documents: []` → `recorded`, `readSpaceIds`가 `[]`, 문서 줄 0개 |
| 같은 문서와 버전을 두 번 보내면 하나로 남는다 | 문서 줄 1개 |
| 24시간 안의 같은 질문과 답은 한 줄로 남고 맞다고 한 내용이 더해진다 | 둘째가 `updated`, 같은 id, `correction`이 채워짐. 셋째를 `correction` 없이 보내도 남아 있음 |
| 다시 보낼 때 빠진 비공개 스페이스도 남는다 | 첫째 문서 b, 둘째 문서 a만 → `readSpaceIds`에 a와 b, 문서 줄 2개 |
| 답이 다르거나, 처리했거나, 24시간이 지났거나, 다른 사람이면 새로 남는다 | 각각 `recorded` |
| 동시에 두 번 보내도 한 줄이다 | `Promise.all` 두 개 → `recorded` 하나와 `updated` 하나, 줄 1개 |
| 하루 100개를 넘으면 429이고, 앞 기록에 더하는 것은 된다 | 100줄을 `createMany`로 넣은 뒤 새 질문 429, 있는 질문과 같은 것은 `updated` |

- [ ] **Step 2: 실패를 확인한다** — `source scripts/wiki-eval/.run/copy-db.sh && npx playwright test -c scripts/wiki-eval/.run/pw.config.ts answer-reports-db` → FAIL(모듈 없음)
- [ ] **Step 3: `saveAnswerReport`를 쓴다**

`prisma.$transaction` 안에서 이 순서로 한다. 스페이스와 문서의 권한은 `effectiveSpaceRole(actor, space)`로 본다(토큰 범위가 반영된다).
1. `space`가 있으면 찾고 권한을 본다. 없으면 `actor.tokenScope?.spaceId`로 채운다(권한은 똑같이 본다).
2. 문서를 찾는다. `kind: "wiki"`는 `wikiSlugOfPath(slug)`를 먼저, 없으면 `slug` 그대로 찾고, 둘 다 `page.kind === "wiki"`인 것만 맞다. `kind: "document"`는 `slug` 그대로 찾는다(`get_page`로 읽은 slug는 LLM Wiki 페이지일 수 있다).
3. 사람마다 한 줄로 세운다: `` await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.userId}, 7420118))` ``
4. `askerId`, `spaceId`, `fingerprint`, `status: "open"`, `createdAt >= now - 24시간`인 줄이 있으면 합친다. 고칠 때도 조건에 `status: "open"`을 넣고, 0줄이면(그사이 처리했거나 내용을 지웠으면) 5로 간다. 지운 기록에 내용이 다시 들어가면 안 된다.
5. 없으면 `askerId`의 24시간 안 줄을 세어 100개 이상이면 429, 아니면 만든다(`createdAt: now`).

- [ ] **Step 4: DB 테스트가 통과한다** — 같은 명령 PASS
- [ ] **Step 5: 실패하는 route 테스트를 쓴다** — `tests/answer-report-api.test.ts`

`@/lib/api-auth`와 `@/lib/answer-report-write`를 모의한다(`tests/eval-api.test.ts` 방식). 단언:
인증 없음 401이고 저장 함수를 부르지 않는다. 429(`rateLimitResponse`)를 그대로 돌려준다. 새 기록 201, 더함 200이고 본문이 위 모양이다. JSON이 아니면 400, 512KB를 넘으면 413. 검증 실패 400. 저장 결과 400은 `invalidDocuments`를 싣는다. 읽기 전용 토큰 actor가 저장 함수까지 간다. 저장 함수가 `new Error("숙박비 질문")`을 던지면 500 `{ error: "저장하지 못했습니다." }`이고 `console.error`의 인자에 `숙박비`가 없다.

- [ ] **Step 6: 실패를 확인하고, route를 쓰고, 통과를 확인한다** — `npx vitest run tests/answer-report-api.test.ts tests/eval-api.test.ts`
- [ ] **Step 7: 커밋** — `틀린 답·못 찾은 질문을 저장하는 API 추가`

---

### Task 3: 볼 수 있는 기록과 목록

**Files:**
- Create: `src/lib/answer-report-read.ts`
- Test: `e2e/answer-reports-db.spec.ts`(더함)

**Interfaces:**
- Consumes: 작업 2의 `saveAnswerReport`(테스트의 준비)
- Produces:

```ts
export const REPORT_PAGE_SIZE = 50;
export type ReportStatus = "open" | "done";
export type ReportDocument = { title: string; version: number; currentVersion: number; href: string | null }; // 휴지통이면 href null
export type ReportRow = {
  id: string; kind: "wrong" | "not_found"; question: string; answer: string; correction: string | null; createdAt: Date;
  space: { key: string; name: string } | null; documents: ReportDocument[];
  status: ReportStatus; result: "document" | "llm" | "dismissed" | null; note: string | null;
  handledByName: string | null; handledAt: Date | null; cleared: boolean;
  askerName?: string; // showAsker일 때만 키가 있다
};
export type ReportPage = { rows: ReportRow[]; page: number; totalPages: number; counts: Record<ReportStatus, number> };
export async function visibleReportWhere(session: SessionInfo, spaceId: string): Promise<Prisma.AnswerReportWhereInput>;
export async function listReports(p: { where: Prisma.AnswerReportWhereInput; status: ReportStatus; page: number; showAsker: boolean }): Promise<ReportPage>;
```

- [ ] **Step 1: 실패하는 테스트를 더한다**

기록 셋을 둔다: R1(스페이스 a, 문서 a), R2(스페이스 a, 문서 a와 b), R3(스페이스 모름).

| 테스트 이름 | 단언 |
|---|---|
| 답에 쓴 문서의 스페이스를 하나라도 못 읽으면 목록과 개수에서 빠진다 | `aViewer`: 줄 [R1], `counts.open === 1`. `asker`(a, b viewer): [R2, R1], 2. `aAdmin`: [R1], 1 |
| 답에 쓴 문서가 없는 기록은 그 스페이스를 읽을 수 있으면 보인다 | 스페이스 a, `documents: []`인 기록을 더하면 `aViewer`의 목록과 개수에 있다 |
| 권한이 바뀌면 바로 바뀐다 | `aViewer`에게 b viewer를 주면 [R2, R1] |
| 지워진 스페이스의 문서를 답에 쓴 기록은 운영자만 본다 | b를 지움 → `asker` [R1], 운영자(`isWikiAdmin: true`) [R2, R1] |
| showAsker가 아니면 결과에 질문한 사람이 없다 | `"askerName" in row`가 `false`이고 `JSON.stringify(결과)`에 질문한 사람의 이름, 아이디, id가 없다. `showAsker`면 이름이 있다 |
| 답에 쓴 문서는 그때 버전으로 가는 링크와 지금 버전을 준다 | `{ title, version: 1, currentVersion: 2, href: "/s/<a>/doc-a/history/1" }`. 휴지통에 넣으면 `href: null` |
| 없는 쪽은 마지막 쪽으로 맞춘다 | 51개일 때 `page: 999` → `page === 2`, 줄 1개. 0개면 `page === 1`, `totalPages === 1` |
| 최신이 먼저 온다 | `createdAt` 내림차순, 같으면 `id` 내림차순 |

- [ ] **Step 2: 실패를 확인한다** — 작업 2의 DB 테스트 명령 → 새 테스트만 FAIL
- [ ] **Step 3: 구현한다**

`visibleReportWhere`: `session.isWikiAdmin`이면 `{ spaceId }`. 아니면 그 스페이스 기록의 `SELECT DISTINCT unnest("readSpaceIds")`에서 읽을 수 없는 id를 추려(권한은 `effectiveSpaceRole`, 없는 스페이스는 읽을 수 없는 것) `{ spaceId, NOT: { readSpaceIds: { hasSome: blocked } } }`. 추린 것이 없으면 `NOT`을 넣지 않는다.
`showAsker`가 거짓이면 `asker`를 `select`하지 않는다. 이름은 `name`, 없으면 `username`, 없으면 `알 수 없음`(`src/lib/comments.ts`와 같다).

- [ ] **Step 4: 통과를 확인한다** — DB 테스트 전부 PASS, `npx tsc --noEmit` exit 0
- [ ] **Step 5: 커밋** — `볼 수 있는 기록만 고르는 목록 추가`

---

### Task 4: 처리, 다시 열기, 내용 지우기, 스페이스로 보내기

**Files:**
- Create: `src/lib/answer-report-handle.ts`, `src/actions/answer-reports.ts`
- Test: `e2e/answer-reports-db.spec.ts`(더함), `tests/answer-report-actions.test.ts`

**Interfaces:**
- Consumes: 작업 3의 `visibleReportWhere`, 작업 2의 `saveAnswerReport`(테스트)
- Produces:

```ts
// answer-report-handle.ts — where는 볼 수 있는 기록의 조건이다. 운영자 화면은 {}.
export type ReportOutcome = "ok" | "already" | "gone";
export async function handleReport(where: Prisma.AnswerReportWhereInput, id: string, p: { result: AnswerReportResult; note: string | null }, byUserId: string, now: Date): Promise<ReportOutcome>;
export async function reopenReport(where: Prisma.AnswerReportWhereInput, id: string): Promise<ReportOutcome>;
export async function clearReport(where: Prisma.AnswerReportWhereInput, id: string, byUserId: string, now: Date): Promise<ReportOutcome>;
export async function assignReport(id: string, spaceKey: string): Promise<ReportOutcome | "no-space">;
export function parseHandleForm(form: FormData): { result: AnswerReportResult; note: string | null } | null;

// actions/answer-reports.ts — spaceKey가 null이면 운영자 화면이다.
export async function handleReportAction(spaceKey: string | null, id: string, form: FormData): Promise<void>;
export async function reopenReportAction(spaceKey: string | null, id: string): Promise<void>;
export async function clearReportAction(spaceKey: string | null, id: string): Promise<void>;
export async function assignReportAction(id: string, form: FormData): Promise<void>;
```

- [ ] **Step 1: 실패하는 DB 테스트를 더한다**

| 테스트 이름 | 단언 |
|---|---|
| 먼저 처리한 것이 남는다 | 첫째 `ok`, 둘째 `already`이고 결과·메모·처리한 사람이 첫째 것 |
| 볼 수 없는 기록과 다른 스페이스의 기록은 바뀌지 않는다 | `visibleReportWhere(aAdmin, a.id)`로 R2를, `visibleReportWhere(…, b.id)`로 R1을 처리 → `gone`, 줄 그대로. 다시 열기와 지우기도 같다 |
| 다시 열면 결과와 메모가 지워진다 | `status: open`, `result`·`note`·`handledById`·`handledAt`이 `null` |
| 내용을 지우면 글과 문서 목록이 비고 줄은 남는다 | `question`·`answer`·`fingerprint`가 `""`, `correction`·`note`가 `null`, 문서 줄 0개, `clearedAt` 있음, `askerId`와 `readSpaceIds`는 그대로. 처리 전이었으면 `done`·`dismissed`, 처리한 뒤였으면 결과가 그대로 |
| 내용을 지운 기록은 다시 열 수 없고, 같은 것을 다시 보내도 채워지지 않는다 | 다시 열기 `already`. `saveAnswerReport`로 같은 것을 보내면 `recorded`이고 id가 다르며, 지운 줄의 `question`은 `""` |
| 스페이스를 모르는 기록만 보낼 수 있다 | R3 → a: `ok`, `spaceId === a.id`. 다시 b로: `already`. 없는 키: `no-space` |

- [ ] **Step 2: 실패를 확인하고, `answer-report-handle.ts`를 쓰고, 통과를 확인한다.** 바꾸는 것은 `updateMany`의 조건에 `status`와 `clearedAt: null`을 함께 넣어 한 번에 한다. 0줄이면 `where`와 `id`로 줄이 있는지 보고 `already`나 `gone`을 고른다.
- [ ] **Step 3: 실패하는 액션 테스트를 쓴다** — `tests/answer-report-actions.test.ts` (`tests/eval-actions.test.ts` 방식으로 `redirect`가 던지게 모의)

- 스페이스 화면의 처리와 다시 열기는 `requireSpaceRole(key, "editor")`, 내용 지우기는 `requireSpaceRole(key, "admin")`을 부르고, `visibleReportWhere`가 준 조건을 그대로 넘긴다.
- `spaceKey`가 `null`이면 운영자가 아닌 사람은 `/denied`로 가고 아무것도 바뀌지 않는다. `assignReportAction`도 같다.
- 돌아가는 주소: 처리 `/s/hr/-/answer-reports?notice=handled`, 다시 열기 `?status=done&notice=reopened`, 지우기 `?notice=cleared`, 보내기 `/eval/reports?notice=assigned`. 결과가 `already`, `gone`, `no-space`면 그 코드가 `notice`다. 운영자 화면이면 앞이 `/eval/reports`다.
- 결과를 고르지 않았거나 모르는 값, 메모 501자는 `?notice=invalid`이고 바뀌지 않는다. 메모는 앞뒤 공백을 떼고, 비면 `null`이다.
- `revalidatePath`를 그 화면의 주소로 부른다.

- [ ] **Step 4: 실패를 확인하고, 액션을 쓰고, 통과를 확인한다** — `npx vitest run tests/answer-report-actions.test.ts`
- [ ] **Step 5: 커밋** — `기록을 처리하고 다시 열고 내용을 지우는 기능 추가`

---

### Task 5: 스페이스 화면

**Files:**
- Create: `src/components/AnswerReportList.tsx`, `src/components/AnswerReportList.module.css`, `src/app/s/[spaceKey]/-/answer-reports/page.tsx`
- Modify: `src/components/SpaceCollectionNav.tsx` (`tools`에서 `timeline` 다음에 `["answer-reports", "틀린 답·못 찾은 질문"]`)
- Test: `tests/answer-report-page.test.tsx`

**Interfaces:**
- Consumes: 작업 3의 `visibleReportWhere`, `listReports`, `ReportPage`, 작업 4의 액션
- Produces:

```ts
export function AnswerReportList(p: {
  data: ReportPage; status: ReportStatus; basePath: string; query?: Record<string, string>; // query는 탭과 쪽 링크에 유지할 값
  spaceKey: string | null; canHandle: boolean; canManage: boolean; notice: string | null; timeZone: string;
}): JSX.Element;
export function reportStatus(raw: string | string[] | undefined): ReportStatus; // "done"만 done, 나머지는 open
```

화면 글(설계의 5절과 목업 `scripts/wiki-eval/.run/answer-reports/1-mockup-wide.png`, `2-mockup-narrow.png`):

- 제목 `틀린 답·못 찾은 질문`, 설명 `Claude가 틀리게 답했거나 답할 문서를 찾지 못한 질문입니다. 아는 내용이면 문서를 고치거나 새로 써 주세요.`
- 탭 `처리 안 됨 N`, `처리함 N`. 종류 `틀림`, `못 찾음`. 없을 때 `아직 기록이 없습니다.`
- 항목 이름 `답`, `맞다고 한 내용`, `답에 쓴 문서`(목업에는 `읽은 문서`로 돼 있다. 이 이름을 쓴다), `질문한 사람`, `처리`. 비어 있는 항목은 줄을 그리지 않는다. 문서는 `<제목> v3`, 바뀌었으면 옆에 `지금은 v5`, 휴지통이면 링크 없이 `휴지통에 있음`. 이름 옆에 `관리자에게만 보입니다`.
- 처리한 기록: `문서를 고쳤거나 새로 썼음 · 김○○ · 2026-12-24`와 메모, 단추 `다시 열기`. 내용을 지운 기록: 질문 자리에 `내용을 지운 기록`, 다시 열기와 지우기 없음.
- 처리 폼: `처리 결과` 아래 라디오 셋(`document`, `llm`, `dismissed`, 처음에는 고르지 않은 상태, `required`), 메모 `메모 (선택)`(`maxLength` 500), 단추 `처리함으로 바꾸기`.
- `내용 지우기`는 `canManage`일 때만. 확인 글 `질문과 답을 지웁니다. 되돌릴 수 없습니다. 지울까요?`
- 알림(`notice`): `handled` 처리했습니다. `reopened` 다시 열었습니다. `cleared` 내용을 지웠습니다. `assigned` 스페이스로 보냈습니다. `already` 다른 사람이 이미 처리했습니다. `gone` 기록이 없거나 볼 수 없습니다. `no-space` 그 키의 스페이스가 없습니다. `invalid` 처리 결과를 고르고 메모는 500자까지 적으세요. 앞의 넷은 `role="status"`, 뒤의 넷은 `notice-warn`과 `role="alert"`. 모르는 코드는 아무것도 그리지 않는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `renderToStaticMarkup`으로 `AnswerReportList`와 페이지를 그린다(`tests/eval-page.test.tsx` 방식)

- 읽기 권한자(`canHandle: false`): 라디오, `처리함으로 바꾸기`, `다시 열기`, `내용 지우기`가 없다. 편집자: 처리 폼은 있고 `내용 지우기`는 없다. 관리자: 둘 다 있다.
- 답 `<img src=x onerror=alert(1)> **굵게**`는 `&lt;img`와 `**굵게**`로 나온다.
- 라디오에 `checked`가 없다. 처리한 기록에는 결과, 처리한 사람, 날짜, 메모가 나온다. 내용을 지운 기록에는 `내용을 지운 기록`만 있고 단추가 없다.
- 페이지는 `listReports`에 `visibleReportWhere`의 조건을 넘기고, `showAsker`는 관리자일 때만 `true`다.
- `?status=x&page=0`이면 `status: "open"`, `page: 1`로 부른다.
- 쪽이 둘 이상이면 `이전`, `다음` 링크가 `status`와 `query`를 유지한다.
- 스페이스 메뉴에 `틀린 답·못 찾은 질문`이 있고 이 화면에서 `aria-current="page"`다.

- [ ] **Step 2: 실패를 확인한다** — `npx vitest run tests/answer-report-page.test.tsx`
- [ ] **Step 3: 화면을 만든다.** 틀은 `orphan-pages/page.tsx`를 따르고, 줄은 `<details>`, 항목은 `<dl>`로 그린다. 날짜는 `formatEvalTime(date, timeZone).slice(0, 10)`, 쪽 나누기는 `.search-pagination`, 단추와 입력 칸은 `.btn`, `.btn-primary`, `.input`을 쓴다. 정렬 값:
  - 줄 머리: 4칸 `3.6rem minmax(0,1fr) auto 1rem`, 간격 `.9rem`, 좌우 안쪽 여백 0, 최소 높이 `3.6rem`
  - 펼친 내용: 왼쪽 여백 `4.5rem`(질문 글의 왼쪽 끝과 같다), `<dl>`은 `7rem minmax(0,1fr)`, 간격 `.7rem 1rem`
  - 값은 `white-space: pre-wrap; overflow-wrap: anywhere`
  - 640px 이하: 펼친 내용의 왼쪽 여백 0, `<dl>` 한 칸, 날짜는 질문 아래 줄, 메모와 단추는 세로로
  - 옆에 붙는 작은 글은 `var(--muted)`, `.82rem`, 본문 글꼴(`.meta`는 고정폭 글꼴이라 쓰지 않는다)
- [ ] **Step 4: 통과를 확인한다** — 같은 명령 PASS, `npx tsc --noEmit` exit 0
- [ ] **Step 5: 커밋** — `스페이스 메뉴에 틀린 답·못 찾은 질문 화면 추가`

---

### Task 6: 운영자 화면

**Files:**
- Create: `src/app/eval/reports/page.tsx`
- Modify: `src/components/EvalTabs.tsx` (탭 `{ id: "reports", href: "/eval/reports", label: "사용자 기록" }`), `src/components/AnswerReportList.tsx`(스페이스 이름과 보내기 폼)
- Test: `tests/answer-report-page.test.tsx`(더함)

**Interfaces:**
- Consumes: 작업 4의 `assignReportAction`, 작업 5의 `AnswerReportList`

`spaceKey: null`로 그리면 줄마다 질문 아래에 스페이스 이름(모르면 `스페이스 모름`)을 작은 글로 적는다. 스페이스 모름인 기록의 펼친 내용에는 `스페이스 키` 칸과 단추 `이 스페이스로 보내기`가 있다.
목록 위의 링크 `모든 기록`, `스페이스 모름만`(`?unknown=1`)으로 거른다. 거른 상태는 탭과 쪽 링크에 유지된다.

- [ ] **Step 1: 실패하는 테스트를 더한다**
- 운영자가 아니면 `redirect:/denied`이고 `listReports`를 부르지 않는다.
- `listReports`에 `where: {}`와 `showAsker: true`를 넘긴다. `?unknown=1`이면 `where: { spaceId: null }`이다.
- 스페이스 모름인 줄에만 보내기 폼이 있다. 스페이스 화면(`spaceKey: "hr"`)에는 스페이스 이름도 보내기 폼도 없다.
- 세 탭이 있고 `사용자 기록`이 `aria-current="page"`다. 있는 `/eval`, `/eval/settings` 테스트는 그대로 통과한다.
- [ ] **Step 2: 실패를 확인하고, 만들고, 통과를 확인한다** — `npx vitest run tests/answer-report-page.test.tsx tests/eval-page.test.tsx tests/eval-settings-page.test.tsx`
- [ ] **Step 3: 커밋** — `답변 측정에 사용자 기록 탭 추가`

---

### Task 7: MCP 도구와 안내

**Files:**
- Modify: `mcp-server/src/tools.ts`(도구, "질문에 답할 때" 8번, 서버 버전), `mcp-server/src/notices.ts`(`searchNotices`), `mcp-server/package.json`과 `package-lock.json`(2.2.0), `mcp-server/README.md`(도구 표, "질문에 답할 때", 2.2.0 안내), `README.md`(API 목록 한 줄, 스페이스 화면 설명이 있으면 한 줄)
- Create: `mcp-server/tests/report-answer.test.mjs`
- Modify: `mcp-server/tests/answer-rules.test.mjs`(문구 단언)

**Interfaces:**
- Consumes: 작업 2의 `POST /api/answer-reports`
- Produces: MCP 도구 `report_answer`. 인자는 설계 1절의 표와 같다. 설명과 안내문 8번, 검색 안내에 더하는 글은 설계 1절의 문안을 그대로 쓴다. 글자 수 한도는 인자 설명에 적고 확인은 서버가 한다(zod의 `max`는 글자가 아니라 UTF-16 단위로 센다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`report-answer.test.mjs`(`timeline.test.mjs` 방식으로 `fetch`를 모의):
- 인자를 모두 보내면 `POST /api/answer-reports`의 본문이 인자와 같다. `space`와 `correction`을 빼면 본문에도 키가 없다.
- 400과 `invalidDocuments`가 오면 `isError`이고 글에 `HTTP 400`과 `문서를 찾을 수 없습니다.`가 있다.
- 도구 설명에 `묻지 않고 기록한 뒤`, `제목이나 내용이 들어간 문서를 빠짐없이`, `열어 봤지만 쓰지 않은 문서는 넣지 않습니다`, `상관없는 문서의 제목과 내용은 적지 않습니다`, `질문한 사람의 이름`, `읽기 전용 토큰으로도`가 있다.
- `documents`가 없으면 `fetch`를 부르지 않고 오류다.

`answer-rules.test.mjs`:
- 안내문에 `8. 기록: report_answer 도구가 있으면 씁니다.`가 있고, `7. 답 끝에`보다 뒤, `"위키"라는 말`보다 앞이다.
- 검색 0건 안내가 `report_answer 도구가 있으면 그 질문을 기록하세요.`로 끝난다.

- [ ] **Step 2: 실패를 확인한다** — `cd mcp-server && npm test` → 새 단언만 FAIL
- [ ] **Step 3: 도구와 안내를 쓰고 통과를 확인한다** — `cd mcp-server && npm test` 전부 PASS, `npm run test:wiki-eval` 전부 PASS(측정의 도구 목록은 그대로다)
- [ ] **Step 4: README를 고친다.** 도구 표의 `report_answer` 권한은 `viewer`, 읽기 전용 토큰으로도 쓸 수 있다고 적는다. 2.2.0은 위키를 먼저(또는 함께) 올려야 하고, 옛 위키에서는 이 도구만 404라고 적는다.
- [ ] **Step 5: 커밋** — `MCP에 report_answer 도구와 기록 안내 추가`

---

### Task 8: 실제로 이어서 확인 (조정자)

**Files:** 고칠 것이 나오면 그 파일. 캡처는 `scripts/wiki-eval/.run/answer-reports/`(저장소에 올리지 않음).

- [ ] **Step 1: 전체 테스트** — `npx tsc --noEmit`, `npx vitest run --testTimeout=30000`, `cd mcp-server && npm test`, `npm run test:wiki-eval`, DB 테스트. 모두 통과.
- [ ] **Step 2: 복사본 DB로 3192번 서버를 띄우고 MCP로 남긴다.** 빌드한 `mcp-server`를 읽기 전용 토큰으로 띄워 `report_answer`를 부른다. 틀림(비공개 스페이스 문서 포함), 못 찾음, 스페이스 모름, 없는 문서, 같은 것 다시 보내기의 응답과 DB 줄을 본다. 토큰 값은 찍지 않는다.
- [ ] **Step 3: 화면을 본다.** 운영자, 스페이스 관리자, 편집자, 읽기 권한자로 연다. 1728·1440·390px에서 질문 글, 항목 이름, 단추의 좌우 끝이 맞는지 좌표로 재고, 띄어쓰기 없는 1,000자 답에서 가로 넘침이 0인지 본다. 읽기 권한자가 받은 HTML 원문에 질문한 사람의 이름과 볼 수 없는 기록의 질문이 없는지 찾는다.
- [ ] **Step 4: 처리를 끝까지 해 본다.** 처리, 이미 처리된 것 처리, 다시 열기, 내용 지우기(확인 창 취소와 확인), 스페이스로 보내기.
- [ ] **Step 5: 시험용 스페이스, 사용자, 토큰, 기록을 지우고 내가 띄운 서버를 끈다.** 남은 줄 0개와 빈 포트를 확인한다.
- [ ] **Step 6: 화면 캡처를 사용자에게 보낸다.**
