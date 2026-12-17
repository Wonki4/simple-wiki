import type { NextRequest } from "next/server";
import { JsonInputError, readBoundedJson } from "@/lib/bounded-json";
import { requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { EVAL_BODY_LIMIT, EvalInputError, parseAbandon } from "@/lib/eval-input";
import { abandonRun } from "@/lib/eval-store";

// POST /api/eval/runs/<id>/abandon — 이어 돌릴 수 없는 실행을 중단됨으로 알린다.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  try {
    const { reason } = parseAbandon(await readBoundedJson(req, EVAL_BODY_LIMIT, "요청 본문이 너무 큽니다."));
    const out = await abandonRun(auth.actor, id, reason);
    if (!out.ok) return Response.json({ error: out.error }, { status: out.status });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof JsonInputError || error instanceof EvalInputError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return evalServerError(error);
  }
}
