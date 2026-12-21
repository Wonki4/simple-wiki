import { Prisma, type PageKind, type WikiRole } from "@prisma/client";
import { prisma } from "./db";
import { JsonInputError } from "./bounded-json";
import { PageConflictError } from "./page-edits";
import { deletePageInSpace } from "./page-trash";
import { createPageInSpace, updatePageInSpace, type EditSource } from "./pages";
import { readWikiDestinations } from "./wiki-link-destinations";
import { citedDocuments, diffSources, rewriteWikiSources, type SourceRef } from "./wiki-page-sources";
import { isWikiLinkName, wikiPath, wikiSlug, wikiSlugOfPath, WikiTitleReservedError } from "./wiki-page-slug";

// 입력이 틀렸거나 충돌한 경우. details는 응답 본문에 { error, ...details }로 실린다.
export class WikiPageError extends JsonInputError {
  constructor(message: string, status: number, readonly details: Record<string, unknown> = {}) {
    super(message, status);
  }
}

interface WikiPageWrite {
  spaceId: string;
  spaceKey: string;
  title: string;
  content: string;
  sources: SourceRef[];
  authorId: string;
  source: EditSource;
  viaLabel: string | null;
}

type SourceRow = { sourcePageId: string; sourceVersion: number };

function checkedTitle(raw: string) {
  const title = raw.trim();
  if (isWikiLinkName(title)) throw new WikiPageError(new WikiTitleReservedError().message, 400);
  return title;
}

// 원문을 인용하지 않은 페이지는 LLM Wiki에만 있고 문서 탭에는 없는 내용이 된다. 개요와 작성 규칙만 인용 없이 받는다.
const NO_SOURCES = "원문 문서를 하나도 인용하지 않은 위키 페이지는 저장할 수 없습니다. 원문에 없는 내용이면 먼저 문서로 저장한 뒤(create_page), 본문에서 그 문서를 [[문서 제목]]으로 인용하고 sources에 넣으세요. 개요와 작성 규칙만 인용 없이 저장할 수 있습니다.";

// 본문이 인용한 문서와 sources가 정확히 같은지, sources가 실제 원문 문서의 실제 버전인지 확인하고 근거 행을 만든다.
async function verifiedSources(input: WikiPageWrite, role: WikiRole | null): Promise<SourceRow[]> {
  const [names, wikiPages] = await Promise.all([
    readWikiDestinations(input.spaceId),
    prisma.page.findMany({ where: { spaceId: input.spaceId, kind: "wiki", deletedAt: null }, select: { slug: true } }),
  ]);
  const { cited, missing } = citedDocuments(input.content, input.spaceKey, names, new Set(wikiPages.map(p => p.slug)));
  if (missing.length) {
    throw new WikiPageError("본문이 없는 문서를 가리킵니다. 링크를 고치거나 문서를 먼저 만드세요.", 400, { missing });
  }

  const slugs = input.sources.map(source => source.slug);
  const pages = await prisma.page.findMany({
    where: { spaceId: input.spaceId, OR: [{ slug: { in: slugs }, deletedAt: null }, { deletedSlug: { in: slugs }, deletedAt: { not: null } }] },
    select: { id: true, slug: true, deletedSlug: true, deletedAt: true, kind: true },
  });
  const revisions = await prisma.pageRevision.findMany({
    where: { OR: pages.filter(p => !p.deletedAt).map(p => ({ pageId: p.id, version: { in: input.sources.map(s => s.version) } })) },
    select: { pageId: true, version: true },
  });
  const hasRevision = new Set(revisions.map(r => `${r.pageId}:${r.version}`));
  const invalidSources: { slug: string; reason: string }[] = [];
  const rows: SourceRow[] = [];
  for (const source of input.sources) {
    const live = pages.find(p => !p.deletedAt && p.slug === source.slug);
    const reason = live
      ? live.kind === "wiki" ? "위키 페이지는 근거가 될 수 없습니다. 원문 문서를 고르세요."
        : !hasRevision.has(`${live.id}:${source.version}`) ? `v${source.version}이 없습니다.`
        : null
      : pages.some(p => p.deletedAt && p.deletedSlug === source.slug) ? "휴지통에 있는 문서입니다." : "이 스페이스에 없는 문서입니다.";
    if (reason) invalidSources.push({ slug: source.slug, reason });
    else rows.push({ sourcePageId: live!.id, sourceVersion: source.version });
  }
  if (invalidSources.length) throw new WikiPageError("근거로 쓸 수 없는 항목이 있습니다.", 400, { invalidSources });

  const diff = diffSources(cited, input.sources);
  if (diff.notInSources.length || diff.notInBody.length) {
    throw new WikiPageError("본문이 인용한 문서와 sources가 같아야 합니다.", 400, diff);
  }
  if (!rows.length && !role) throw new WikiPageError(NO_SOURCES, 400);
  return rows;
}

