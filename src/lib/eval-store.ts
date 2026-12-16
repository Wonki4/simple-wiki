import { Prisma } from "@prisma/client";
import type { ApiActor } from "@/lib/api-actor";
import { prisma } from "@/lib/db";
import { canTouchSpace } from "@/lib/eval-auth";
import type { RunProgress, RunResult, RunStart } from "@/lib/eval-input";

export const ANSWER_RETENTION_DAYS = 90;

type Outcome<T> = ({ ok: true } & T) | { ok: false; status: 403 | 404 | 409; error: string };

const FORBIDDEN = { ok: false, status: 403, error: "권한이 부족합니다." } as const;
const NO_RUN = { ok: false, status: 404, error: "실행 기록이 없습니다." } as const;

function toBig(n: number | null): bigint | null {
  return n === null ? null : BigInt(n);
}

export async function openRun(
  actor: ApiActor,
  input: RunStart,
  now: Date = new Date(),
): Promise<Outcome<{ id: string; created: boolean }>> {
  const space = await prisma.space.findUnique({ where: { key: input.space }, select: { id: true } });
  if (!space) return { ok: false, status: 404, error: "스페이스가 없습니다." };
  if (!canTouchSpace(actor, space.id)) return FORBIDDEN;

  const existing = await prisma.evalRun.findUnique({
    where: { clientKey: input.key },
    select: { id: true, spaceId: true },
  });
  if (existing) {
    if (existing.spaceId !== space.id) {
      return { ok: false, status: 409, error: "다른 실행에 이미 쓰인 키입니다." };
    }
    await prisma.evalRun.update({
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

  const run = await prisma.evalRun.create({
    data: {
      spaceId: space.id,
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
    },
    select: { id: true },
  });
  return { ok: true, id: run.id, created: true };
}

async function findTouchableRun(actor: ApiActor, id: string): Promise<Outcome<{ startedAt: Date }>> {
  const run = await prisma.evalRun.findUnique({ where: { id }, select: { id: true, spaceId: true, startedAt: true } });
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
