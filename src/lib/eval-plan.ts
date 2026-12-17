import { RESUME_GAP_MS, STALE_MS } from "@/lib/eval-constants";
import { currentWindow, type EvalWindow } from "@/lib/eval-window";

export type PlanSettings = {
  autoRun: boolean; windowStart: string; windowEnd: string; weekdays: number[];
  models: string[]; judgeModel: string | null; concurrency: number;
};
export type PlanSchedule = { spaceId: string; spaceKey: string; enabled: boolean; cadence: "daily" | "weekly"; weekday: number | null };
export type PlanQuestionSet = { id: string; spaceId: string; version: number; sha256: string }; // 스페이스마다 가장 높은 버전 하나
export type PlanRun = { // 자동 실행만 넘긴다
  id: string; spaceId: string; model: string; judgeModel: string; status: string;
  questionSetId: string | null; startedAt: Date; heartbeatAt: Date;
};
export type PlanJob = {
  kind: "new" | "resume"; runId: string | null; spaceId: string; spaceKey: string;
  model: string; judgeModel: string; concurrency: number; questionSet: PlanQuestionSet;
};
export type Plan = {
  reason: "off" | "outside" | "busy" | "job" | "none";
  window: EvalWindow | null;
  job: PlanJob | null;
  close: { runId: string; status: "partial" | "abandoned" }[]; // 부른 쪽이 DB에 적용할 상태 바꿈
  remaining: number; // 이번 시간대에 남은 일의 수
};

type PlanInput = {
  now: Date; timeZone: string; settings: PlanSettings; schedules: PlanSchedule[]; questionSets: PlanQuestionSet[];
  runs: PlanRun[];
  lastRunAt: { spaceId: string; model: string; at: Date }[]; // 조합마다 자동 실행의 가장 늦은 소식
  scopeSpaceId?: string | null;
};

type Candidate = { schedule: PlanSchedule; model: string; questionSet: PlanQuestionSet; lastAt: number | null };

const comboKey = (spaceId: string, model: string) => JSON.stringify([spaceId, model]);

