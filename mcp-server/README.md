# simple-wiki MCP 서버

simple-wiki를 MCP(Model Context Protocol) 도구로 노출합니다. Claude Desktop, Claude Code 등
MCP 클라이언트에서 위키 문서를 읽고 쓸 수 있습니다.

두 가지 전송 방식을 지원합니다:

- **stdio** (`dist/index.js`) — 클라이언트가 로컬에서 서버를 실행. 1인 = 1토큰.
- **streamable-http** (`dist/http.js`) — 한 번 띄워두고 여러 사용자가 원격 접속. 각자 자신의 토큰을 헤더로 전달.

## 제공 도구

| 도구 | 설명 | 권한 |
|---|---|---|
| `list_spaces` | 읽을 수 있는 스페이스 목록 | viewer |
| `list_pages` | 스페이스의 페이지 목록 | viewer |
| `search_pages` | 제목·본문 검색. 선택 인자 `space`와 `page`(1부터)로 범위와 결과 페이지 지정. 페이지당 50건, 전체 건수·페이지 수 반환 | viewer |
| `get_page` | 페이지 마크다운 원문 | viewer |
| `create_page` | 새 페이지 생성 | editor |
| `update_page` | 페이지 수정(새 리비전) | editor |
| `save_page_html` | 에이전트가 작성한 HTML을 문서에 저장하고 HTML Viewer 링크를 반환 | editor |
| `list_wiki_topics` | 스페이스에서 관련 주제를 찾고 제목, 고정 키, 버전 조회 (제목·키·항목 내용 검색) | viewer |
| `get_wiki_topic` | 주제의 항목과 각 항목의 근거 문장, 원문 버전 조회 | viewer |
| `save_wiki_topic_article` | 근거를 연결한 설명을 주제 상세 화면의 본문으로 저장 | editor |
| `save_page_wiki_topics` | 저장한 문서 버전을 근거로 관련 주제의 항목 갱신 | editor |
| `delete_wiki_topic` | 주제와 그 항목·본문 삭제. 원문 문서는 유지, 되돌릴 수 없음 | editor |
| `save_page_timeline` | 원문 버전의 회의·논의와 결정을 근거 문장과 함께 저장 | editor |
| `list_timeline_sources` | 기간 내에 저장한 버전 중 변경 이력의 논의·결정을 아직 정리하지 않은 버전 조회 | viewer |
| `delete_page` | 문서를 휴지통으로 이동 | editor |
| `list_trashed_pages` | 스페이스 휴지통 목록 | editor |
| `restore_trashed_page` | 휴지통 문서를 ID로 복원 | editor |

권한은 발급자의 현재 권한과 토큰의 발급 범위를 함께 적용합니다. 범위 밖 스페이스는 목록과 검색에서 제외되며 직접 조회하면 404가 반환됩니다.

### 문서와 LLM Wiki 주제를 함께 저장하기

사용자가 “회의록을 위키에 올려줘”라고만 해도 MCP는 에이전트에게 관련 주제 본문까지 같은 작업에서 갱신하도록 안내합니다. 예를 들어 롤백 기준을 새로 채택한 회의록이면 에이전트가 기존 `배포와 롤백` 글을 읽고 바뀐 기준을 반영합니다. 글을 작성하고 후속 도구를 호출하는 주체는 연결된 에이전트입니다.

주제는 문서 하나가 아니라 여러 문서가 함께 채우는 업무 단위입니다(예: `배포 롤백 기준`, `정산 대사`). 문서 제목을 주제 제목으로 쓰거나 회의록 한 건을 주제로 만들면 주제 목록이 문서 목록과 같아져 쓸모가 없어집니다. 그래서 주제가 이미 있는 스페이스에서는 기존 주제 목록을 확인한 뒤에만 새 주제를 만들 수 있습니다(아래 "새 주제 만들기").

