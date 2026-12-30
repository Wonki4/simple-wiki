import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { checkQuestionSet } from "@/lib/eval-question-set";
import { parseClock } from "@/lib/eval-window";

export type EvalSettingsValue = {
  autoRun: boolean; windowStart: string; windowEnd: string; weekdays: number[];
  models: string[]; judgeModel: string | null; concurrency: number;
};
export const DEFAULT_EVAL_SETTINGS: EvalSettingsValue = {
  autoRun: false, windowStart: "22:00", windowEnd: "06:00", weekdays: [0, 1, 2, 3, 4, 5, 6],
  models: [], judgeModel: null, concurrency: 4,
};
export const MODEL_NAME_MAX = 200;
export const MODELS_MAX = 20;
export const CONCURRENCY_MAX = 16;

export type ScheduleValue = { enabled: boolean; cadence: "daily" | "weekly"; weekday: number | null };
export type FormResult<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false, error }) as const;

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

function modelName(raw: string): string {
  return raw.replace(/\u0000/g, "").trim();
}

export function parseSettingsForm(form: FormData): FormResult<EvalSettingsValue> {
  const autoRun = text(form, "autoRun") === "on";

  const windowStart = text(form, "windowStart").trim();
  const windowEnd = text(form, "windowEnd").trim();
  if (!parseClock(windowStart) || !parseClock(windowEnd)) {
    return fail("실행 시간대의 시작과 끝은 HH:MM(00:00~23:59) 형식이어야 합니다.");
  }
  if (windowStart === windowEnd) return fail("실행 시간대의 시작과 끝이 같을 수 없습니다.");

  const days = new Set<number>();
  for (const v of form.getAll("weekday")) {
    if (typeof v !== "string" || !/^[0-6]$/.test(v)) return fail("요일 값이 올바르지 않습니다.");
    days.add(Number(v));
  }
  const weekdays = [...days].sort((a, b) => a - b);
  if (autoRun && weekdays.length === 0) return fail("자동 실행을 켜려면 요일을 하나 이상 고르세요.");

  const models = [...new Set(text(form, "models").split(",").map(modelName).filter(Boolean))];
  if (models.some((n) => n.length > MODEL_NAME_MAX)) return fail("모델 이름은 200자까지입니다.");
  if (models.length > MODELS_MAX) return fail("답 모델은 20개까지입니다.");
  if (autoRun && models.length === 0) return fail("자동 실행을 켜려면 답 모델을 하나 이상 적으세요.");

  const judge = modelName(text(form, "judgeModel"));
  if (judge.length > MODEL_NAME_MAX) return fail("모델 이름은 200자까지입니다.");

  const rawConcurrency = text(form, "concurrency").trim();
  const concurrency = /^\d+$/.test(rawConcurrency) ? Number(rawConcurrency) : NaN;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > CONCURRENCY_MAX) {
    return fail("동시에 푸는 수는 1~16의 정수여야 합니다.");
  }

  return {
    ok: true,
    value: { autoRun, windowStart, windowEnd, weekdays, models, judgeModel: judge || null, concurrency },
  };
}

// 주기는 고르기 하나로 받는다: "daily" 또는 "weekly-<0~6>"(0=일 … 6=토).
export function parseScheduleForm(form: FormData): FormResult<ScheduleValue> {
  const enabled = text(form, "enabled") === "on";
  const cadence = text(form, "cadence");
  if (cadence === "daily") return { ok: true, value: { enabled, cadence: "daily", weekday: null } };
  const weekly = /^weekly-([0-6])$/.exec(cadence);
  if (!weekly) return fail("주기는 매일 또는 매주여야 합니다.");
  return { ok: true, value: { enabled, cadence: "weekly", weekday: Number(weekly[1]) } };
}

export async function getEvalSettings(): Promise<EvalSettingsValue & { runnerSeenAt: Date | null }> {
  const row = await prisma.evalSettings.findUnique({ where: { id: "default" } });
  if (!row) return { ...DEFAULT_EVAL_SETTINGS, runnerSeenAt: null };
  return {
    autoRun: row.autoRun, windowStart: row.windowStart, windowEnd: row.windowEnd, weekdays: row.weekdays,
    models: row.models, judgeModel: row.judgeModel, concurrency: row.concurrency, runnerSeenAt: row.runnerSeenAt,
  };
}

