// 답변 측정 API(/api/eval/*)의 요청 본문 검증. 순수 함수만 둔다(DB, Next.js 의존 없음).
// 글자 수는 유니코드 코드포인트로 센다.

export const EVAL_BODY_LIMIT = 8 * 1024 * 1024;

export class EvalInputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "EvalInputError";
  }
}

export type Board = {
  warning: string | null;
  title: string;
  counts: string;
  removed: string[];
  columns: string[];
  rows: { sub: boolean; cells: string[] }[];
  notes: string[];
  list: { arm: string; label: string; accuracy: string; k: number; n: number; fabricated: number } | null;
};
export type WrongInput = {
  qid: string;
  question: string;
  arm: string;
  armLabel: string;
  verdict: string;
  verdictLabel: string;
  cause: string | null;
  causeLabel: string | null;
  answer: string | null;
};
export type RunStart = {
  key: string;
  space: string;
  trigger: "manual" | "auto";
  questionSetId: string | null; // 자동 실행만 갖는다
  runId: string;
  startedAt: Date;
  model: string;
  judgeModel: string;
  arms: string[];
  questionCount: number;
  questionSha256: string;
  total: number;
  done: number;
};
export type RunProgress = { done: number; total: number };
export type RunResult = {
  status: "done" | "partial" | "failed";
  failure: string | null;
  done: number;
  total: number;
  summary: Record<string, unknown> | null;
  board: Board | null;
  wrong: WrongInput[];
  wrongTotal: number;
  promptTokens: number | null;
  completionTokens: number | null;
  finishedAt: Date | null;
};

const ARMS = ["source", "wiki", "wiki-first"];
const COUNT_MAX = 1_000_000;
const WRONG_MAX = 2000;
const ROWS_MAX = 2000;
const CELL_MAX = 500;
// 점수표의 한 줄(제목, 질문 수, 뺀 질문, 메모, 경고). 뺀 질문은 종류마다 한 줄에 모두 적혀 길어질 수 있다.
const LINE_MAX = 20_000;

export function len(text: string): number {
  return [...text].length;
}

// PostgreSQL의 text와 jsonb는 NUL(\u0000)과 짝 없는 서로게이트를 담지 못한다.
// 담지 못하는 글이 들어오면 저장이 매번 실패하므로, 다듬기와 길이 검사 전에 걸러 낸다.
export function clean(text: string): string {
  return text.replaceAll("\u0000", "").toWellFormed();
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

function asObject(value: unknown, label = "본문"): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new EvalInputError(label === "본문" ? "JSON 객체가 필요합니다." : `${label}은(는) 객체여야 합니다.`);
  }
  return value as Record<string, unknown>;
}

function str(value: unknown, field: string, max = 200, opts: { trim?: boolean; allowEmpty?: boolean } = {}): string {
  if (typeof value !== "string") throw new EvalInputError(`${field}은(는) 글자여야 합니다.`);
  const text = opts.trim ? clean(value).trim() : clean(value);
  if (!opts.allowEmpty && text.length === 0) throw new EvalInputError(`${field}이(가) 비어 있습니다.`);
  if (len(text) > max) throw new EvalInputError(`${field}은(는) ${max}자 이하여야 합니다.`);
  return text;
}

function nullableStr(value: unknown, field: string, max: number, truncate = false): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new EvalInputError(`${field}은(는) 글자 또는 null이어야 합니다.`);
  const text = clean(value);
  if (truncate) return clip(text, max);
  if (len(text) > max) throw new EvalInputError(`${field}은(는) ${max}자 이하여야 합니다.`);
  return text;
}

function int(value: unknown, field: string, max = COUNT_MAX): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    throw new EvalInputError(`${field}은(는) 0 이상 ${max.toLocaleString("en-US")} 이하의 정수여야 합니다.`);
  }
  return value;
}

function counts(body: Record<string, unknown>): { done: number; total: number } {
  const done = int(body.done, "done");
  const total = int(body.total, "total");
  if (done > total) throw new EvalInputError("done은(는) total보다 클 수 없습니다.");
  return { done, total };
}