1. 주제를 고르기 전에 `list_wiki_topics`로 스페이스의 기존 주제를 확인합니다. `query`는 제목·키·항목 내용에서 찾고, 띄어 쓴 단어가 모두 들어 있는 주제만 나오므로 핵심 단어 한두 개로 검색합니다. 기존 문서를 수정할 때는 `sourceSlug`로 이 문서를 인용 중인 주제를 확인합니다. 새로 관련된 주제는 `query`로 찾아보고, `get_wiki_topic(space, key)`에서 기존 본문, 현재 버전과 항목 키를 읽습니다. 기존 글에서 바꿀 문단을 정한 뒤 원문을 저장합니다.
2. `create_page`, `update_page`, `append_to_page`, `replace_in_page`, `revert_page`에 `wikiTopics`를 함께 전달합니다. 아래 예시에서는 기존 주제의 버전이 3이고, 회의록에 변경 결정이 명시되어 있습니다.
3. 원문과 주제 항목을 함께 저장하거나 `save_page_wiki_topics`를 따로 호출하면 같은 후속 안내를 받습니다. `llmWiki.status`가 `article_review`이면 `topicKeys`의 각 주제를 `get_wiki_topic`으로 읽습니다. 이미 현재 버전의 `article`이 있으면 그 주제는 완료입니다. `article`이 null이면 다음 단계로 진행합니다. 주제가 바뀌기 전에 쓴 글이 있으면 `staleArticle`에 그 글의 `sections`, 기준 `topicVersion`, 이후 바뀐 항목 `changedKeys`가 함께 오므로, 처음부터 다시 쓰지 않고 바뀐 항목만 반영해 고칩니다. 인용한 원문이 휴지통에 있으면 `staleArticle`도 null입니다. 지식 변화가 없어 빈 목록을 보낸 경우에는 `complete`로 끝납니다.
4. `save_wiki_topic_article`에 주제 `key`, 현재 `expectedVersion`과 `expectedArticleVersion`, 본문 `sections`를 보냅니다. 첫 절은 `heading: null`로 시작하고 이후 절에는 제목을 붙입니다. 각 절의 `paragraphs`는 `{text, refs}`의 배열입니다. 관련 항목을 하나의 설명에 엮고 각 문단의 `refs`에 해당 항목 키들을 적어 현재 근거를 모두 다룹니다. 저장한 글은 목록에서 들어가는 주제 주소에 표시됩니다.

```json
{
  "space": "eng",
  "title": "6월 운영 회의록",
  "content": "배포 후 오류율이 1%를 넘으면 롤백하기로 확정했다.",
  "wikiTopics": [{
    "key": "배포-롤백", "title": "배포와 롤백", "expectedVersion": 3,
    "changes": [{
      "key": "오류율-기준", "kind": "current", "text": "배포 후 오류율이 1%를 넘으면 롤백한다.",
      "evidence": "배포 후 오류율이 1%를 넘으면 롤백하기로 확정했다."
    }]
  }]
}
```

`evidence`는 저장한 원문에 그대로 있는 문장이어야 하고, 공백을 빼고 8자 이상이어야 합니다. `expectedVersion`은 **주제** 버전입니다. 처음 만드는 주제에는 0을 씁니다. 적용 사례는 `example`, 제안은 `discussion`, 확정된 기준은 `current`로 기록합니다. 항목을 고칠 때는 기존 키를 재사용하고 `changes`에 수정할 항목만 담습니다. 지식 변화가 없는 원문은 `wikiTopics: []`로 저장합니다.

