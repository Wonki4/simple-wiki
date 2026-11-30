import type { NextRequest } from "next/server";
import { editSource, requireApiSpaceRole } from "@/lib/api-auth";
import { readWikiPageInput } from "@/lib/wiki-pages-input";
import { deleteWikiPage, updateWikiPage, wikiPageErrorResponse } from "@/lib/wiki-pages-write";
import { getWikiPage } from "@/lib/wiki-pages";
import { wikiLinkText, wikiSlugOfPath } from "@/lib/wiki-page-slug";

type Ctx = { params: Promise<{ spaceKey: string; slug: string }> };

function pathOf(raw: string): string | null {
  try { return decodeURIComponent(raw); } catch { return null; }
}

const notFound = () => Response.json({ error: "위키 페이지가 없습니다." }, { status: 404 });

// GET /api/spaces/{spaceKey}/wiki-pages/{path} — 본문·근거·이 페이지로 링크한 페이지 (viewer 권한)
export async function GET(request: NextRequest, ctx: Ctx) {
  const { spaceKey, slug: rawPath } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "viewer");
  if (!auth.ok) return auth.response;
  const path = pathOf(rawPath);
  if (!path) return Response.json({ error: "페이지 주소가 올바르지 않습니다." }, { status: 400 });
  const page = await getWikiPage(auth.space.id, path);
  return page ? Response.json(page) : notFound();
}

// PUT /api/spaces/{spaceKey}/wiki-pages/{path} — 기존 페이지 수정 (editor 권한)
export async function PUT(request: NextRequest, ctx: Ctx) {
  const { spaceKey, slug: rawPath } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  const path = pathOf(rawPath);
  if (!path) return Response.json({ error: "페이지 주소가 올바르지 않습니다." }, { status: 400 });
  try {
    const input = await readWikiPageInput(request);
    if (input.role !== undefined) {
      return Response.json({ error: "role은 새 페이지를 만들 때만 받습니다." }, { status: 400 });
    }
    const saved = await updateWikiPage({
      spaceId: auth.space.id, spaceKey, slug: path, title: input.title, content: input.content, sources: input.sources,
      expectedVersion: input.expectedVersion, authorId: auth.actor.userId, ...editSource(auth.actor),
    });
    if (!saved) return notFound();
    return Response.json({ slug: saved.slug, title: input.title.trim(), version: saved.version, link: wikiLinkText(wikiSlugOfPath(saved.slug), input.title.trim()) });
  } catch (error) {
    const response = wikiPageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

// DELETE /api/spaces/{spaceKey}/wiki-pages/{path}?expectedVersion= — 휴지통으로 (editor 권한)
export async function DELETE(request: NextRequest, ctx: Ctx) {
  const { spaceKey, slug: rawPath } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  const path = pathOf(rawPath);
  if (!path) return Response.json({ error: "페이지 주소가 올바르지 않습니다." }, { status: 400 });
  const raw = request.nextUrl.searchParams.get("expectedVersion");
  const expectedVersion = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  if (expectedVersion === null) return Response.json({ error: "expectedVersion이 필요합니다." }, { status: 400 });
  try {
    const deleted = await deleteWikiPage(auth.space.id, path, expectedVersion, auth.actor.userId);
    return deleted ? Response.json({ slug: deleted.slug, version: deleted.version, deleted: true }) : notFound();
  } catch (error) {
    const response = wikiPageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
