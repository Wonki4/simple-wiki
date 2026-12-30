import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { effectiveSpaceRole, type SessionInfo } from "@/lib/permissions";

export const REPORT_PAGE_SIZE = 50;

export type ReportStatus = "open" | "done";
// 휴지통에 있는 문서는 href가 null이다.
export type ReportDocument = { title: string; version: number; currentVersion: number; href: string | null };
export type ReportRow = {
  id: string;
  kind: "wrong" | "not_found";
  question: string;
  answer: string;
  correction: string | null;
  createdAt: Date;
  documents: ReportDocument[];
  status: ReportStatus;
  handledByName: string | null;
  handledAt: Date | null;
  cleared: boolean;
  askerName?: string; // showAsker일 때만 키가 있다
};
export type ReportPage = { rows: ReportRow[]; page: number; totalPages: number; counts: Record<ReportStatus, number> };

const PERSON = { select: { name: true, username: true } } as const;

function personName(person: { name: string; username: string | null } | null): string {
  return person?.name.trim() || person?.username?.trim() || "알 수 없음";
}

// 이 스페이스의 기록 가운데 이 사람이 볼 수 있는 것의 조건. 목록, 개수, 처리가 모두 이것을 쓴다.
// 답에 쓴 문서의 스페이스를 하나라도 읽을 수 없으면 기록 전체를 뺀다(질문으로도 비공개 내용이 샐 수 있다).
// 이 스페이스를 읽을 수 있는지는 부르는 쪽이 requireSpaceRole로 먼저 확인한다.
export async function visibleReportWhere(
  session: SessionInfo, spaceId: string, db: Prisma.TransactionClient = prisma,
): Promise<Prisma.AnswerReportWhereInput> {
  if (session.isWikiAdmin) return { spaceId };
  const used = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT unnest("readSpaceIds") AS id FROM "AnswerReport" WHERE "spaceId" = ${spaceId}`;
  const spaces = await db.space.findMany({
    where: { id: { in: used.map((row) => row.id) } }, include: { permissions: true },
  });
  const readable = new Set(spaces.filter((space) => effectiveSpaceRole(session, space) !== null).map((space) => space.id));
  // 지워진 스페이스는 읽을 수 없는 것으로 본다.
  const blocked = used.map((row) => row.id).filter((id) => !readable.has(id));
  return blocked.length === 0 ? { spaceId } : { spaceId, NOT: { readSpaceIds: { hasSome: blocked } } };
}

type ListInput = { session: SessionInfo; spaceId: string; status: ReportStatus; page: number; showAsker: boolean };

// 볼 수 있는 조건과 기록을 같은 시점의 DB에서 읽는다. 그 사이에 저장된 비공개 기록은 조건에 없어 그대로 보이기 때문이다.
export async function listReports(p: ListInput): Promise<ReportPage> {
  return prisma.$transaction((tx) => readReports(tx, p), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

async function readReports(db: Prisma.TransactionClient, p: ListInput): Promise<ReportPage> {
  const where = await visibleReportWhere(p.session, p.spaceId, db);
  const groups = await db.answerReport.groupBy({ by: ["status"], where, _count: { _all: true } });
  const count = (status: ReportStatus) => groups.find((g) => g.status === status)?._count._all ?? 0;
  const counts = { open: count("open"), done: count("done") };
  const totalPages = Math.max(1, Math.ceil(counts[p.status] / REPORT_PAGE_SIZE));
  const page = Math.min(Math.max(1, p.page), totalPages);

  const rows = await db.answerReport.findMany({
    where: { AND: [where, { status: p.status }] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * REPORT_PAGE_SIZE,
    take: REPORT_PAGE_SIZE,
    select: {
      id: true, kind: true, question: true, answer: true, correction: true, createdAt: true,
      status: true, handledAt: true, clearedAt: true, handledBy: PERSON,
      documents: {
        select: {
          version: true,
          page: { select: { title: true, slug: true, version: true, deletedAt: true, space: { select: { key: true, deletedAt: true } } } },
        },
      },
    },
  });
  // 질문한 사람은 보여 줄 때만 읽는다. 화면에 실려 가는 데이터에도 없어야 한다.
  const askers = p.showAsker
    ? new Map((await db.answerReport.findMany({
        where: { id: { in: rows.map((row) => row.id) } }, select: { id: true, asker: PERSON },
      })).map((row) => [row.id, personName(row.asker)]))
    : null;

  return {
    page, totalPages, counts,
    rows: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      question: row.question,
      answer: row.answer,
      correction: row.correction,
      createdAt: row.createdAt,
      documents: row.documents.map(({ version, page: doc }) => ({
        title: doc.title,
        version,
        currentVersion: doc.version,
        href: doc.deletedAt || doc.space.deletedAt ? null : `/s/${doc.space.key}/${encodeURIComponent(doc.slug)}/history/${version}`,
      })).sort((a, b) => a.title.localeCompare(b.title, "ko") || a.version - b.version),
      status: row.status,
      handledByName: row.status === "done" ? personName(row.handledBy) : null,
      handledAt: row.handledAt,
      cleared: row.clearedAt !== null,
      ...(askers ? { askerName: askers.get(row.id) ?? "알 수 없음" } : {}),
    })),
  };
}