`wikiTopics`를 생략했거나 주제 갱신이 실패하면 마크다운 저장은 완료된 채 `llmWiki.status`가 `pending`으로 돌아옵니다. 응답의 `source`에 있는 `space`, `slug`, `pageId`, **원문** `version`을 복사하고 `topics`를 더해 `save_page_wiki_topics`를 호출합니다. 409 응답이면 최신 원문과 주제를 읽어 적용할 변경을 다시 판단하세요. `pageId`가 바뀌면 같은 주소에 새 문서가 생겼으므로 근거도 새로 확인합니다. 같은 원문 버전에 동일한 요청을 다시 보내도 중복되지 않습니다. 재전송은 처음 보낸 `expectedVersion`으로 구분합니다. 같은 원문으로 항목을 예전 내용으로 되돌릴 때는 현재 주제 버전을 `expectedVersion`에 넣어 새 변경으로 보냅니다.

#### 새 주제 만들기

스페이스의 첫 주제는 `expectedVersion: 0`으로 바로 만들어집니다. 주제가 이미 있는 스페이스에 새 주제를 보내면 저장되지 않고 409와 함께 다음이 돌아옵니다(원문과 함께 보냈다면 원문은 저장된 채 `llmWiki.status`가 `topic_review`).

- `existingTopics`: 기존 주제의 `key`, `title`, `itemCount`. 보낸 내용과 가까운 순이며 최대 30개입니다. 더 있으면 `omittedTopics`에 개수가 오고 `list_wiki_topics`로 찾습니다.
- `newTopicKeys`: 확인이 필요한 새 주제의 키.
- `createToken`: 지금의 주제 목록을 가리키는 값.

목록에 이 내용이 속할 주제가 있으면 `get_wiki_topic`으로 읽고 그 `key`와 `version`으로 항목을 추가합니다. 맞는 주제가 없을 때만 새 주제에 `createToken`을 넣어 `save_page_wiki_topics`로 다시 보냅니다. 그사이 다른 주제가 생기면 토큰이 바뀌므로 새 목록을 다시 확인합니다. 순서는 단어 겹침으로 정한 참고용이라 관련 주제가 맨 위가 아닐 수 있습니다.

#### 주제 정리와 삭제

`delete_wiki_topic(space, key, expectedVersion)`은 주제와 그 항목, 변경 기록, 본문을 지웁니다. 원문 문서는 그대로 남으므로 주제는 원문에서 다시 만들 수 있지만, 삭제 자체는 되돌릴 수 없습니다. `expectedVersion`에는 `get_wiki_topic`에서 읽은 `version`을 보내고, 그사이 주제가 바뀌었으면 409와 `currentVersion`이 돌아옵니다. 웹에서는 편집 권한이 있는 사용자가 주제 화면의 더보기 메뉴에서 삭제할 수 있습니다.

문서당 하나씩 만들어진 좁은 주제를 정리할 때는 에이전트에게 "주제 정리해줘"라고 요청합니다. 에이전트는 좁은 주제의 항목과 원문을 읽고, 원문 최신 버전을 근거로 `save_page_wiki_topics`를 호출해 묶을 주제에 항목을 다시 저장한 뒤 좁은 주제를 삭제합니다. 에이전트는 사용자가 정리나 삭제를 요청했을 때만 삭제하도록 안내받습니다.

모든 근거 문서가 휴지통에 있으면 그 주제는 목록과 조회에서 숨겨집니다. 새 원문으로 같은 키를 다시 사용할 때 생성이 409이고 상세 조회가 404라면, 충돌 응답의 `currentVersion`을 `expectedVersion`에 넣어 새 근거의 항목을 저장할 수 있습니다.

### 회의록을 스페이스 변경 이력에 기록하기

문서를 작성하거나 수정한 에이전트는 같은 작업에서 `save_page_timeline`에 저장 응답의 `version`을 전달합니다. 제안은 `discussion`, 원문에 채택 또는 번복이 명시된 사항은 `decision`으로 보냅니다.

```json
{
  "space": "eng", "slug": "운영-회의록", "version": 3,
  "entries": [{
    "kind": "decision",
    "summary": "배포 후 오류율 2%를 롤백 기준으로 채택",
    "evidence": "배포 후 오류율이 2%를 넘으면 롤백하기로 했다.",
    "date": "2026-05-08"
  }]
}
```

