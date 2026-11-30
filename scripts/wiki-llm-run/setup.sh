#!/usr/bin/env bash
# 데모 DB 복사본을 만들고, 이 브랜치의 마이그레이션을 적용하고, 쓰기 토큰을 만든다.
#   setup.sh <복사본 DB 이름> [--recreate]
# 원본 데모 DB는 TEMPLATE으로만 쓰며 수정하지 않는다. 토큰 값은 출력하지 않는다.
set -euo pipefail

SRC_DB="wiki_llm_demo_20261126"
SPACE_KEY="release-lab"
AGENT_USER="release-lab-example-agent"
CONTAINER="simple-wiki-postgres-1"

DB="${1:-}"
RECREATE="${2:-}"
if [[ -z "$DB" || ( -n "$RECREATE" && "$RECREATE" != "--recreate" ) ]]; then
  echo "사용법: setup.sh <복사본 DB 이름> [--recreate]" >&2; exit 2
fi
case "$DB" in
  wiki|"$SRC_DB"|wiki_topic_cleanup_run) echo "거부: '$DB'는 건드리면 안 되는 DB입니다." >&2; exit 2 ;;
esac
if [[ ! "$DB" =~ ^[a-z][a-z0-9_]*$ ]]; then echo "DB 이름은 소문자·숫자·밑줄만 쓸 수 있습니다." >&2; exit 2; fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
cd "$ROOT"
source "$HERE/env.sh"
ENV_FILE="$WIKI_ENV_FILE"
echo "env 파일 확인: $ENV_FILE ($([ -s "$ENV_FILE" ] && echo 존재 || echo 비어 있음))"
RUN="$HERE/.run"
psql_() { docker exec "$CONTAINER" psql -U wiki -d postgres -qAt "$@"; }

exists="$(psql_ -c "SELECT 1 FROM pg_database WHERE datname = '$DB'")"
if [[ -n "$exists" ]]; then
  if [[ "$RECREATE" != "--recreate" ]]; then
    echo "거부: DB '$DB'가 이미 있습니다. 지우고 다시 만들려면 --recreate를 붙이세요." >&2; exit 1
  fi
  psql_ -c "DROP DATABASE \"$DB\" WITH (FORCE)"
fi

# TEMPLATE은 원본에 열린 연결이 없어야 한다.
psql_ -c "CREATE DATABASE \"$DB\" TEMPLATE \"$SRC_DB\""
echo "복사본 DB 생성: $DB (원본 $SRC_DB)"

set -a; source "$ENV_FILE"; set +a
base="${DATABASE_URL%%\?*}"
export DATABASE_URL="${base%/*}/$DB"

cd "$ROOT"
npx prisma migrate deploy >/dev/null
echo "마이그레이션 적용 완료"
(cd mcp-server && npm run build >/dev/null)
echo "MCP 서버 빌드 완료"

mkdir -p "$RUN"; chmod 700 "$RUN"
TOKEN_FILE="$RUN/token"
rm -f "$TOKEN_FILE"
umask 077
SPACE_KEY="$SPACE_KEY" AGENT_USER="$AGENT_USER" TOKEN_FILE="$TOKEN_FILE" node --input-type=module -e '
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
    userId: user.id, spaceId: space.id, name: "LLM Wiki 실행", readOnly: false,
    prefix: secret.slice(0, 12), tokenHash: createHash("sha256").update(secret).digest("hex"),
  } });
  writeFileSync(process.env.TOKEN_FILE, secret + "\n", { mode: 0o600 });
} finally { await db.$disconnect(); }
'
chmod 600 "$TOKEN_FILE"
echo "토큰 파일: $TOKEN_FILE (권한 0600, 값은 출력하지 않음)"

cat <<MSG

서버 시작 (저장소 루트에서, 각각 별도 터미널이나 백그라운드로):

  set -a && source "$ENV_FILE" && set +a && base="\${DATABASE_URL%%\\?*}" && export DATABASE_URL="\${base%/*}/$DB"
  npx next dev -p 3190
  WIKI_BASE_URL=http://localhost:3190 PORT=3334 node mcp-server/dist/http.js

자세한 시작·중지 방법과 브라우저 로그인은 $HERE/README.md 를 보세요.
MSG
