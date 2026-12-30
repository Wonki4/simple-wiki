import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EVAL_SETTINGS, getEvalSettings, getQuestionSet, listSchedules, parseScheduleForm, parseSettingsForm,
  saveEvalSettings, saveQuestionSet, saveSchedule,
} from "@/lib/eval-settings";

const m = vi.hoisted(() => {
  const prisma = {
    space: { findUnique: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    evalSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    evalSpaceSchedule: { upsert: vi.fn() },
    evalQuestionSet: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
  return { prisma };
});
vi.mock("@/lib/db", () => ({ prisma: m.prisma }));

const example = readFileSync(new URL("../scripts/wiki-eval/examples/release-lab.questions.json", import.meta.url), "utf8");
const exampleCount = JSON.parse(example).questions.length;

const form = (entries: [string, string][]) => { const f = new FormData(); for (const [k, v] of entries) f.append(k, v); return f; };
const good: [string, string][] = [["autoRun", "on"], ["windowStart", "22:00"], ["windowEnd", "06:00"],
  ["weekday", "5"], ["weekday", "1"], ["weekday", "1"], ["models", " m-a , org/m b ,, m-a "], ["judgeModel", " "], ["concurrency", "4"]];

describe("설정 폼", () => {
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
  it("주기 폼은 고르기 하나(cadence)로 매일과 매주의 요일을 읽는다", () => {
    expect(parseScheduleForm(form([["enabled", "on"], ["cadence", "weekly-3"]]))).toEqual({ ok: true, value: { enabled: true, cadence: "weekly", weekday: 3 } });
    expect(parseScheduleForm(form([["cadence", "weekly-0"]]))).toEqual({ ok: true, value: { enabled: false, cadence: "weekly", weekday: 0 } });
    expect(parseScheduleForm(form([["cadence", "weekly-6"]]))).toEqual({ ok: true, value: { enabled: false, cadence: "weekly", weekday: 6 } });
    expect(parseScheduleForm(form([["cadence", "daily"]]))).toEqual({ ok: true, value: { enabled: false, cadence: "daily", weekday: null } });
  });
  it.each(["monthly", "weekly", "weekly-7", "weekly-", "weekly-1x", "weekly-01", ""])("주기 값 %j는 거절한다", (cadence) => {
    expect(parseScheduleForm(form([["cadence", cadence], ["weekday", "3"]]))).toEqual({ ok: false, error: "주기는 매일 또는 매주여야 합니다." });
  });
});

describe("DB 저장", () => {
  const p = m.prisma;
  beforeEach(() => {
    vi.clearAllMocks();
    p.$transaction.mockImplementation((fn: (tx: typeof p) => unknown) => fn(p));
    p.space.findUnique.mockResolvedValue({ id: "sp1", key: "release-lab" });
    p.user.findUnique.mockResolvedValue({ name: "홍길동", username: "hong" });
    p.evalQuestionSet.findFirst.mockResolvedValue(null);
    p.evalQuestionSet.create.mockResolvedValue({});
    p.evalSpaceSchedule.upsert.mockResolvedValue({});
  });
  const upload = () => saveQuestionSet({ spaceKey: "release-lab", text: example, byUserId: "u1" });

  it("설정 줄이 없으면 기본값", async () => {
    p.evalSettings.findUnique.mockResolvedValue(null);
    expect(await getEvalSettings()).toEqual({ ...DEFAULT_EVAL_SETTINGS, runnerSeenAt: null });
  });
  it("설정 저장은 runnerSeenAt을 건드리지 않는다", async () => {
    await saveEvalSettings({ ...DEFAULT_EVAL_SETTINGS });
    const arg = p.evalSettings.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ id: "default" });
    expect("runnerSeenAt" in arg.create).toBe(false);
    expect("runnerSeenAt" in arg.update).toBe(false);
  });
  it("설정 저장은 일곱 칸만 골라 쓴다(딸려 온 runnerSeenAt은 쓰지 않는다)", async () => {
    const extra = { ...DEFAULT_EVAL_SETTINGS, autoRun: true, models: ["m-a"], runnerSeenAt: new Date("2026-12-18T00:00:00Z") };
    await saveEvalSettings(extra);
    const arg = p.evalSettings.upsert.mock.calls[0][0];
    const seven = { autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [0, 1, 2, 3, 4, 5, 6], models: ["m-a"], judgeModel: null, concurrency: 4 };
    expect(arg.create).toEqual({ id: "default", ...seven });
    expect(arg.update).toEqual(seven);
  });
  it("질문 세트를 처음 올린다", async () => {
    expect(await upload()).toEqual({ ok: true, version: 1, questionCount: exampleCount });
    expect(p.evalQuestionSet.create.mock.calls[0][0].data).toMatchObject({
      spaceId: "sp1", content: example, version: 1, uploadedById: "u1", uploadedByName: "홍길동", questionCount: exampleCount,
    });
    expect(p.evalQuestionSet.create.mock.calls[0][0].data.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(p.evalSpaceSchedule.upsert.mock.calls[0][0].create).toMatchObject({ spaceId: "sp1", enabled: false, cadence: "daily" });
    expect(p.evalSpaceSchedule.upsert.mock.calls[0][0].update).toEqual({});
  });
  it("이름이 비면 username, 그것도 없으면 id", async () => {
    p.user.findUnique.mockResolvedValue({ name: "", username: "hong" });
    await upload();
    expect(p.evalQuestionSet.create.mock.calls[0][0].data.uploadedByName).toBe("hong");
    p.user.findUnique.mockResolvedValue({ name: "", username: null });
    await upload();
    expect(p.evalQuestionSet.create.mock.calls[1][0].data.uploadedByName).toBe("u1");
  });
  it("다른 내용을 다시 올리면 버전이 오른다", async () => {
    p.evalQuestionSet.findFirst.mockResolvedValue({ version: 3, sha256: "0".repeat(64) });
    expect(await upload()).toMatchObject({ ok: true, version: 4 });
  });
  it("가장 높은 버전과 같은 내용이면 저장하지 않는다", async () => {
    await upload();
    const sha = p.evalQuestionSet.create.mock.calls[0][0].data.sha256;
    p.evalQuestionSet.create.mockClear();
    p.evalQuestionSet.findFirst.mockResolvedValue({ version: 3, sha256: sha });
    expect(await upload()).toEqual({ ok: false, errors: ["지금 올라와 있는 질문 세트(버전 3)와 내용이 같습니다."] });
    expect(p.evalQuestionSet.create).not.toHaveBeenCalled();
  });
  it("없는 스페이스", async () => {
    p.space.findUnique.mockResolvedValue(null);
    expect(await saveQuestionSet({ spaceKey: "nope", text: example, byUserId: "u1" })).toEqual({ ok: false, errors: ["스페이스가 없습니다: nope"] });
    expect(p.evalQuestionSet.create).not.toHaveBeenCalled();
  });
  it("파일의 스페이스 키가 다르면 검사 이유 그대로", async () => {
    p.space.findUnique.mockResolvedValue({ id: "sp2", key: "other" });
    expect(await saveQuestionSet({ spaceKey: "other", text: example, byUserId: "u1" })).toEqual({
      ok: false, errors: ["파일의 스페이스 키(release-lab)가 올리는 스페이스(other)와 다릅니다."],
    });
    expect(p.evalQuestionSet.create).not.toHaveBeenCalled();
  });
  it("버전이 겹치면(P2002) 다시 올리라고 한다", async () => {
    p.evalQuestionSet.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
    expect(await upload()).toEqual({ ok: false, errors: ["방금 같은 스페이스에 다른 질문 세트가 올라왔습니다. 다시 올려 주세요."] });
  });
  it("그 밖의 오류는 그대로 던진다", async () => {
    p.evalQuestionSet.create.mockRejectedValue(new Error("boom"));
    await expect(upload()).rejects.toThrow("boom");
  });
  it("질문 세트가 없는 스페이스에는 주기를 저장하지 않는다", async () => {
    p.evalQuestionSet.findFirst.mockResolvedValue(null);
    expect(await saveSchedule("sp1", { enabled: true, cadence: "daily", weekday: null })).toBe(false);
    expect(p.evalSpaceSchedule.upsert).not.toHaveBeenCalled();
  });
  it("질문 세트가 있으면 주기를 저장한다", async () => {
    p.evalQuestionSet.findFirst.mockResolvedValue({ version: 1 });
    expect(await saveSchedule("sp1", { enabled: true, cadence: "weekly", weekday: 2 })).toBe(true);
    expect(p.evalSpaceSchedule.upsert.mock.calls[0][0]).toMatchObject({
      where: { spaceId: "sp1" }, update: { enabled: true, cadence: "weekly", weekday: 2 },
    });
  });
  it("listSchedules: 주기 줄이 없는 쪽은 꺼짐·매일", async () => {
    const at = new Date("2026-12-01T00:00:00Z");
    const set = (version: number) => ({ id: `q${version}`, version, questionCount: 5, sha256: "h", createdAt: at });
    p.space.findMany.mockResolvedValue([
      { id: "a", key: "alpha", name: "Alpha", evalSchedule: { enabled: true, cadence: "weekly", weekday: 3 }, evalQuestionSets: [set(2)] },
      { id: "b", key: "beta", name: "Beta", evalSchedule: null, evalQuestionSets: [set(1)] },
    ]);
    expect(await listSchedules()).toEqual([
      { spaceId: "a", spaceKey: "alpha", spaceName: "Alpha", enabled: true, cadence: "weekly", weekday: 3, questionSet: set(2) },
      { spaceId: "b", spaceKey: "beta", spaceName: "Beta", enabled: false, cadence: "daily", weekday: null, questionSet: set(1) },
    ]);
    const q = p.space.findMany.mock.calls[0][0];
    expect(q.orderBy).toEqual({ key: "asc" });
    expect(q.where).toEqual({ deletedAt: null, evalQuestionSets: { some: {} } });
  });
  it("getQuestionSet은 스페이스 키를 붙여 돌려준다", async () => {
    p.evalQuestionSet.findUnique.mockResolvedValue({ id: "q1", spaceId: "a", version: 2, sha256: "h", questionCount: 5, content: "{}", space: { key: "alpha" } });
    expect(await getQuestionSet("q1")).toEqual({ id: "q1", spaceId: "a", spaceKey: "alpha", version: 2, sha256: "h", questionCount: 5, content: "{}" });
    p.evalQuestionSet.findUnique.mockResolvedValue(null);
    expect(await getQuestionSet("zz")).toBeNull();
  });
});