`evidence`는 지정한 버전의 마크다운 본문에서 그대로 가져옵니다. 회의 날짜가 제목이나 본문에 있을 때만 `date`를 지정하고, 생략하면 버전의 저장일이 적용됩니다. 같은 버전을 다시 처리할 때는 그 버전에 남길 항목 전체를 보내세요. 오탈자 수정 등 기록할 사항이 없으면 `entries: []`로 처리를 마칩니다.

과거 회의록은 스페이스의 **변경 이력**에서 **기간 정리 요청 복사**로 시작할 수 있습니다. `list_timeline_sources(space, from, to)`로 한국 날짜 기준 양 끝 날짜를 포함한 목록을 받고, 각 항목을 `get_page(space, slug, version)`로 읽어 저장합니다. `nextCursor`가 있으면 같은 기간과 커서로 이어서 조회합니다.

### HTML Viewer에 문서 표시하기

문서를 열고 **HTML Viewer**를 선택하세요. 아직 HTML이 없으면 에이전트에게 보낼 요청 예시가 표시됩니다. 위키 MCP에 연결된 에이전트에게 문서 링크와 함께 “이 문서를 HTML로 만들어 위키에 저장해 줘”라고 요청하면 됩니다. 에이전트에는 해당 스페이스의 편집 권한과 쓰기 가능한 토큰이 필요합니다.

1. `get_page(space, slug)`로 최신 마크다운 원문과 `version`을 읽습니다.
2. 에이전트가 원문에 맞춰 HTML과 CSS를 작성합니다. 표, CSS 그래프, `<details>` 등을 사용할 수 있습니다. HTML Viewer는 스크립트와 외부 리소스 요청을 차단합니다.
3. `save_page_html`을 호출합니다. `html`은 UTF-8 기준 최대 512 KiB이고 `baseVersion`은 1단계에서 읽은 버전입니다.

```json
{
  "space": "eng",
  "slug": "검색-성능",
  "baseVersion": 3,
  "html": "<style>h1 { color: #125845 }</style><h1>검색 성능</h1><p>동시 요청 30개에서 p95는 64.6ms였습니다.</p>"
}
```

성공하면 `baseVersion`과 HTML Viewer의 절대 주소인 `previewUrl`을 반환합니다. 사용자가 링크를 열면 위키에서 해당 스페이스의 읽기 권한을 확인합니다. 같은 문서에 다시 저장하면 이전 HTML을 교체합니다. 마크다운 내용과 버전은 그대로 유지됩니다.

원문이 먼저 바뀌면 HTTP 409와 현재 버전을 반환합니다. `get_page`로 다시 읽고 변경 사항을 디자인에 반영한 뒤 재시도하세요.

### 서버 사용 지침(instructions)

서버는 MCP `instructions`로 "권장 흐름(검색 → 읽기 → 쓰기, slug 사용법, 409 시 update 전환,
삭제 주의)"을 담아 호스트에 전달합니다. 대부분의 호스트가 이를 모델 컨텍스트에 자동 주입하므로,
LLM이 도구를 올바른 순서로 조합해 쓰도록 유도됩니다. 별도 프롬프트 없이도 동작하지만, 호스트
쪽 시스템 프롬프트에 "사내 지식은 simple-wiki MCP에서 찾아라, 스페이스 키는 notice/eng/…"를
덧붙이면 더 적극적으로 활용합니다.

## Keycloak 로그인 (원격 HTTP, 권장)

토큰을 복사하지 않고 **명령 한 줄**로 등록합니다. 첫 연결 때 브라우저로 사내 Keycloak에 로그인하고
(SSO 세션이 살아 있으면 클릭 없이 돌아옴), 이후 토큰 저장·갱신은 Claude Code가 합니다. 권한은
로그인한 사용자의 권한 그대로이고(PAT처럼 읽기 전용이나 특정 스페이스로 좁힐 수 없음), 편집 기록에는
"Claude Code (MCP)"로 표시됩니다.

