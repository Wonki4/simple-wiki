import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  loadPlan: vi.fn(),
  getEvalSettings: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { evalRun: { findFirst: mocks.findFirst } } }));
vi.mock("@/lib/eval-next", () => ({ loadPlan: mocks.loadPlan }));
vi.mock("@/lib/eval-settings", () => ({ getEvalSettings: mocks.getEvalSettings }));
vi.mock("@/lib/eval-auth", () => ({ canTouchSpace: vi.fn() })); // eval-history가 끌어오는 eval-store의 인증 묶음

import { getEvalOverview, runnerState } from "@/lib/eval-overview";

const now = new Date("2026-12-18T15:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const MIN = 60_000;
const running = { spaceName: "엔지니어링", model: "gpt-x", done: 3, total: 33 };

describe("runnerState", () => {
  it("도는 중인 실행의 소식이 5분 안이면 도는 중이다(실행기 응답이 오래됐어도)", () => {
    expect(runnerState({ now, runnerSeenAt: ago(30 * MIN), running: { ...running, heartbeatAt: ago(1 * MIN) } }))
      .toEqual({ kind: "running", ...running });
  });

  it("도는 중인 실행의 소식이 끊겼어도 실행기 응답이 5분 안이면 대기 중이다", () => {
    expect(runnerState({ now, runnerSeenAt: ago(1 * MIN), running: { ...running, heartbeatAt: ago(6 * MIN) } }))
      .toEqual({ kind: "idle" });
  });

  it("도는 중이 없고 실행기 응답이 4분 59초 전이면 대기 중이다", () => {
    expect(runnerState({ now, runnerSeenAt: ago(4 * MIN + 59_000), running: null })).toEqual({ kind: "idle" });
  });

  it("도는 중이 없고 실행기 응답이 5분 1초 전이면 응답 없음이다", () => {
    const seen = ago(5 * MIN + 1_000);
    expect(runnerState({ now, runnerSeenAt: seen, running: null })).toEqual({ kind: "silent", lastSeenAt: seen });
  });

  it("실행기가 응답한 적이 없으면 응답 없음이고 시각이 없다", () => {
    expect(runnerState({ now, runnerSeenAt: null, running: null })).toEqual({ kind: "silent", lastSeenAt: null });
  });
});

describe("getEvalOverview", () => {
  const settings = {
    autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 2, 3, 4, 5],
    models: ["gpt-x"], judgeModel: null, concurrency: 4, runnerSeenAt: ago(1 * MIN),
  };
  const lastRun = {
    id: "r9", model: "gpt-x", status: "done", done: 33, total: 33,
    startedAt: ago(60 * MIN), heartbeatAt: ago(30 * MIN), space: { key: "eng", name: "엔지니어링" },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getEvalSettings.mockResolvedValue(settings);
    mocks.findFirst.mockImplementation(async (args: { where: { status?: string } }) =>
      args.where.status === "running" ? null : lastRun);
  });

  it("시간대 안이면 끝 시각과 남은 일의 수를 주고, 마지막 자동 실행을 상태 말과 함께 준다", async () => {
    const end = new Date("2026-12-18T21:00:00Z");
    mocks.loadPlan.mockResolvedValue({ reason: "none", window: { start: ago(MIN), end, weekday: 5 }, job: null, close: [], remaining: 2 });
    const o = await getEvalOverview(now);
    expect(mocks.loadPlan).toHaveBeenCalledWith(now, null);
    expect(o.next).toEqual({ kind: "inside", end });
    expect(o.remaining).toBe(2);
    expect(o.runner).toEqual({ kind: "idle" });
    expect(o.lastAuto).toEqual({
      id: "r9", spaceKey: "eng", spaceName: "엔지니어링", model: "gpt-x", startedAt: lastRun.startedAt, label: "끝남",
    });
    for (const call of mocks.findFirst.mock.calls) expect(call[0].where.trigger).toBe("auto");
  });

  it("꺼져 있으면 다음 실행은 off이고 남은 일은 숫자가 아니다", async () => {
    mocks.getEvalSettings.mockResolvedValue({ ...settings, autoRun: false });
    mocks.loadPlan.mockResolvedValue({ reason: "off", window: { start: ago(MIN), end: now, weekday: 5 }, job: null, close: [], remaining: 0 });
    const o = await getEvalOverview(now);
    expect(o.next).toEqual({ kind: "off" });
    expect(o.remaining).toBeNull();
  });

  it("시간대 밖이면 다음 시작 시각을, 요일이 없으면 never를 준다", async () => {
    mocks.loadPlan.mockResolvedValue({ reason: "outside", window: null, job: null, close: [], remaining: 0 });
    const o = await getEvalOverview(now);
    // 2026-12-18 15:00Z = 토 00:00 KST → 다음 평일 시작은 월 22:00 KST
    expect(o.next).toEqual({ kind: "at", start: new Date("2026-12-21T13:00:00Z") });
    expect(o.remaining).toBeNull();

    mocks.getEvalSettings.mockResolvedValue({ ...settings, weekdays: [] });
    expect((await getEvalOverview(now)).next).toEqual({ kind: "never" });
  });

  it("자동 실행이 없으면 lastAuto는 null이고, 도는 중인 자동 실행이 있으면 실행기는 도는 중이다", async () => {
    mocks.loadPlan.mockResolvedValue({ reason: "busy", window: { start: ago(MIN), end: now, weekday: 5 }, job: null, close: [], remaining: 1 });
    mocks.findFirst.mockImplementation(async (args: { where: { status?: string } }) =>
      args.where.status === "running"
        ? { model: "gpt-x", done: 3, total: 33, heartbeatAt: ago(MIN), space: { name: "엔지니어링" } }
        : null);
    const o = await getEvalOverview(now);
    expect(o.lastAuto).toBeNull();
    expect(o.runner).toEqual({ kind: "running", ...running });
  });
});