async function roleHolder(spaceId: string, role: WikiRole) {
  return prisma.page.findFirst({ where: { spaceId, wikiRole: role, deletedAt: null }, select: { slug: true } });
}

function roleTaken(holder: { slug: string } | null, role: WikiRole) {
  return new WikiPageError(`이 스페이스에는 ${role === "overview" ? "개요" : "작성 규칙"} 페이지가 이미 있습니다.`, 409, holder ? { slug: wikiPath(holder.slug) } : {});
}

// 새 위키 페이지의 주소(wiki-…)를 이미 쓰는 페이지가 있다. 위키 페이지면 그 path(slug)를 알려 고치게 하고,
// 원문 문서면 위키 도구로 열 수 없는 주소이므로 conflictsWith로 다른 제목을 쓰게 한다.
function addressTaken(kind: PageKind, slug: string) {
  return kind === "wiki"
    ? new WikiPageError("같은 주소의 페이지가 이미 있습니다. 다른 제목을 쓰거나 PUT으로 고치세요.", 409, { slug: wikiPath(slug) })
    : new WikiPageError("이 제목의 주소를 이미 원문 문서가 쓰고 있습니다. 다른 제목을 쓰세요.", 409, { conflictsWith: slug });
}

export async function createWikiPage(input: WikiPageWrite & { role?: WikiRole }): Promise<{ slug: string; version: number }> {
  const title = checkedTitle(input.title);
  const slug = wikiSlug(title);
  if (!slug) throw new WikiPageError("제목으로 주소를 만들 수 없습니다. 글자나 숫자가 있는 다른 제목을 쓰세요(status, reviews는 쓸 수 없습니다).", 400);

  const existing = await prisma.page.findFirst({ where: { spaceId: input.spaceId, slug, deletedAt: null }, select: { kind: true } });
  if (existing) throw addressTaken(existing.kind, slug);
  const conflictsWith = (await readWikiDestinations(input.spaceId)).get(slug);
  if (conflictsWith && conflictsWith !== slug) {
    throw new WikiPageError("이 제목의 위키 링크가 이미 원문 문서를 가리키고 있습니다. 다른 제목을 쓰세요.", 409, { conflictsWith });
  }
  if (input.role) {
    const holder = await roleHolder(input.spaceId, input.role);
    if (holder) throw roleTaken(holder, input.role);
  }
  const rows = await verifiedSources({ ...input, title }, input.role ?? null);

  try {
    const result = await createPageInSpace({
      spaceId: input.spaceId, title, content: input.content, authorId: input.authorId,
      source: input.source, viaLabel: input.viaLabel,
      kind: "wiki", slug, wikiRole: input.role ?? null, parentId: null,
      inTransaction: (tx, pageId) => rewriteWikiSources(tx, pageId, rows),
    });
    if (!result.created) {
      // 사전 검사 뒤에 같은 주소나 같은 역할의 페이지가 먼저 만들어졌다(ON CONFLICT DO NOTHING).
      const holder = await prisma.page.findFirst({ where: { spaceId: input.spaceId, slug, deletedAt: null }, select: { kind: true } });
      if (holder) throw addressTaken(holder.kind, slug);
      if (input.role) throw roleTaken(await roleHolder(input.spaceId, input.role), input.role);
      throw new PageConflictError(0);
    }
    return { slug: wikiPath(slug), version: 1 };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && input.role) {
      throw roleTaken(await roleHolder(input.spaceId, input.role), input.role);
    }
    throw error;
  }
}

