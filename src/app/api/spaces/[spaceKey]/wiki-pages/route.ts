import type { NextRequest } from "next/server";
import { editSource, requireApiSpaceRole } from "@/lib/api-auth";
import { readWikiPageInput } from "@/lib/wiki-pages-input";
import { createWikiPage, wikiPageErrorResponse } from "@/lib/wiki-pages-write";
import { wikiLinkText, wikiSlugOfPath } from "@/lib/wiki-page-slug";

// POST /api/spaces/{spaceKey}/wiki-pages — 새 LLM Wiki 페이지 (editor 권한)
export async function POST(request: NextRequest, ctx: { params: Promise<{ spaceKey: string }> }) {
  const { spaceKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  try {
    const input = await readWikiPageInput(request);
    if (input.expectedVersion !== 0) {
      return Response.json({ error: "새 페이지의 expectedVersion은 0이어야 합니다.", currentVersion: 0 }, { status: 409 });
    }
    const { slug, version } = await createWikiPage({
      spaceId: auth.space.id, spaceKey, title: input.title, content: input.content, sources: input.sources,
      role: input.role, authorId: auth.actor.userId, ...editSource(auth.actor),
    });
    return Response.json({ slug, title: input.title.trim(), version, link: wikiLinkText(wikiSlugOfPath(slug), input.title.trim()) }, { status: 201 });
  } catch (error) {
    const response = wikiPageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
