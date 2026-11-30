import type { NextRequest } from "next/server";
import { requireApiSpaceRole } from "@/lib/api-auth";
import { pageWindow } from "@/lib/wiki-pages-query";
import { wikiStatus } from "@/lib/wiki-pages";

// GET /api/spaces/{spaceKey}/wiki-pages/status?offset=&limit= — 반영할 것·점검할 것 (viewer 권한)
export async function GET(request: NextRequest, ctx: { params: Promise<{ spaceKey: string }> }) {
  const { spaceKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "viewer");
  if (!auth.ok) return auth.response;
  const window = pageWindow(request.nextUrl.searchParams);
  if (!window) return Response.json({ error: "offset과 limit이 올바르지 않습니다." }, { status: 400 });
  return Response.json(await wikiStatus(auth.space.id, window));
}
