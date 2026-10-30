# MCP Keycloak OAuth 로그인 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude Code가 PAT 복사 없이 사내 Keycloak 로그인(Authorization Code + PKCE)만으로 원격 위키 MCP에 붙게 한다.

**Architecture:** MCP 서버는 RFC 9728 메타데이터와 `WWW-Authenticate`로 Claude Code를 Keycloak으로 안내하고, 받은 JWT는 exp만 보고 그대로 위키 API에 전달한다. 위키 API의 `resolveApiActor`가 JWKS로 서명·iss·aud·azp·exp를 검증하고 `sub`로 사용자를 찾거나 만들어 기존 PAT와 같은 권한 경로를 탄다. 모든 기능은 env가 설정됐을 때만 켜진다.

**Tech Stack:** Next.js 15 (App Router), Prisma, `jose` 6, vitest, Node `http` + `@modelcontextprotocol/sdk` (mcp-server), Keycloak 26.

**Spec:** `docs/superpowers/specs/2026-10-30-mcp-keycloak-oauth-design.md`

## Global Constraints

- 새 env가 비어 있으면 동작이 지금과 **완전히 동일**해야 한다(PAT·세션 경로 회귀 금지).
- 위키: `WIKI_OAUTH_ALLOWED_AZP`가 비어 있으면 JWT 경로 전체 비활성 → 401 (fail closed).
- 위키: 알고리즘은 RS256 계열만(`RS256`, `RS384`, `RS512`).
- 위키: 신규 OAuth 사용자는 `isWikiAdmin=false`로 생성, **기존 사용자는 갱신하지 않음**.
- 편집 기록: OAuth는 `source: "api"`, `viaLabel` 기본값 `"Claude Code (MCP)"`. 스키마 변경 없음.
- MCP: `MCP_PUBLIC_URL`과 `MCP_OAUTH_ISSUER`가 **둘 다** 있어야 OAuth 모드. PRM에 `scopes_supported` 넣지 않음.
- MCP: JWT exp는 30초 여유로 판정(만료 30초 전부터 401 → Claude Code가 갱신).
- MCP 서버 버전 1.6.0 (`mcp-server/package.json`, `mcp-server/src/tools.ts`의 `McpServer` version 둘 다).
- Keycloak client `simple-wiki-mcp`: public, PKCE S256, standard flow만, audience mapper `simple-wiki-api`(access token), `offline_access` 미할당, Access Token Lifespan 300초, Client Session Max 28800초.
- 외부 네트워크 의존 추가 금지(에어갭). `jose`는 npm 직접 의존성으로 추가.
- 커밋 메시지는 기존 관례(`feat(api): …`, 한국어 설명) + 세션 attribution 트레일러.

## Review Focus

