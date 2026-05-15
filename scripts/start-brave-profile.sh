#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/brave-profiles.sh
source "$ROOT_DIR/scripts/lib/brave-profiles.sh"
load_root_env

PROFILE="${1:-}"
if [[ -z "$PROFILE" ]]; then
  echo "사용법: $0 <프로필명>" >&2
  exit 1
fi

load_profile "$PROFILE"

BRAVE_BIN="${BRAVE_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"
if [[ ! -x "$BRAVE_BIN" ]]; then
  echo "Brave 실행 파일을 찾을 수 없습니다: $BRAVE_BIN" >&2
  exit 1
fi

mkdir -p "$PROFILE_HOME" "$PROFILE_USER_DATA_DIR"
PROFILE_HOME="$(cd "$PROFILE_HOME" && pwd)"
PROFILE_USER_DATA_DIR="$(cd "$PROFILE_USER_DATA_DIR" && pwd)"
PROFILE_LOG_FILE="$PROFILE_HOME/brave.log"
PROFILE_PID_FILE="$PROFILE_HOME/brave.pid"

if [[ -f "$PROFILE_PID_FILE" ]]; then
  PID="$(cat "$PROFILE_PID_FILE")"
  if kill -0 "$PID" >/dev/null 2>&1; then
    echo "'$PROFILE_NAME' 프로필은 이미 실행 중입니다. PID: $PID"
    echo "CDP: $PROFILE_CDP_ORIGIN"
    exit 0
  fi
fi

if lsof -nP -iTCP:"$PROFILE_CDP_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "$PROFILE_CDP_PORT 포트가 이미 사용 중입니다. 현재 사용 중인 프로세스:"
  lsof -nP -iTCP:"$PROFILE_CDP_PORT" -sTCP:LISTEN
  exit 1
fi

args=(
  "$BRAVE_BIN"
  "--user-data-dir=$PROFILE_USER_DATA_DIR"
  "--remote-debugging-address=$PROFILE_CDP_HOST"
  "--remote-debugging-port=$PROFILE_CDP_PORT"
  "--proxy-bypass-list=127.0.0.1;localhost;*.local;100.64.0.0/10"
  "--disable-background-timer-throttling"
  "--disable-backgrounding-occluded-windows"
  "--disable-renderer-backgrounding"
  "--disable-features=CalculateNativeWinOcclusion"
  "--no-first-run"
  "--no-default-browser-check"
)

case "$PROFILE_PROXY" in
  ""|"direct"|"none")
    args+=("--no-proxy-server")
    ;;
  *)
    args+=("--proxy-server=$PROFILE_PROXY")
    ;;
esac

if [[ -n "$PROFILE_START_URL" ]]; then
  args+=("$PROFILE_START_URL")
fi

echo "Brave 프로필 시작: $PROFILE_NAME"
echo "프로필 경로: $PROFILE_USER_DATA_DIR"
echo "CDP: $PROFILE_CDP_ORIGIN"
echo "프록시: ${PROFILE_PROXY:-direct}"
echo "로그: $PROFILE_LOG_FILE"

nohup "${args[@]}" >"$PROFILE_LOG_FILE" 2>&1 &
echo "$!" > "$PROFILE_PID_FILE"

for _ in {1..30}; do
  if curl -fsS "$PROFILE_CDP_ORIGIN/json/version" >/dev/null 2>&1; then
    echo "준비 완료: $PROFILE_CDP_ORIGIN/json/version"
    exit 0
  fi
  sleep 1
done

echo "Brave는 시작됐지만 30초 안에 CDP가 응답하지 않았습니다." >&2
echo "로그 확인: $PROFILE_LOG_FILE" >&2
exit 1
