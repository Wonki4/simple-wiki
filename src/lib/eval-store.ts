import { Prisma } from "@prisma/client";
import type { ApiActor } from "@/lib/api-actor";
import { prisma } from "@/lib/db";
import { canTouchSpace } from "@/lib/eval-auth";
import { ANSWER_RETENTION_DAYS, STALE_MS } from "@/lib/eval-constants";
import type { RunProgress, RunResult, RunStart } from "@/lib/eval-input";

export { ANSWER_RETENTION_DAYS };

type Outcome<T> = ({ ok: true } & T) | { ok: false; status: 403 | 404 | 409; error: string };

const FORBIDDEN = { ok: false, status: 403, error: "권한이 부족합니다." } as const;
const NO_RUN = { ok: false, status: 404, error: "실행 기록이 없습니다." } as const;
const KEY_TAKEN = { ok: false, status: 409, error: "다른 실행에 이미 쓰인 키입니다." } as const;
const AUTO_BUSY = { ok: false, status: 409, error: "다른 자동 실행이 도는 중입니다." } as const;
const TRIGGER_MISMATCH = { ok: false, status: 409, error: "시작 방식이 다른 실행은 이을 수 없습니다." } as const;

type Tx = Prisma.TransactionClient;

function toBig(n: number | null): bigint | null {
  return n === null ? null : BigInt(n);
}

export async function openRun(
  actor: ApiActor,
  input: RunStart,
  now: Date = new Date(),
): Promise<Outcome<{ id: string; created: boolean }>> {
  const space = await prisma.space.findUnique({ where: { key: input.space, deletedAt: null }, select: { id: true } });
  if (!space) return { ok: false, status: 404, error: "스페이스가 없습니다." };
  if (!canTouchSpace(actor, space.id)) return FORBIDDEN;

  if (input.trigger === "manual") return openOrReopen(prisma, space.id, input, null, now);

  const questionSet = input.questionSetId
    ? await prisma.evalQuestionSet.findUnique({
        where: { id: input.questionSetId },
        select: { id: true, spaceId: true, version: true, sha256: true },
      })
    : null;
  if (!questionSet) return { ok: false, status: 404, error: "질문 세트가 없습니다." };
  if (questionSet.spaceId !== space.id) return { ok: false, status: 409, error: "질문 세트가 이 스페이스의 것이 아닙니다." };
  if (questionSet.sha256 !== input.questionSha256) return { ok: false, status: 409, error: "질문 세트의 내용이 다릅니다." };

  // 자동 실행은 한 번에 하나만 돈다. 잠금을 잡은 뒤에 도는 중인 다른 자동 실행을 보고 연다.
  return prisma.$transaction(async (tx) => {
    // 7420117: 자동 실행 열기 전용 잠금 번호. 매개변수로 넘기면 형이 모호해질 수 있어 글자로 둔다.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7420117)`;
    return openOrReopen(tx, space.id, input, questionSet, now);
  });
}

// 같은 key의 줄이 있으면 다시 열고, 없으면 만든다. 자동 실행이면(questionSet이 있으면) 도는 중인 다른 자동 실행이 없어야 한다.
// 시작 방식(trigger)이 다른 줄은 다시 열지 않는다(명령으로 자동 실행의 줄을 열면 잠금과 할 일 계산을 건너뛴다).
async function openOrReopen(
  db: Tx,
  spaceId: string,
  input: RunStart,
  questionSet: { id: string; version: number } | null,
  now: Date,
): Promise<Outcome<{ id: string; created: boolean }>> {
  const existing = await db.evalRun.findUnique({
    where: { clientKey: input.key },
    select: { id: true, spaceId: true, trigger: true },
  });
  if (existing && existing.spaceId !== spaceId) return KEY_TAKEN;
  if (existing && existing.trigger !== input.trigger) return TRIGGER_MISMATCH;

  if (questionSet) {
    const busy = await db.evalRun.findFirst({
      where: {
        trigger: "auto",
        status: "running",
        heartbeatAt: { gt: new Date(now.getTime() - STALE_MS) },
        ...(existing ? { id: { not: existing.id } } : {}),
      },
      select: { id: true },
    });
    if (busy) return AUTO_BUSY;
  }

  if (existing) {
    await db.evalRun.update({
      where: { id: existing.id },
      data: {
        status: "running",
        heartbeatAt: now,
        done: input.done,
        total: input.total,
        finishedAt: null,
        failure: null,
      },
    });
    return { ok: true, id: existing.id, created: false };
  }

  const run = await db.evalRun.create({
    data: {
      spaceId,
      clientKey: input.key,
      clientRunId: input.runId,
      trigger: input.trigger,
      status: "running",
      model: input.model,
      judgeModel: input.judgeModel,
      arms: input.arms.join(","),
      questionCount: input.questionCount,
      questionSha256: input.questionSha256,
      total: input.total,
      done: input.done,
      startedAt: input.startedAt,
      heartbeatAt: now,
      ...(questionSet ? { questionSetId: questionSet.id, questionSetVersion: questionSet.version } : {}),
    },
    select: { id: true },
  });
  return { ok: true, id: run.id, created: true };
}

