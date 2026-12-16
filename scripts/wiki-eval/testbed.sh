#!/usr/bin/env bash
# 위키 답변 측정의 시험대를 만든다.
#   testbed.sh create <복사본 DB 이름> [--recreate]
#     원본 DB를 복사하고, 이 브랜치의 마이그레이션을 적용하고, MCP 서버를 빌드하고,
#     release-lab 스페이스 한정 읽기 전용 토큰을 만든다.
#   testbed.sh stale <복사본 DB 이름>
#     두 서버가 떠 있을 때, 위키 페이지가 인용한 원문 세 개를 고쳐 '뒤처진 위키'를 만든다.
# 원본 DB는 pg_dump로 읽기만 한다. 쓰기는 이 스크립트가 만든(표시를 단) 복사본 DB에만 한다.
# 토큰 값과 env 파일의 값은 출력하지 않는다.
set -euo pipefail

SRC_DB="${EVAL_SRC_DB:-wiki_pages_llm_run2}"
SPACE_KEY="release-lab"
AGENT_USER="release-lab-example-agent"
CONTAINER="simple-wiki-postgres-1"
MARKER="wiki-eval testbed"
READ_TOKEN_NAME="위키 측정(읽기 전용)"
STALE_TOKEN_NAME="위키 측정 시험대(임시 쓰기)"
MCP_URL="${WIKI_MCP_URL:-http://localhost:3336/mcp}"

usage() {
  echo "사용법: testbed.sh create <복사본 DB 이름> [--recreate]" >&2
  echo "        testbed.sh stale <복사본 DB 이름>" >&2
  exit 2
}

