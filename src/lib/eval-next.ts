import type { ApiActor } from "@/lib/api-actor";
import { prisma } from "@/lib/db";
import { planNext, type Plan } from "@/lib/eval-plan";
import { STALE_MS } from "@/lib/eval-constants";
import { DEFAULT_EVAL_SETTINGS, getEvalSettings } from "@/lib/eval-settings";
import { evalTimeZone } from "@/lib/eval-time";
import { currentWindow } from "@/lib/eval-window";

// 실행기(GET /api/eval/next)에 주는 답.
export type NextAnswer = {
  job: null | {
    kind: "new" | "resume"; runId: string | null; space: string; model: string; judgeModel: string; concurrency: number;
    questionSet: { id: string; version: number; sha256: string };
  };
  windowEnd: string | null; // ISO. 시간대 밖이면 null
  reason: "off" | "outside" | "busy" | "job" | "none";
};

const ABANDON_FAILURE = "설정이나 질문 세트가 바뀌어 이어 돌리지 않습니다.";
const UNFINISHED = ["running", "partial"];

// DB를 읽어 planNext를 부른다. 아무것도 쓰지 않는다.
// 실행은 자동 실행만 읽는다(명령으로 돌린 실행은 할 일 계산에 들어가지 않는다).
export async function loadPlan(now: Date, scopeSpaceId: string | null): Promise<Plan> {
  const timeZone = evalTimeZone();
  const settings = await getEvalSettings();
  const window = currentWindow(now, timeZone, settings);

  const [schedules, questionSets, runs, lastRuns] = await Promise.all([
    prisma.evalSpaceSchedule.findMany({
      where: { space: { deletedAt: null } },
      select: { spaceId: true, enabled: true, cadence: true, weekday: true, space: { select: { key: true } } },
    }),
    // 스페이스마다 가장 높은 버전 하나
    prisma.evalQuestionSet.findMany({
      orderBy: [{ spaceId: "asc" }, { version: "desc" }],
      distinct: ["spaceId"],
      select: { id: true, spaceId: true, version: true, sha256: true },
    }),
    // 덜 끝난 실행과, 시간대 안이면 이번 시간대에 시작했거나 소식이 있던 실행
    prisma.evalRun.findMany({
      where: window
        ? {
            trigger: "auto",
            OR: [
              { status: { in: UNFINISHED } },
              { startedAt: { gte: window.start } },
              { heartbeatAt: { gte: window.start } },
            ],
          }
        : { trigger: "auto", status: { in: UNFINISHED } },
      select: {
        id: true, spaceId: true, model: true, judgeModel: true, status: true,
        questionSetId: true, startedAt: true, heartbeatAt: true,
      },
    }),
    // 조합마다 자동 실행의 가장 늦은 소식
    prisma.evalRun.groupBy({
      by: ["spaceId", "model"],
      where: { trigger: "auto" },
      _max: { heartbeatAt: true },
    }),
  ]);

  return planNext({
    now,
    timeZone,
    settings,
    schedules: schedules.map((s) => ({
      spaceId: s.spaceId,
      spaceKey: s.space.key,
      enabled: s.enabled,
      cadence: s.cadence === "weekly" ? "weekly" : "daily",
      weekday: s.weekday,
    })),
    questionSets,
    runs,
    lastRunAt: lastRuns.flatMap((l) =>
      l._max.heartbeatAt ? [{ spaceId: l.spaceId, model: l.model, at: l._max.heartbeatAt }] : []),
    scopeSpaceId,
  });
}

// 할 일을 계산하고, 계산이 정한 상태 바꿈을 적용하고, 실행기가 물어 온 시각을 적는다.
// 물어 온 시각은 토큰으로 부를 때만 적는다(관리자가 브라우저로 열면 실행기가 살아 있는 것처럼 보이면 안 된다).
export async function answerNext(actor: ApiActor, now: Date = new Date()): Promise<NextAnswer> {
  const plan = await loadPlan(now, actor.tokenScope?.spaceId ?? null);

  for (const { runId, status } of plan.close) {
    if (status === "partial") {
      await prisma.evalRun.updateMany({
        // 계획을 읽은 뒤 늦게 온 소식이 있으면 닫지 않는다.
        where: { id: runId, trigger: "auto", status: "running", heartbeatAt: { lte: new Date(now.getTime() - STALE_MS) } },
        data: { status: "partial" },
      });
    } else {
      await prisma.evalRun.updateMany({
        where: { id: runId, trigger: "auto", status: { in: UNFINISHED } },
        data: { status: "abandoned", failure: ABANDON_FAILURE, finishedAt: now },
      });
    }
  }

  if (actor.via === "token") {
    await prisma.evalSettings.upsert({
      where: { id: "default" },
      create: { id: "default", ...DEFAULT_EVAL_SETTINGS, runnerSeenAt: now },
      update: { runnerSeenAt: now },
    });
  }

  const job = plan.job;
  return {
    job: job && {
      kind: job.kind,
      runId: job.runId,
      space: job.spaceKey,
      model: job.model,
      judgeModel: job.judgeModel,
      concurrency: job.concurrency,
      questionSet: { id: job.questionSet.id, version: job.questionSet.version, sha256: job.questionSet.sha256 },
    },
    windowEnd: plan.reason !== "off" && plan.window ? plan.window.end.toISOString() : null,
    reason: plan.reason,
  };
}