// 코드 포인트 순(로케일과 무관)
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function planNext(input: PlanInput): Plan {
  const { now, timeZone, settings, schedules, questionSets, runs, lastRunAt, scopeSpaceId } = input;
  const nowMs = now.getTime();

  // 1. 시간대
  const window = currentWindow(now, timeZone, settings);
  if (!settings.autoRun) return { reason: "off", window, job: null, close: [], remaining: 0 };
  if (!window) return { reason: "outside", window: null, job: null, close: [], remaining: 0 };
  const windowStartMs = window.start.getTime();

  const scheduleBySpace = new Map(schedules.map((s) => [s.spaceId, s]));
  const questionSetBySpace = new Map(questionSets.map((q) => [q.spaceId, q]));

  // 2. 소식이 끊긴 "도는 중"은 덜 풀림으로 닫는다.
  const close = new Map<string, "partial" | "abandoned">();
  const partials: PlanRun[] = [];
  for (const run of runs) {
    if (run.status === "running" && nowMs - run.heartbeatAt.getTime() > STALE_MS) {
      close.set(run.id, "partial");
      partials.push(run);
    } else if (run.status === "partial") {
      partials.push(run);
    }
  }

  // 3. 덜 풀린 실행의 조합이 아직 유효한지
  const resumable: { run: PlanRun; schedule: PlanSchedule; questionSet: PlanQuestionSet; ready: boolean }[] = [];
  for (const run of partials) {
    const schedule = scheduleBySpace.get(run.spaceId);
    const questionSet = questionSetBySpace.get(run.spaceId);
    const valid =
      !!schedule && schedule.enabled &&
      settings.models.includes(run.model) &&
      run.judgeModel === (settings.judgeModel ?? run.model) &&
      !!questionSet && questionSet.id === run.questionSetId;
    if (!valid) {
      close.set(run.id, "abandoned");
      continue;
    }
    // 4. 지금 이을 수 있는지
    const beat = run.heartbeatAt.getTime();
    const ready = beat < windowStartMs || nowMs - beat >= RESUME_GAP_MS;
    resumable.push({ run, schedule, questionSet, ready });
  }

  // 5. 새 조합의 후보
  const attempted = new Set<string>();
  for (const run of runs) {
    if (run.startedAt.getTime() >= windowStartMs || run.heartbeatAt.getTime() >= windowStartMs) {
      attempted.add(comboKey(run.spaceId, run.model));
    }
  }
  // 이어 돌릴 것이 있는 조합은 이어 돌리기로 이미 센다.
  for (const r of resumable) attempted.add(comboKey(r.run.spaceId, r.run.model));
  const lastAtByCombo = new Map(lastRunAt.map((l) => [comboKey(l.spaceId, l.model), l.at.getTime()]));
  let candidates: Candidate[] = [];
  for (const schedule of schedules) {
    if (!schedule.enabled) continue;
    if (schedule.cadence === "weekly" && window.weekday !== schedule.weekday) continue;
    const questionSet = questionSetBySpace.get(schedule.spaceId);
    if (!questionSet) continue;
    for (const model of settings.models) {
      const key = comboKey(schedule.spaceId, model);
      if (attempted.has(key)) continue;
      candidates.push({ schedule, model, questionSet, lastAt: lastAtByCombo.get(key) ?? null });
    }
  }

  // 6. 한정된 토큰은 그 스페이스의 것만
  let resumables = resumable;
  let closeList = [...close].map(([runId, status]) => ({ runId, status }));
  if (scopeSpaceId) {
    resumables = resumables.filter((r) => r.run.spaceId === scopeSpaceId);
    candidates = candidates.filter((c) => c.schedule.spaceId === scopeSpaceId);
    const spaceOfRun = new Map(runs.map((r) => [r.id, r.spaceId]));
    closeList = closeList.filter((c) => spaceOfRun.get(c.runId) === scopeSpaceId);
  }

  // 7. 남은 일
  const remaining = resumables.length + candidates.length;

  // 8. 소식이 끊기지 않은 "도는 중"이 있으면 기다린다(스페이스 무관).
  const busy = runs.some((r) => r.status === "running" && nowMs - r.heartbeatAt.getTime() <= STALE_MS);
  if (busy) return { reason: "busy", window, job: null, close: closeList, remaining };

  // 9. 일 하나 고르기
  const settingsJudge = (model: string) => settings.judgeModel ?? model;
  const ready = resumables
    .filter((r) => r.ready)
    .sort((a, b) => a.run.startedAt.getTime() - b.run.startedAt.getTime() || compareText(a.run.id, b.run.id));
  if (ready.length > 0) {
    const { run, schedule, questionSet } = ready[0];
    const job: PlanJob = {
      kind: "resume", runId: run.id, spaceId: run.spaceId, spaceKey: schedule.spaceKey,
      model: run.model, judgeModel: settingsJudge(run.model), concurrency: settings.concurrency, questionSet,
    };
    return { reason: "job", window, job, close: closeList, remaining };
  }

  candidates.sort((a, b) => {
    if ((a.lastAt === null) !== (b.lastAt === null)) return a.lastAt === null ? -1 : 1;
    if (a.lastAt !== null && b.lastAt !== null && a.lastAt !== b.lastAt) return a.lastAt - b.lastAt;
    return compareText(a.schedule.spaceKey, b.schedule.spaceKey) || compareText(a.model, b.model);
  });
  const next = candidates[0];
  if (!next) return { reason: "none", window, job: null, close: closeList, remaining };
  const job: PlanJob = {
    kind: "new", runId: null, spaceId: next.schedule.spaceId, spaceKey: next.schedule.spaceKey,
    model: next.model, judgeModel: settingsJudge(next.model), concurrency: settings.concurrency, questionSet: next.questionSet,
  };
  return { reason: "job", window, job, close: closeList, remaining };
}
