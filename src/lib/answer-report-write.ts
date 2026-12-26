import type { Prisma } from "@prisma/client";
import { reportFingerprint, type AnswerReportInput } from "@/lib/answer-report-input";
import type { ApiActor } from "@/lib/api-actor";
import { prisma } from "@/lib/db";
import { effectiveSpaceRole } from "@/lib/permissions";
import { wikiSlugOfPath } from "@/lib/wiki-page-slug";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = 100;

export type InvalidDocument = { space: string; slug: string; version: number | null; reason: string };
export type SaveReportResult =
  | { ok: true; id: string; status: "recorded" | "updated" }
  | { ok: false; status: 404 | 429; error: string }
  | { ok: false; status: 400; error: string; invalidDocuments: InvalidDocument[] };

type Tx = Prisma.TransactionClient;
type UsedDocument = { pageId: string; version: number; spaceId: string };

// 보낸 문서를 지금 권한으로 찾는다. 없는 문서, 읽을 수 없는 문서, 휴지통 문서는 이유를 나누지 않는다
// (비공개 문서가 있다는 것을 알리지 않는다).
async function findDocuments(
  tx: Tx,
  actor: ApiActor,
  wanted: AnswerReportInput["documents"],
): Promise<{ used: UsedDocument[]; invalid: InvalidDocument[] }> {
  if (wanted.length === 0) return { used: [], invalid: [] };
  const spaces = await tx.space.findMany({
    where: { key: { in: wanted.map((d) => d.space) } }, include: { permissions: true },
  });
  const readable = new Map(spaces.filter((s) => effectiveSpaceRole(actor, s) !== null).map((s) => [s.key, s.id]));
  const pages = await tx.page.findMany({
    where: {
      spaceId: { in: [...readable.values()] },
      slug: { in: wanted.flatMap((d) => (d.kind === "wiki" ? [wikiSlugOfPath(d.slug), d.slug] : [d.slug])) },
      deletedAt: null,
    },
    select: { id: true, spaceId: true, slug: true, kind: true, version: true },
  });
  const bySlug = new Map(pages.map((p) => [`${p.spaceId}/${p.slug}`, p]));
  const found = wanted.map((d) => {
    const at = (slug: string) => bySlug.get(`${readable.get(d.space)}/${slug}`);
    if (d.kind === "document") return at(d.slug);
    // LLM Wiki 도구는 접두사를 뗀 slug를 돌려주므로 그것을 먼저 본다.
    return [at(wikiSlugOfPath(d.slug)), at(d.slug)].find((p) => p?.kind === "wiki");
  });
  const revisions = await tx.pageRevision.findMany({
    where: { OR: wanted.flatMap((d, i) => {
      const page = found[i];
      return page ? [{ pageId: page.id, version: d.version ?? page.version }] : [];
    }) },
    select: { pageId: true, version: true },
  });
  const known = new Set(revisions.map((r) => `${r.pageId}/${r.version}`));

  const used = new Map<string, UsedDocument>();
  const invalid: InvalidDocument[] = [];
  wanted.forEach((d, i) => {
    const page = found[i];
    const fail = (reason: string) => invalid.push({ space: d.space, slug: d.slug, version: d.version, reason });
    if (!page) return fail("문서를 찾을 수 없습니다.");
    const version = d.version ?? page.version;
    if (!known.has(`${page.id}/${version}`)) return fail("그 버전이 없습니다.");
    used.set(`${page.id}/${version}`, { pageId: page.id, version, spaceId: page.spaceId });
  });
  return { used: [...used.values()], invalid };
}

// LLM이 읽는다. 틀린 줄을 빼고 다시 보내면 그 문서를 볼 수 없는 사람에게 기록이 보이므로, 고치는 법을 알려 준다.
const INVALID_DOCUMENTS = "답에 쓴 문서 목록에 고칠 것이 있습니다. 목록에서 빼지 말고 space, slug, version, kind를 고쳐 다시 보내세요. "
  + "LLM Wiki 도구로 읽은 페이지는 kind를 wiki로 보냅니다. "
  + "그래도 찾을 수 없으면 question, answer, correction에서 그 문서의 제목과 내용을 지운 뒤 목록에서도 빼세요.";

export async function saveAnswerReport(actor: ApiActor, input: AnswerReportInput, now: Date): Promise<SaveReportResult> {
  return prisma.$transaction(async (tx): Promise<SaveReportResult> => {
    let spaceId: string | null = null;
    const scopeId = actor.tokenScope?.spaceId ?? null;
    if (input.space !== null || scopeId !== null) {
      const space = await tx.space.findUnique({
        where: input.space !== null ? { key: input.space } : { id: scopeId! }, include: { permissions: true },
      });
      if (!space || effectiveSpaceRole(actor, space) === null) return { ok: false, status: 404, error: "스페이스가 없습니다." };
      spaceId = space.id;
    }

    const { used, invalid } = await findDocuments(tx, actor, input.documents);
    if (invalid.length > 0) {
      return { ok: false, status: 400, error: INVALID_DOCUMENTS, invalidDocuments: invalid };
    }
    const readSpaceIds = [...new Set(used.map((d) => d.spaceId))];
    const documents = used.map(({ pageId, version }) => ({ pageId, version }));

    // 같은 사람의 저장은 한 줄로 세운다. 동시에 다시 보내도 한 줄만 남고 하루 한도도 맞는다.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.userId}, 7420118))`;

    const since = new Date(now.getTime() - DAY_MS);
    const fingerprint = reportFingerprint(input);
    const same = await tx.answerReport.findFirst({
      where: { askerId: actor.userId, spaceId, fingerprint, status: "open", createdAt: { gte: since } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, readSpaceIds: true },
    });
    if (same) {
      // 그사이 처리했거나 내용을 지웠으면 0줄이다. 지운 기록에 내용을 다시 넣지 않고 새로 남긴다.
      const { count } = await tx.answerReport.updateMany({
        where: { id: same.id, status: "open" },
        data: {
          readSpaceIds: [...new Set([...same.readSpaceIds, ...readSpaceIds])],
          ...(input.correction !== null ? { correction: input.correction } : {}),
        },
      });
      if (count > 0) {
        await tx.answerReportDocument.createMany({
          data: documents.map((d) => ({ ...d, reportId: same.id })), skipDuplicates: true,
        });
        return { ok: true, id: same.id, status: "updated" };
      }
    }

    const recent = await tx.answerReport.count({ where: { askerId: actor.userId, createdAt: { gte: since } } });
    if (recent >= DAILY_LIMIT) {
      return { ok: false, status: 429, error: `하루에 남길 수 있는 기록(${DAILY_LIMIT}개)을 넘었습니다.` };
    }
    const created = await tx.answerReport.create({
      data: {
        kind: input.kind, spaceId, askerId: actor.userId, question: input.question, answer: input.answer,
        correction: input.correction, readSpaceIds, fingerprint, createdAt: now, documents: { create: documents },
      },
      select: { id: true },
    });
    return { ok: true, id: created.id, status: "recorded" };
  });
}
