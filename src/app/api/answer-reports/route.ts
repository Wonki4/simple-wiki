import type { NextRequest } from "next/server";
import { AnswerReportInputError, parseAnswerReport, REPORT_BODY_LIMIT } from "@/lib/answer-report-input";
import { saveAnswerReport } from "@/lib/answer-report-write";
import { rateLimitResponse, resolveApiActor } from "@/lib/api-auth";
import { JsonInputError, readBoundedJson } from "@/lib/bounded-json";
import { evalServerError } from "@/lib/eval-errors";

// POST /api/answer-reports — 틀린 답이나 못 찾은 질문을 남긴다.
// 읽기 권한만 있는 사람과 읽기 전용 토큰도 쓴다. 여기서 쓰는 것은 기록이지 위키 문서가 아니다.
export async function POST(req: NextRequest) {
  const actor = await resolveApiActor(req);
  if (!actor) return Response.json({ error: "인증이 필요합니다." }, { status: 401 });
  const limited = rateLimitResponse(actor);
  if (limited) return limited;
  try {
    const input = parseAnswerReport(await readBoundedJson(req, REPORT_BODY_LIMIT, "요청 본문이 너무 큽니다."));
    const result = await saveAnswerReport(actor, input, new Date());
    if (!result.ok) {
      const { ok: _ok, status, ...body } = result;
      return Response.json(body, { status });
    }
    return Response.json(
      { id: result.id, status: result.status, message: "기록했습니다. 사용자에게 한 줄로 알리세요." },
      { status: result.status === "recorded" ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof JsonInputError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof AnswerReportInputError) return Response.json({ error: error.message }, { status: 400 });
    return evalServerError(error, "answer-reports");
  }
}