async function findTouchableRun(actor: ApiActor, id: string): Promise<Outcome<{ startedAt: Date }>> {
  const run = await prisma.evalRun.findUnique({
    where: { id, space: { deletedAt: null } }, select: { id: true, spaceId: true, startedAt: true },
  });
  if (!run) return NO_RUN;
  if (!canTouchSpace(actor, run.spaceId)) return FORBIDDEN;
  return { ok: true, startedAt: run.startedAt };
}

export async function recordProgress(
  actor: ApiActor,
  id: string,
  input: RunProgress,
  now: Date = new Date(),
): Promise<Outcome<{}>> {
  const found = await findTouchableRun(actor, id);
  if (!found.ok) return found;
  // 도는 중이 아닌 실행은 바꾸지 않는다(늦게 도착한 알림이 끝난 실행을 되돌리면 안 된다).
  await prisma.evalRun.updateMany({
    where: { id, status: "running" },
    data: { done: input.done, total: input.total, heartbeatAt: now },
  });
  return { ok: true };
}

// 실행기가 이어 돌릴 수 없는 실행을 알린다. 도는 중이거나 덜 풀린 실행만 중단됨으로 바꾸고 결과는 건드리지 않는다.
// 이미 끝난 실행이어도 성공으로 답한다.
// 소식 시각(heartbeatAt)은 옮기지 않는다. 옮기면 잃은 실행의 조합이 이번 시간대에 "시도한 것"이 되어 처음부터 다시 돌지 않는다.
export async function abandonRun(
  actor: ApiActor,
  id: string,
  reason: string,
  now: Date = new Date(),
): Promise<Outcome<{}>> {
  const found = await findTouchableRun(actor, id);
  if (!found.ok) return found;
  await prisma.evalRun.updateMany({
    where: { id, status: { in: ["running", "partial"] } },
    data: { status: "abandoned", failure: reason, finishedAt: now },
  });
  return { ok: true };
}

export async function saveResult(
  actor: ApiActor,
  id: string,
  input: RunResult,
  now: Date = new Date(),
): Promise<Outcome<{}>> {
  const found = await findTouchableRun(actor, id);
  if (!found.ok) return found;

  const list = input.board?.list ?? null;
  // 측정 도구가 적은 끝난 시각을 쓴다(나중에 올려도 걸린 시간이 늘지 않게). 시작보다 이를 수는 없다.
  const reported = input.finishedAt ?? now;
  const finishedAt = reported < found.startedAt ? found.startedAt : reported;
  await prisma.$transaction(async (tx) => {
    await tx.evalRun.update({
      where: { id },
      data: {
        status: input.status,
        failure: input.failure,
        done: input.done,
        total: input.total,
        summary: input.summary === null ? Prisma.DbNull : (input.summary as Prisma.InputJsonValue),
        board: input.board === null ? Prisma.DbNull : (input.board as unknown as Prisma.InputJsonValue),
        focusArm: list?.arm ?? null,
        focusLabel: list?.label ?? null,
        accuracyK: list?.k ?? null,
        accuracyN: list?.n ?? null,
        accuracyText: list?.accuracy ?? null,
        fabricated: list?.fabricated ?? null,
        wrongTotal: input.wrongTotal,
        promptTokens: toBig(input.promptTokens),
        completionTokens: toBig(input.completionTokens),
        heartbeatAt: now,
        finishedAt,
      },
    });
    await tx.evalWrongAnswer.deleteMany({ where: { runId: id } });
    if (input.wrong.length > 0) {
      await tx.evalWrongAnswer.createMany({
        data: input.wrong.map((w, position) => ({
          runId: id,
          position,
          qid: w.qid,
          question: w.question,
          arm: w.arm,
          armLabel: w.armLabel,
          verdict: w.verdict,
          verdictLabel: w.verdictLabel,
          cause: w.cause,
          causeLabel: w.causeLabel,
          answer: w.answer,
        })),
      });
    }
  });

  try {
    await purgeOldAnswers(now);
  } catch {
    // 오류 객체에 답의 글이 섞일 수 있어 내용은 찍지 않는다.
    console.error("[eval] 오래된 답 글을 비우지 못했습니다.");
  }
  return { ok: true };
}

export async function purgeOldAnswers(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - ANSWER_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const res = await prisma.evalWrongAnswer.updateMany({
    where: { answer: { not: null }, run: { startedAt: { lt: cutoff } } },
    data: { answer: null },
  });
  return res.count;
}