# --- 이름 검사: docker를 부르기 전에 끝낸다 ---
CMD="${1:-}"
DB="${2:-}"
RECREATE=""
case "$CMD" in
  create)
    [[ $# -eq 2 || ( $# -eq 3 && "$3" == "--recreate" ) ]] || usage
    RECREATE="${3:-}" ;;
  stale)
    [[ $# -eq 2 ]] || usage ;;
  *) usage ;;
esac
if [[ ! "$SRC_DB" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "원본 DB 이름(EVAL_SRC_DB)은 소문자로 시작하고 소문자·숫자·밑줄만 쓸 수 있습니다." >&2; exit 2
fi
if [[ ! "$DB" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "DB 이름은 소문자로 시작하고 소문자·숫자·밑줄만 쓸 수 있습니다." >&2; exit 2
fi
case "$DB" in
  wiki|wiki_llm_demo_20261126|wiki_pages_llm_run|wiki_pages_llm_run2|wiki_topic_cleanup_run|"$SRC_DB")
    echo "거부: '$DB'는 건드리면 안 되는 DB입니다." >&2; exit 2 ;;
esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/wiki-llm-run/env.sh"
ENV_FILE="$WIKI_ENV_FILE"
RUN="$HERE/.run"
TOKEN_FILE="$RUN/token"
STALE_TOKEN_FILE="$RUN/token.stale"
STALE_LOG="$RUN/stale-calls.jsonl"

psql_() { docker exec "$CONTAINER" psql -U wiki -d postgres -qAt -v ON_ERROR_STOP=1 "$@"; }
psql_db() { docker exec "$CONTAINER" psql -U wiki -d "$DB" -qAt -v ON_ERROR_STOP=1 "$@"; }
# docker나 psql이 실패하면 '없음'으로 넘기지 않고 멈춘다(if 조건 안에서는 set -e가 꺼지므로 직접 exit).
db_exists() {
  local r
  r="$(psql_ -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" || { echo "DB 목록을 읽지 못했습니다." >&2; exit 1; }
  [[ -n "$r" ]]
}
db_marker() { psql_ -c "SELECT coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = '$DB'"; }

# env 파일에서 DATABASE_URL만 읽어(하위 셸에서 읽으므로 다른 변수는 이 스크립트에 들어오지 않는다)
# 복사본 DB를 가리키게 바꾼다. 값은 출력하지 않는다.
use_copy_database_url() {
  local url base
  url="$(set -a; source "$ENV_FILE" >/dev/null; printf '%s' "${DATABASE_URL:-}")"
  base="${url%%\?*}"
  export DATABASE_URL="${base%/*}/$DB"
}
# Prisma를 여는 명령 바로 앞에서 부른다. DATABASE_URL이 복사본 DB가 아니면 멈춘다.
assert_copy_database_url() {
  local base="${DATABASE_URL:-}"
  base="${base%%\?*}"
  if [[ "$base" != postgres*://*/"$DB" ]]; then
    echo "중단: DATABASE_URL이 복사본 DB '$DB'를 가리키지 않습니다." >&2; exit 1
  fi
}

# create의 EXIT trap: 실패로 끝나면 이 실행이 만든 DB만 지운다(CREATED는 CREATE DATABASE가 성공한 뒤에 선다).
CREATED=""
drop_on_failure() {
  local rc=$?
  if [[ $rc -ne 0 && -n "$CREATED" ]]; then
    echo "실패: 방금 만든 DB '$DB'를 지웁니다." >&2
    psql_ -c "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" || echo "DB '$DB'를 지우지 못했습니다. 직접 지우세요." >&2
  fi
  exit $rc
}

# stale의 EXIT trap: 임시 쓰기 토큰의 행(토큰 해시로 찾는다)과 파일을 지운다.
remove_stale_token() {
  local rc=$? hash="" n=""
  if [[ -f "$STALE_TOKEN_FILE" ]]; then
    hash="$(node -e '
const { createHash } = require("node:crypto");
const secret = require("node:fs").readFileSync(process.argv[1], "utf8").trim();
process.stdout.write(createHash("sha256").update(secret).digest("hex"));
' "$STALE_TOKEN_FILE")" || hash=""
    if [[ "$hash" =~ ^[0-9a-f]{64}$ ]] \
      && n="$(psql_db -c "WITH d AS (DELETE FROM \"ApiToken\" WHERE \"tokenHash\" = '$hash' RETURNING 1) SELECT count(*) FROM d")"; then
      echo "임시 쓰기 토큰 삭제: 행 ${n}개"
    else
      echo "임시 쓰기 토큰 행을 지우지 못했습니다. '$DB'의 ApiToken에서 이름 '$STALE_TOKEN_NAME'인 행을 직접 지우세요." >&2
      [[ $rc -ne 0 ]] || rc=1
    fi
    rm -f "$STALE_TOKEN_FILE"
  fi
  exit $rc
}

create() {
  echo "env 파일 확인: $ENV_FILE ($([ -s "$ENV_FILE" ] && echo 존재 || echo 비어 있음))"
  if ! db_exists "$SRC_DB"; then
    echo "원본 DB '$SRC_DB'가 없습니다." >&2; exit 1
  fi
  if db_exists "$DB"; then
    if [[ "$RECREATE" != "--recreate" ]]; then
      echo "거부: DB '$DB'가 이미 있습니다. 지우고 다시 만들려면 --recreate를 붙이세요." >&2; exit 1
    fi
    local marker
    marker="$(db_marker)"
    if [[ "$marker" != "$MARKER" ]]; then
      echo "거부: DB '$DB'는 이 스크립트가 만든 시험대가 아닙니다(표시 '$MARKER' 없음). 지우지 않습니다." >&2; exit 1
    fi
    psql_ -c "DROP DATABASE \"$DB\" WITH (FORCE)"
    echo "기존 시험대 DB 삭제: $DB"
  fi

  # CREATE DATABASE 뒤의 실패는 모두 방금 만든 DB를 지우고 끝낸다.
  trap drop_on_failure EXIT
  psql_ -c "CREATE DATABASE \"$DB\""
  CREATED=1
  psql_ -c "COMMENT ON DATABASE \"$DB\" IS '$MARKER'"
  echo "복사본 DB 생성: $DB (표시 '$MARKER')"

  # 원본은 pg_dump로 읽기만 한다. 파이프는 호스트 bash의 pipefail이 실패를 잡고,
  # 복원은 한 트랜잭션에서 첫 오류에 멈춘다.
  docker exec "$CONTAINER" pg_dump -U wiki -d "$SRC_DB" --no-owner --no-privileges \
    | docker exec -i "$CONTAINER" psql -U wiki -d "$DB" -q -v ON_ERROR_STOP=1 --single-transaction >/dev/null
  local src_pages copy_pages
  src_pages="$(docker exec "$CONTAINER" psql -U wiki -d "$SRC_DB" -qAt -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM "Page"')"
  copy_pages="$(psql_db -c 'SELECT count(*) FROM "Page"')"
  if [[ "$src_pages" != "$copy_pages" ]]; then
    echo "복사 확인 실패: Page 행 수가 다릅니다(원본 $src_pages, 복사본 $copy_pages)." >&2; exit 1
  fi
  echo "원본 $SRC_DB 복사 완료 (Page $copy_pages행)"

  use_copy_database_url
  assert_copy_database_url
  CHECKPOINT_DISABLE=1 npx --no-install prisma migrate deploy >/dev/null
  echo "마이그레이션 적용 완료"
  (cd mcp-server && npm run build >/dev/null)
  echo "MCP 서버 빌드 완료"

  mkdir -p "$RUN"; chmod 700 "$RUN"
  rm -f "$TOKEN_FILE"
  assert_copy_database_url
  (umask 077
  SPACE_KEY="$SPACE_KEY" AGENT_USER="$AGENT_USER" TOKEN_NAME="$READ_TOKEN_NAME" TOKEN_FILE="$TOKEN_FILE" node --input-type=module -e '
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
try {
  const space = await db.space.findUnique({ where: { key: process.env.SPACE_KEY } });
  const user = await db.user.findFirst({ where: { OR: [{ id: process.env.AGENT_USER }, { username: process.env.AGENT_USER }] } });
  if (!space || !user) throw new Error("스페이스 또는 사용자를 찾지 못했습니다.");
  const secret = "swk_" + randomBytes(32).toString("base64url");
  await db.apiToken.create({ data: {
    userId: user.id, spaceId: space.id, name: process.env.TOKEN_NAME, readOnly: true,
    prefix: secret.slice(0, 12), tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  writeFileSync(process.env.TOKEN_FILE, secret + "\n", { mode: 0o600 });
} finally { await db.$disconnect(); }
')
  chmod 600 "$TOKEN_FILE"
  echo "읽기 전용 토큰 파일: $TOKEN_FILE (권한 0600, 값은 출력하지 않음)"
  CREATED=""
  trap - EXIT

  cat <<MSG

서버 시작 (저장소 루트에서, 각각 별도 터미널이나 백그라운드로):

  set -a && source "$ENV_FILE" && set +a && base="\${DATABASE_URL%%\\?*}" && export DATABASE_URL="\${base%/*}/$DB"
  NEXT_TELEMETRY_DISABLED=1 npx next dev -p 3192
  WIKI_BASE_URL=http://localhost:3192 PORT=3336 node mcp-server/dist/http.js

eval.mjs에 줄 환경 변수:

  WIKI_MCP_URL=http://localhost:3336/mcp
  WIKI_MCP_TOKEN_FILE=$TOKEN_FILE

뒤처진 위키를 만들려면 두 서버를 띄운 뒤: scripts/wiki-eval/testbed.sh stale $DB
MSG
}

stale() {
  if ! db_exists "$DB"; then
    echo "DB '$DB'가 없습니다. 먼저 testbed.sh create $DB 를 실행하세요." >&2; exit 1
  fi
  local marker
  marker="$(db_marker)"
  if [[ "$marker" != "$MARKER" ]]; then
    echo "거부: DB '$DB'는 이 스크립트가 만든 시험대가 아닙니다(표시 '$MARKER' 없음)." >&2; exit 1
  fi

  # MCP 서버가 응답하는지 토큰을 만들기 전에 본다. localhost만 부른다.
  local wiki_url
  if ! wiki_url="$(node -e '
const u = new URL(process.argv[1]);
if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) { console.error("WIKI_MCP_URL은 localhost여야 합니다."); process.exit(1); }
fetch(new URL("/health", u), { signal: AbortSignal.timeout(5000) })
  .then((r) => r.json())
  .then((j) => { if (!j.ok) process.exit(1); console.log(j.wiki); })
  .catch(() => process.exit(1));
' "$MCP_URL")"; then
    echo "MCP 서버가 응답하지 않습니다($MCP_URL). 위키와 MCP 서버를 먼저 띄우세요." >&2; exit 1
  fi
  echo "MCP 서버 응답: $MCP_URL (위키 $wiki_url)"

  # 임시 쓰기 토큰은 성공하든 실패하든 행과 파일을 지운다(remove_stale_token).
  trap remove_stale_token EXIT

  mkdir -p "$RUN"; chmod 700 "$RUN"
  use_copy_database_url
  assert_copy_database_url
  # 파일을 먼저 쓰고 행을 만든다: 행이 생겼다면 정리할 해시가 파일에 있다.
  (umask 077
  SPACE_KEY="$SPACE_KEY" AGENT_USER="$AGENT_USER" TOKEN_NAME="$STALE_TOKEN_NAME" TOKEN_FILE="$STALE_TOKEN_FILE" node --input-type=module -e '
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
try {
  const space = await db.space.findUnique({ where: { key: process.env.SPACE_KEY } });
  const user = await db.user.findFirst({ where: { OR: [{ id: process.env.AGENT_USER }, { username: process.env.AGENT_USER }] } });
  if (!space || !user) throw new Error("스페이스 또는 사용자를 찾지 못했습니다.");
  const secret = "swk_" + randomBytes(32).toString("base64url");
  writeFileSync(process.env.TOKEN_FILE, secret + "\n", { mode: 0o600 });
  await db.apiToken.create({ data: {
    userId: user.id, spaceId: space.id, name: process.env.TOKEN_NAME, readOnly: false,
    prefix: secret.slice(0, 12), tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
} finally { await db.$disconnect(); }
')
  echo "임시 쓰기 토큰 파일: $STALE_TOKEN_FILE (권한 0600, 값은 출력하지 않음)"

  # 인자 JSON은 Node가 만든다. 호출은 wiki-mcp.mjs를 거치고, 기록은 .run/stale-calls.jsonl에 남긴다.
  WIKI_MCP_URL="$MCP_URL" WIKI_MCP_TOKEN_FILE="$STALE_TOKEN_FILE" WIKI_MCP_LOG="$STALE_LOG" \
  SPACE_KEY="$SPACE_KEY" BRIDGE="$ROOT/scripts/wiki-llm-run/wiki-mcp.mjs" node --input-type=module -e '
import { execFileSync } from "node:child_process";
const EDITS = [
  {
    slug: "장애-예방-수정의-배포-예외",
    old_string: "오류 예산 잔량이 20% 미만이면 비필수 결제 변경은 보류하고 장애 완화 수정은 당직 검토 후 배포한다.",
    new_string: "오류 예산 잔량이 25% 미만이면 비필수 결제 변경은 보류하고 장애 완화 수정은 당직 검토 후 배포한다. 12월 15일 회의에서 보류 기준을 20%에서 25%로 올렸다.",
  },
  {
    slug: "고대비-모드의-결제-대기-상태-표시",
    old_string: "회전 아이콘 옆에 ‘승인 확인 중’이라는 문구를 표시한다.",
    new_string: "회전 아이콘 옆에 ‘결제를 확인하고 있습니다’라는 문구를 표시한다. 처음에는 ‘승인 확인 중’이었으나 12월 15일 점검에서 문구를 바꿨다.",
  },
  {
    slug: "결제-오류-요약의-초점-이동-기준-확정",
    old_string: "결제 양식에 오류가 하나면 해당 입력란으로, 둘 이상이면 오류 요약으로 초점을 이동한다.",
    new_string: "결제 양식에 오류가 둘 이하면 첫 오류 입력란으로, 셋 이상이면 오류 요약으로 초점을 이동한다. 12월 15일 재점검에서 기준을 하나/둘 이상에서 둘 이하/셋 이상으로 바꿨다.",
  },
];
const space = process.env.SPACE_KEY;
const call = (tool, args) => {
  try {
    return execFileSync(process.execPath, [process.env.BRIDGE, "call", tool], {
      input: JSON.stringify(args), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
    });
  } catch (e) {
    throw new Error(`${tool} 실패: ${String(e.stdout || e.message).trim()}`);
  }
};
const getPage = (slug) => JSON.parse(call("get_page", { space, slug }));
for (const e of EDITS) {
  if (getPage(e.slug).content.includes(e.new_string)) {
    console.log(`건너뜀(이미 고침): ${e.slug}`);
    continue;
  }
  call("replace_in_page", { space, slug: e.slug, old_string: e.old_string, new_string: e.new_string, expectedVersion: 1 });
  console.log(`고침: ${e.slug}`);
}
console.log("\n고친 문서의 현재 version:");
for (const e of EDITS) {
  const p = getPage(e.slug);
  console.log(`  ${p.slug}  version ${p.version}`);
}
'
}

# Ctrl-C나 종료 신호에도 EXIT trap(정리)이 돌게 한다.
trap 'exit 130' INT
trap 'exit 143' TERM
"$CMD"
