import type { NextRequest } from "next/server";
import { JsonInputError, readBoundedJson } from "@/lib/bounded-json";
import { requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { EVAL_BODY_LIMIT, EvalInputError, parseRunResult } from "@/lib/eval-input";
import { saveResult } from "@/lib/eval-store";

// POST /api/eval/runs/<id>/result — 끝난 실행의 결과와 틀린 답을 올린다.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  try {
    const input = parseRunResult(await readBoundedJson(req, EVAL_BODY_LIMIT, "요청 본문이 너무 큽니다."));
    const out = await saveResult(auth.actor, id, input);
    if (!out.ok) return Response.json({ error: out.error }, { status: out.status });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof JsonInputError || error instanceof EvalInputError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return evalServerError(error);
  }
}
