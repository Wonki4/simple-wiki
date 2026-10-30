# MCP Keycloak OAuth 로그인 설계

날짜: 2026-10-30 · 상태: 초안(대화로 합의, 문서 승인 대기)
관련: `mcp-server/src/http.ts`, `src/lib/api-auth.ts`, `src/auth.ts`, `keycloak/realm-export.json`,
`deploy/helm/simple-wiki/`, 참고 구현 `../litellm-ops/docs/superpowers/specs/2026-10-27-gateway-keycloak-sso-design.md`

## 왜

원격 MCP(streamable-http)는 지금 PAT만 받는다. 사용자는 위키 설정 화면에서 토큰을 발급해 복사하고,
`claude mcp add ... --header "Authorization: Bearer swk_..."`에 붙여 넣어야 한다. **이 복사가 번거롭다**는 게
출발점이다(사용자 피드백). 목표는 PAT 복사 단계를 없애는 것.

## 목표

- 사용자가 **명령 한 줄**로 Claude Code에 위키 MCP를 등록하고, 첫 연결 때 브라우저로 **사내 Keycloak**에 로그인하면 끝.
  사내 SSO 세션이 살아 있으면 클릭 없이 돌아온다. 이후 토큰 저장·갱신은 Claude Code가 한다.
- 권한은 PAT와 동일하게 판정: 토큰의 사용자(`sub` = `User.id`) 기준, 스페이스 권한은 WikiGroup(DB), 전역 관리자는
  `User.isWikiAdmin` 스냅샷.
- LLM 편집은 지금처럼 사람 편집과 구분돼 보인다.

## 비목표

- PAT 제거·변경. PAT는 그대로 유지한다(stdio 모드, CI/봇 등 브라우저 로그인이 불가능한 곳).
- Claude Desktop / claude.ai 커넥터 지원. 이들의 원격 커넥터는 Anthropic 클라우드에서 MCP 서버로 접속하는 구조라
  사내망 MCP에 닿지 않는다(착수 시 재확인, 결과와 무관하게 이번 범위 밖).
- 위키 설정 화면의 "연결된 클라이언트" 목록·폐기 UI.
- Keycloak Token Exchange. litellm-ops 게이트웨이와 달리 여기선 **사용자가 토큰을 들고 있는 게 정상**이다
  (그 토큰으로 할 수 있는 일 = 그 사용자가 PAT로 이미 할 수 있는 일). 그래서 Exchange(KC ≥ 26.2)가 필요 없다.

## 반목표 (이러면 실패)

- 다른 사내 앱용으로 발급된 Keycloak 토큰이 위키 API를 통과한다.
- 설정이 빠졌을 때(허용 client 목록 비어 있음 등) 토큰을 아무거나 받아 준다 — **반드시 fail closed**.
- SSO에서 막힌 사용자(퇴사·정지)가 **웹 로그인보다 오래** 위키에 접근한다. 허용 한도는 웹 세션과 같은 8시간
  (아래 "세션 수명과 차단").
- 기존 PAT·세션 경로의 동작이 바뀐다.

## 제약

- IdP는 **사내 Keycloak**(위키 웹 로그인과 같은 realm). client는 위키 운영자가 직접 만들 수 있다.
- **신뢰 전제: 사내 realm의 client·protocol mapper는 realm 관리자만 만든다**(사용자 확인, 2026-10-30).
  위키 API는 realm이 서명한 토큰의 `aud`/`azp`/`sub`를 믿는다. 누군가 자기 client에 hardcoded claim mapper를 붙여
  이 값들을 위조할 수 있다면 이 설계는 성립하지 않는다 — 그 경우 introspection 기반으로 재설계해야 한다.
  이 전제는 README의 사내 설정 체크리스트에도 적는다.
- 사내 realm의 토큰 수명과, 상위 IdP에서의 차단이 Keycloak 세션에 언제 반영되는지는 **모른다**(사용자 확인).
  그래서 차단 한도를 realm 설정에 기대지 않고 이 client의 설정으로 직접 정한다(아래 4).
  사내망 TLS는 사내 CA(`keycloak-ca-configmap`) — 위키 앱이 JWKS를 받을 때도 같은 CA 신뢰가 필요하다.
