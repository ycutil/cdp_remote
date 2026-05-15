#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -f "$ROOT_DIR/.env" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
fi

resolve_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$ROOT_DIR/$1" ;;
  esac
}

PORT="${BRAVE_REMOTE_PORT:-9222}"
HOST="${BRAVE_REMOTE_HOST:-127.0.0.1}"
REMOTE_HOME="$(resolve_path "${BRAVE_REMOTE_HOME:-.brave-remote}")"
PROFILE_DIR="$(resolve_path "${BRAVE_REMOTE_PROFILE:-$REMOTE_HOME/profile}")"
LOG_FILE="$(resolve_path "${BRAVE_REMOTE_LOG:-$REMOTE_HOME/brave.log}")"
PID_FILE="$REMOTE_HOME/brave.pid"
BRAVE_BIN="${BRAVE_BIN:-/Applications/Brave Browser.app/Contents/MacOS/Brave Browser}"

if [[ ! -x "$BRAVE_BIN" ]]; then
  echo "Brave 실행 파일을 찾을 수 없습니다: $BRAVE_BIN" >&2
  exit 1
fi

mkdir -p "$REMOTE_HOME" "$PROFILE_DIR" "$(dirname "$LOG_FILE")"

REMOTE_HOME="$(cd "$REMOTE_HOME" && pwd)"
PROFILE_DIR="$(cd "$PROFILE_DIR" && pwd)"
LOG_FILE="$(cd "$(dirname "$LOG_FILE")" && pwd)/$(basename "$LOG_FILE")"
PID_FILE="$REMOTE_HOME/brave.pid"

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "$PORT 포트가 이미 사용 중입니다. 현재 사용 중인 프로세스:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
  exit 1
fi

echo "Brave CDP 시작: http://$HOST:$PORT"
echo "프로필: $PROFILE_DIR"
echo "로그: $LOG_FILE"

nohup "$BRAVE_BIN" \
  --user-data-dir="$PROFILE_DIR" \
  --remote-debugging-address="$HOST" \
  --remote-debugging-port="$PORT" \
  --proxy-bypass-list="127.0.0.1;localhost;*.local;100.64.0.0/10" \
  --disable-background-timer-throttling \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-features=CalculateNativeWinOcclusion \
  --no-first-run \
  --no-default-browser-check \
  >"$LOG_FILE" 2>&1 &

echo "$!" > "$PID_FILE"

for _ in {1..30}; do
  if curl -fsS "http://$HOST:$PORT/json/version" >/dev/null 2>&1; then
    echo "준비 완료: http://$HOST:$PORT/json/version"
    exit 0
  fi
  sleep 1
done

echo "Brave는 시작됐지만 30초 안에 CDP가 응답하지 않았습니다." >&2
echo "로그 확인: $LOG_FILE" >&2
exit 1