1. Keycloak에 닿지 못하거나(JWKS fetch 실패) 키가 로테이션된 직후 → 500이 아니라 401. → Task 1 테스트 `keys 함수가 throw하면 null`.
2. 사내 client에 `basic` scope가 빠져 토큰에 `sub`가 없음 → 사용자 생성 없이 거부 + 사유 로그. → Task 1 테스트 `sub 없음 → null`.
3. `aud`가 배열(`["simple-wiki-api","account"]`)인 정상 토큰 → 통과. 웹 로그인 client 토큰(aud에 위키 없음) → 거부. → Task 1 테스트 2건.
4. 신규 사용자가 병렬 도구 호출로 첫 요청을 동시에 여러 개 보냄 → 생성 경합(P2002)이 500이 되면 안 됨. → Task 2에서 경합 시 재조회, Task 5 E2E에서 병렬 호출로 확인.
5. MCP에 JWT처럼 보이지만 payload가 깨진 토큰 → MCP가 죽지 않고 위키로 넘겨 위키가 401. → Task 3 테스트 `깨진 payload → jwtExpired false`.

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/oauth-token.ts` (신규) | OAuth 설정 로드, JWT 형태 판별, JWKS 캐시, 토큰 검증 → claims |
| `src/lib/api-auth.ts` (수정) | `resolveApiActor` JWT 분기, `editSource`, rate limit 키 |
| `src/lib/users.ts` (수정) | `releaseUsername`, `ensureOAuthUser` |
| `src/auth.ts` (수정) | username 선점 해제를 `releaseUsername`으로 교체 |
| `src/app/api/spaces/[spaceKey]/pages/**/route.ts` 5곳 (수정) | `editSource(actor)` 사용 |
| `mcp-server/src/oauth.ts` (신규) | MCP OAuth 설정, PRM, `WWW-Authenticate`, JWT exp 판정 |
| `mcp-server/src/http.ts` (수정) | PRM 라우트, 401 헤더, 만료 JWT 401 |
| `tests/oauth-token.test.ts`, `tests/api-auth-oauth.test.ts`, `tests/mcp-oauth.test.ts` (신규) | 단위 테스트 (루트 vitest가 mcp-server 소스도 import) |
| `keycloak/realm-export.json`, `.env.example`, `docker-compose.prod.yml`, `deploy/helm/simple-wiki/**`, `mcp-server/README.md`, `deploy/README.md` | 설정·배포·문서 |

---

### Task 1: 위키 — OAuth 토큰 검증 모듈

**Files:**
- Create: `src/lib/oauth-token.ts`
- Test: `tests/oauth-token.test.ts`
- Modify: `package.json` (`jose` 직접 의존성 `^6.2.3`)

**Interfaces:**
- Produces:
  - `interface OAuthConfig { issuer: string; audience: string; allowedAzp: string[]; labels: Record<string, string> }`
  - `loadOAuthConfig(env?: NodeJS.ProcessEnv): OAuthConfig | null` — `WIKI_OAUTH_ALLOWED_AZP`(쉼표구분, 공백 trim, 빈 항목 제거)·`WIKI_OAUTH_AUDIENCE`·issuer(`WIKI_OAUTH_ISSUER` ?? `AUTH_KEYCLOAK_ISSUER`) 중 하나라도 비면 `null`. `WIKI_OAUTH_CLIENT_LABELS`는 `azp=표시이름,…`. issuer 끝 `/` 제거.
  - `interface OAuthClaims { sub: string; azp: string; email?: string; name?: string; preferredUsername?: string }`
  - `isJwtLike(raw: string): boolean` — base64url 3세그먼트
  - `jwksFor(issuer: string): JWTVerifyGetKey` — `${issuer}/protocol/openid-connect/certs` 로 `createRemoteJWKSet`, issuer별 모듈 캐시
  - `verifyOAuthToken(raw: string, cfg: OAuthConfig, keys: JWTVerifyGetKey): Promise<OAuthClaims | null>` — 실패 시 `console.warn("[api-auth] oauth 거부: <사유>")` 후 `null`, **절대 throw하지 않음**. 사유에 토큰 본문 금지.
  - `oauthLabel(cfg: OAuthConfig, azp: string): string` — `cfg.labels[azp] ?? "Claude Code (MCP)"`

- [ ] **Step 1: 실패하는 테스트 작성** — `generateKeyPair("RS256")` + `exportJWK` + `createLocalJWKSet`으로 키셋, `SignJWT`로 토큰 발급하는 `sign(claims, opts?)` 헬퍼를 테스트 파일 안에 둔다. 기본 claims: `iss=ISS`, `aud="simple-wiki-api"`, `azp="simple-wiki-mcp"`, `sub="u-1"`, `email`, `name`, `preferred_username="alice"`, `exp=now+300`.

```ts
const ISS = "http://kc.test/realms/simple-wiki";
const cfg = { issuer: ISS, audience: "simple-wiki-api", allowedAzp: ["simple-wiki-mcp"], labels: {} };

it("정상 토큰 → claims", async () => {
  expect(await verifyOAuthToken(await sign({}), cfg, keys)).toEqual({
    sub: "u-1", azp: "simple-wiki-mcp", email: "alice@example.com", name: "Alice", preferredUsername: "alice",
  });
});
it("aud 배열에 다른 값과 함께 있으면 통과", async () => {
  expect(await verifyOAuthToken(await sign({ aud: ["simple-wiki-api", "account"] }), cfg, keys)).not.toBeNull();
});
it("aud에 위키가 없으면(웹 로그인 client 토큰) null", async () => {
  expect(await verifyOAuthToken(await sign({ aud: "account", azp: "simple-wiki-app" }), cfg, keys)).toBeNull();
});
it("iss 불일치 → null", async () => { /* iss: "http://evil/realms/x" */ });
it("azp 미허용 → null", async () => { /* azp: "other-app" */ });
it("만료 → null", async () => { /* exp: now - 10 */ });
it("다른 키로 서명 → null", async () => { /* 별도 키쌍으로 sign */ });
it("sub 없음 → null", async () => { /* sub 제거 */ });
it("keys 함수가 throw하면 null", async () => {
  const boom = async () => { throw new Error("jwks unreachable"); };
  expect(await verifyOAuthToken(await sign({}), cfg, boom as never)).toBeNull();
});
it("isJwtLike", () => {
  expect(isJwtLike("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln")).toBe(true);
  expect(isJwtLike("swk_abc")).toBe(false);
  expect(isJwtLike("a.b")).toBe(false);
});
it("loadOAuthConfig: 허용 azp가 비면 null (fail closed)", () => {
  expect(loadOAuthConfig({ WIKI_OAUTH_AUDIENCE: "simple-wiki-api", AUTH_KEYCLOAK_ISSUER: ISS, WIKI_OAUTH_ALLOWED_AZP: " , " })).toBeNull();
});
it("loadOAuthConfig: issuer 기본값·라벨 파싱", () => {
  expect(loadOAuthConfig({
    WIKI_OAUTH_AUDIENCE: "simple-wiki-api", AUTH_KEYCLOAK_ISSUER: ISS + "/",
    WIKI_OAUTH_ALLOWED_AZP: "simple-wiki-mcp, cli", WIKI_OAUTH_CLIENT_LABELS: "cli=사내 CLI",
  })).toEqual({ issuer: ISS, audience: "simple-wiki-api", allowedAzp: ["simple-wiki-mcp", "cli"], labels: { cli: "사내 CLI" } });
});
it("oauthLabel 기본값", () => { expect(oauthLabel(cfg, "simple-wiki-mcp")).toBe("Claude Code (MCP)"); });
```

- [ ] **Step 2: 실패 확인** — Run: `npx vitest run tests/oauth-token.test.ts` · Expected: FAIL (`Cannot find module '@/lib/oauth-token'`)
- [ ] **Step 3: `npm install jose@^6.2.3` 후 `src/lib/oauth-token.ts` 구현** — `jwtVerify(raw, keys, { issuer, audience, algorithms: ["RS256","RS384","RS512"] })` 후 `sub`(string, 비어있지 않음)·`azp ∈ allowedAzp` 확인. 전체를 try/catch로 감싸 jose 에러 코드(`err.code`)를 사유로 로그.
- [ ] **Step 4: 통과 확인** — Run: `npx vitest run tests/oauth-token.test.ts` · Expected: PASS (13 tests)
- [ ] **Step 5: Commit** — `feat(api): Keycloak 액세스 토큰 검증 모듈 (서명·iss·aud·azp·exp)`

---

### Task 2: 위키 — `resolveApiActor`에 OAuth 연결, 사용자 생성, 편집 기록·rate limit

**Files:**
- Modify: `src/lib/api-auth.ts`, `src/lib/users.ts`, `src/auth.ts:51-62`
- Modify: `src/app/api/spaces/[spaceKey]/pages/route.ts:64-65`, `.../pages/[slug]/route.ts:87-88`, `.../[slug]/append/route.ts:33-34`, `.../[slug]/replace/route.ts:34-35`, `.../[slug]/revert/route.ts:36-37`
- Test: `tests/api-auth-oauth.test.ts`

**Interfaces:**
- Consumes (Task 1): `loadOAuthConfig`, `isJwtLike`, `jwksFor`, `verifyOAuthToken`, `oauthLabel`, `OAuthClaims`
- Produces:
  - `ApiActor.via: "token" | "session" | "oauth"`
  - `editSource(actor: ApiActor): { source: "api" | "web"; viaLabel: string | null }` — session이면 `{web, null}`, 아니면 `{api, actor.tokenName}`
  - `rateLimitKey(actor: ApiActor): string | null` — session `null`, token `actor.tokenId`, oauth `` `oauth:${actor.userId}` ``
  - `releaseUsername(username: string, ownerId: string): Promise<void>` (users.ts) — `src/auth.ts`의 기존 `updateMany` 로직을 옮김
  - `ensureOAuthUser(c: OAuthClaims): Promise<{ id: string; isWikiAdmin: boolean }>` (users.ts) — 있으면 그대로 반환(갱신 없음). 없으면 `preferredUsername`이 있을 때 `releaseUsername` 후 `create({ id: sub, email: email ?? "", name: name ?? preferredUsername ?? "", username: preferredUsername ?? null, isWikiAdmin: false })`. create가 Prisma `P2002`로 실패하면 `findUnique`로 재조회해 반환(병렬 첫 요청 경합).

- [ ] **Step 1: 실패하는 테스트 작성** (DB 없이 도는 순수 함수만)

```ts
const base = { userId: "u-1", groups: [], isWikiAdmin: false, tokenId: null, tokenName: null };
it("editSource: 세션은 web", () => {
  expect(editSource({ ...base, via: "session" })).toEqual({ source: "web", viaLabel: null });
});
it("editSource: PAT는 api + 토큰 이름", () => {
  expect(editSource({ ...base, via: "token", tokenId: "t1", tokenName: "laptop" })).toEqual({ source: "api", viaLabel: "laptop" });
});
it("editSource: OAuth는 api + 클라이언트 라벨", () => {
  expect(editSource({ ...base, via: "oauth", tokenName: "Claude Code (MCP)" })).toEqual({ source: "api", viaLabel: "Claude Code (MCP)" });
});
it("rateLimitKey", () => {
  expect(rateLimitKey({ ...base, via: "session" })).toBeNull();
  expect(rateLimitKey({ ...base, via: "token", tokenId: "t1" })).toBe("t1");
  expect(rateLimitKey({ ...base, via: "oauth" })).toBe("oauth:u-1");
});
```

- [ ] **Step 2: 실패 확인** — Run: `npx vitest run tests/api-auth-oauth.test.ts` · Expected: FAIL (`editSource is not a function`)
- [ ] **Step 3: 구현**
  - `api-auth.ts`: `editSource`, `rateLimitKey` 추가. `rateLimitResponse`는 `rateLimitKey`가 null이면 통과, 아니면 그 키로 `checkTokenRateLimit`.
  - `resolveApiActor` Bearer 분기: `swk_` → 기존 그대로. 아니면 `isJwtLike(raw)`이고 `loadOAuthConfig()`가 non-null일 때만 `verifyOAuthToken(raw, cfg, jwksFor(cfg.issuer))` → `ensureOAuthUser` → `{ userId: sub, groups: await getWikiGroupIds(sub), isWikiAdmin, via: "oauth", tokenName: oauthLabel(cfg, azp), tokenId: null }`. 그 외 전부 `null`(세션 폴백 없음 — 기존 동작).
  - `users.ts`: `releaseUsername`, `ensureOAuthUser`. `auth.ts`는 `releaseUsername(p.preferred_username, p.sub)` 호출로 교체.
  - 5개 라우트: `source:`/`viaLabel:` 두 줄을 `...editSource(auth.actor)`로 교체.
- [ ] **Step 4: 전체 단위 테스트 + 타입체크** — Run: `npx vitest run && npx tsc --noEmit` · Expected: 전체 PASS, 타입 에러 0
- [ ] **Step 5: Commit** — `feat(api): Keycloak 토큰으로 API 인증 — 사용자 자동 생성, 편집 출처 "Claude Code (MCP)"`

---

### Task 3: MCP 서버 — 보호 리소스 메타데이터와 401 안내 (v1.6.0)

**Files:**
- Create: `mcp-server/src/oauth.ts`
- Modify: `mcp-server/src/http.ts`, `mcp-server/src/tools.ts:157`(version), `mcp-server/package.json`(version)
- Test: `tests/mcp-oauth.test.ts` (루트 vitest에서 `../mcp-server/src/oauth` import)

**Interfaces:**
- Produces (`mcp-server/src/oauth.ts`, 외부 import 없음):
  - `interface McpOAuthConfig { publicUrl: string; issuer: string; mcpPath: string }`
  - `loadMcpOAuthConfig(env: NodeJS.ProcessEnv, mcpPath: string): McpOAuthConfig | null` — 둘 중 하나라도 비면 `null`, 끝 `/` 제거
  - `prmPaths(cfg): string[]` → `["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource" + cfg.mcpPath]`
  - `prmUrl(cfg): string` → `new URL(publicUrl).origin + "/.well-known/oauth-protected-resource" + mcpPath`
  - `protectedResourceMetadata(cfg)` → `{ resource: publicUrl, authorization_servers: [issuer], bearer_methods_supported: ["header"] }`
  - `wwwAuthenticate(cfg, error?: "invalid_token"): string` → `Bearer resource_metadata="<prmUrl>"` (+ `, error="invalid_token"`)
  - `isJwtLike(token: string): boolean`
  - `jwtExpired(token: string, nowSec?: number, skewSec = 30): boolean` — payload base64url JSON의 숫자 `exp`가 `exp <= nowSec + skewSec`면 true. 파싱 실패·exp 없음은 false.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
const cfg = loadMcpOAuthConfig({ MCP_PUBLIC_URL: "https://wiki-mcp.corp/mcp/", MCP_OAUTH_ISSUER: "https://sso.corp/realms/w/" }, "/mcp")!;
const jwt = (payload: object) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

it("둘 중 하나라도 없으면 OAuth 모드 꺼짐", () => {
  expect(loadMcpOAuthConfig({ MCP_PUBLIC_URL: "https://x/mcp" }, "/mcp")).toBeNull();
});
it("PRM 본문", () => {
  expect(protectedResourceMetadata(cfg)).toEqual({
    resource: "https://wiki-mcp.corp/mcp", authorization_servers: ["https://sso.corp/realms/w"], bearer_methods_supported: ["header"],
  });
});
it("PRM 경로 두 개", () => {
  expect(prmPaths(cfg)).toEqual(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]);
});
it("WWW-Authenticate", () => {
  expect(wwwAuthenticate(cfg)).toBe('Bearer resource_metadata="https://wiki-mcp.corp/.well-known/oauth-protected-resource/mcp"');
  expect(wwwAuthenticate(cfg, "invalid_token")).toBe('Bearer resource_metadata="https://wiki-mcp.corp/.well-known/oauth-protected-resource/mcp", error="invalid_token"');
});
it("jwtExpired: 30초 여유", () => {
  expect(jwtExpired(jwt({ exp: 1000 }), 960)).toBe(false);
  expect(jwtExpired(jwt({ exp: 1000 }), 970)).toBe(true);
});
it("jwtExpired: 깨진 payload·exp 없음은 false (위키가 판정)", () => {
  expect(jwtExpired("eyJhbGciOiJSUzI1NiJ9.!!!.sig", 0)).toBe(false);
  expect(jwtExpired(jwt({ sub: "x" }), 0)).toBe(false);
});
it("isJwtLike: PAT는 아님", () => { expect(isJwtLike("swk_abc")).toBe(false); });
```