- 로컬 dev Keycloak은 26.0(`docker-compose.yml`). Authorization Code + PKCE만 쓰므로 버전 제약 없음.
- Claude Code의 OAuth 동작(공식 문서 기준, 2026-10 확인):
  - 401 + `WWW-Authenticate`의 `resource_metadata` → RFC 9728 Protected Resource Metadata → RFC 8414
    authorization server metadata 순으로 탐색. `oauth.authServerMetadataUrl`(https 필수)로 탐색을 덮어쓸 수 있다.
  - DCR이 기본이지만 미리 등록한 client를 `--client-id` / `--callback-port`(JSON: `oauth.clientId`, `oauth.callbackPort`)로 지정 가능.
    public client면 secret 불필요.
  - redirect URI는 `http://localhost:PORT/callback`(v2.1.229만 `127.0.0.1` 형식을 보냈음).
  - metadata의 `scopes_supported`에 `offline_access`가 있으면 **자동으로 요청에 붙인다**. `oauth.scopes`가 우선한다.
  - 저장된 토큰으로 요청했다가 HTTP 401을 받으면 갱신 → 재연결 → 1회 재시도. 갱신 실패 시 `/mcp`에서 재인증 안내.
  - 토큰 엔드포인트는 https(또는 localhost)만 허용, 응답 issuer 불일치 시 실패.

## 설계

### 흐름

#### 첫 연결과 도구 호출

```mermaid
sequenceDiagram
    autonumber
    actor U as 사용자
    participant CC as Claude Code
    participant M as MCP 서버
    participant K as 사내 Keycloak
    participant W as 위키 API

    CC->>M: POST /mcp (토큰 없음)
    M-->>CC: 401 + WWW-Authenticate (resource_metadata)
    CC->>M: GET /.well-known/oauth-protected-resource
    M-->>CC: authorization_servers = [realm issuer]
    CC->>K: openid-configuration (authServerMetadataUrl)
    CC->>U: 브라우저 열기
    U->>K: 로그인 (SSO 세션 있으면 생략)
    K-->>CC: localhost:PORT/callback 으로 code 전달
    CC->>K: code + PKCE verifier 교환
    K-->>CC: access token (aud ∋ simple-wiki-api, azp = simple-wiki-mcp) + refresh token

    CC->>M: POST /mcp, Bearer JWT
    Note over M: exp만 로컬 확인 후 그대로 전달
    M->>W: 위키 REST, Bearer JWT
    Note over W: 서명·iss·aud·azp·exp 검증<br/>sub로 User 조회/생성 → 권한 판정
    W-->>M: 결과
    M-->>CC: 도구 결과
```

#### 토큰 만료와 차단

```mermaid
sequenceDiagram
    autonumber
    participant CC as Claude Code
    participant M as MCP 서버
    participant K as 사내 Keycloak

    CC->>M: POST /mcp, Bearer JWT (5분 지남)
    M-->>CC: 401 invalid_token
    CC->>K: refresh token으로 갱신
    alt SSO 세션 유효 & Client Session Max(8시간) 이내
        K-->>CC: 새 access token
        CC->>M: 같은 요청 1회 재시도
    else 사용자 비활성화 · 세션 종료 · 8시간 초과
        K-->>CC: 갱신 거부
        Note over CC: /mcp 재인증 안내 → 브라우저 로그인<br/>(상위 IdP에서 차단된 사용자는 여기서 막힘)
    end
```

#### Bearer 판정 (MCP 서버 → 위키 API)

