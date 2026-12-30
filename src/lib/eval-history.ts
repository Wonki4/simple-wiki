import { prisma } from "@/lib/db";
import { ANSWER_RETENTION_DAYS, STALE_MS } from "@/lib/eval-constants";
import type { Board } from "@/lib/eval-input";

export const RUNS_PAGE_SIZE = 30;
export { STALE_MS };
const LATEST_SCAN_LIMIT = 1000;

export type RunRow = {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  heartbeatAt: Date;
  model: string;
  judgeModel: string;
  status: string;
  trigger: string;
  done: number;
  total: number;
  failure: string | null;
  focusArm: string | null;
  focusLabel: string | null;
  accuracyText: string | null;
  fabricated: number | null;
  questionSetVersion: number | null;
};

export type RunDetail = RunRow & {
  spaceId: string;
  clientRunId: string;
  arms: string;
  questionCount: number;
  questionSha256: string;
  wrongTotal: number | null;
  promptTokens: bigint | null;
  completionTokens: bigint | null;
  board: Board | null;
  wrongAnswers: {
    qid: string;
    question: string;
    armLabel: string;
    verdictLabel: string;
    causeLabel: string | null;
    answer: string | null;
  }[];
};

const runRowSelect = {
  id: true,
  startedAt: true,
  finishedAt: true,
  heartbeatAt: true,
  model: true,
  judgeModel: true,
  status: true,
  trigger: true,
  done: true,
  total: true,
  failure: true,
  focusArm: true,
  focusLabel: true,
  accuracyText: true,
  fabricated: true,
  questionSetVersion: true,
} as const;

export function statusLabel(run: Pick<RunRow, "status" | "done" | "total" | "heartbeatAt">, now: Date): string {
  switch (run.status) {
    case "running":
      return now.getTime() - run.heartbeatAt.getTime() > STALE_MS ? "중단됨" : `도는 중 ${run.done}/${run.total}`;
    case "done":
      return "끝남";
    case "partial":
      return "덜 풀림";
    case "failed":
      return "실패";
    case "abandoned":
      return "중단됨";
    default:
      return run.status;
  }
}

export function historyHref(p: { space?: string; model?: string | null; page?: number; run?: string }): string {
  const q = new URLSearchParams();
  if (p.space) q.set("space", p.space);
  if (p.model) q.set("model", p.model);
  if (p.page && p.page > 1) q.set("page", String(p.page));
  if (p.run) q.set("run", p.run);
  const s = q.toString();
  return s ? `/eval?${s}` : "/eval";
}

// 실행이 하나라도 있는 스페이스. 가장 최근에 시작한 실행이 있는 스페이스가 먼저.
export async function listEvalSpaces(): Promise<{ id: string; key: string; name: string }[]> {
  const groups = await prisma.evalRun.groupBy({ by: ["spaceId"], _max: { startedAt: true } });
  if (groups.length === 0) return [];
  const latest = new Map(groups.map((g) => [g.spaceId, g._max.startedAt?.getTime() ?? 0]));
  const spaces = await prisma.space.findMany({
    where: { id: { in: groups.map((g) => g.spaceId) }, deletedAt: null },
    select: { id: true, key: true, name: true },
  });
  return spaces.sort((a, b) => (latest.get(b.id) ?? 0) - (latest.get(a.id) ?? 0));
}

// 모델마다 가장 최근에 끝난 실행과, 그 앞 실행의 정확도.
export async function latestByModel(spaceId: string): Promise<{ model: string; run: RunRow; previousAccuracy: string | null }[]> {
  const runs: RunRow[] = await prisma.evalRun.findMany({
    where: { spaceId, status: "done" },
    orderBy: { startedAt: "desc" },
    take: LATEST_SCAN_LIMIT,
    select: runRowSelect,
  });
  const byModel = new Map<string, { run: RunRow; previousAccuracy: string | null; seen: number }>();
  for (const run of runs) {
    const entry = byModel.get(run.model);
    if (!entry) byModel.set(run.model, { run, previousAccuracy: null, seen: 1 });
    else if (entry.seen === 1) {
      entry.previousAccuracy = run.accuracyText;
      entry.seen = 2;
    }
  }
  return [...byModel.entries()]
    .map(([model, { run, previousAccuracy }]) => ({ model, run, previousAccuracy }))
    .sort((a, b) => b.run.startedAt.getTime() - a.run.startedAt.getTime());
}

export async function listRuns(p: {
  spaceId: string;
  model: string | null;
  page: number;
}): Promise<{ runs: RunRow[]; page: number; totalPages: number; models: string[] }> {
  const where = p.model ? { spaceId: p.spaceId, model: p.model } : { spaceId: p.spaceId };
  const [total, modelGroups] = await Promise.all([
    prisma.evalRun.count({ where }),
    prisma.evalRun.groupBy({ by: ["model"], where: { spaceId: p.spaceId } }),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / RUNS_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(p.page) || 1), totalPages);
  const runs: RunRow[] = await prisma.evalRun.findMany({
    where,
    orderBy: { startedAt: "desc" },
    skip: (page - 1) * RUNS_PAGE_SIZE,
    take: RUNS_PAGE_SIZE,
    select: runRowSelect,
  });
  const models = modelGroups.map((g) => g.model).sort((a, b) => a.localeCompare(b));
  return { runs, page, totalPages, models };
}

export async function getRunDetail(id: string, now: Date = new Date()): Promise<RunDetail | null> {
  const r = await prisma.evalRun.findUnique({
    where: { id, space: { deletedAt: null } },
    include: { wrongAnswers: { orderBy: { position: "asc" } } },
  });
  if (!r) return null;
  // 90일을 넘게 지난 실행의 답은 DB에서 아직 안 비워졌어도 화면에 내지 않는다(읽을 때만 가린다).
  const answersExpired = now.getTime() - r.startedAt.getTime() > ANSWER_RETENTION_DAYS * 86_400_000;
  return {
    id: r.id,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    heartbeatAt: r.heartbeatAt,
    model: r.model,
    judgeModel: r.judgeModel,
    status: r.status,
    trigger: r.trigger,
    done: r.done,
    total: r.total,
    failure: r.failure,
    focusArm: r.focusArm,
    focusLabel: r.focusLabel,
    accuracyText: r.accuracyText,
    fabricated: r.fabricated,
    questionSetVersion: r.questionSetVersion,
    spaceId: r.spaceId,
    clientRunId: r.clientRunId,
    arms: r.arms,
    questionCount: r.questionCount,
    questionSha256: r.questionSha256,
    wrongTotal: r.wrongTotal,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    board: r.board as Board | null,
    wrongAnswers: r.wrongAnswers.map((w) => ({
      qid: w.qid,
      question: w.question,
      armLabel: w.armLabel,
      verdictLabel: w.verdictLabel,
      causeLabel: w.causeLabel,
      answer: answersExpired ? null : w.answer,
    })),
  };
}