- [ ] **Step 2: 실패 확인** — Run: `npx vitest run tests/mcp-oauth.test.ts` · Expected: FAIL (모듈 없음)
- [ ] **Step 3: `oauth.ts` 구현 후 `http.ts` 연결**
  - 모듈 상단에서 `const OAUTH = loadMcpOAuthConfig(process.env, MCP_PATH)`.
  - `OAUTH`가 있으면 `GET` + `prmPaths(OAUTH)`에 `protectedResourceMetadata` JSON 200 (MCP_PATH 404 판정보다 앞).
  - 토큰 없음 401: `OAUTH`가 있으면 `WWW-Authenticate: wwwAuthenticate(OAUTH)` 헤더 추가(본문은 기존 그대로).
  - 토큰이 있고 `OAUTH && isJwtLike(token) && jwtExpired(token)` → 401 + `wwwAuthenticate(OAUTH, "invalid_token")`, 본문 `{ jsonrpc: "2.0", error: { code: -32001, message: "토큰이 만료됐습니다." }, id: null }`.
  - 시작 로그: OAuth 모드면 `인증: Keycloak OAuth(issuer=…) + PAT`. `OAUTH && FALLBACK_TOKEN`이면 `console.warn`로 "WIKI_API_TOKEN 폴백이 있으면 헤더 없는 요청이 폴백으로 처리돼 OAuth 로그인이 시작되지 않습니다".
  - 버전 1.6.0 (두 곳).
