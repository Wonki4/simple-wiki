# LLM Wiki 실제 실행 도구

데모 DB의 복사본에 실제 LLM을 붙여 `release-lab` 스페이스의 LLM Wiki를 만들어 보기 위한 스크립트 모음입니다. 원본 데모 DB(`wiki_llm_demo_20261126`)는 `TEMPLATE`으로만 쓰고 수정하지 않습니다.

| 파일 | 하는 일 |
|---|---|
| `setup.sh <DB 이름> [--recreate]` | 복사본 DB 생성, `prisma migrate deploy`, MCP 서버 빌드, 쓰기 토큰 발급(`.run/token`, 권한 0600, 값은 출력하지 않음) |
| `wiki-mcp.mjs info \| call <tool>` | 실제 MCP 서버(HTTP)를 SDK 클라이언트로 호출하는 다리. 호출마다 `.run/calls.jsonl`에 기록. 도구 오류·연결 실패는 종료 코드 1 |
| `report.mjs <DB 이름> [스페이스 키] [로그 경로]` | DB를 직접 세어 위키 페이지 수, 근거 분포, 인용되지 않은 원문, backlog, 도구 호출 통계를 출력 |

실행 중 생기는 파일(토큰, `calls.jsonl`, pid·로그)은 `.run/`에 모이며 git이 무시합니다.

## 준비

```bash
scripts/wiki-llm-run/setup.sh wiki_pages_llm_run
```

- `wiki`, `wiki_llm_demo_20261126`, `wiki_topic_cleanup_run`이면 거부합니다.
- 같은 이름의 DB가 있으면 거부합니다. 지우고 다시 만들려면 `--recreate`를 붙입니다.
- 토큰은 `release-lab-example-agent` 사용자의 쓰기 가능 토큰이고 `release-lab` 스페이스로 범위가 제한됩니다.

## 서버 시작 (저장소 루트에서)

`.env`(DATABASE_URL 등)의 위치는 `WIKI_ENV_FILE`로 정합니다. 설정하지 않으면 메인 체크아웃의 `.env`를 씁니다(워크트리에서도 `git rev-parse --git-common-dir`로 메인 체크아웃을 찾음). `env.sh`를 `source`하면 이 경로가 `WIKI_ENV_FILE`에 들어가고, 파일이 없으면 `WIKI_ENV_FILE`을 지정하라는 메시지와 함께 실패합니다. `setup.sh`도 같은 규칙을 씁니다.

위키(포트 3190)와 MCP HTTP 서버(포트 3334)를 복사본 DB에 붙여 띄웁니다.

```bash
source scripts/wiki-llm-run/env.sh   # WIKI_ENV_FILE 설정
mkdir -p scripts/wiki-llm-run/.run
( set -a && source "$WIKI_ENV_FILE" && set +a \
  && base="${DATABASE_URL%%\?*}" && export DATABASE_URL="${base%/*}/wiki_pages_llm_run" \
  && nohup npx next dev -p 3190 > scripts/wiki-llm-run/.run/web.log 2>&1 & )
( WIKI_BASE_URL=http://localhost:3190 PORT=3334 \
  nohup node mcp-server/dist/http.js > scripts/wiki-llm-run/.run/mcp.log 2>&1 & )
```

첫 요청 때 Next가 페이지를 컴파일하므로 몇 초 걸립니다. MCP 서버는 요청마다 받은 `Authorization: Bearer` 토큰을 위키 API로 그대로 넘깁니다(`wiki-mcp.mjs`가 `.run/token`을 담아 보냅니다). 다른 주소를 쓰려면 `WIKI_MCP_URL`, 로그 위치는 `WIKI_MCP_LOG`로 바꿉니다.

`report.mjs`는 로그 파일 전체를 읽습니다. 실행(만들기, 갱신 등)마다 `WIKI_MCP_LOG=.../run1.jsonl`처럼 로그 파일을 따로 두고, 보고할 때 `node report.mjs <DB> [스페이스 키] [로그 경로]`로 같은 파일을 넘기세요(세 번째 인자 또는 `WIKI_MCP_LOG`, 인자가 우선).

## 사용

```bash
node scripts/wiki-llm-run/wiki-mcp.mjs info
echo '{"space":"release-lab"}' | node scripts/wiki-llm-run/wiki-mcp.mjs call get_wiki_status
node scripts/wiki-llm-run/report.mjs wiki_pages_llm_run
```

## 서버 중지

두 서버의 포트로 프로세스를 찾아 끕니다(`next dev`는 자식 프로세스를 두므로 포트가 확실합니다).

```bash
kill $(lsof -tiTCP:3190 -sTCP:LISTEN) $(lsof -tiTCP:3334 -sTCP:LISTEN)
lsof -iTCP:3190 -iTCP:3334 -sTCP:LISTEN     # 아무것도 나오지 않아야 한다
```

복사본 DB를 지우려면: `docker exec simple-wiki-postgres-1 psql -U wiki -d postgres -c 'DROP DATABASE wiki_pages_llm_run'`

## 브라우저로 위키 열기

위키 로그인은 Keycloak(SSO)뿐이며 개발용 비밀번호 로그인이나 로그인 건너뛰기가 없습니다. 개발 Keycloak 클라이언트(`keycloak/realm-export.json`)의 리디렉션 주소는 `http://localhost:3000/*`만 등록되어 있고 `AUTH_URL`도 `http://localhost:3000`입니다. **그래서 3190으로 띄운 위키에서는 브라우저 로그인이 되지 않습니다.** 3190 서버는 API·MCP 용도로만 쓰세요(토큰 호출은 로그인 없이 동작).

사람이 화면을 보려면 같은 복사본 DB를 3000 포트로 띄웁니다. 3000을 쓰는 다른 서버가 없어야 합니다.

```bash
source scripts/wiki-llm-run/env.sh
( set -a && source "$WIKI_ENV_FILE" && set +a \
  && base="${DATABASE_URL%%\?*}" && export DATABASE_URL="${base%/*}/wiki_pages_llm_run" \
  && npx next dev -p 3000 )
```

`http://localhost:3000`에서 개발 Keycloak(`localhost:8080`, docker 컨테이너 `simple-wiki-keycloak-1`)으로 로그인합니다. 전역 관리자 `wiki-admin`이면 모든 스페이스를 볼 수 있습니다(개발 realm 계정은 `keycloak/realm-export.json`에 있음). 로그인하면 사용자 행이 복사본 DB에 만들어집니다. 이후 스페이스 `release-lab`의 **LLM Wiki** 탭을 엽니다. 3000 서버는 3190 서버와 같은 DB를 쓰므로 LLM이 쓴 내용이 바로 보입니다. 이 경로는 실제로 확인했습니다: 복사본 DB를 3000 포트로 띄우고 `wiki-admin`으로 로그인해 **LLM Wiki** 탭을 열었습니다.
