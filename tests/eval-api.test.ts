import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVAL_BODY_LIMIT } from "@/lib/eval-input";
import { POST as openRoute } from "@/app/api/eval/runs/route";
import { POST as progressRoute } from "@/app/api/eval/runs/[id]/progress/route";
import { POST as resultRoute } from "@/app/api/eval/runs/[id]/result/route";
import { POST as abandonRoute } from "@/app/api/eval/runs/[id]/abandon/route";
import { GET as questionSetRoute } from "@/app/api/eval/question-sets/[id]/route";
import { GET as nextRoute } from "@/app/api/eval/next/route";

const m = vi.hoisted(() => {
  const prisma = {
    space: { findUnique: vi.fn() },
    evalRun: {
      findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    },
    evalWrongAnswer: { deleteMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    evalQuestionSet: { findUnique: vi.fn(), findMany: vi.fn() },
    evalSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    evalSpaceSchedule: { findMany: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
  return { prisma, resolveApiActor: vi.fn(), rateLimitResponse: vi.fn() };
});
vi.mock("@/lib/api-auth", () => ({ resolveApiActor: m.resolveApiActor, rateLimitResponse: m.rateLimitResponse }));
vi.mock("@/lib/db", () => ({ prisma: m.prisma }));

const contract = JSON.parse(
  readFileSync(new URL("../scripts/wiki-eval/tests/fixtures/publish-contract.json", import.meta.url), "utf8"),
);

const admin = { userId: "u1", groups: [], isWikiAdmin: true, via: "session", tokenName: null, tokenId: null };
const readOnlyToken = { ...admin, via: "token", tokenScope: { readOnly: true, spaceId: null } };
const scopedToken = { ...admin, via: "token", tokenScope: { readOnly: false, spaceId: "space-other" } };
const member = { ...admin, isWikiAdmin: false };

function post(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/eval/runs", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const idCtx = { params: Promise.resolve({ id: "run-1" }) };
const call = {
  runs: (body: unknown, headers?: Record<string, string>) => openRoute(post(body, headers)),
  progress: (body: unknown, headers?: Record<string, string>) => progressRoute(post(body, headers), idCtx),
  result: (body: unknown, headers?: Record<string, string>) => resultRoute(post(body, headers), idCtx),
  abandon: (body: unknown, headers?: Record<string, string>) => abandonRoute(post(body, headers), idCtx),
};
const bodies = { runs: contract.start, progress: contract.progress, result: contract.result, abandon: contract.abandon };
const get = {
  questionSet: (id = "qs-1") =>
    questionSetRoute(new NextRequest(`http://localhost/api/eval/question-sets/${id}`), { params: Promise.resolve({ id }) }),
  next: () => nextRoute(new NextRequest("http://localhost/api/eval/next")),
};

// 가짜 prisma의 모든 함수가 불린 횟수
function dbCalls() {
  const fns = Object.values(m.prisma).flatMap((v) => (typeof v === "function" ? [v] : Object.values(v)));
  return fns.reduce((n, f) => n + (f as ReturnType<typeof vi.fn>).mock.calls.length, 0);
}

// 자동 실행: 질문 세트 qs-1(스페이스 space-1, 버전 3)의 해시로 연다.
const autoStart = { ...contract.startAuto, questionSha256: contract.questionSet.sha256 };
const questionSetRow = {
  id: "qs-1", spaceId: "space-1", version: 3, sha256: contract.questionSet.sha256, questionCount: 1,
  content: contract.questionSet.content, space: { key: "release-lab" },
};
type FakeRun = { id: string; trigger: string; status: string; heartbeatAt: Date };
// 다른 실행의 줄들. findFirst는 받은 where로 이 줄들을 거른다.
let otherRuns: FakeRun[] = [];
function findFirstRun({ where }: { where: { trigger: string; status: string; heartbeatAt: { gt: Date }; id?: { not: string } } }) {
  return otherRuns.find((r) =>
    r.trigger === where.trigger && r.status === where.status && r.heartbeatAt > where.heartbeatAt.gt &&
    (!where.id || r.id !== where.id.not)) ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.prisma.$transaction.mockImplementation((fn: (tx: typeof m.prisma) => unknown) => fn(m.prisma));
  m.resolveApiActor.mockResolvedValue(admin);
  m.rateLimitResponse.mockReturnValue(null);
  m.prisma.space.findUnique.mockResolvedValue({ id: "space-1" });
  m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", startedAt: new Date(contract.start.startedAt) });
  m.prisma.evalRun.create.mockResolvedValue({ id: "run-1" });
  m.prisma.evalRun.update.mockResolvedValue({ id: "run-1" });
  m.prisma.evalRun.updateMany.mockResolvedValue({ count: 1 });
  m.prisma.evalWrongAnswer.updateMany.mockResolvedValue({ count: 0 });
  otherRuns = [];
  m.prisma.evalRun.findFirst.mockImplementation(async (args) => findFirstRun(args));
  m.prisma.evalRun.findMany.mockResolvedValue([]);
  m.prisma.evalRun.groupBy.mockResolvedValue([]);
  m.prisma.evalQuestionSet.findUnique.mockResolvedValue(questionSetRow);
  m.prisma.evalQuestionSet.findMany.mockResolvedValue([]);
  m.prisma.evalSettings.findUnique.mockResolvedValue(null);
  m.prisma.evalSettings.upsert.mockResolvedValue({});
  m.prisma.evalSpaceSchedule.findMany.mockResolvedValue([]);
  m.prisma.$executeRaw.mockResolvedValue(1);
});

describe("권한", () => {
  it.each(["runs", "progress", "result", "abandon"] as const)("인증이 없으면 401 (%s)", async (route) => {
    m.resolveApiActor.mockResolvedValue(null);
    const res = await call[route](bodies[route]);
    expect(res.status).toBe(401);
    expect(dbCalls()).toBe(0);
  });

  it.each(["runs", "progress", "result", "abandon"] as const)("전체 관리자가 아니면 403 (%s)", async (route) => {
    m.resolveApiActor.mockResolvedValue(member);
    const res = await call[route](bodies[route]);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "권한이 부족합니다." });
    expect(dbCalls()).toBe(0);
  });

  it("한도를 넘으면 한도 응답을 그대로 돌려준다", async () => {
    m.rateLimitResponse.mockReturnValue(Response.json({ error: "slow" }, { status: 429 }));
    expect((await call.runs(contract.start)).status).toBe(429);
    expect(dbCalls()).toBe(0);
  });

  it("다른 스페이스로 한정된 토큰은 403", async () => {
    m.resolveApiActor.mockResolvedValue(scopedToken);
    const res = await call.runs(contract.start);
    expect(res.status).toBe(403);
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
    expect((await call.progress(contract.progress)).status).toBe(403);
    expect((await call.result(contract.result)).status).toBe(403);
    expect((await call.abandon(contract.abandon)).status).toBe(403);
    expect(m.prisma.evalRun.updateMany).not.toHaveBeenCalled();
    expect(m.prisma.evalWrongAnswer.deleteMany).not.toHaveBeenCalled();
  });
});

describe("실행 열기", () => {
  it.each([["전체 관리자 세션", admin], ["읽기 전용 토큰", readOnlyToken]])("%s은 실행을 연다", async (_n, actor) => {
    m.resolveApiActor.mockResolvedValue(actor);
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    const res = await call.runs(contract.start);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "run-1" });
    expect(m.prisma.evalRun.create.mock.calls[0][0].data).toMatchObject({
      spaceId: "space-1", clientKey: "k-12345678", status: "running", trigger: "manual", arms: "wiki", total: 3, done: 2,
    });
  });

  it("없는 스페이스는 404", async () => {
    m.prisma.space.findUnique.mockResolvedValue(null);
    const res = await call.runs(contract.start);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "스페이스가 없습니다." });
  });

  it("같은 key로 다시 열면 새 줄을 만들지 않는다", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", trigger: "manual" });
    const res = await call.runs(contract.start);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "run-1" });
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
    expect(m.prisma.evalRun.update.mock.calls[0][0].data).toMatchObject({ status: "running", finishedAt: null, failure: null });
  });

  it.each([
    ["명령 실행으로 자동 실행의 줄", contract.start, "auto"],
    ["자동 실행으로 명령 실행의 줄", autoStart, "manual"],
  ])("%s을 다시 열 수 없다(409)", async (_name, body, trigger) => {
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", trigger });
    const res = await call.runs(body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "시작 방식이 다른 실행은 이을 수 없습니다." });
    expect(m.prisma.evalRun.update).not.toHaveBeenCalled();
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
  });

  it("다른 스페이스에서 쓴 key는 409", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-9", spaceId: "space-2", trigger: "manual" });
    const res = await call.runs(contract.start);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "다른 실행에 이미 쓰인 키입니다." });
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
    expect(m.prisma.evalRun.update).not.toHaveBeenCalled();
  });
});