**설치 (사용자)**

```bash
claude mcp add-json simple-wiki '{
  "type": "http",
  "url": "https://<mcp 호스트>/mcp",
  "oauth": {
    "clientId": "simple-wiki-mcp",
    "callbackPort": 29187,
    "scopes": "openid",
    "authServerMetadataUrl": "https://<keycloak>/realms/<realm>/.well-known/openid-configuration"
  }
}'
```

등록 후 Claude Code에서 `/mcp` → `simple-wiki` → 인증을 고르면 브라우저가 열립니다. 실제 값(호스트·realm)은
운영자가 채운 명령을 받으세요(helm 설치 시 `NOTES.txt`에 출력됨).

- `callbackPort`: Keycloak client `simple-wiki-mcp`에 등록된 redirect URI(`http://localhost:29187/callback`)의 포트.
  다른 값을 쓰면 로그인이 거부됩니다.
- `scopes: "openid"`: Claude Code가 `offline_access`를 자동으로 붙이지 않도록 고정. client에 `offline_access`를
  할당하지 않으므로 refresh token은 사내 SSO 세션에 묶입니다.
- `authServerMetadataUrl`: issuer에 경로(`/realms/<realm>`)가 있으면 Keycloak이 표준 탐색 위치를 제공하지 않을 수
  있어 명시합니다. https 전용이므로 로컬 http Keycloak에서는 생략하고 자동 탐색에 맡깁니다.
- Claude Code 버전: `oauth` 필드(`clientId`·`callbackPort`·`scopes`·`authServerMetadataUrl`)를 지원하는 최신
  버전이 필요합니다. 보통 `http://localhost:<포트>/callback`을 보내지만 v2.1.229는 `http://127.0.0.1:<포트>/callback`을
  보냈으므로 client에는 두 형식을 모두 등록해 둡니다.

**세션 수명**: access token은 5분이고 갱신은 자동입니다. 8시간(Client Session Max)이 지나거나 사용자가
비활성화·세션이 종료되면 갱신이 실패해, `/mcp`에서 재인증(브라우저 SSO 쿠키가 살아 있으면 클릭 한 번)해야 합니다.

**서버 설정 (운영자)**

- MCP 서버: `MCP_PUBLIC_URL` + `MCP_OAUTH_ISSUER` 둘 다 설정해야 켜집니다(helm: `mcp.oauth.*`).
  `MCP_PUBLIC_URL`의 경로는 `MCP_PATH`(기본 `/mcp`)와 같아야 합니다 — 경로 접두사를 붙이는 리버스 프록시 뒤에서는
  `MCP_PUBLIC_URL`의 경로와 `MCP_PATH`를 맞추세요.
- 위키 앱: `WIKI_OAUTH_AUDIENCE` + `WIKI_OAUTH_ALLOWED_AZP`(helm: `config.oauth.*`). `WIKI_OAUTH_ALLOWED_AZP`가
  비어 있으면 Keycloak 토큰은 전부 401입니다(fail closed).
- Keycloak client 생성은 [`deploy/README.md`](../deploy/README.md)의 체크리스트를 따릅니다.
- `WIKI_API_TOKEN` 폴백을 함께 켜면 헤더 없는 요청이 폴백으로 처리돼 로그인이 시작되지 않습니다(시작 시 경고).
  OAuth를 쓰는 배포에서는 폴백 토큰을 두지 마세요.

**로컬 개발로 시험**