- [ ] **Step 4: 테스트 + 빌드 + 수동 확인**
  - Run: `npx vitest run tests/mcp-oauth.test.ts && (cd mcp-server && npm run build)` · Expected: PASS, tsc exit 0
  - Run: `cd mcp-server && MCP_PUBLIC_URL=http://localhost:3333/mcp MCP_OAUTH_ISSUER=http://localhost:8080/realms/simple-wiki node dist/http.js &` 후
    `curl -si -X POST localhost:3333/mcp | grep -i www-authenticate` · Expected: `WWW-Authenticate: Bearer resource_metadata="http://localhost:3333/.well-known/oauth-protected-resource/mcp"`
    `curl -s localhost:3333/.well-known/oauth-protected-resource/mcp` · Expected: 위 PRM JSON
  - env 없이 다시 띄워 `curl -si -X POST localhost:3333/mcp`에 `WWW-Authenticate`가 **없음**을 확인 후 프로세스 종료.
- [ ] **Step 5: Commit** — `feat(mcp): Keycloak OAuth 안내 — 보호 리소스 메타데이터·WWW-Authenticate·만료 토큰 401 (v1.6.0)`

---

### Task 4: Keycloak client · 배포 설정 · 문서

**Files:**
- Modify: `keycloak/realm-export.json`, `.env.example`, `docker-compose.prod.yml`, `deploy/helm/simple-wiki/values.yaml`, `deploy/helm/simple-wiki/templates/_helpers.tpl`, `deploy/helm/simple-wiki/templates/mcp-deployment.yaml`, `deploy/helm/simple-wiki/templates/NOTES.txt`, `mcp-server/README.md`, `deploy/README.md`