```mermaid
flowchart TD
    A[POST /mcp] --> B{Authorization 헤더?}
    B -- 없음 --> B1{WIKI_API_TOKEN 폴백?}
    B1 -- 없음 --> R401[401 + WWW-Authenticate<br/>→ 로그인 시작]
    B1 -- 있음 --> P[PAT 그대로 전달]
    B -- 있음 --> C{swk_ 로 시작?}
    C -- 예 --> P
    C -- 아니오 --> D{JWT exp 지남?}
    D -- 예 --> R401b[401 invalid_token<br/>→ Claude Code가 갱신]
    D -- 아니오 --> F[JWT 그대로 전달]

    P --> WP
    F --> WJ

    subgraph WIKI["위키 API · resolveApiActor"]
        WP{PAT 해시 일치?} -- 예 --> OKT[via=token]
        WP -- 아니오 --> X[401]
        WJ{허용 azp 목록 설정됨?} -- 아니오 --> X
        WJ -- 예 --> V{서명·iss·aud·exp 통과<br/>& azp 허용?}
        V -- 아니오 --> X
        V -- 예 --> UU{User 있음?}
        UU -- 없음 --> NEW[생성<br/>isWikiAdmin=false]
        UU -- 있음 --> OKO
        NEW --> OKO[via=oauth<br/>viaLabel=Claude Code MCP]
    end

    OKT --> PERM[WikiGroup·isWikiAdmin으로 권한 판정]
    OKO --> PERM
```

### 1) Keycloak client `simple-wiki-mcp` (사내 realm + 로컬 `keycloak/realm-export.json`)

| 항목 | 값 |
|---|---|
| 타입 | public client (secret 없음), PKCE `S256` 강제 |
| Flow | standard flow만 on. implicit, direct access grants, service accounts **off** |
| Redirect URI | `http://localhost:<고정포트>/callback`, `http://127.0.0.1:<고정포트>/callback` |
| Audience | **이 client에만** hardcoded audience mapper(`included.custom.audience = simple-wiki-api`, access token에 포함) |
| Client scopes | `offline_access` **미할당**(default·optional 모두). 아래 "세션 수명" 참고 |
| Advanced → 토큰 수명 | Access Token Lifespan **5분**, Client Session Max **8시간**(웹 세션 `maxAge`와 동일), Client Session Idle은 realm 기본 |

- audience를 optional client scope로 두지 않는다. litellm-ops에서 확인된 대로 optional scope는 authorize 요청에
  scope를 덧붙이면 누구나 얻는다. 웹 로그인 client `simple-wiki-app`에도 이 audience를 붙이지 않는다.
- 고정 포트 값은 빌더가 정한다(다른 흔한 도구와 겹치지 않는 값). 설치 명령·realm·문서에 같은 값을 쓴다.

### 2) MCP 서버 (`mcp-server/src/http.ts`) — 기능 플래그로만 켜짐

새 env (둘 다 있어야 OAuth 모드 활성, 없으면 지금과 완전히 동일):

- `MCP_PUBLIC_URL` — 외부에서 보이는 MCP 엔드포인트 URL(예: `https://wiki-mcp.사내/mcp`). PRM의 `resource`.
- `MCP_OAUTH_ISSUER` — Keycloak realm issuer(예: `https://sso.사내/realms/<realm>`).

동작:

- `GET /.well-known/oauth-protected-resource` 및 `GET /.well-known/oauth-protected-resource<MCP_PATH>`
  (RFC 9728의 경로 삽입 형식) → `{ resource: MCP_PUBLIC_URL, authorization_servers: [MCP_OAUTH_ISSUER],
  bearer_methods_supported: ["header"] }`. `scopes_supported`는 넣지 않는다.
- Authorization 헤더가 없고 폴백 토큰도 없으면: 401에 `WWW-Authenticate: Bearer resource_metadata="<PRM URL>"`.
  OAuth 모드가 꺼져 있으면 지금 응답 그대로.
- **JWT(`swk_`가 아니고 3-세그먼트) 토큰의 exp를 로컬에서 확인**(서명 검증 없이 payload 디코드, 30초 여유).
  만료됐으면 HTTP 401 + 같은 `WWW-Authenticate`(+ `error="invalid_token"`). 이유: 위키 API의 401은 도구 호출 안의
  오류로만 보여 Claude Code가 토큰 갱신을 시작하지 않는다. 트랜스포트 레벨 401이어야 갱신·재시도가 돈다.
  서명·aud 등 진짜 검증은 위키 API의 몫 — MCP 서버는 신뢰 판정을 하지 않는다.
- `FALLBACK_TOKEN`(`WIKI_API_TOKEN`)이 설정돼 있으면 헤더 없는 요청이 폴백으로 처리돼 OAuth 탐색이 시작되지 않는다.
  두 모드를 함께 켜면 시작 로그에 경고를 남긴다.
- 도구 코드(`tools.ts`)는 바꾸지 않는다. 토큰을 위키로 그대로 전달하는 기존 구조 유지.

