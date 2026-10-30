import type { SessionInfo } from "@/lib/permissions";

// 행위자 + 인증 경로. via가 "session"이 아니면 봇/LLM 편집으로 간주하고 tokenName을 표시에 쓴다.
// oauth: tokenName은 클라이언트 라벨(예: "Claude Code (MCP)"), tokenId는 null.
export type ApiActor = SessionInfo & {
  via: "token" | "session" | "oauth";
  tokenName: string | null;
  tokenId: string | null;
};

// 편집 기록용 출처. 세션이 아니면 전부 api(토큰·OAuth)이고 표시 이름은 tokenName.
export function editSource(actor: ApiActor): { source: "api" | "web"; viaLabel: string | null } {
  return actor.via === "session"
    ? { source: "web", viaLabel: null }
    : { source: "api", viaLabel: actor.tokenName };
}

// rate limit 버킷 키. 세션(사람)은 제한하지 않는다(null). OAuth는 토큰이 매번 바뀌므로 사용자 단위.
export function rateLimitKey(actor: ApiActor): string | null {
  if (actor.via === "token") return actor.tokenId;
  if (actor.via === "oauth") return `oauth:${actor.userId}`;
  return null;
}