**Interfaces:**
- Consumes: Task 2 env(`WIKI_OAUTH_AUDIENCE`, `WIKI_OAUTH_ALLOWED_AZP`, `WIKI_OAUTH_ISSUER`, `WIKI_OAUTH_CLIENT_LABELS`), Task 3 env(`MCP_PUBLIC_URL`, `MCP_OAUTH_ISSUER`)
- Produces: 로컬 realm의 `simple-wiki-mcp` client, 콜백 포트 값(아래 Step 1에서 확정 — 이후 문서·명령 모두 동일 값)

- [ ] **Step 1: realm client 추가** — `clients` 배열에 추가:
  `clientId: "simple-wiki-mcp"`, `publicClient: true`, `standardFlowEnabled: true`, `implicitFlowEnabled: false`, `directAccessGrantsEnabled: false`, `serviceAccountsEnabled: false`,
  `redirectUris: ["http://localhost:<PORT>/callback", "http://127.0.0.1:<PORT>/callback"]`,
  `attributes: { "pkce.code.challenge.method": "S256", "access.token.lifespan": "300", "client.session.max.lifespan": "28800" }`,
  `defaultClientScopes: ["basic", "profile", "email", "web-origins", "acr"]`, `optionalClientScopes: []`,
  `protocolMappers`: `oidc-audience-mapper` (`included.custom.audience: "simple-wiki-api"`, `access.token.claim: "true"`, `id.token.claim: "false"`).
  `<PORT>`는 흔한 개발 포트와 겹치지 않는 값으로 정해 이 태스크의 모든 파일에 동일하게 쓴다. `basic` scope가 없으면 `sub`가 빠진다(Review Focus 2).
  Verify: `python3 -c "import json;json.load(open('keycloak/realm-export.json'))"` exit 0