### 3) 위키 API (`src/lib/api-auth.ts`)

새 env:

- `WIKI_OAUTH_AUDIENCE` — 기대 audience(예: `simple-wiki-api`).
- `WIKI_OAUTH_ALLOWED_AZP` — 쉼표구분 허용 client(예: `simple-wiki-mcp`). **비어 있으면 JWT 경로 전체 비활성**(401).
- `WIKI_OAUTH_ISSUER` — 선택. 기본은 `AUTH_KEYCLOAK_ISSUER`.
- `WIKI_OAUTH_CLIENT_LABELS` — 선택. `azp=표시이름` 쉼표구분. 기본 표시이름 `"Claude Code (MCP)"`.

`resolveApiActor` 분기 추가 (기존 `swk_` 분기, 세션 폴백은 불변):

- Bearer가 `swk_`가 아니고 JWT 형태면 → `jose`(직접 의존성으로 추가)의 `createRemoteJWKSet`(issuer의
  `/protocol/openid-connect/certs`, 모듈 단위 캐시) + `jwtVerify`로 서명·`iss`·`aud`·`exp` 검증,
  `typ`/알고리즘은 RS256 계열만. 그다음 `azp ∈ 허용 목록` 확인. 하나라도 실패하면 `null`(→ 401).
- 통과하면 `sub`로 User를 찾는다. 없으면 **생성**: `email`·`name`·`preferred_username` 클레임으로 프로필 채움,
  `isWikiAdmin=false`. username 선점 해제 로직은 `src/auth.ts`의 것과 같게(공용 헬퍼로 뽑아 재사용).
  **있으면 갱신하지 않는다** — 관리자 스냅샷과 프로필은 지금처럼 웹 로그인 때만 갱신된다.
- 반환: `{ userId: sub, groups: DB 조회, isWikiAdmin: User 값, via: "oauth", tokenName: <azp 표시이름>, tokenId: null }`.
  `ApiActor.via` 타입에 `"oauth"` 추가.
- Rate limit: `rateLimitResponse`가 `via !== "session"`이면 검사하도록 바꾸고, 키는 token이면 `tokenId`,
  oauth면 `oauth:<sub>`.
- 편집 기록: 페이지 라우트 5곳(`pages`, `[slug]`, `append`, `replace`, `revert`)의 `via === "token"` 판정을
  `via !== "session"`으로. 결과 `source: "api"`, `viaLabel: "Claude Code (MCP)"`. 스키마 변경 없음.
  다른 곳(첨부 등)에 `via` 판정이 있으면 같은 규칙으로 맞춘다.
- 로그: 검증 실패 시 이유(iss/aud/azp/exp/서명)를 `[api-auth]` 접두어로 서버 로그에 한 줄. 토큰 본문은 남기지 않는다.

### 4) 세션 수명과 차단

- `offline_access`를 client에 할당하지 않으므로 refresh token은 **사내 SSO 세션에 묶인다**. Keycloak에서 사용자가
  비활성화되거나 세션이 끝나면 다음 갱신이 실패하고, 이미 받은 access token은 수명(5분) 안에 만료된다.
- 상위 IdP의 차단이 Keycloak에 늦게 반영되는 경우의 상한은 **Client Session Max 8시간**이다. 8시간이 지나면 갱신이
  실패하고 재로그인이 필요하다 — 이때 상위 IdP를 다시 거치므로 차단된 사용자는 여기서 막힌다.
  위키 웹 로그인도 같은 8시간(`session.maxAge`) 동안 재확인 없이 유지되므로, **OAuth 경로가 웹보다 약하지 않다.**
  그래서 위키 API에 userinfo/introspection 같은 별도 생존 확인은 넣지 않는다(설계자 판단).
  (userinfo도 Keycloak 세션만 보므로, 상위 차단이 반영 안 된 상황에선 어차피 막지 못한다.)
- 대가: 8시간마다 한 번 `/mcp`에서 재인증이 필요하다(브라우저 SSO 쿠키가 살아 있으면 클릭 한 번). 수용한다.
- Claude Code가 `offline_access`를 자동으로 붙이는 동작(metadata 광고 시)에 대비해 설치 명령에서
  `oauth.scopes = "openid"`로 고정한다. client에 없는 scope를 요청했을 때 Keycloak이 `invalid_scope`로 거절하는지,
  무시하는지를 로컬에서 확인하고 그 결과를 문서에 적는다.