export function parseRunStart(body: unknown): RunStart {
  const b = asObject(body);
  const key = str(b.key, "key", 100);
  if (!/^[A-Za-z0-9-]{8,100}$/.test(key)) {
    throw new EvalInputError("key는 영문, 숫자, 하이픈으로 된 8~100자여야 합니다.");
  }
  const space = str(b.space, "space");
  const runId = str(b.runId, "runId");
  if (b.trigger !== "manual" && b.trigger !== "auto") throw new EvalInputError("trigger는 manual 또는 auto여야 합니다.");
  const trigger = b.trigger;
  const hasQuestionSet = b.questionSetId !== undefined && b.questionSetId !== null && b.questionSetId !== "";
  if (trigger === "auto" && !hasQuestionSet) throw new EvalInputError("자동 실행에는 questionSetId가 필요합니다.");
  if (trigger === "manual" && hasQuestionSet) throw new EvalInputError("명령 실행에는 questionSetId를 쓰지 않습니다.");
  const questionSetId = trigger === "auto" ? str(b.questionSetId, "questionSetId", 100) : null;
  const model = str(b.model, "model", 200, { trim: true });
  const judgeModel = str(b.judgeModel, "judgeModel", 200, { trim: true });

  if (typeof b.startedAt !== "string") throw new EvalInputError("startedAt은(는) 날짜 글자여야 합니다.");
  const startedAt = new Date(b.startedAt);
  if (Number.isNaN(startedAt.getTime())) throw new EvalInputError("startedAt을(를) 날짜로 읽을 수 없습니다.");

  if (!Array.isArray(b.arms) || b.arms.length === 0) throw new EvalInputError("arms는 한 개 이상의 배열이어야 합니다.");
  const arms = b.arms.map((arm) => {
    if (typeof arm !== "string" || !ARMS.includes(arm)) {
      throw new EvalInputError(`arms에 모르는 방식이 있습니다. (${ARMS.join(", ")} 중에서 고르세요.)`);
    }
    return arm;
  });
  if (new Set(arms).size !== arms.length) throw new EvalInputError("arms에 같은 방식이 두 번 들어 있습니다.");

  if (typeof b.questionSha256 !== "string" || !/^[0-9a-f]{64}$/.test(b.questionSha256)) {
    throw new EvalInputError("questionSha256은(는) 소문자 16진수 64자여야 합니다.");
  }
  const questionCount = int(b.questionCount, "questionCount");
  const { done, total } = counts(b);
  return { key, space, trigger, questionSetId, runId, startedAt, model, judgeModel, arms, questionCount, questionSha256: b.questionSha256, total, done };
}

export function parseRunProgress(body: unknown): RunProgress {
  return counts(asObject(body));
}

export function parseAbandon(body: unknown): { reason: string } {
  return { reason: str(asObject(body).reason, "reason", 500, { trim: true }) };
}

function strList(value: unknown, field: string, max = CELL_MAX): string[] {
  if (!Array.isArray(value)) throw new EvalInputError(`board.${field}은(는) 글자 배열이어야 합니다.`);
  return value.map((v) => str(v, `board.${field}`, max, { allowEmpty: true }));
}

function parseBoard(value: unknown): Board {
  const b = asObject(value, "board");
  const warning = b.warning === null ? null : str(b.warning, "board.warning", LINE_MAX, { allowEmpty: true });
  if (!Array.isArray(b.rows)) throw new EvalInputError("board.rows은(는) 배열이어야 합니다.");
  if (b.rows.length > ROWS_MAX) throw new EvalInputError(`board.rows은(는) ${ROWS_MAX}줄 이하여야 합니다.`);
  const rows = b.rows.map((row) => {
    const r = asObject(row, "board.rows의 줄");
    if (typeof r.sub !== "boolean") throw new EvalInputError("board.rows의 sub은(는) true 또는 false여야 합니다.");
    return { sub: r.sub, cells: strList(r.cells, "rows.cells") };
  });
  let list: Board["list"] = null;
  if (b.list !== null && b.list !== undefined) {
    const l = asObject(b.list, "board.list");
    list = {
      arm: str(l.arm, "board.list.arm", CELL_MAX, { allowEmpty: true }),
      label: str(l.label, "board.list.label", CELL_MAX, { allowEmpty: true }),
      accuracy: str(l.accuracy, "board.list.accuracy", CELL_MAX, { allowEmpty: true }),
      k: int(l.k, "board.list.k", Number.MAX_SAFE_INTEGER),
      n: int(l.n, "board.list.n", Number.MAX_SAFE_INTEGER),
      fabricated: int(l.fabricated, "board.list.fabricated", Number.MAX_SAFE_INTEGER),
    };
  }
  return {
    warning,
    title: str(b.title, "board.title", LINE_MAX, { allowEmpty: true }),
    counts: str(b.counts, "board.counts", LINE_MAX, { allowEmpty: true }),
    removed: strList(b.removed, "removed", LINE_MAX),
    columns: strList(b.columns, "columns"),
    rows,
    notes: strList(b.notes, "notes", LINE_MAX),
    list,
  };
}

