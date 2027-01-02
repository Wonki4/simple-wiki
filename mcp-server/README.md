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
| `search_pages` | 제목·본문 검색. 검색어의 낱말이 모두 들어 있는 페이지만 나옴(`배포`로 `배포를`도 찾음). 대소문자, 악센트, 전각·반각은 가리지 않음. 붙어 있는 말은 큰따옴표로 묶음. 선택 인자 `space`와 `page`(1부터)로 범위와 결과 페이지 지정. 페이지당 50건, 전체 건수·페이지 수 반환. 결과마다 내용을 마지막으로 고친 때(`updatedAt`). LLM Wiki 페이지 결과에는 `wikiSlug`. 0건이면 다시 찾는 법을 `notice`로 안내 | viewer |
| `get_page` | 페이지 마크다운 원문과 `kind`(document·wiki). LLM Wiki 페이지를 읽으면 `get_wiki_page`로 읽으라고 `notice`로 안내 | viewer |
| `report_answer` | 사용자가 틀렸다고 한 답이나 답할 문서를 못 찾은 질문을 기록. 읽기 전용 토큰으로도 쓸 수 있음 | viewer |
| `create_page` | 새 페이지 생성 | editor |
| `update_page` | 페이지 수정(새 리비전). 본문 전체를 바꾸므로 `get_page`로 읽은 버전(`expectedVersion`)이 없으면 저장하지 않음 | editor |
| `save_page_html` | 에이전트가 작성한 HTML을 문서에 저장하고 HTML Viewer 링크를 반환 | editor |
| `list_wiki_pages` | LLM Wiki 페이지 목록(제목·본문 검색). 각 페이지의 `link`, 첫 문단, 근거 수와 개요·작성 규칙 페이지의 주소 | viewer |
| `get_wiki_page` | 위키 페이지 본문·버전과 근거 원문 목록. `slug` 또는 `role`(overview·rules)로 조회. 인용한 뒤 바뀐 근거, 휴지통 근거, "충돌:" 표시가 있으면 `notice`로 안내 | viewer |
| `save_wiki_page` | 위키 페이지 생성(`slug` 생략)·수정(`slug` 지정). 본문 인용과 `sources`가 같아야 저장 | editor |
| `delete_wiki_page` | 위키 페이지를 휴지통으로 이동 | editor |
| `get_wiki_status` | 아직 반영하지 않은 원문과 점검 항목(원문이 바뀐 페이지, 끊긴 링크, 고아 페이지 등) | viewer |
| `mark_wiki_sources_reviewed` | 원문들을 그 버전까지 위키에 반영했다고 표시(최대 100개, 전부 되거나 전부 안 됨) | editor |
| `save_page_timeline` | 원문 버전의 회의·논의와 결정을 근거 문장과 함께 저장 | editor |
| `list_timeline_sources` | 기간 내에 저장한 버전 중 변경 이력의 논의·결정을 아직 정리하지 않은 버전 조회 | viewer |
| `delete_page` | 문서를 휴지통으로 이동 | editor |
| `list_trashed_pages` | 스페이스 휴지통 목록 | editor |
| `restore_trashed_page` | 휴지통 문서를 ID로 복원 | editor |

권한은 발급자의 현재 권한과 토큰의 발급 범위를 함께 적용합니다. 범위 밖 스페이스는 목록과 검색에서 제외되며 직접 조회하면 404가 반환됩니다.

### 질문에 답할 때

서버의 `instructions`와 읽기 도구의 응답이 에이전트에게 아래 규칙을 안내합니다.

