import type { NextRequest } from "next/server";
import { canTouchSpace, requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { getQuestionSet } from "@/lib/eval-settings";

export const dynamic = "force-dynamic";

// GET /api/eval/question-sets/<id> — 실행기가 돌릴 질문 세트의 내용을 받는다.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  try {
    const set = await getQuestionSet(id);
    if (!set) return Response.json({ error: "질문 세트가 없습니다." }, { status: 404 });
    if (!canTouchSpace(auth.actor, set.spaceId)) return Response.json({ error: "권한이 부족합니다." }, { status: 403 });
    return Response.json({
      id: set.id,
      space: set.spaceKey,
      version: set.version,
      sha256: set.sha256,
      questionCount: set.questionCount,
      content: set.content,
    });
  } catch (error) {
    return evalServerError(error);
  }
}
