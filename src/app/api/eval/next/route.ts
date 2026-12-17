import type { NextRequest } from "next/server";
import { requireEvalActor } from "@/lib/eval-auth";
import { evalServerError } from "@/lib/eval-errors";
import { answerNext } from "@/lib/eval-next";

export const dynamic = "force-dynamic";

// GET /api/eval/next — 실행기가 지금 할 일 하나를 묻는다.
export async function GET(req: NextRequest) {
  const auth = await requireEvalActor(req);
  if (!auth.ok) return auth.response;
  try {
    return Response.json(await answerNext(auth.actor));
  } catch (error) {
    return evalServerError(error);
  }
}