- [ ] **Step 2: env·compose·helm**
  - `.env.example`: 주석 블록으로 `WIKI_OAUTH_AUDIENCE=simple-wiki-api`, `WIKI_OAUTH_ALLOWED_AZP=simple-wiki-mcp` 예시.
  - `docker-compose.prod.yml`: app/mcp 서비스에 같은 env를 **주석 처리된 예시**로 + "이 스택의 issuer(http://keycloak:8080)는 Claude Code가 토큰 엔드포인트로 거부하므로 동작하지 않음 — 사내 https Keycloak에서 사용" 주석.
  - helm `values.yaml`: `config.oauth: { audience: "", allowedAzp: "", issuer: "", clientLabels: "" }`, `mcp.oauth: { enabled: false, publicUrl: "", issuer: "" }` (주석 포함).
  - `_helpers.tpl` 앱 env: `config.oauth.allowedAzp`가 있을 때만 `WIKI_OAUTH_*` 출력.
  - `mcp-deployment.yaml`: `mcp.oauth.enabled`일 때 `MCP_PUBLIC_URL`, `MCP_OAUTH_ISSUER`(비면 `config.keycloakIssuer`).
  - Verify: `helm template t deploy/helm/simple-wiki --set secrets.authSecret=x --set secrets.databaseUrl=x --set mcp.oauth.enabled=true --set mcp.oauth.publicUrl=https://m/mcp --set config.oauth.allowedAzp=simple-wiki-mcp --set config.oauth.audience=simple-wiki-api | grep -E "MCP_PUBLIC_URL|MCP_OAUTH_ISSUER|WIKI_OAUTH_"` → 4줄 이상. 기본값 렌더에는 0줄. (필수 secret 키 이름은 values.yaml 기준으로 맞춘다. `helm` 미설치면 이 검증은 건너뛰고 보고.)
