import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerNext, loadPlan } from "@/lib/eval-next";

const db = vi.hoisted(() => ({
  settingsFindUnique: vi.fn(),
  settingsUpsert: vi.fn(),
  scheduleFindMany: vi.fn(),
  questionSetFindMany: vi.fn(),
  runFindMany: vi.fn(),
  runGroupBy: vi.fn(),
  runUpdateMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    evalSettings: { findUnique: db.settingsFindUnique, upsert: db.settingsUpsert },
    evalSpaceSchedule: { findMany: db.scheduleFindMany },
    evalQuestionSet: { findMany: db.questionSetFindMany },
    evalRun: { findMany: db.runFindMany, groupBy: db.runGroupBy, updateMany: db.runUpdateMany },
  },
}));

const contract = JSON.parse(
  readFileSync(new URL("../scripts/wiki-eval/tests/fixtures/publish-contract.json", import.meta.url), "utf8"),
);

// 2026-12-19(토) 00:00 KST. 시간대 22:00~06:00은 2026-12-18 22:00 KST(13:00Z)에 시작했다.
const now = new Date("2026-12-18T15:00:00Z");
const windowStart = new Date("2026-12-18T13:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

const admin = { userId: "u1", groups: [], isWikiAdmin: true, via: "token", tokenName: "t", tokenId: "t1", tokenScope: { readOnly: true, spaceId: null } };
const scopedTo = (spaceId: string) => ({ ...admin, tokenScope: { readOnly: false, spaceId } });

const settingsRow = {
  id: "default", autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [0, 1, 2, 3, 4, 5, 6],
  models: ["m-a"], judgeModel: null, concurrency: 4, runnerSeenAt: null,
};
const schedule = (spaceId: string, key: string) => ({ spaceId, enabled: true, cadence: "daily", weekday: null, space: { key } });
const questionSet = { id: "qs-1", spaceId: "space-1", version: 3, sha256: contract.questionSet.sha256 };
const autoRun = (over: Record<string, unknown>) => ({
  id: "run-7", spaceId: "space-1", model: "m-a", judgeModel: "m-a", status: "running", questionSetId: "qs-1",
  startedAt: ago(40), heartbeatAt: ago(10), ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EVAL_TIME_ZONE", "Asia/Seoul");
  db.settingsFindUnique.mockResolvedValue(settingsRow);
  db.settingsUpsert.mockResolvedValue({});
  db.scheduleFindMany.mockResolvedValue([schedule("space-1", "release-lab")]);
  db.questionSetFindMany.mockResolvedValue([questionSet]);
  db.runFindMany.mockResolvedValue([]);
  db.runGroupBy.mockResolvedValue([]);
  db.runUpdateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("할 일 묻기", () => {
  it("켜진 설정, 주기 하나, 질문 세트 하나, 실행 없음이면 새 일을 준다", async () => {
    const answer = await answerNext(admin as never, now);
    expect(answer).toEqual({
      job: {
        kind: "new", runId: null, space: "release-lab", model: "m-a", judgeModel: "m-a", concurrency: 4,
        questionSet: { id: "qs-1", version: 3, sha256: contract.questionSet.sha256 },
      },
      windowEnd: "2026-12-18T21:00:00.000Z",
      reason: "job",
    });
    expect(answer).toEqual(contract.next);
    expect(Object.keys(answer)).toEqual(Object.keys(contract.next));
    expect(Object.keys(answer.job!)).toEqual(Object.keys(contract.next.job));
  });

  it("설정 줄이 없으면 꺼짐이고, 그래도 실행기 응답 시각을 적는다", async () => {
    db.settingsFindUnique.mockResolvedValue(null);
    expect(await answerNext(admin as never, now)).toEqual({ job: null, windowEnd: null, reason: "off" });
    expect(db.settingsUpsert).toHaveBeenCalledTimes(1);
    expect(db.settingsUpsert.mock.calls[0][0].create).toMatchObject({ id: "default", autoRun: false, runnerSeenAt: now });
  });

  it("시간대 밖이면 windowEnd 없이 outside", async () => {
    const noon = new Date("2026-12-18T03:00:00Z"); // 12:00 KST
    expect(await answerNext(admin as never, noon)).toEqual(contract.nextIdle);
  });

  it("부를 때마다 runnerSeenAt만 적는다", async () => {
    await answerNext(admin as never, now);
    await answerNext(admin as never, now);
    expect(db.settingsUpsert).toHaveBeenCalledTimes(2);
    for (const [arg] of db.settingsUpsert.mock.calls) {
      expect(arg.where).toEqual({ id: "default" });
      expect(arg.update).toEqual({ runnerSeenAt: now });
    }
  });

  it.each(["session", "oauth"])("토큰이 아닌 %s로 물으면 실행기 응답 시각을 적지 않는다(답과 닫기는 같다)", async (via) => {
    db.runFindMany.mockResolvedValue([autoRun({ heartbeatAt: ago(10) })]);
    const answer = await answerNext({ ...admin, via, tokenName: null, tokenId: null, tokenScope: undefined } as never, now);
    expect(db.settingsUpsert).not.toHaveBeenCalled();
    expect(db.runUpdateMany).toHaveBeenCalledTimes(1);
    expect(answer.job).toMatchObject({ kind: "resume", runId: "run-7" });
  });

  it("소식이 10분 끊긴 자동 실행은 덜 풀림으로 닫고 그 실행을 잇게 한다", async () => {
    db.runFindMany.mockResolvedValue([autoRun({ heartbeatAt: ago(10) })]);
    const answer = await answerNext(admin as never, now);
    expect(db.runUpdateMany).toHaveBeenCalledTimes(1);
    expect(db.runUpdateMany).toHaveBeenCalledWith({
      // 계획을 읽은 뒤 늦게 온 소식이 있으면 닫지 않는다.
      where: { id: "run-7", trigger: "auto", status: "running", heartbeatAt: { lte: ago(5) } },
      data: { status: "partial" },
    });
    expect(answer.reason).toBe("job");
    expect(answer.job).toMatchObject({ kind: "resume", runId: "run-7", space: "release-lab", model: "m-a" });
  });

  it("설정에서 빠진 모델의 덜 풀린 실행은 중단됨으로 닫는다", async () => {
    db.runFindMany.mockResolvedValue([autoRun({ model: "m-old", judgeModel: "m-old", status: "partial", heartbeatAt: ago(30) })]);
    const answer = await answerNext(admin as never, now);
    expect(db.runUpdateMany).toHaveBeenCalledWith({
      where: { id: "run-7", trigger: "auto", status: { in: ["running", "partial"] } },
      data: { status: "abandoned", failure: "설정이나 질문 세트가 바뀌어 이어 돌리지 않습니다.", finishedAt: now },
    });
    expect(answer.job).toMatchObject({ kind: "new", model: "m-a" });
  });

  it("상태 바꿈은 답을 돌려주기 전에 적용한다", async () => {
    let applied = false;
    db.runFindMany.mockResolvedValue([autoRun({ heartbeatAt: ago(10) })]);
    db.runUpdateMany.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      applied = true;
      return { count: 1 };
    });
    await answerNext(admin as never, now);
    expect(applied).toBe(true);
  });

  it("모든 실행 질의는 자동 실행만 읽는다", async () => {
    await answerNext(admin as never, now);
    await answerNext(admin as never, new Date("2026-12-18T03:00:00Z"));
    await loadPlan(now, "space-1");
    expect(db.runFindMany).toHaveBeenCalledTimes(3);
    expect(db.runGroupBy).toHaveBeenCalledTimes(3);
    for (const [arg] of [...db.runFindMany.mock.calls, ...db.runGroupBy.mock.calls]) {
      expect(arg.where.trigger).toBe("auto");
    }
  });

  it("시간대 안이면 이번 시간대에 시작했거나 소식이 있던 실행도 읽고, 밖이면 도는 중·덜 풀림만 읽는다", async () => {
    await answerNext(admin as never, now);
    expect(db.runFindMany.mock.calls[0][0].where).toEqual({
      trigger: "auto",
      OR: [
        { status: { in: ["running", "partial"] } },
        { startedAt: { gte: windowStart } },
        { heartbeatAt: { gte: windowStart } },
      ],
    });
    await answerNext(admin as never, new Date("2026-12-18T03:00:00Z"));
    expect(db.runFindMany.mock.calls[1][0].where).toEqual({ trigger: "auto", status: { in: ["running", "partial"] } });
    expect(db.runGroupBy.mock.calls[0][0]).toMatchObject({ by: ["spaceId", "model"], where: { trigger: "auto" }, _max: { heartbeatAt: true } });
  });

  it("조합마다 가장 늦은 소식이 이른 조합부터 고른다", async () => {
    db.settingsFindUnique.mockResolvedValue({ ...settingsRow, models: ["m-a", "m-b"] });
    db.runGroupBy.mockResolvedValue([
      { spaceId: "space-1", model: "m-a", _max: { heartbeatAt: ago(60 * 24) } },
      { spaceId: "space-1", model: "m-b", _max: { heartbeatAt: ago(60 * 48) } },
    ]);
    expect((await answerNext(admin as never, now)).job).toMatchObject({ model: "m-b" });
  });

  it("스페이스 하나로 한정된 토큰에는 그 스페이스의 일만 준다", async () => {
    db.scheduleFindMany.mockResolvedValue([schedule("space-a", "alpha"), schedule("space-1", "release-lab")]);
    db.questionSetFindMany.mockResolvedValue([{ id: "qs-a", spaceId: "space-a", version: 1, sha256: "b".repeat(64) }, questionSet]);
    expect((await answerNext(admin as never, now)).job).toMatchObject({ space: "alpha" });
    expect((await answerNext(scopedTo("space-1") as never, now)).job).toMatchObject({ space: "release-lab", questionSet: { id: "qs-1" } });
  });

  it("loadPlan은 아무것도 쓰지 않는다", async () => {
    db.runFindMany.mockResolvedValue([autoRun({ heartbeatAt: ago(10) })]);
    const plan = await loadPlan(now, null);
    expect(plan.close).toEqual([{ runId: "run-7", status: "partial" }]);
    expect(db.runUpdateMany).not.toHaveBeenCalled();
    expect(db.settingsUpsert).not.toHaveBeenCalled();
  });
});
