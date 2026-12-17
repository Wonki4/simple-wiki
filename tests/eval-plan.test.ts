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
  it("앞 시간대의 덜 풀린 실행이 실행기에서 중단됨이 됐고 소식이 이 시간대 앞이면 같은 조합을 새로 시작한다", () => {
    const lost = run({ status: "abandoned", startedAt: at("2026-12-17T14:00:00Z"), heartbeatAt: at("2026-12-17T21:00:00Z") });
    const p = planNext({ ...base(), runs: [lost] });
    expect(p.job).toEqual({ kind: "new", runId: null, spaceId: "s1", spaceKey: "alpha", model: "m-a", judgeModel: "m-a", concurrency: 4, questionSet: qs1 });
    expect(p.close).toEqual([]);
    expect(p.remaining).toBe(4);
  });
  it.each([
    ["이 시간대에 시작한", { startedAt: at("2026-12-18T14:00:00Z"), heartbeatAt: at("2026-12-18T14:05:00Z") }],
    ["앞 시간대에 시작해 이 시간대에 다시 열었던", { startedAt: at("2026-12-17T14:00:00Z"), heartbeatAt: at("2026-12-18T14:05:00Z") }],
  ])("%s 중단된 실행의 조합은 새 후보가 아니다", (_name, over) => {
    const closed = run({ status: "abandoned", ...over });
    const p = planNext({ ...base(), runs: [closed] });
    expect(p.job).toMatchObject({ kind: "new", spaceKey: "alpha", model: "m-b" });
    expect(p.remaining).toBe(3);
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
