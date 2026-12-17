import { beforeEach, describe, expect, it, vi } from "vitest";
import { evalTimeZone, formatDuration, formatEvalTime } from "@/lib/eval-time";
import { getRunDetail, historyHref, latestByModel, listEvalSpaces, listRuns, statusLabel } from "@/lib/eval-history";

const db = vi.hoisted(() => ({
  runFindMany: vi.fn(),
  runFindUnique: vi.fn(),
  runCount: vi.fn(),
  runGroupBy: vi.fn(),
  spaceFindMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    evalRun: {
      findMany: db.runFindMany,
      findUnique: db.runFindUnique,
      count: db.runCount,
      groupBy: db.runGroupBy,
    },
    space: { findMany: db.spaceFindMany },
  },
}));

// eval-store가 끌어오는 인증 묶음은 이 시험과 상관없다. 90일 상수는 진짜 것을 쓴다.
vi.mock("@/lib/eval-auth", () => ({ canTouchSpace: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

function row(model: string, day: string, accuracyText: string | null) {
  const at = new Date(`2026-12-${day}T00:00:00Z`);
  return {
    id: `${model}-${day}`, startedAt: at, finishedAt: at, heartbeatAt: at, model, judgeModel: "j",
    status: "done", trigger: "manual", done: 10, total: 10, failure: null,
    focusArm: null, focusLabel: null, accuracyText, fabricated: null, questionSetVersion: null,
  };
}

describe("이력 읽기와 시각 표시", () => {
  it("시각은 정한 시간대로 찍고, 틀린 시간대 값은 Asia/Seoul로 본다", () => {
    const at = new Date("2026-12-16T15:02:00Z");
    expect(formatEvalTime(at, "Asia/Seoul")).toBe("2026-12-17 00:02");
    expect(formatEvalTime(at, "UTC")).toBe("2026-12-16 15:02");
    expect(evalTimeZone({ EVAL_TIME_ZONE: "America/New_York" })).toBe("America/New_York");
    expect(evalTimeZone({ EVAL_TIME_ZONE: "Seoul/Nowhere" })).toBe("Asia/Seoul");
    expect(evalTimeZone({ EVAL_TIME_ZONE: "  " })).toBe("Asia/Seoul");
    expect(evalTimeZone({})).toBe("Asia/Seoul");
  });

  it("자정은 24시가 아니라 00시로 찍는다", () => {
    expect(formatEvalTime(new Date("2026-12-16T15:00:00Z"), "Asia/Seoul")).toBe("2026-12-17 00:00");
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
    expect(statusLabel(run("abandoned", "2026-12-16T00:00:00Z"), now)).toBe("중단됨");
    expect(statusLabel(run("weird", "2026-12-16T00:00:00Z"), now)).toBe("weird");
  });

  it("주소는 모델 이름을 그대로 실어 나른다", () => {
    expect(historyHref({})).toBe("/eval");
    expect(historyHref({ space: "release-lab", page: 1 })).toBe("/eval?space=release-lab");
    expect(historyHref({ space: "release-lab", model: "org/모델 v2", page: 2 })).toBe("/eval?space=release-lab&model=org%2F%EB%AA%A8%EB%8D%B8+v2&page=2");
    expect(historyHref({ run: "run-1" })).toBe("/eval?run=run-1");
  });

  it("모델마다 가장 최근에 끝난 실행과 그 앞 실행의 정확도", async () => {
    db.runFindMany.mockResolvedValue([
      row("a", "17", "90.0% 9/10 (59~99%)"),
      row("b", "16", "50.0% 5/10 (23~77%)"),
      row("a", "15", "80.0% 8/10 (49~95%)"),
    ]);
    const rows = await latestByModel("space-1");
    expect(rows.map((r) => [r.model, r.run.accuracyText, r.previousAccuracy])).toEqual([
      ["a", "90.0% 9/10 (59~99%)", "80.0% 8/10 (49~95%)"],
      ["b", "50.0% 5/10 (23~77%)", null],
    ]);
    expect(db.runFindMany.mock.calls[0][0]).toMatchObject({ where: { spaceId: "space-1", status: "done" }, orderBy: { startedAt: "desc" }, take: 1000 });
  });

  it("쪽 넘김", async () => {
    db.runCount.mockResolvedValue(61);
    db.runFindMany.mockResolvedValue([]);
    db.runGroupBy.mockResolvedValue([{ model: "b" }, { model: "a" }]);
    const r = await listRuns({ spaceId: "space-1", model: "a", page: 9 });
    expect([r.page, r.totalPages, r.models]).toEqual([3, 3, ["a", "b"]]);
    expect(db.runFindMany).toHaveBeenCalledTimes(1);
    expect(db.runFindMany.mock.calls.at(-1)![0]).toMatchObject({ where: { spaceId: "space-1", model: "a" }, orderBy: { startedAt: "desc" }, skip: 60, take: 30 });
    expect(db.runGroupBy.mock.calls[0][0]).toMatchObject({ by: ["model"], where: { spaceId: "space-1" } });
  });

  it("실행이 없으면 한 쪽이고 모델로 거르지 않으면 model 조건이 없다", async () => {
    db.runCount.mockResolvedValue(0);
    db.runFindMany.mockResolvedValue([]);
    db.runGroupBy.mockResolvedValue([]);
    const r = await listRuns({ spaceId: "space-1", model: null, page: 0 });
    expect([r.page, r.totalPages]).toEqual([1, 1]);
    expect(db.runFindMany.mock.calls[0][0].where).toEqual({ spaceId: "space-1" });
    expect(db.runFindMany.mock.calls[0][0]).toMatchObject({ skip: 0 });
  });

  it("실행이 있는 스페이스만, 최근 실행이 있는 쪽이 먼저", async () => {
    db.runGroupBy.mockResolvedValue([
      { spaceId: "s1", _max: { startedAt: new Date("2026-12-10T00:00:00Z") } },
      { spaceId: "s2", _max: { startedAt: new Date("2026-12-16T00:00:00Z") } },
    ]);
    db.spaceFindMany.mockResolvedValue([
      { id: "s1", key: "one", name: "One" },
      { id: "s2", key: "two", name: "Two" },
    ]);
    expect(await listEvalSpaces()).toEqual([
      { id: "s2", key: "two", name: "Two" },
      { id: "s1", key: "one", name: "One" },
    ]);
    expect(db.spaceFindMany.mock.calls[0][0]).toMatchObject({ where: { id: { in: ["s1", "s2"] } } });
  });

  it("실행 하나의 자세한 내용은 틀린 답을 position 순으로 싣는다", async () => {
    const base = row("a", "17", "90.0% 9/10 (59~99%)");
    db.runFindUnique.mockResolvedValue({
      ...base, spaceId: "space-1", clientRunId: "c1", arms: "x,y", questionCount: 10, questionSha256: "abc",
      wrongTotal: 1, promptTokens: BigInt(5), completionTokens: BigInt(6), board: { title: "t" },
      wrongAnswers: [{ qid: "q1", question: "?", armLabel: "A", verdictLabel: "틀림", causeLabel: null, answer: "x", id: "w", runId: "r", position: 0 }],
    });
    const d = await getRunDetail("run-1");
    expect(d?.board).toEqual({ title: "t" });
    expect(d?.promptTokens).toBe(BigInt(5));
    expect(d?.wrongAnswers).toEqual([{ qid: "q1", question: "?", armLabel: "A", verdictLabel: "틀림", causeLabel: null, answer: "x" }]);
    expect(db.runFindUnique.mock.calls[0][0]).toMatchObject({ where: { id: "run-1" }, include: { wrongAnswers: { orderBy: { position: "asc" } } } });
    db.runFindUnique.mockResolvedValue(null);
    expect(await getRunDetail("nope")).toBeNull();
  });

  it("시작이 90일을 넘게 앞서면 틀린 답의 글을 가린다", async () => {
    const now = new Date("2026-12-17T00:00:00Z");
    const make = (startedAt: Date) => ({
      ...row("a", "17", null), startedAt, spaceId: "space-1", clientRunId: "c1", arms: "x", questionCount: 10, questionSha256: "abc",
      wrongTotal: 1, promptTokens: null, completionTokens: null, board: null,
      wrongAnswers: [{ qid: "q1", question: "?", armLabel: "A", verdictLabel: "틀림", causeLabel: null, answer: "글자", position: 0 }],
    });
    db.runFindUnique.mockResolvedValue(make(new Date(now.getTime() - 91 * 86_400_000)));
    expect((await getRunDetail("r", now))?.wrongAnswers.map((w) => w.answer)).toEqual([null]);
    db.runFindUnique.mockResolvedValue(make(new Date(now.getTime() - 89 * 86_400_000)));
    expect((await getRunDetail("r", now))?.wrongAnswers.map((w) => w.answer)).toEqual(["글자"]);
    db.runFindUnique.mockResolvedValue(make(new Date(now.getTime() - 90 * 86_400_000)));
    expect((await getRunDetail("r", now))?.wrongAnswers.map((w) => w.answer)).toEqual(["글자"]);
  });
});