function parseWrong(value: unknown, index: number): WrongInput {
  const w = asObject(value, `wrong[${index}]`);
  const f = (name: string) => `wrong[${index}].${name}`;
  return {
    qid: str(w.qid, f("qid")),
    question: clip(str(w.question, f("question"), Number.MAX_SAFE_INTEGER, { allowEmpty: true }), 2000),
    arm: str(w.arm, f("arm")),
    armLabel: str(w.armLabel, f("armLabel")),
    verdict: str(w.verdict, f("verdict")),
    verdictLabel: str(w.verdictLabel, f("verdictLabel")),
    cause: nullableStr(w.cause, f("cause"), 200),
    causeLabel: nullableStr(w.causeLabel, f("causeLabel"), 200),
    answer: nullableStr(w.answer, f("answer"), 8000, true),
  };
}

export function parseRunResult(body: unknown): RunResult {
  const b = asObject(body);
  if (b.status !== "done" && b.status !== "partial" && b.status !== "failed") {
    throw new EvalInputError("status는 done, partial, failed 중 하나여야 합니다.");
  }
  const status = b.status;
  const { done, total } = counts(b);

  let failure: string | null = null;
  if (status === "failed") {
    const text = typeof b.failure === "string" ? clean(b.failure) : "";
    if (text.trim().length === 0) {
      throw new EvalInputError("실패한 실행에는 failure(이유)가 필요합니다.");
    }
    failure = clip(text.replace(/\s*[\r\n]+\s*/g, " "), 500);
  }

  let summary: Record<string, unknown> | null = null;
  let board: Board | null = null;
  if (status === "failed") {
    if (b.summary !== null && b.summary !== undefined) summary = asObject(b.summary, "summary");
    if (b.board !== null && b.board !== undefined) board = parseBoard(b.board);
  } else {
    if (b.summary === null || b.summary === undefined) throw new EvalInputError("끝난 실행에는 summary가 필요합니다.");
    summary = asObject(b.summary, "summary");
    if (b.board === null || b.board === undefined) throw new EvalInputError("끝난 실행에는 board(점수표)가 필요합니다.");
    board = parseBoard(b.board);
  }

  const rawWrong = b.wrong ?? [];
  if (!Array.isArray(rawWrong)) throw new EvalInputError("wrong은(는) 배열이어야 합니다.");
  if (rawWrong.length > WRONG_MAX) throw new EvalInputError(`wrong은(는) ${WRONG_MAX}개 이하여야 합니다.`);
  const wrong = rawWrong.map(parseWrong);
  const wrongTotal = int(b.wrongTotal ?? wrong.length, "wrongTotal", Number.MAX_SAFE_INTEGER);
  if (wrongTotal < wrong.length) throw new EvalInputError("wrongTotal은(는) wrong의 개수보다 작을 수 없습니다.");

  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  if (b.usage !== null && b.usage !== undefined) {
    const u = asObject(b.usage, "usage");
    promptTokens = int(u.promptTokens, "usage.promptTokens", Number.MAX_SAFE_INTEGER);
    completionTokens = int(u.completionTokens, "usage.completionTokens", Number.MAX_SAFE_INTEGER);
  }

  // 측정이 실제로 끝난 시각. 없으면 저장할 때 받은 시각을 쓴다.
  let finishedAt: Date | null = null;
  if (b.finishedAt !== null && b.finishedAt !== undefined) {
    finishedAt = typeof b.finishedAt === "string" ? new Date(b.finishedAt) : null;
    if (finishedAt === null || Number.isNaN(finishedAt.getTime())) {
      throw new EvalInputError("finishedAt을(를) 날짜로 읽을 수 없습니다.");
    }
  }

  return { status, failure, done, total, summary, board, wrong, wrongTotal, promptTokens, completionTokens, finishedAt };
}
