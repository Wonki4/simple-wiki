import type { NextRequest } from "next/server";
import { requireApiSpaceRole } from "@/lib/api-auth";
import { JsonInputError } from "@/lib/bounded-json";
import { saveWikiArticle, WikiArticleConflict } from "@/lib/llm-wiki-article-write";
import { readWikiArticleInput } from "@/lib/llm-wiki-input";

export async function PUT(request: NextRequest, ctx: { params: Promise<{ spaceKey: string; topicKey: string }> }) {
  const { spaceKey, topicKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor", { actorPermissionsOnly: true });
  if (!auth.ok) return auth.response;
  let key: string;
  try { key = decodeURIComponent(topicKey); }
  catch { return Response.json({ error: "주제 주소가 올바르지 않습니다." }, { status: 400 }); }
  try {
    const result = await saveWikiArticle(auth.space.id, key, await readWikiArticleInput(request));
    if (!result) return Response.json({ error: "해당 주제를 찾을 수 없습니다." }, { status: 404 });
    return Response.json(result);
  } catch (error) {
    if (error instanceof WikiArticleConflict) return Response.json({
      error: error.message, currentVersion: error.currentVersion, articleVersion: error.articleVersion,
    }, { status: 409 });
    if (error instanceof JsonInputError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