describe("자동 실행 열기", () => {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000);

  it("질문 세트를 붙여 새 자동 실행을 만든다", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    const res = await call.runs(autoStart);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "run-1" });
    expect(m.prisma.evalRun.create.mock.calls[0][0].data).toMatchObject({
      spaceId: "space-1", trigger: "auto", status: "running", questionSetId: "qs-1", questionSetVersion: 3,
    });
    expect(m.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(m.prisma.$executeRaw.mock.calls[0][0].join("")).toContain("pg_advisory_xact_lock(7420117)");
    expect(m.prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(m.prisma.evalRun.findFirst.mock.invocationCallOrder[0]);
  });

  it("다른 자동 실행이 도는 중이면(소식 1분 전) 409", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    otherRuns = [{ id: "run-0", trigger: "auto", status: "running", heartbeatAt: ago(1) }];
    const res = await call.runs(autoStart);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "다른 자동 실행이 도는 중입니다." });
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
  });

  it("다른 자동 실행의 소식이 6분 전이면 연다", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    otherRuns = [{ id: "run-0", trigger: "auto", status: "running", heartbeatAt: ago(6) }];
    expect((await call.runs(autoStart)).status).toBe(201);
    expect(m.prisma.evalRun.create).toHaveBeenCalledTimes(1);
  });

  it("도는 중인 명령 실행은 자동 실행을 막지 않는다", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    otherRuns = [{ id: "run-0", trigger: "manual", status: "running", heartbeatAt: ago(1) }];
    expect((await call.runs(autoStart)).status).toBe(201);
  });

  it("명령 실행은 자동 실행이 도는 중이어도 열린다", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    otherRuns = [{ id: "run-0", trigger: "auto", status: "running", heartbeatAt: ago(1) }];
    const res = await call.runs(contract.start);
    expect(res.status).toBe(201);
    expect(m.prisma.$executeRaw).not.toHaveBeenCalled();
    expect(m.prisma.evalRun.create.mock.calls[0][0].data).not.toHaveProperty("questionSetId");
  });

  it("같은 key로 다시 열면 그 줄을 다시 연다(자기 자신은 도는 중으로 치지 않는다)", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", trigger: "auto" });
    otherRuns = [{ id: "run-1", trigger: "auto", status: "running", heartbeatAt: ago(1) }];
    const res = await call.runs(autoStart);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "run-1" });
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
    expect(m.prisma.evalRun.update.mock.calls[0][0]).toMatchObject({ where: { id: "run-1" }, data: { status: "running", finishedAt: null, failure: null } });
  });

  it("같은 key로 다시 열 때도 다른 자동 실행이 도는 중이면 409", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", trigger: "auto" });
    otherRuns = [{ id: "run-0", trigger: "auto", status: "running", heartbeatAt: ago(1) }];
    const res = await call.runs(autoStart);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "다른 자동 실행이 도는 중입니다." });
    expect(m.prisma.evalRun.update).not.toHaveBeenCalled();
  });

  it.each([
    ["질문 세트가 없다", null, autoStart, 404, "질문 세트가 없습니다."],
    ["다른 스페이스의 질문 세트", { ...questionSetRow, spaceId: "space-2" }, autoStart, 409, "질문 세트가 이 스페이스의 것이 아닙니다."],
    ["해시가 다르다", questionSetRow, contract.startAuto, 409, "질문 세트의 내용이 다릅니다."],
  ])("%s", async (_name, row, body, status, error) => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    m.prisma.evalQuestionSet.findUnique.mockResolvedValue(row);
    const res = await call.runs(body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
  });
});