- [ ] **Step 3: 문서**
  - `mcp-server/README.md`: "Keycloak 로그인(권장)" 섹션 — spec §5 설치 명령(`claude mcp add-json` + `clientId`, `callbackPort`, `scopes: "openid"`, `authServerMetadataUrl`), 로컬 dev는 `authServerMetadataUrl` 생략. PAT는 "브라우저 없는 환경용"으로 유지. Claude Code 최소 버전 주의(v2.1.229는 127.0.0.1 redirect).
  - `deploy/README.md`: 사내 Keycloak client 생성 체크리스트(Global Constraints의 client 항목 그대로) + **신뢰 전제**(client·mapper는 realm 관리자만 생성) + 운영 env 표.
  - `NOTES.txt`: `mcp.oauth.enabled`면 사용자용 설치 명령을 실제 값으로 출력.
- [ ] **Step 4: Commit** — `feat(deploy): MCP OAuth용 Keycloak client·helm/compose 설정·설치 문서`

---

### Task 5: 로컬 E2E 검증과 결과 기록

전제: Docker 데몬 정상(현재 불응 — Docker Desktop 재시작 필요), `docker compose up -d`(postgres 5433, keycloak 8080). 기존 Keycloak 컨테이너는 realm을 재임포트하지 않으므로 `docker compose rm -sf keycloak && docker compose up -d keycloak`.

