import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EvalInputError,
  parseAbandon,
  parseRunProgress,
  parseRunResult,
  parseRunStart,
} from "@/lib/eval-input";

const contract = JSON.parse(readFileSync("scripts/wiki-eval/tests/fixtures/publish-contract.json", "utf8"));

describe("eval-input", () => {
  it("측정 도구가 만든 요청을 그대로 받는다", () => {
    const start = parseRunStart(contract.start);
    expect(start).toMatchObject({ key: "k-12345678", space: "s", trigger: "manual", model: "m", arms: ["wiki"], total: 3, done: 2 });
    expect(start.startedAt.toISOString()).toBe("2026-12-16T15:02:46.000Z");
    expect(start.questionSetId).toBeNull();
    expect(parseRunProgress(contract.progress)).toEqual({ done: 2, total: 3 });
    const result = parseRunResult(contract.result);
    expect(result.status).toBe("partial");
    expect(result.board).toEqual(contract.result.board);
    expect(result.wrong).toEqual(contract.result.wrong);
    expect([result.wrongTotal, result.promptTokens, result.completionTokens]).toEqual([2, 30, 12]);
    expect(result.finishedAt).toEqual(new Date("2026-12-16T15:03:08.000Z"));
    expect(parseRunResult(contract.failed)).toMatchObject({ status: "failed", summary: null, board: null, wrong: [], promptTokens: null, finishedAt: null });
  });

  it("자동 실행의 시작은 질문 세트를 품는다", () => {
    expect(parseRunStart(contract.startAuto)).toMatchObject({ trigger: "auto", questionSetId: "qs-1" });
    expect(parseRunStart(contract.start)).toMatchObject({ trigger: "manual", questionSetId: null });
  });

  function errorOf(call: () => unknown): EvalInputError {
    try {
      call();
    } catch (e) {
      expect(e).toBeInstanceOf(EvalInputError);
      return e as EvalInputError;
    }
    throw new Error("거절하지 않았습니다.");
  }

  it.each([
    ["자동인데 questionSetId가 없다", { ...contract.start, trigger: "auto" }, "자동 실행에는 questionSetId가 필요합니다."],
    ["자동인데 questionSetId가 null", { ...contract.startAuto, questionSetId: null }, "자동 실행에는 questionSetId가 필요합니다."],
    ["명령인데 questionSetId가 있다", { ...contract.start, questionSetId: "qs-1" }, "명령 실행에는 questionSetId를 쓰지 않습니다."],
  ])("400: %s", (_name, body, message) => {
    const error = errorOf(() => parseRunStart(body));
    expect(error.status).toBe(400);
    expect(error.message).toBe(message);
  });

  it.each([
    ["질문 세트 id가 101자", { ...contract.startAuto, questionSetId: "q".repeat(101) }],
    ["질문 세트 id가 글자가 아님", { ...contract.startAuto, questionSetId: 7 }],
    ["모르는 시작 방식", { ...contract.startAuto, trigger: "scheduled" }],
  ])("400: %s", (_name, body) => {
    expect(errorOf(() => parseRunStart(body)).status).toBe(400);
  });

  it("중단 알림의 이유를 다듬어 받는다", () => {
    expect(parseAbandon(contract.abandon)).toEqual({ reason: "실행 폴더가 없어 이어 돌릴 수 없습니다." });
    expect(parseAbandon({ reason: "  이유  " })).toEqual({ reason: "이유" });
    expect(parseAbandon({ reason: "가".repeat(500) }).reason).toHaveLength(500);
  });

  it.each([["빈 이유", { reason: "" }], ["공백뿐", { reason: "   " }], ["501자", { reason: "가".repeat(501) }], ["글자가 아님", { reason: 3 }], ["없음", {}], ["객체가 아님", []]])(
    "중단 알림 400: %s",
    (_name, body) => {
      expect(errorOf(() => parseAbandon(body)).status).toBe(400);
    },
  );

  it("finishedAt: 없거나 null이면 null, 날짜 글자면 그 날짜", () => {
    const { finishedAt: _drop, ...without } = contract.result;
    expect(parseRunResult(without).finishedAt).toBeNull();
    expect(parseRunResult({ ...contract.result, finishedAt: null }).finishedAt).toBeNull();
    expect(parseRunResult({ ...contract.result, finishedAt: "2026-12-17T09:30:00+09:00" }).finishedAt).toEqual(new Date("2026-12-17T00:30:00.000Z"));
  });

  it.each([["어제"], [""], [1766000000000], [{}], [true]])("finishedAt을 날짜로 읽을 수 없으면 400: %j", (finishedAt) => {
    let error: unknown;
    try {
      parseRunResult({ ...contract.result, finishedAt });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EvalInputError);
    expect((error as EvalInputError).status).toBe(400);
    expect((error as EvalInputError).message).toBe("finishedAt을(를) 날짜로 읽을 수 없습니다.");
  });

  it.each([
    ["객체가 아님", () => parseRunStart([])],
    ["짧은 key", () => parseRunStart({ ...contract.start, key: "abc" })],
    ["자동 실행", () => parseRunStart({ ...contract.start, trigger: "auto" })],
    ["모르는 방식", () => parseRunStart({ ...contract.start, arms: ["wiki", "x"] })],
    ["중복 방식", () => parseRunStart({ ...contract.start, arms: ["wiki", "wiki"] })],
    ["읽히지 않는 시각", () => parseRunStart({ ...contract.start, startedAt: "어제" })],
    ["나쁜 해시", () => parseRunStart({ ...contract.start, questionSha256: "AA" })],
    ["done이 total보다 큼", () => parseRunProgress({ done: 4, total: 3 })],
    ["소수", () => parseRunProgress({ done: 1.5, total: 3 })],
    ["모르는 상태", () => parseRunResult({ ...contract.result, status: "running" })],
    ["점수표 없는 끝난 실행", () => parseRunResult({ ...contract.result, board: null })],
    ["이유 없는 실패", () => parseRunResult({ ...contract.failed, failure: "" })],
    ["틀린 답 2,001개", () => parseRunResult({ ...contract.result, wrong: Array(2001).fill(contract.result.wrong[0]), wrongTotal: 2001 })],
    ["wrongTotal이 실은 수보다 작음", () => parseRunResult({ ...contract.result, wrongTotal: 1 })],
    ["음수 토큰", () => parseRunResult({ ...contract.result, usage: { promptTokens: -1, completionTokens: 1 } })],
    ["list의 k가 소수", () => parseRunResult({ ...contract.result, board: { ...contract.result.board, list: { ...contract.result.board.list, k: 0.5 } } })],
  ])("거절: %s", (_name, call) => {
    expect(call).toThrow(EvalInputError);
  });

  it("뺀 질문과 메모 줄은 500자를 넘어도 그대로 받는다", () => {
    const line = (head: string, fill: string) => head + fill.repeat(5000 - [...head].length);
    const removed = ["뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 50", line("  바뀜: ", "가")];
    const notes = [line("뒤처진 위키 질문만: ", "나")];
    expect([...removed[1]].length).toBe(5000);
    expect([...notes[0]].length).toBe(5000);
    const r = parseRunResult({ ...contract.result, board: { ...contract.result.board, removed, notes } });
    expect(r.board!.removed).toEqual(removed);
    expect(r.board!.notes).toEqual(notes);
  });

  it("뺀 질문 줄이 20,000자를 넘으면 400으로 거절한다", () => {
    const removed = ["x".repeat(20_001)];
    let error: unknown;
    try {
      parseRunResult({ ...contract.result, board: { ...contract.result.board, removed } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EvalInputError);
    expect((error as EvalInputError).status).toBe(400);
  });

  it("PostgreSQL이 담지 못하는 글자를 걸러 낸다", () => {
    const wrong = { ...contract.result.wrong[0], answer: "a\u0000b", question: "\ud800x" };
    const r = parseRunResult({ ...contract.result, wrong: [wrong], wrongTotal: 1 });
    expect(r.wrong[0].answer).toBe("ab");
    expect(r.wrong[0].question).toBe("\ufffdx");
    const board = { ...contract.result.board, notes: ["x\u0000\udc00"], rows: [{ sub: false, cells: ["\u0000위키만"] }] };
    const b = parseRunResult({ ...contract.result, board }).board!;
    expect(b.notes).toEqual(["x\ufffd"]);
    expect(b.rows[0].cells).toEqual(["위키만"]);
    expect(parseRunResult({ ...contract.failed, failure: "이유\u0000" }).failure).toBe("이유");
    expect(parseRunStart({ ...contract.start, model: "\u0000 m \u0000" }).model).toBe("m");
    expect(() => parseRunStart({ ...contract.start, model: "\u0000" })).toThrow("model이(가) 비어 있습니다.");
    const summary = { ...contract.result.summary, model: "m\u0000" };
    expect(parseRunResult({ ...contract.result, summary }).summary).toEqual(summary);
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
});