describe("중단 알림", () => {
  it("도는 중이거나 덜 풀린 실행만 중단됨으로 바꾸고 결과는 건드리지 않는다", async () => {
    const res = await call.abandon(contract.abandon);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const arg = m.prisma.evalRun.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: "run-1", status: { in: ["running", "partial"] } });
    expect(arg.data).toMatchObject({ status: "abandoned", failure: contract.abandon.reason });
    expect(arg.data.finishedAt).toBeInstanceOf(Date);
    // 소식 시각은 옮기지 않는다(옮기면 잃은 실행의 조합이 이 시간대에 "시도한 것"이 되어 다시 돌지 않는다).
    expect(arg.data).not.toHaveProperty("heartbeatAt");
    expect(arg.data).not.toHaveProperty("summary");
    expect(arg.data).not.toHaveProperty("board");
    expect(m.prisma.evalWrongAnswer.deleteMany).not.toHaveBeenCalled();
  });

  it("이미 끝난 실행이어도 200", async () => {
    m.prisma.evalRun.updateMany.mockResolvedValue({ count: 0 });
    expect((await call.abandon(contract.abandon)).status).toBe(200);
  });

  it("없는 실행은 404, 다른 스페이스로 한정된 토큰은 403", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    const missing = await call.abandon(contract.abandon);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "실행 기록이 없습니다." });
    m.prisma.evalRun.findUnique.mockResolvedValue({ id: "run-1", spaceId: "space-1", startedAt: new Date() });
    m.resolveApiActor.mockResolvedValue(scopedToken);
    expect((await call.abandon(contract.abandon)).status).toBe(403);
    expect(m.prisma.evalRun.updateMany).not.toHaveBeenCalled();
  });

  it("이유가 비었으면 400", async () => {
    expect((await call.abandon({ reason: " " })).status).toBe(400);
    expect(m.prisma.evalRun.updateMany).not.toHaveBeenCalled();
  });
});

