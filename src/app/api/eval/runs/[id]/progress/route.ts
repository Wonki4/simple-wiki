import type { NextRequest } from "next/server";
import { JsonInputError, readBoundedJson } from "@/lib/bounded-json";
import { requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { EVAL_BODY_LIMIT, EvalInputError, parseRunProgress } from "@/lib/eval-input";
import { recordProgress } from "@/lib/eval-store";

// POST /api/eval/runs/<id>/progress — 진행 상황(done/total)을 알린다.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  try {
    const input = parseRunProgress(await readBoundedJson(req, EVAL_BODY_LIMIT, "요청 본문이 너무 큽니다."));
    const out = await recordProgress(auth.actor, id, input);
    if (!out.ok) return Response.json({ error: out.error }, { status: out.status });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof JsonInputError || error instanceof EvalInputError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return evalServerError(error);
  }
}