// runnerSeenAt은 실행기가 올리는 값이라 여기서 쓰지 않는다. 받은 값을 펼치지 않고 일곱 칸만 골라 쓴다.
export async function saveEvalSettings(value: EvalSettingsValue): Promise<void> {
  const data = {
    autoRun: value.autoRun, windowStart: value.windowStart, windowEnd: value.windowEnd, weekdays: value.weekdays,
    models: value.models, judgeModel: value.judgeModel, concurrency: value.concurrency,
  };
  await prisma.evalSettings.upsert({
    where: { id: "default" },
    create: { id: "default", ...data },
    update: data,
  });
}

export type ScheduleRow = ScheduleValue & {
  spaceId: string; spaceKey: string; spaceName: string;
  questionSet: { id: string; version: number; questionCount: number; sha256: string; createdAt: Date };
};

export async function listSchedules(): Promise<ScheduleRow[]> {
  const spaces = await prisma.space.findMany({
    where: { deletedAt: null, evalQuestionSets: { some: {} } },
    orderBy: { key: "asc" },
    select: {
      id: true, key: true, name: true,
      evalSchedule: { select: { enabled: true, cadence: true, weekday: true } },
      evalQuestionSets: {
        orderBy: { version: "desc" },
        take: 1,
        select: { id: true, version: true, questionCount: true, sha256: true, createdAt: true },
      },
    },
  });
  return spaces.flatMap((s) => {
    const questionSet = s.evalQuestionSets[0];
    if (!questionSet) return [];
    const sch = s.evalSchedule;
    return [{
      spaceId: s.id, spaceKey: s.key, spaceName: s.name,
      enabled: sch?.enabled ?? false,
      cadence: sch?.cadence === "weekly" ? ("weekly" as const) : ("daily" as const),
      weekday: sch?.weekday ?? null,
      questionSet,
    }];
  });
}

export async function saveSchedule(spaceId: string, value: ScheduleValue): Promise<boolean> {
  const hasSet = await prisma.evalQuestionSet.findFirst({ where: { spaceId }, select: { version: true } });
  if (!hasSet) return false;
  await prisma.evalSpaceSchedule.upsert({
    where: { spaceId },
    create: { spaceId, ...value },
    update: { ...value },
  });
  return true;
}

export async function saveQuestionSet(p: { spaceKey: string; text: string; byUserId: string }):
  Promise<{ ok: true; version: number; questionCount: number } | { ok: false; errors: string[] }> {
  const space = await prisma.space.findUnique({ where: { key: p.spaceKey, deletedAt: null }, select: { id: true } });
  if (!space) return { ok: false, errors: [`스페이스가 없습니다: ${p.spaceKey}`] };

  const checked = checkQuestionSet(p.text, p.spaceKey);
  if (!checked.ok) return { ok: false, errors: checked.errors };

  const user = await prisma.user.findUnique({ where: { id: p.byUserId }, select: { name: true, username: true } });
  const uploadedByName = user?.name || user?.username || p.byUserId;

  try {
    return await prisma.$transaction(async (tx) => {
      const latest = await tx.evalQuestionSet.findFirst({
        where: { spaceId: space.id },
        orderBy: { version: "desc" },
        select: { version: true, sha256: true },
      });
      if (latest && latest.sha256 === checked.sha256) {
        return { ok: false as const, errors: [`지금 올라와 있는 질문 세트(버전 ${latest.version})와 내용이 같습니다.`] };
      }
      const version = (latest?.version ?? 0) + 1;
      await tx.evalQuestionSet.create({
        data: {
          spaceId: space.id, version, content: p.text, sha256: checked.sha256,
          questionCount: checked.questionCount, uploadedById: p.byUserId, uploadedByName,
        },
      });
      await tx.evalSpaceSchedule.upsert({
        where: { spaceId: space.id },
        create: { spaceId: space.id, enabled: false, cadence: "daily" },
        update: {},
      });
      return { ok: true as const, version, questionCount: checked.questionCount };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, errors: ["방금 같은 스페이스에 다른 질문 세트가 올라왔습니다. 다시 올려 주세요."] };
    }
    throw e;
  }
}

export async function getQuestionSet(id: string): Promise<
  { id: string; spaceId: string; spaceKey: string; version: number; sha256: string; questionCount: number; content: string } | null> {
  const row = await prisma.evalQuestionSet.findUnique({
    where: { id, space: { deletedAt: null } },
    select: {
      id: true, spaceId: true, version: true, sha256: true, questionCount: true, content: true,
      space: { select: { key: true } },
    },
  });
  if (!row) return null;
  const { space, ...rest } = row;
  return { ...rest, spaceKey: space.key };
}