describe("질문 세트 받기", () => {
  it("질문 세트를 계약의 모양으로 준다", async () => {
    const res = await get.questionSet();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(contract.questionSet);
    expect(m.prisma.evalQuestionSet.findUnique.mock.calls[0][0].where).toEqual({ id: "qs-1", space: { deletedAt: null } });
  });

  it("없으면 404", async () => {
    m.prisma.evalQuestionSet.findUnique.mockResolvedValue(null);
    const res = await get.questionSet("qs-x");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "질문 세트가 없습니다." });
  });

  it("다른 스페이스로 한정된 토큰은 403, 그 스페이스로 한정된 토큰은 200", async () => {
    m.resolveApiActor.mockResolvedValue(scopedToken);
    const res = await get.questionSet();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "권한이 부족합니다." });
    m.resolveApiActor.mockResolvedValue({ ...scopedToken, tokenScope: { readOnly: true, spaceId: "space-1" } });
    expect((await get.questionSet()).status).toBe(200);
  });

  it.each([["토큰 없음", null, 401], ["전체 관리자가 아님", member, 403]])("%s → %i, DB를 부르지 않는다", async (_n, actor, status) => {
    m.resolveApiActor.mockResolvedValue(actor);
    expect((await get.questionSet()).status).toBe(status);
    expect(dbCalls()).toBe(0);
  });
});