- LLM Wiki 페이지로 찾고, 답에 쓰는 수치·날짜·기준은 근거 원문을 `get_page`로 읽어 확인합니다. 인용한 뒤 바뀐 원문은 반드시 읽습니다.
- 원문으로 다 확인하지 못했으면 확인한 범위를 답에 밝힙니다.
- 문서끼리 내용이 다르면 한쪽을 고르지 않고 양쪽을 보여 줍니다.
- 검색은 조사·어미를 뗀 낱말 한두 개로 합니다. 못 찾으면 낱말을 나누거나 바꿔 다시 찾고, 그래도 없으면 "없습니다"가 아니라 "찾지 못했습니다"라고 답합니다.
- 답 끝에 근거로 읽은 문서의 제목을 적습니다.
- 사용자가 답이 틀렸다고 하거나 끝까지 못 찾았으면 `report_answer`로 기록하고, 기록했다고 한 줄로 알립니다.

필요한 순간의 안내는 응답 JSON의 첫 항목 `notice`(글의 배열)로 옵니다. 안내할 것이 없으면 `notice`가 없습니다.

`report_answer`는 질문과 답, 답에 쓴 문서를 위키에 남깁니다. 질문한 사람은 토큰의 사용자로 적습니다. 기록은 스페이스의 **스페이스 메뉴 → 틀린 답·못 찾은 질문**에서 봅니다. 답에 쓴 문서를 모두 읽을 수 있는 사람에게만 보이고, 질문한 사람의 이름은 스페이스 관리자와 전체 관리자에게만 보입니다. 같은 사람이 24시간에 새로 남길 수 있는 기록은 100개입니다.

`report_answer`는 2.2.0부터 있습니다. 위키를 먼저 올리거나 함께 올리세요. 옛 위키에 붙이면 이 도구만 404를 돌려주고 나머지는 그대로 동작합니다.

### LLM Wiki

LLM Wiki는 연결된 에이전트가 스페이스의 원문 문서들을 읽고 종합해 쓰는 위키 페이지 모음입니다. 페이지는 원문 하나의 요약이 아니라 여러 원문을 엮은 설명입니다(예: `배포 롤백`, `정산 대사`). 원문은 `[[문서 제목]]`으로, 다른 위키 페이지는 `[[wiki/제목]]`으로 링크합니다. 웹에서는 스페이스의 **LLM Wiki** 탭에서 읽습니다.

글을 쓰고 도구를 부르는 주체는 에이전트이고, 서버의 `instructions`와 도구 설명이 아래 흐름을 안내합니다.

#### 만들기

위키가 없는 스페이스에서 "위키 만들어줘"라고 요청합니다. 에이전트는 사용자가 요청했을 때만 위키를 시작합니다.

1. 작성 규칙 페이지(`role: "rules"`)가 없으면 기본 규칙으로 먼저 만듭니다. 사람이 웹에서 규칙을 고칠 수 있고, 에이전트는 이후 모든 작업에서 규칙을 먼저 읽습니다.
2. `list_pages`·`get_page`로 원문을 읽고, 원문들이 되풀이해 다루는 업무 단위로 페이지 목록을 정한 뒤 페이지를 씁니다.
3. 마지막으로 개요(`role: "overview"`)를 써서 모든 페이지를 링크하고, 읽은 원문을 `mark_wiki_sources_reviewed`로 표시합니다.

#### 저장 규칙

```json
{
  "space": "eng",
  "title": "배포 롤백",
  "content": "배포 뒤 서비스를 이전 버전으로 되돌리는 기준과 절차를 다룬다.\n\n오류율이 1%를 넘으면 롤백한다.[^1] …\n\n[^1]: [[6월 운영 회의록]]",
  "expectedVersion": 0,
  "sources": [{ "slug": "6월-운영-회의록", "version": 3 }]
}
```

