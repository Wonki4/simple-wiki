import { NextRequest } from "next/server";
import { editSource, requireApiSpaceRole } from "@/lib/api-auth";
import { prisma } from "@/lib/db";
import { deletePageInSpace } from "@/lib/page-trash";
import { updatePageInSpace } from "@/lib/pages";
import { PageConflictError } from "@/lib/page-edits";
import { rejectWikiPage } from "@/lib/wiki-page-guard";
import { wikiWriteNoticeOrNull } from "@/lib/wiki-pages";

// route handler의 slug는 Next가 이미 한 번 디코딩한 값이다. 다시 디코딩하면 두 번 인코딩한 주소가
// 다른 문서로 풀리고 %가 든 값에서 예외가 난다. (화면 page.tsx의 params는 인코딩된 채로 온다.)

// GET /api/spaces/{spaceKey}/pages/{slug} — 페이지 마크다운 원문
// kind는 원문 문서(document)인지 LLM Wiki 페이지(wiki)인지 알려 준다. slug가 wiki-로 시작하는 문서도 있어 slug로는 가릴 수 없다.
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ spaceKey: string; slug: string }> },
) {
  const { spaceKey, slug } = await ctx.params;
  const auth = await requireApiSpaceRole(req, spaceKey, "viewer");
  if (!auth.ok) return auth.response;

  const page = await prisma.page.findUnique({
    where: { deletedAt: null, spaceId_slug: { spaceId: auth.space.id, slug } },
    select: { id: true, slug: true, title: true, content: true, version: true, updatedAt: true, kind: true },
  });
  if (!page) return Response.json({ error: "페이지가 없습니다." }, { status: 404 });

  // ?version=N — 특정 리비전 원문
  const versionParam = req.nextUrl.searchParams.get("version");
  if (versionParam !== null) {
    const version = Number(versionParam);
    if (!Number.isInteger(version) || version < 1) {
      return Response.json({ error: "version이 올바르지 않습니다." }, { status: 400 });
    }
    const rev = await prisma.pageRevision.findUnique({
      where: { pageId_version: { pageId: page.id, version } },
      select: { version: true, title: true, content: true, source: true, viaLabel: true, createdAt: true },
    });
    if (!rev) return Response.json({ error: "해당 버전이 없습니다." }, { status: 404 });
    return Response.json({
      space: { key: auth.space.key, name: auth.space.name },
      pageId: page.id,
      slug: page.slug,
      title: rev.title,
      content: rev.content,
      version: rev.version,
      kind: page.kind,
      source: rev.source,
      viaLabel: rev.viaLabel,
      createdAt: rev.createdAt,
    });
  }

  return Response.json({
    space: { key: auth.space.key, name: auth.space.name },
    pageId: page.id,
    slug: page.slug,
    title: page.title,
    content: page.content,
    version: page.version,
    kind: page.kind,
    updatedAt: page.updatedAt,
  });
}

// PUT /api/spaces/{spaceKey}/pages/{slug} — 페이지 수정 (editor 권한)
// body: { title: string, content?: string } — slug는 유지되고 새 리비전이 남는다
export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ spaceKey: string; slug: string }> },
) {
  const { spaceKey, slug } = await ctx.params;
  const auth = await requireApiSpaceRole(req, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  const wikiPage = await rejectWikiPage(auth.space.id, slug);
  if (wikiPage) return wikiPage;

  let body: { title?: unknown; content?: unknown; expectedVersion?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "JSON 본문이 올바르지 않습니다." }, { status: 400 });
  }
  const title = typeof body.title === "string" ? body.title : "";
  const content = typeof body.content === "string" ? body.content : "";
  const expectedVersion =
    typeof body.expectedVersion === "number" ? body.expectedVersion : undefined;

  let result;
  try {
    result = await updatePageInSpace({
      spaceId: auth.space.id,
      slug,
      title,
      content,
      authorId: auth.actor.userId,
      ...editSource(auth.actor),
      expectedVersion,
    });
  } catch (e) {
    if (e instanceof PageConflictError) {
      return Response.json(
        { error: "페이지가 그사이 변경되었습니다.", currentVersion: e.currentVersion },
        { status: 409 },
      );
    }
    return Response.json({ error: e instanceof Error ? e.message : "수정 실패" }, { status: 400 });
  }
  if (!result.found) return Response.json({ error: "페이지가 없습니다." }, { status: 404 });

  return Response.json({
    space: { key: auth.space.key },
    slug,
    title: title.trim(),
    version: result.version,
    pageId: result.pageId,
    url: `/s/${spaceKey}/${encodeURIComponent(slug)}`,
    wiki: await wikiWriteNoticeOrNull(auth.space.id, result.pageId),
  });
}

// DELETE /api/spaces/{spaceKey}/pages/{slug} — 페이지 삭제 (editor 권한)
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ spaceKey: string; slug: string }> },
) {
  const { spaceKey, slug } = await ctx.params;
  const auth = await requireApiSpaceRole(req, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  const wikiPage = await rejectWikiPage(auth.space.id, slug);
  if (wikiPage) return wikiPage;

  const trashId = await deletePageInSpace(auth.space.id, slug, auth.actor.userId);
  if (!trashId) return Response.json({ error: "페이지가 없습니다." }, { status: 404 });
  return Response.json({ deleted: true, slug, trashId });
}
