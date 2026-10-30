// Keycloak OAuth 안내용 순수 헬퍼. 서명 검증은 하지 않는다 — JWT 검증은 위키 API가 맡는다.
// (루트 vitest에서도 import 하므로 외부 import 없이 유지한다.)

const PRM_BASE = "/.well-known/oauth-protected-resource";
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface McpOAuthConfig {
  /** 이 MCP 서버의 공개 URL(보호 리소스 식별자). 끝 `/` 없음. */
  publicUrl: string;
  /** Keycloak realm issuer URL. 끝 `/` 없음. */
  issuer: string;
  mcpPath: string;
}

const stripTrailingSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** MCP_PUBLIC_URL·MCP_OAUTH_ISSUER 둘 다 있을 때만 OAuth 안내 모드를 켠다. 잘못된 MCP_PUBLIC_URL은 기동 시 예외. */
export function loadMcpOAuthConfig(env: Record<string, string | undefined>, mcpPath: string): McpOAuthConfig | null {
  const publicUrl = stripTrailingSlash(env.MCP_PUBLIC_URL ?? "");
  const issuer = stripTrailingSlash(env.MCP_OAUTH_ISSUER ?? "");
  if (!publicUrl || !issuer) return null;
  // 요청 처리 중에 터지면 프로세스 전체가 죽으므로 기동 시점에 걸러낸다.
  let protocol: string | undefined;
  try {
    protocol = new URL(publicUrl).protocol;
  } catch {
    // protocol 미설정 → 아래에서 함께 처리
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error(`MCP_PUBLIC_URL은 http(s):// 로 시작하는 전체 URL이어야 합니다: ${publicUrl}`);
  }
  return { publicUrl, issuer, mcpPath };
}

/** RFC 9728 보호 리소스 메타데이터를 서빙할 경로(루트형 + MCP 경로 접미형). */
export function prmPaths(cfg: McpOAuthConfig): string[] {
  return [PRM_BASE, PRM_BASE + cfg.mcpPath];
}

export function prmUrl(cfg: McpOAuthConfig): string {
  return new URL(cfg.publicUrl).origin + PRM_BASE + cfg.mcpPath;
}

export function protectedResourceMetadata(cfg: McpOAuthConfig) {
  return {
    resource: cfg.publicUrl,
    authorization_servers: [cfg.issuer],
    bearer_methods_supported: ["header"],
  };
}

export function wwwAuthenticate(cfg: McpOAuthConfig, error?: "invalid_token"): string {
  const base = `Bearer resource_metadata="${prmUrl(cfg)}"`;
  return error ? `${base}, error="${error}"` : base;
}

/** base64url 3세그먼트면 JWT로 간주. swk_ PAT 등과 구분하는 용도. */
export function isJwtLike(token: string): boolean {
  return JWT_SHAPE.test(token);
}

/** payload의 exp가 지났거나 skewSec 안에 만료되면 true. 파싱 실패·exp 없음은 false(위키가 판정). */
export function jwtExpired(token: string, nowSec = Math.floor(Date.now() / 1000), skewSec = 30): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    const exp = payload?.exp;
    return typeof exp === "number" && exp <= nowSec + skewSec;
  } catch {
    return false;
  }
}
