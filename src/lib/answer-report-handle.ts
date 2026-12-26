import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

// ok: 바꿨다. already: 이미 처리했거나 내용을 지운 기록이다. gone: 없거나 볼 수 없는 기록이다.
export type ReportOutcome = "ok" | "already" | "gone";

type Db = Prisma.TransactionClient;

async function unchanged(db: Db, where: Prisma.AnswerReportWhereInput, id: string): Promise<ReportOutcome> {
  return (await db.answerReport.count({ where: { AND: [where, { id }] } })) > 0 ? "already" : "gone";
}

// where는 볼 수 있는 기록의 조건(visibleReportWhere)이다. 조건을 바꾸는 문장에 함께 넣어, 먼저 한 것이 남게 한다.
export async function handleReport(
  where: Prisma.AnswerReportWhereInput, id: string, byUserId: string, now: Date,
): Promise<ReportOutcome> {
  const { count } = await prisma.answerReport.updateMany({
    where: { AND: [where, { id, status: "open", clearedAt: null }] },
    data: { status: "done", handledById: byUserId, handledAt: now },
  });
  return count > 0 ? "ok" : unchanged(prisma, where, id);
}

// 질문, 답, 맞다고 한 내용, 문서 목록을 비운다. 처리 전이면 처리함으로 바꾸고, 처리한 뒤면 처리한 사람과 날짜를 둔다.
export async function clearReport(
  where: Prisma.AnswerReportWhereInput, id: string, byUserId: string, now: Date,
): Promise<ReportOutcome> {
  return prisma.$transaction(async (tx) => {
    const clear = async (status: "open" | "done") => {
      const { count } = await tx.answerReport.updateMany({
        where: { AND: [where, { id, status, clearedAt: null }] },
        data: {
          question: "", answer: "", correction: null, fingerprint: "", clearedAt: now,
          ...(status === "open" ? { status: "done", handledById: byUserId, handledAt: now } : {}),
        },
      });
      return count > 0;
    };
    // 처리함은 처리 안 됨으로 돌아가지 않으므로, 둘 사이에 누가 처리해도 둘째에서 잡힌다.
    if (!(await clear("open")) && !(await clear("done"))) return unchanged(tx, where, id);
    await tx.answerReportDocument.deleteMany({ where: { reportId: id } });
    return "ok";
  });
}
