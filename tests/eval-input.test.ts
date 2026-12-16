import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EvalInputError,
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