```bash
docker compose up -d                       # dev Keycloak (realm 자동 임포트, client simple-wiki-mcp 포함)
# 위키 앱 .env: WIKI_OAUTH_AUDIENCE=simple-wiki-api, WIKI_OAUTH_ALLOWED_AZP=simple-wiki-mcp
MCP_PUBLIC_URL=http://localhost:3333/mcp \
MCP_OAUTH_ISSUER=http://localhost:8080/realms/simple-wiki \
  npm run start:http
claude mcp add-json simple-wiki '{"type":"http","url":"http://localhost:3333/mcp","oauth":{"clientId":"simple-wiki-mcp","callbackPort":29187,"scopes":"openid"}}'
```

로그인은 시드 계정(`alice` / `alice1234` 등)으로 합니다. 이미 떠 있는 dev Keycloak은 realm을 재임포트하지 않으므로
client가 없습니다. 둘 중 하나로 반영하세요:

- 관리 콘솔(http://localhost:8080, admin/admin)에서 `keycloak/realm-export.json`의 `simple-wiki-mcp` 값 그대로 client를 추가
  (기존 사용자 ID가 유지됨).
- `docker compose up -d --force-recreate keycloak`으로 컨테이너를 새로 띄워 재임포트. 시드 사용자의 `sub`가 새로
  발급되므로 위키 DB의 기존 계정과 연결이 끊깁니다(필요하면 `docker compose down -v`로 DB까지 초기화).

## 토큰(PAT) 발급 (브라우저 없는 환경용)

stdio, CI/봇처럼 브라우저 로그인이 불가능한 곳에서 씁니다. 위키에 로그인 → 헤더의 **토큰** →
`/settings/tokens` 에서 개인 액세스 토큰 발급 (`swk_...`).
검색용 LLM에는 **읽기 전용**, 특정 팀 위키를 편집하는 LLM에는 **읽기·쓰기**와 해당 스페이스를 선택할 수 있습니다. 전체 검색과 첨부 조회에도 같은 범위가 적용됩니다. 지정한 스페이스를 삭제하면 그 스페이스 전용 토큰도 폐기됩니다.

## 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `WIKI_BASE_URL` | `http://localhost:3000` | 위키 주소 |
| `WIKI_PUBLIC_URL` | `WIKI_BASE_URL` | 사용자가 브라우저로 위키에 접속하는 주소. MCP가 내부 서비스 주소로 API를 호출할 때 지정하면 HTML Viewer 링크에 이 주소를 사용합니다. |
| `WIKI_API_TOKEN` | — | stdio에선 필수. http에선 헤더 없는 요청의 폴백 토큰(선택) |
| `PORT` | `3333` | (http) 수신 포트 |
| `HOST` | `127.0.0.1` | (http) 바인드 호스트. 공개 노출 시에만 `0.0.0.0` 지정 |
| `MCP_PATH` | `/mcp` | (http) 엔드포인트 경로 |
| `MCP_ALLOW_ORIGIN` | (없음) | (http) CORS 허용 오리진. 미설정 시 CORS 헤더 없음. 브라우저 클라이언트용으로만 특정 오리진 지정 |
| `MCP_ALLOWED_HOSTS` | (없음) | (http) 쉼표구분 허용 Host. 지정 시 DNS 리바인딩 보호 활성화 |
| `MCP_PUBLIC_URL` | (없음) | (http) 외부에서 보이는 MCP 엔드포인트 전체 URL(예: `https://mcp.내회사.com/mcp`). `MCP_OAUTH_ISSUER`와 함께 있어야 Keycloak 로그인 안내가 켜짐. http(s) URL이 아니면 기동 거부 |
| `MCP_OAUTH_ISSUER` | (없음) | (http) Keycloak realm issuer(예: `https://sso.내회사.com/realms/<realm>`) |

## 빌드 / 실행

```bash
cd mcp-server
npm install          # postinstall(prepare)로 자동 빌드됨
npm run build        # 수동 빌드 (tsc → dist/)
npm start            # stdio 모드
npm run start:http   # streamable-http 모드 (원격)
```

## npx로 쓰기

`bin`이 정의돼 있어 설치 없이 실행할 수 있습니다.

```bash
# 로컬 클론에서
npx . 
# 또는 (레지스트리 배포 후)
npx simple-wiki-mcp          # stdio
npx simple-wiki-mcp-http     # http
```

> 레지스트리 배포: 이 패키지는 실수 방지를 위해 `private: true`입니다. 배포하려면 `private`을
> 제거하고(원하면 `@조직/simple-wiki-mcp`로 스코프 지정) `npm publish` 하세요. `files`·`prepublishOnly`
> 는 이미 설정돼 있어 `dist`만 빌드되어 배포됩니다.

## 클라이언트 등록

### Claude Desktop (로컬 stdio)

`~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "simple-wiki": {
      "command": "node",
      "args": ["/절대경로/simple-wiki/mcp-server/dist/index.js"],
      "env": {
        "WIKI_BASE_URL": "http://localhost:3000",
        "WIKI_API_TOKEN": "swk_..."
      }
    }
  }
}
```

### Claude Code (로컬 stdio)

```bash
claude mcp add simple-wiki \
  --env WIKI_BASE_URL=http://localhost:3000 \
  --env WIKI_API_TOKEN=swk_... \
  -- node /절대경로/simple-wiki/mcp-server/dist/index.js
```

### 원격 streamable-http (조직 배포)

서버를 한 번 띄우고(예: 위키 옆에 배포). 공개 노출이므로 `HOST=0.0.0.0`을 명시하고
반드시 HTTPS 프록시 뒤에 둡니다:

```bash
HOST=0.0.0.0 PORT=3333 WIKI_BASE_URL=https://wiki.내회사.com npm run start:http
# 리버스 프록시가 특정 호스트명으로만 들어온다면 DNS 리바인딩 보호도 켤 수 있습니다:
#   MCP_ALLOWED_HOSTS=mcp.내회사.com HOST=0.0.0.0 ... npm run start:http
```

사용자 접속은 위의 **Keycloak 로그인**을 권장합니다. 브라우저 없는 환경에서는 **자신의 PAT**를 헤더로 붙여
접속합니다(1인 1토큰 → 각 토큰의 발급 범위 적용):

```bash
claude mcp add --transport http simple-wiki \
  https://mcp.내회사.com/mcp \
  --header "Authorization: Bearer swk_사용자토큰"
```

동작 방식: 서버는 세션 없는(stateless) 모드로, 요청마다 `Authorization: Bearer <PAT>`를 읽어
그 토큰으로 위키 API를 호출합니다. 토큰 없는 요청은 401(OAuth 모드면 `WWW-Authenticate`로 로그인 안내).

**운영 주의**
- 반드시 **TLS/리버스 프록시(HTTPS)** 뒤에 두세요. 토큰이 평문으로 오갑니다.
- 공개망 노출 시 `MCP_ALLOW_ORIGIN`을 실제 오리진으로 제한하는 걸 권장합니다.
- 헬스체크: `GET /health` → `{ ok: true, ... }`.

## 동작 확인 (스모크 테스트)

위키(`http://localhost:3000`)가 떠 있는 상태에서:

```bash
WIKI_API_TOKEN=swk_... node smoke-test.mjs
```

스모크 스크립트는 위키 도구를 실제 호출합니다. 별도로 `npm test`는 로컬 위키나 토큰 없이 빌드 후 MCP가 반환하는 HTML Viewer 링크, 버전 충돌·권한 오류 전달, HTML 크기 제한을 검증합니다.

## 구조

`src/tools.ts`가 도구 정의와 `instructions`를 담은 서버 팩토리(`createWikiMcpServer(token, baseUrl, publicUrl?)`)를
제공하고, `src/index.ts`(stdio)와 `src/http.ts`(http)가 이를 공유합니다. 도구를 한 곳에서만 관리하면
두 전송 방식이 항상 동일하게 동작합니다.