describe("할 일 묻기", () => {
  it.each([["토큰 없음", null, 401], ["전체 관리자가 아님", member, 403]])("%s → %i, DB를 부르지 않는다", async (_n, actor, status) => {
    m.resolveApiActor.mockResolvedValue(actor);
    expect((await get.next()).status).toBe(status);
    expect(dbCalls()).toBe(0);
  });

  it("읽기 전용 토큰도 묻는다", async () => {
    m.resolveApiActor.mockResolvedValue(readOnlyToken);
    const res = await get.next();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: null, windowEnd: null, reason: "off" });
    expect(m.prisma.evalSettings.upsert).toHaveBeenCalledTimes(1);
  });

  it("알 수 없는 오류는 고정 문구로 500", async () => {
    m.prisma.evalSettings.findUnique.mockRejectedValue(Object.assign(new Error("비밀"), { code: "P1001" }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await get.next();
      expect(res.status).toBe(500);
      expect(spy).toHaveBeenCalledWith("[eval] 저장 실패:", "P1001");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("진행과 결과", () => {
  it("늦은 진행 알림은 끝난 실행을 되돌리지 않는다", async () => {
    const res = await call.progress(contract.progress);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.prisma.evalRun.updateMany.mock.calls[0][0].where).toEqual({ id: "run-1", status: "running" });
  });

  it("결과를 올리면 틀린 답을 통째로 바꾼다", async () => {
    const res = await call.result(contract.result);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const w = m.prisma.evalWrongAnswer;
    expect(w.deleteMany).toHaveBeenCalledWith({ where: { runId: "run-1" } });
    expect(w.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(w.createMany.mock.invocationCallOrder[0]);
    const rows = w.createMany.mock.calls[0][0].data;
    expect(rows.map((r: { position: number }) => r.position)).toEqual([0, 1]);
    expect(rows[0].answer).toBe("틀린 답");
    expect(m.prisma.evalRun.update.mock.calls[0][0].data).toMatchObject({
      status: "partial", focusArm: "wiki", focusLabel: "위키만", accuracyK: 0, accuracyN: 2,
      accuracyText: contract.result.board.list.accuracy, fabricated: 1, wrongTotal: 2,
      promptTokens: 30n, completionTokens: 12n,
    });
  });

  it("실패한 실행은 이유만 남긴다", async () => {
    const res = await call.result(contract.failed);
    expect(res.status).toBe(200);
    expect(m.prisma.evalRun.update.mock.calls[0][0].data).toMatchObject({
      status: "failed", failure: "모델이 도구 호출을 돌려주지 않았습니다.", accuracyText: null,
    });
    expect(m.prisma.evalWrongAnswer.createMany).not.toHaveBeenCalled();
  });

  it("끝난 시각은 측정 도구가 적은 시각, 없으면 받은 시각, 시작보다 이르면 시작 시각", async () => {
    expect((await call.result(contract.result)).status).toBe(200);
    expect(m.prisma.evalRun.update.mock.calls[0][0].data.finishedAt).toEqual(new Date("2026-12-16T15:03:08.000Z"));

    const { saveResult } = await import("@/lib/eval-store");
    const { parseRunResult } = await import("@/lib/eval-input");
    const now = new Date("2026-12-17T00:00:00Z");
    const { finishedAt: _drop, ...without } = contract.result;
    await saveResult(admin as never, "run-1", parseRunResult(without), now);
    expect(m.prisma.evalRun.update.mock.calls[1][0].data.finishedAt).toEqual(now);

    await saveResult(admin as never, "run-1", parseRunResult({ ...contract.result, finishedAt: "2026-12-16T15:00:00.000Z" }), now);
    expect(m.prisma.evalRun.update.mock.calls[2][0].data.finishedAt).toEqual(new Date(contract.start.startedAt));
  });

  it("90일 넘은 실행의 답 글을 비운다", async () => {
    const { saveResult } = await import("@/lib/eval-store");
    const { parseRunResult } = await import("@/lib/eval-input");
    await saveResult(admin as never, "run-1", parseRunResult(contract.result), new Date("2026-12-17T00:00:00Z"));
    expect(m.prisma.evalWrongAnswer.updateMany).toHaveBeenCalledWith({
      where: { answer: { not: null }, run: { startedAt: { lt: new Date("2026-09-18T00:00:00Z") } } },
      data: { answer: null },
    });
  });

  it("비우기가 실패해도 결과는 올라간다", async () => {
    m.prisma.evalWrongAnswer.updateMany.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call.result(contract.result);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("틀린 답");
    spy.mockRestore();
  });
});

describe("알 수 없는 오류", () => {
  function failStore(error: unknown) {
    m.prisma.space.findUnique.mockRejectedValue(error);
    m.prisma.evalRun.findUnique.mockRejectedValue(error);
  }

  it.each(["runs", "progress", "result", "abandon"] as const)("고정 문구로 500을 주고 오류 코드만 찍는다 (%s)", async (route) => {
    failStore(Object.assign(new Error("비밀 답 글"), { code: "P2022", meta: { column: "비밀 답 글" } }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await call[route](bodies[route]);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "저장하지 못했습니다." });
      expect(spy).toHaveBeenCalledWith("[eval] 저장 실패:", "P2022");
      for (const args of spy.mock.calls) for (const arg of args) expect(String(arg)).not.toContain("비밀 답 글");
      expect(JSON.stringify(spy.mock.calls)).not.toContain("비밀 답 글");
    } finally {
      spy.mockRestore();
    }
  });

  it("코드가 없는 오류는 생성자 이름을 찍는다", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      failStore(new Error("x"));
      expect((await call.result(contract.result)).status).toBe(500);
      expect(spy).toHaveBeenLastCalledWith("[eval] 저장 실패:", "Error");
      failStore(new TypeError("y"));
      await call.runs(contract.start);
      expect(spy).toHaveBeenLastCalledWith("[eval] 저장 실패:", "TypeError");
      failStore(Object.assign(new Error("z"), { code: "ECONNRESET" }));
      await call.progress(contract.progress);
      expect(spy).toHaveBeenLastCalledWith("[eval] 저장 실패:", "Error");
      failStore("비밀 답 글");
      const res = await call.result(contract.result);
      expect(res.status).toBe(500);
      expect(spy).toHaveBeenLastCalledWith("[eval] 저장 실패:", "Error");
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/비밀 답 글|"x"|"y"|"z"/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("입력", () => {
  it.each(["runs", "progress", "result", "abandon"] as const)("본문이 한도를 넘으면 413 (%s)", async (route) => {
    const res = await call[route](bodies[route], { "content-length": String(EVAL_BODY_LIMIT + 1) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "요청 본문이 너무 큽니다." });
  });

  it("깨진 본문과 틀린 값은 400", async () => {
    expect((await call.runs("{")).status).toBe(400);
    const bad = await call.runs({ ...contract.start, trigger: "auto" });
    expect(bad.status).toBe(400);
    expect(typeof (await bad.json()).error).toBe("string");
    expect(m.prisma.evalRun.create).not.toHaveBeenCalled();
  });

  it("없는 실행은 404", async () => {
    m.prisma.evalRun.findUnique.mockResolvedValue(null);
    for (const route of ["progress", "result"] as const) {
      const res = await call[route](bodies[route]);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "실행 기록이 없습니다." });
    }
  });
});
