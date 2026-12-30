import { prisma } from "@/lib/db";
import { STALE_MS } from "@/lib/eval-constants";
import { statusLabel } from "@/lib/eval-history";
import { loadPlan } from "@/lib/eval-next";
import { getEvalSettings } from "@/lib/eval-settings";
import { evalTimeZone } from "@/lib/eval-time";
import { nextWindowStart } from "@/lib/eval-window";

export type RunnerState =
  | { kind: "running"; spaceName: string; model: string; done: number; total: number }
  | { kind: "idle" }
  | { kind: "silent"; lastSeenAt: Date | null };

// 도는 중인 자동 실행의 소식이 5분 안이면 running. 아니면 실행기의 마지막 응답이 5분 안이면 idle. 아니면 silent.
export function runnerState(p: {
  now: Date;
  runnerSeenAt: Date | null;
  running: { spaceName: string; model: string; done: number; total: number; heartbeatAt: Date } | null;
}): RunnerState {
  const within = (at: Date) => p.now.getTime() - at.getTime() <= STALE_MS;
  if (p.running && within(p.running.heartbeatAt)) {
    const { spaceName, model, done, total } = p.running;
    return { kind: "running", spaceName, model, done, total };
  }
  if (p.runnerSeenAt && within(p.runnerSeenAt)) return { kind: "idle" };
  return { kind: "silent", lastSeenAt: p.runnerSeenAt };
}

export type EvalOverview = {
  runner: RunnerState;
  next: { kind: "off" } | { kind: "inside"; end: Date } | { kind: "at"; start: Date } | { kind: "never" };
  lastAuto: { id: string; spaceKey: string; spaceName: string; model: string; startedAt: Date; label: string } | null;
  remaining: number | null; // 켜져 있고 시간대 안일 때만 숫자
};

// 설정 화면의 상태 칸. 읽기만 한다.
export async function getEvalOverview(now: Date): Promise<EvalOverview> {
  const [settings, plan, running, last] = await Promise.all([
    getEvalSettings(),
    loadPlan(now, null),
    prisma.evalRun.findFirst({
      where: { trigger: "auto", status: "running" },
      orderBy: { heartbeatAt: "desc" },
      select: { model: true, done: true, total: true, heartbeatAt: true, space: { select: { name: true } } },
    }),
    prisma.evalRun.findFirst({
      where: { trigger: "auto", space: { deletedAt: null } },
      orderBy: { startedAt: "desc" },
      select: {
        id: true, model: true, status: true, done: true, total: true, startedAt: true, heartbeatAt: true,
        space: { select: { key: true, name: true } },
      },
    }),
  ]);

  const off = plan.reason === "off";
  let next: EvalOverview["next"];
  if (off) next = { kind: "off" };
  else if (plan.window) next = { kind: "inside", end: plan.window.end };
  else {
    const start = nextWindowStart(now, evalTimeZone(), settings);
    next = start ? { kind: "at", start } : { kind: "never" };
  }

  return {
    runner: runnerState({
      now,
      runnerSeenAt: settings.runnerSeenAt,
      running: running && {
        spaceName: running.space.name, model: running.model, done: running.done, total: running.total,
        heartbeatAt: running.heartbeatAt,
      },
    }),
    next,
    lastAuto: last && {
      id: last.id, spaceKey: last.space.key, spaceName: last.space.name, model: last.model,
      startedAt: last.startedAt, label: statusLabel(last, now),
    },
    remaining: !off && plan.window ? plan.remaining : null,
  };
}
