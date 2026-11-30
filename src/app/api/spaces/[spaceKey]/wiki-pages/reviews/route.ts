import type { NextRequest } from "next/server";
import { requireApiSpaceRole } from "@/lib/api-auth";
import { readWikiReviewInput } from "@/lib/wiki-pages-input";
import { markSourcesReviewed, wikiPageErrorResponse } from "@/lib/wiki-pages-write";

// PUT /api/spaces/{spaceKey}/wiki-pages/reviews — 원문을 그 버전까지 위키에 반영했다고 표시 (editor 권한)
export async function PUT(request: NextRequest, ctx: { params: Promise<{ spaceKey: string }> }) {
  const { spaceKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor");
  if (!auth.ok) return auth.response;
  try {
    const sources = await readWikiReviewInput(request);
    await markSourcesReviewed(auth.space.id, sources);
    return Response.json({ reviewed: sources.length });
  } catch (error) {
    const response = wikiPageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