export async function updateWikiPage(input: WikiPageWrite & { slug: string; expectedVersion: number }): Promise<{ slug: string; version: number } | null> {
  const slug = wikiSlugOfPath(input.slug);
  const page = await prisma.page.findFirst({ where: { spaceId: input.spaceId, slug, kind: "wiki", deletedAt: null }, select: { version: true, wikiRole: true } });
  if (!page) return null;
  if (page.version !== input.expectedVersion) throw new PageConflictError(page.version);
  const title = checkedTitle(input.title);
  const rows = await verifiedSources({ ...input, title }, page.wikiRole);

  const result = await updatePageInSpace({
    spaceId: input.spaceId, slug, title, content: input.content, authorId: input.authorId,
    source: input.source, viaLabel: input.viaLabel, expectedVersion: input.expectedVersion,
    inTransaction: (tx, pageId) => rewriteWikiSources(tx, pageId, rows),
  });
  return result.found ? { slug: input.slug, version: result.version } : null;
}

export async function deleteWikiPage(spaceId: string, path: string, expectedVersion: number, userId: string): Promise<{ slug: string; version: number } | null> {
  const slug = wikiSlugOfPath(path);
  const page = await prisma.page.findFirst({ where: { spaceId, slug, kind: "wiki", deletedAt: null }, select: { version: true } });
  if (!page) return null;
  if (page.version !== expectedVersion) throw new PageConflictError(page.version);
  return (await deletePageInSpace(spaceId, slug, userId)) ? { slug: path, version: page.version } : null;
}

// 원문들을 그 버전까지 위키에 반영했다고 표시한다. 하나라도 올바르지 않으면 아무것도 기록하지 않는다.
export async function markSourcesReviewed(spaceId: string, sources: SourceRef[]): Promise<void> {
  const slugs = sources.map(source => source.slug);
  const pages = await prisma.page.findMany({
    where: { spaceId, slug: { in: slugs }, deletedAt: null },
    select: { id: true, slug: true, kind: true, version: true, wikiReview: { select: { version: true } } },
  });
  const revisions = await prisma.pageRevision.findMany({
    where: { OR: pages.map(page => ({ pageId: page.id, version: { in: sources.map(source => source.version) } })) },
    select: { pageId: true, version: true },
  });
  const hasRevision = new Set(revisions.map(rev => `${rev.pageId}:${rev.version}`));
  const invalidSources: { slug: string; reason: string }[] = [];
  const rows: { pageId: string; version: number }[] = [];
  for (const source of sources) {
    const page = pages.find(p => p.slug === source.slug);
    const reason = !page ? "이 스페이스에 없는 원문 문서입니다."
      : page.kind !== "document" ? "LLM Wiki 페이지입니다. 원문 문서가 아니라서 반영 표시할 수 없습니다."
      : !hasRevision.has(`${page.id}:${source.version}`) ? `v${source.version}이 없습니다.`
      : page.wikiReview && source.version < page.wikiReview.version ? `이미 v${page.wikiReview.version}까지 반영했다고 기록되어 있어 낮출 수 없습니다.`
      : null;
    if (reason) invalidSources.push({ slug: source.slug, reason });
    else rows.push({ pageId: page!.id, version: source.version });
  }
  if (invalidSources.length) throw new WikiPageError("반영 표시할 수 없는 항목이 있습니다.", 400, { invalidSources });
  await prisma.$transaction(rows.map(row => prisma.wikiSourceReview.upsert({
    where: { pageId: row.pageId },
    create: row,
    update: { version: row.version, reviewedAt: new Date() },
  })));
}

// 쓰기 API 공통 오류 응답. 처리할 수 없는 오류면 null.
export function wikiPageErrorResponse(error: unknown): Response | null {
  if (error instanceof WikiPageError) return Response.json({ error: error.message, ...error.details }, { status: error.status });
  if (error instanceof JsonInputError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof PageConflictError) {
    return Response.json({ error: "페이지가 그사이 변경되었습니다.", currentVersion: error.currentVersion }, { status: 409 });
  }
  return null;
}
