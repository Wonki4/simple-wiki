# source로 읽어 WIKI_ENV_FILE을 정한다(bash·zsh 공용). 값은 읽지 않고 경로만 정한다.
# 우선순위: 이미 설정된 WIKI_ENV_FILE > <메인 체크아웃>/.env
# 워크트리에서는 .env가 메인 체크아웃에 있으므로 git의 common dir에서 메인 체크아웃 루트를 찾는다.
if [ -z "${WIKI_ENV_FILE:-}" ]; then
  _wiki_common="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || _wiki_common=""
  [ -n "$_wiki_common" ] && WIKI_ENV_FILE="$(dirname "$_wiki_common")/.env"
  unset _wiki_common
fi
if [ ! -f "${WIKI_ENV_FILE:-}" ]; then
  echo "env 파일을 찾지 못했습니다(${WIKI_ENV_FILE:-미확인}). WIKI_ENV_FILE에 .env 경로를 지정하세요." >&2
  return 1 2>/dev/null || exit 1
fi
export WIKI_ENV_FILE
