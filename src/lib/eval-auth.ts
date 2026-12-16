import type { NextRequest } from "next/server";
import { rateLimitResponse, resolveApiActor } from "@/lib/api-auth";
import type { ApiActor } from "@/lib/api-actor";

// 측정 API의 문지기. 전체 관리자만 통과한다.
// 읽기 전용 토큰도 통과한다: 여기서 쓰는 것은 측정 기록이지 위키 문서가 아니다.
export async function requireEvalActor(
  req: NextRequest,
): Promise<{ ok: true; actor: ApiActor } | { ok: false; response: Response }> {
  const actor = await resolveApiActor(req);
  if (!actor) return { ok: false, response: Response.json({ error: "인증이 필요합니다." }, { status: 401 }) };
  const limited = rateLimitResponse(actor);
  if (limited) return { ok: false, response: limited };
  if (!actor.isWikiAdmin) return { ok: false, response: Response.json({ error: "권한이 부족합니다." }, { status: 403 }) };
  return { ok: true, actor };
}

// 스페이스 하나로 한정된 토큰은 그 스페이스의 기록에만 쓸 수 있다.
export function canTouchSpace(actor: ApiActor, spaceId: string): boolean {
  const scoped = actor.tokenScope?.spaceId;
  return !scoped || scoped === spaceId;
}