- `slug`를 생략하면 새 페이지를 만들고, 넣으면 그 페이지를 고칩니다. `expectedVersion`은 새 페이지면 0, 고칠 때는 읽은 버전입니다(다르면 409와 `currentVersion`).
- `sources`는 본문이 인용한 원문 문서와 **정확히 같아야** 합니다. 다르면 400과 차이 목록(`notInSources`, `notInBody`)이 돌아옵니다. 없는 문서를 가리키는 링크는 `missing`, 쓸 수 없는 근거(없는 버전, 휴지통 문서, 위키 페이지)는 `invalidSources`로 돌아옵니다. MCP는 이 상세를 그대로 에이전트에 전달하고 에이전트가 고쳐 다시 보냅니다. 모든 인용이 실제 문서의 실제 버전이 되게 하는 장치입니다.
- 위키 페이지끼리의 링크는 목록·조회·저장 응답의 `link`를 그대로 씁니다. 아직 없는 페이지로 가는 `[[wiki/…]]` 링크도 저장되고, 점검에서 끊긴 링크로 보입니다.
- 위키 페이지의 주소(`slug`)는 제목에서 정해지며 저장된 slug에서 `wiki-` 접두사를 뺀 값입니다. `search_pages` 결과에는 위키 페이지가 `kind: "wiki"`와 저장된 slug(`wiki-…`)로 나옵니다. 위키 페이지는 문서 쓰기 도구로 고칠 수 없고(409와 `wikiPage`), `list_pages`에는 나오지 않습니다. `get_page`와 `get_page_history`로는 읽을 수 있습니다.

#### 쓰기 관례

서버가 강제하지 않고 `save_wiki_page` 도구 설명과 작성 규칙 기본 문안으로 안내하는 관례입니다. 스페이스의 작성 규칙 페이지를 고치면 그 스페이스에서는 규칙이 우선합니다.

- 소제목이 여러 개인 긴 페이지는 첫 문단 다음에 "지금 기준"을 두어 현재 값과 결정, 남은 충돌과 미결 사항을 짧게 적습니다. 개요 앞부분에는 무엇을 알고 싶을 때 어느 페이지부터 읽으면 되는지 적습니다.
- 바뀐 기준은 지우지 않고 언제까지 무엇이었는지 경과로 남깁니다. 어느 쪽이 맞는지 원문만으로 알 수 없으면 하나를 고르지 않고 "충돌:"로 시작하는 줄에 양쪽을 근거와 함께 적습니다. 기준이 다른 수치는 합치지 않습니다.
- 페이지의 지금 기준, 충돌, 미결 사항을 바꾸면 같은 내용을 적은 개요와 다른 페이지도 함께 고칩니다.
- 원문에 없는 내용은 추측하지 않고 "원문에 없음"으로 적으며, 어떤 문서가 있으면 답할 수 있는지 덧붙입니다.

#### 원문 반영

위키가 있는 스페이스에서 문서를 저장하면(`create_page`, `update_page`, `append_to_page`, `replace_in_page`, `revert_page`) 응답에 다음이 붙습니다. 위키가 없는 스페이스에서는 붙지 않습니다.

```json
"llmWiki": {
  "status": "pending",
  "source": { "space": "eng", "slug": "6월-운영-회의록", "version": 3 },
  "citedBy": [{ "slug": "배포-롤백", "title": "배포 롤백", "citedVersion": 2 }],
  "message": "원문을 저장했습니다. …"
}
```

에이전트는 같은 작업에서 `citedBy`의 페이지와 관련 페이지를 읽어 고치고(필요하면 새 페이지를 만들고), `mark_wiki_sources_reviewed`로 이 원문 버전을 표시합니다. 반영할 내용이 없어도 표시합니다. 사용자가 "원문만 저장해줘"라고 하면 건너뜁니다.

#### 갱신

"위키 갱신해줘"라고 요청하면 에이전트가 `get_wiki_status`의 `backlog`(아직 반영 표시하지 않은 원문)를 차례로 반영합니다. 사람이 웹에서 고친 문서나 원문만 저장한 문서도 여기서 따라잡습니다. 표시한 원문은 `backlog`에서 빠지므로 다음 묶음은 처음부터 다시 조회합니다.

#### 점검