- SSO 세션 idle 만료 뒤에도 같은 재인증이 필요할 수 있다. 수용한다.

### 5) 사용자 설치 명령 (문서에 그대로 싣는다)

```bash
claude mcp add-json simple-wiki '{
  "type": "http",
  "url": "https://<mcp 호스트>/mcp",
  "oauth": {
    "clientId": "simple-wiki-mcp",
    "callbackPort": <고정포트>,
    "scopes": "openid",
    "authServerMetadataUrl": "https://<keycloak>/realms/<realm>/.well-known/openid-configuration"
  }
}'
```

- `authServerMetadataUrl`을 명시하는 이유: issuer에 경로(`/realms/<realm>`)가 있으면 RFC 8414 표준 탐색 위치
  (`/.well-known/oauth-authorization-server/realms/<realm>`)를 Keycloak이 제공하지 않을 수 있다. 명시하면 탐색 방식과
  무관하게 동작한다. https 전용이라 로컬 http Keycloak에선 생략하고 자동 탐색으로 시험한다.
- 명령에 들어가는 실제 값(호스트, realm, 포트)은 helm NOTES나 README에서 운영자가 채운 형태로 보여 준다.

### 6) 배포·문서

- helm: `mcp.oauth.enabled`, `mcp.publicUrl`, `mcp.oauth.issuer` → MCP env. 앱 쪽 `oauth.audience`,
  `oauth.allowedAzp`(+선택 labels) → 앱 env. 기본값은 전부 off.
- compose: **dev(`docker-compose.yml`)에서만 실제로 동작**시킨다(Keycloak이 localhost라 Claude Code의 https/localhost
  제약을 만족). `docker-compose.prod.yml`은 issuer가 `http://keycloak:8080`(hosts 트릭)이라 Claude Code가 토큰
  엔드포인트를 거부하므로 env를 **주석 처리된 예시로만** 넣고 README에 이유를 적는다. 기존 웹 로그인 구성은 건드리지 않는다.
- 로컬 `keycloak/realm-export.json`에 `simple-wiki-mcp` client 추가(위 표 그대로). 기존 dev DB 볼륨은 realm을 재임포트하지
  않을 수 있으니 README에 재임포트 방법을 적는다.
- `mcp-server/README.md`, `deploy/README.md`: "Keycloak 로그인(권장)" 섹션 + 사내 Keycloak client 생성 체크리스트
  (위 표). PAT 방식은 "브라우저 없는 환경용"으로 유지. mcp-server 버전 1.6.0.

## 테스트

- 단위(vitest): 테스트용 RSA 키쌍 + 로컬 JWKS로 `resolveApiActor`의 JWT 분기 —
  정상 / 서명 불일치 / iss 불일치 / aud 없음 / azp 미허용 / 만료 / 허용 목록 비어 있음(=거부) / 신규 사용자 생성(관리자 false) /
  기존 사용자 프로필·관리자 미갱신 / `swk_` 경로 회귀 없음.
- mcp-server: OAuth 모드 on/off에서 무토큰 401 헤더, PRM 두 경로 응답, 만료 JWT → 401, 유효 JWT → 통과.
- 로컬 E2E(수동, 결과를 문서에 기록): dev Keycloak + 실제 Claude Code로 `claude mcp add` → `/mcp` 로그인 →
  도구 호출(읽기·편집) → 편집 기록에 "Claude Code (MCP)" 표시 → access token 만료 후 자동 갱신 → Keycloak에서 세션
  삭제 후 재인증 요구. 그리고 `offline_access`/`invalid_scope` 동작 확인.

## 빌더에게 맡기는 것

- 고정 콜백 포트 값, 모듈 구조(새 `src/lib/oauth-token.ts` 등 분리 여부), JWKS 캐시 세부, 로그 문구, helm 값 이름의 최종 형태.
- MCP 서버의 JWT 판별 방식(세그먼트 수 등)과 exp 여유 시간의 정확한 값(30초 근처).
