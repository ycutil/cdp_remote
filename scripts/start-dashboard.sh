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

REMOTE_HOME="$(resolve_path "${BRAVE_REMOTE_HOME:-.brave-remote}")"
HOST="${BRAVE_DASHBOARD_HOST:-0.0.0.0}"
PORT="${BRAVE_DASHBOARD_PORT:-8790}"
LOG_FILE="$(resolve_path "${BRAVE_DASHBOARD_LOG:-$REMOTE_HOME/dashboard.log}")"
PID_FILE="$REMOTE_HOME/dashboard.pid"
TOKEN_FILE="$(resolve_path "${BRAVE_DASHBOARD_TOKEN_FILE:-$REMOTE_HOME/gateway-token}")"

mkdir -p "$REMOTE_HOME" "$(dirname "$LOG_FILE")" "$(dirname "$TOKEN_FILE")"
REMOTE_HOME="$(cd "$REMOTE_HOME" && pwd)"
LOG_FILE="$(cd "$(dirname "$LOG_FILE")" && pwd)/$(basename "$LOG_FILE")"
TOKEN_FILE="$(cd "$(dirname "$TOKEN_FILE")" && pwd)/$(basename "$TOKEN_FILE")"
PID_FILE="$REMOTE_HOME/dashboard.pid"

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if ps -p "$PID" >/dev/null 2>&1; then
    echo "관리 대시보드가 이미 실행 중입니다. PID: $PID"
    echo "대시보드:"
    echo "http://$HOST:$PORT/dashboard.html?token=$(cat "$TOKEN_FILE" 2>/dev/null || true)"
    exit 0
  fi
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "$PORT 포트가 이미 사용 중입니다. 현재 사용 중인 프로세스:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
  exit 1
fi

if [[ -n "${BRAVE_DASHBOARD_TOKEN:-}" ]]; then
  TOKEN="$BRAVE_DASHBOARD_TOKEN"
elif [[ -n "${BRAVE_GATEWAY_TOKEN:-}" ]]; then
  TOKEN="$BRAVE_GATEWAY_TOKEN"
elif [[ -f "$TOKEN_FILE" ]]; then
  TOKEN="$(cat "$TOKEN_FILE")"
else
  TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(18).toString("base64url"))')"
  printf '%s\n' "$TOKEN" > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi

echo "관리 대시보드 시작: http://$HOST:$PORT"
echo "로그: $LOG_FILE"

(
  cd "$ROOT_DIR"
  BRAVE_DASHBOARD_TOKEN="$TOKEN" \
  BRAVE_DASHBOARD_HOST="$HOST" \
  BRAVE_DASHBOARD_PORT="$PORT" \
  nohup node server/dashboard-server.mjs >"$LOG_FILE" 2>&1 &
  echo "$!" > "$PID_FILE"
)

sleep 0.5

PID="$(cat "$PID_FILE")"
if ! kill -0 "$PID" >/dev/null 2>&1; then
  echo "관리 대시보드 시작 실패" >&2
  if [[ -s "$LOG_FILE" ]]; then
    tail -n 40 "$LOG_FILE" >&2
  fi
  rm -f "$PID_FILE"
  exit 1
fi

DISPLAY_HOST="$HOST"
if [[ "$HOST" == "0.0.0.0" ]]; then
  TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
  if [[ -n "$TAILSCALE_IP" ]]; then
    DISPLAY_HOST="$TAILSCALE_IP"
  fi
fi

echo
echo "관리 대시보드:"
echo "http://$DISPLAY_HOST:$PORT/dashboard.html?token=$TOKEN"
echo
echo "이 대시보드는 8787/8788/8789 Brave 게이트웨이와 별도로 동작합니다."
