import type { NextRequest } from "next/server";
import { requireApiSpaceRole } from "@/lib/api-auth";
import { getWikiTopic } from "@/lib/llm-wiki";
import { validWikiKey } from "@/lib/llm-wiki-input";
import { deleteWikiTopic, WikiTopicConflict } from "@/lib/llm-wiki-write";

export async function GET(request: NextRequest, ctx: { params: Promise<{ spaceKey: string; topicKey: string }> }) {
  const { spaceKey, topicKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "viewer", { actorPermissionsOnly: true });
  if (!auth.ok) return auth.response;
  let key: string;
  try { key = decodeURIComponent(topicKey); }
  catch { return Response.json({ error: "주제 주소가 올바르지 않습니다." }, { status: 400 }); }
  const topic = await getWikiTopic(auth.space.id, key);
  if (!topic) return Response.json({ error: "해당 주제를 찾을 수 없습니다." }, { status: 404 });
  return Response.json(topic);
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ spaceKey: string; topicKey: string }> }) {
  const { spaceKey, topicKey } = await ctx.params;
  const auth = await requireApiSpaceRole(request, spaceKey, "editor", { actorPermissionsOnly: true });
  if (!auth.ok) return auth.response;
  let key: string | null;
  try { key = validWikiKey(decodeURIComponent(topicKey)); }
  catch { key = null; }
  if (!key) return Response.json({ error: "주제 주소가 올바르지 않습니다." }, { status: 400 });
  const expected = request.nextUrl.searchParams.get("expectedVersion") ?? "";
  if (!/^\d{1,10}$/.test(expected) || Number(expected) < 1 || Number(expected) > 2147483647) {
    return Response.json({ error: "get_wiki_topic에서 읽은 version을 expectedVersion으로 보내세요." }, { status: 400 });
  }
  try {
    const removed = await deleteWikiTopic(auth.space.id, key, Number(expected));
    if (!removed) return Response.json({ error: "해당 주제를 찾을 수 없습니다." }, { status: 404 });
    return Response.json(removed);
  } catch (error) {
    if (error instanceof WikiTopicConflict) return Response.json({
      error: error.message, topicKey: error.topicKey, currentVersion: error.currentVersion,
    }, { status: error.status });
    throw error;
  }
}