"위키 점검해줘"라고 요청하면 에이전트가 `get_wiki_status`의 점검 항목을 처리합니다. 인용한 원문이 바뀐 페이지(`changedPages`), 근거가 휴지통에 있는 페이지(`trashedSourcePages`), 끊긴 링크(`brokenLinks`), 다른 페이지에서 링크되지 않은 페이지(`orphanPages`), 원문 하나만 인용한 페이지(`singleSourcePages`, 가까운 페이지에 합침)입니다. 페이지끼리 어긋나는 서술도 찾아 고치고, "충돌:"로 표시된 줄은 원문을 다시 확인해 정리됐으면 풀고 남은 것은 사용자에게 알립니다.

#### 1.x에서 올릴 때

2.0.0은 LLM Wiki의 "주제"를 "위키 페이지"로 바꿉니다.

- 없어진 도구: `list_wiki_topics`, `get_wiki_topic`, `delete_wiki_topic`, `save_wiki_topic_article`, `save_page_wiki_topics`. 문서 쓰기 도구의 `wikiTopics` 인자와 `llmWiki.status`의 `topic_review`·`article_review`도 없어졌습니다.
- 새 도구는 위 표의 여섯 개이며 위키의 새 API(`/api/spaces/<키>/wiki-pages…`)를 씁니다.
- `llmWiki.status: "pending"`은 위키가 있는 스페이스에서만 붙고, `nextTool`·`pageId` 대신 `citedBy`가 옵니다.
- 위키가 새 버전으로 올라가면 1.x 서버의 주제 도구는 410과 "위키 MCP 서버를 2.0.0 이상으로 올리세요"를 받습니다. 문서 읽기·쓰기 도구는 1.x에서도 그대로 동작합니다. 원격(HTTP) 서버는 위키와 함께 올리고, stdio로 설치한 서버는 각자 PC에서 바꿔야 합니다.
- 예전 주제·항목·본문은 변환하지 않고 지워집니다. 위키 페이지는 "위키 만들어줘"로 새로 만듭니다.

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

서버는 도구를 쓰는 법을 MCP `instructions`(안내문)와 도구 설명에 나눠 담아 호스트에 전달합니다. 대부분의
호스트가 안내문을 모델 컨텍스트에 자동 주입하므로, LLM이 도구를 올바른 순서로 조합해 쓰도록 유도됩니다.

Claude Code는 안내문을 앞 4,096자까지만 읽고 뒤를 자릅니다. 도구 설명도 처음부터 불러오면 4,096자까지이고, 도구
검색으로 불러오면 16,384자까지입니다([공식 문서](https://code.claude.com/docs/en/mcp)). 옛 버전은 2,048자까지만 읽으므로
최신 버전을 쓰세요. 그래서 안내문에는 도구를 불러오기 전에 알아야 할 것만 두고, 나머지는 그 일을 할 때 반드시 쓰는
도구의 설명에 둡니다.

| 내용 | 있는 곳 |
|---|---|
| 권장 흐름, 질문에 답할 때, "위키"라는 말, LLM Wiki를 시작하는 법, 문서를 쓰고 고칠 때의 요점, 규칙 | 안내문 |
| LLM Wiki: 무엇을 쓰나, 인용과 링크, 저장 오류 처리 | `save_wiki_page` |
| LLM Wiki: 처음 만들기, 갱신, 점검, 보고 | `get_wiki_status` |
| LLM Wiki: 원문 반영 | `mark_wiki_sources_reviewed` |
| 논의·결정 기록, 과거 기록 정리 | `save_page_timeline`, `list_timeline_sources` |
| HTML Viewer | `save_page_html` |
| 안전한 편집 | `update_page`, `append_to_page`, `replace_in_page`, `revert_page` |
| 첨부 올리는 순서 | `upload_attachment` |

안내문이나 도구 설명이 4,096자를 넘거나 옮긴 규칙이 빠지면 `npm test`가 실패합니다(`tests/guidance.test.mjs`).

별도 프롬프트 없이도 동작하지만, 호스트 쪽 시스템 프롬프트에 "사내 지식은 simple-wiki MCP에서 찾아라, 스페이스 키는
notice/eng/…"를 덧붙이면 더 적극적으로 활용합니다.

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
