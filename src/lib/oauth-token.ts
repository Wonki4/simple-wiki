import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface OAuthConfig {
  issuer: string;
  audience: string;
  allowedAzp: string[];
  labels: Record<string, string>;
}

export interface OAuthClaims {
  sub: string;
  azp: string;
  email?: string;
  name?: string;
  preferredUsername?: string;
}

const DEFAULT_LABEL = "Claude Code (MCP)";

const splitList = (v: string | undefined) =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/**
 * 환경변수에서 OAuth 설정을 읽는다. issuer·audience·허용 azp 중 하나라도 비면 null — OAuth 비활성(fail closed).
 * WIKI_OAUTH_CLIENT_LABELS 는 `azp=표시이름,…` 형식.
 */
export function loadOAuthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const issuer = (env.WIKI_OAUTH_ISSUER?.trim() || env.AUTH_KEYCLOAK_ISSUER?.trim() || "").replace(/\/+$/, "");
  const audience = env.WIKI_OAUTH_AUDIENCE?.trim() ?? "";
  const allowedAzp = splitList(env.WIKI_OAUTH_ALLOWED_AZP);
  if (!issuer || !audience || allowedAzp.length === 0) return null;

  const labels: Record<string, string> = {};
  for (const entry of splitList(env.WIKI_OAUTH_CLIENT_LABELS)) {
    const eq = entry.indexOf("=");
    if (eq < 0) continue;
    const azp = entry.slice(0, eq).trim();
    const label = entry.slice(eq + 1).trim();
    if (azp && label) labels[azp] = label;
  }
  return { issuer, audience, allowedAzp, labels };
}

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** base64url 3세그먼트면 JWT로 간주. swk_ PAT 등과 구분하는 용도 — 유효성은 verifyOAuthToken 이 판단. */
export function isJwtLike(raw: string): boolean {
  return JWT_SHAPE.test(raw);
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

/** issuer 의 JWKS(키 캐시·회전 처리는 jose 가 담당). issuer 별로 모듈 단위 캐시. */
export function jwksFor(issuer: string): JWTVerifyGetKey {
  let keys = jwksCache.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    jwksCache.set(issuer, keys);
  }
  return keys;
}

// 로그에는 jose 에러 코드·클레임 이름만 남긴다 (토큰 본문·메시지 금지).
function reasonOf(err: unknown): string {
  if (typeof err !== "object" || err === null) return "알 수 없는 오류";
  const { code, claim, name } = err as { code?: unknown; claim?: unknown; name?: unknown };
  const base = typeof code === "string" ? code : typeof name === "string" ? name : "알 수 없는 오류";
  return typeof claim === "string" ? `${base} (${claim})` : base;
}

/**
 * Keycloak 액세스 토큰 검증: 서명·iss·aud·exp + 비어있지 않은 sub + azp 허용 목록.
 * 실패하면 사유만 로그하고 null — 절대 throw 하지 않는다.
 */
export async function verifyOAuthToken(
  raw: string,
  cfg: OAuthConfig,
  keys: JWTVerifyGetKey,
): Promise<OAuthClaims | null> {
  try {
    const { payload } = await jwtVerify(raw, keys, {
      issuer: cfg.issuer,
      audience: cfg.audience,
      algorithms: ["RS256", "RS384", "RS512"],
      requiredClaims: ["exp"],
    });
    const { sub, azp } = payload;
    if (typeof sub !== "string" || !sub) return reject("sub 없음");
    if (typeof azp !== "string" || !cfg.allowedAzp.includes(azp)) return reject("azp 미허용");

    const claims: OAuthClaims = { sub, azp };
    if (typeof payload.email === "string") claims.email = payload.email;
    if (typeof payload.name === "string") claims.name = payload.name;
    if (typeof payload.preferred_username === "string") claims.preferredUsername = payload.preferred_username;
    return claims;
  } catch (err) {
    return reject(reasonOf(err));
  }
}

function reject(reason: string): null {
  console.warn(`[api-auth] oauth 거부: ${reason}`);
  return null;
}

export function oauthLabel(cfg: OAuthConfig, azp: string): string {
  return cfg.labels[azp] ?? DEFAULT_LABEL;
}