**Files:**
- Create: `scripts/oauth-smoke.mjs`
- Modify: `docs/superpowers/specs/2026-10-30-mcp-keycloak-oauth-design.md` (말미에 "검증 결과" 섹션)

**Interfaces:**
- Consumes: Task 1–4 전부

- [ ] **Step 1: 스모크 스크립트 작성** — Playwright(`playwright-core`)로 Authorization Code + PKCE를 수행: code_verifier 생성 → `…/protocol/openid-connect/auth?client_id=simple-wiki-mcp&response_type=code&scope=openid&code_challenge=…&code_challenge_method=S256&redirect_uri=http://localhost:<PORT>/callback` 열기 → alice/alice1234 로그인 → 리다이렉트 URL에서 code 추출(콜백 서버 없이 `page.waitForURL`) → 토큰 교환. 이후 MCP(`http://localhost:3333/mcp`)에:
  1. 무토큰 POST → 401 + `WWW-Authenticate`
  2. `Bearer <access_token>`으로 MCP SDK `Client`(StreamableHTTPClientTransport, `requestInit.headers`)를 연결해 `list_spaces`, `append_to_page` 호출 → 성공
  3. 같은 토큰으로 `list_spaces` 5개 **병렬** 호출 → 전부 성공(Review Focus 4, 신규 사용자 bob으로도 1회)
  4. `exp`를 과거로 조작한(서명은 깨짐) 토큰 → MCP가 401 `invalid_token`
  5. 웹 client(`simple-wiki-app`) 토큰은 얻을 수 없으므로 대신 `aud`/`azp` 다른 토큰은 단위 테스트로 갈음했다고 출력
  각 단계 PASS/FAIL 출력, 하나라도 FAIL이면 exit 1.
- [ ] **Step 2: 실행** — 앱(`npm run dev`, `.env`에 `WIKI_OAUTH_AUDIENCE=simple-wiki-api`, `WIKI_OAUTH_ALLOWED_AZP=simple-wiki-mcp`), MCP(`MCP_PUBLIC_URL=http://localhost:3333/mcp MCP_OAUTH_ISSUER=http://localhost:8080/realms/simple-wiki WIKI_BASE_URL=http://localhost:3000 node mcp-server/dist/http.js`) 기동 후 `node scripts/oauth-smoke.mjs` · Expected: 전 단계 PASS, exit 0. 그리고 위키 문서 히스토리에 "Claude Code (MCP)" 표시를 스크린샷으로 확인.
- [ ] **Step 3: `offline_access` 동작 확인** — 같은 authorize URL에 `scope=openid offline_access`로 시도해 Keycloak이 `invalid_scope`로 거절하는지/무시하는지 기록.
- [ ] **Step 4: 실제 Claude Code 확인(사용자)** — README의 로컬 명령으로 `claude mcp add-json …` → `/mcp`에서 로그인 → 도구 호출. 결과를 사용자에게 받아 기록. (자동화 불가 단계)
- [ ] **Step 5: 결과를 spec 말미 "검증 결과"에 기록 후 Commit** — `test(mcp): Keycloak OAuth 로컬 E2E 스모크 스크립트와 검증 결과`
