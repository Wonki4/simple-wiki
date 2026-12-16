import type { NextRequest } from "next/server";
import { JsonInputError, readBoundedJson } from "@/lib/bounded-json";
import { requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { EVAL_BODY_LIMIT, EvalInputError, parseRunStart } from "@/lib/eval-input";
import { openRun } from "@/lib/eval-store";

// POST /api/eval/runs — 측정 실행을 연다(같은 key로 다시 부르면 다시 연다).
export async function POST(req: NextRequest) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  try {
    const input = parseRunStart(await readBoundedJson(req, EVAL_BODY_LIMIT, "요청 본문이 너무 큽니다."));
    const out = await openRun(auth.actor, input);
    if (!out.ok) return Response.json({ error: out.error }, { status: out.status });
    return Response.json({ id: out.id }, { status: out.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof JsonInputError || error instanceof EvalInputError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return evalServerError(error);
  }
}
