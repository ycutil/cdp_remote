#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

OVERRIDE_BRAVE_REMOTE_HOME="${BRAVE_REMOTE_HOME:-}"
OVERRIDE_BRAVE_CDP_ORIGIN="${BRAVE_CDP_ORIGIN:-}"
OVERRIDE_BRAVE_GATEWAY_HOST="${BRAVE_GATEWAY_HOST:-}"
OVERRIDE_BRAVE_GATEWAY_PORT="${BRAVE_GATEWAY_PORT:-}"
OVERRIDE_BRAVE_GATEWAY_LOG="${BRAVE_GATEWAY_LOG:-}"
OVERRIDE_BRAVE_GATEWAY_TOKEN="${BRAVE_GATEWAY_TOKEN:-}"
OVERRIDE_BRAVE_CANVAS_WEBRTC="${BRAVE_CANVAS_WEBRTC:-}"
OVERRIDE_BRAVE_CANVAS_STREAM_FPS="${BRAVE_CANVAS_STREAM_FPS:-}"
OVERRIDE_BRAVE_CANVAS_MAX_BITRATE="${BRAVE_CANVAS_MAX_BITRATE:-}"

if [[ -f "$ROOT_DIR/.env" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
fi

[[ -n "$OVERRIDE_BRAVE_REMOTE_HOME" ]] && BRAVE_REMOTE_HOME="$OVERRIDE_BRAVE_REMOTE_HOME"
[[ -n "$OVERRIDE_BRAVE_CDP_ORIGIN" ]] && BRAVE_CDP_ORIGIN="$OVERRIDE_BRAVE_CDP_ORIGIN"
[[ -n "$OVERRIDE_BRAVE_GATEWAY_HOST" ]] && BRAVE_GATEWAY_HOST="$OVERRIDE_BRAVE_GATEWAY_HOST"
[[ -n "$OVERRIDE_BRAVE_GATEWAY_PORT" ]] && BRAVE_GATEWAY_PORT="$OVERRIDE_BRAVE_GATEWAY_PORT"
[[ -n "$OVERRIDE_BRAVE_GATEWAY_LOG" ]] && BRAVE_GATEWAY_LOG="$OVERRIDE_BRAVE_GATEWAY_LOG"
[[ -n "$OVERRIDE_BRAVE_GATEWAY_TOKEN" ]] && BRAVE_GATEWAY_TOKEN="$OVERRIDE_BRAVE_GATEWAY_TOKEN"
[[ -n "$OVERRIDE_BRAVE_CANVAS_WEBRTC" ]] && BRAVE_CANVAS_WEBRTC="$OVERRIDE_BRAVE_CANVAS_WEBRTC"
[[ -n "$OVERRIDE_BRAVE_CANVAS_STREAM_FPS" ]] && BRAVE_CANVAS_STREAM_FPS="$OVERRIDE_BRAVE_CANVAS_STREAM_FPS"
[[ -n "$OVERRIDE_BRAVE_CANVAS_MAX_BITRATE" ]] && BRAVE_CANVAS_MAX_BITRATE="$OVERRIDE_BRAVE_CANVAS_MAX_BITRATE"

resolve_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$ROOT_DIR/$1" ;;
  esac
}

REMOTE_HOME="$(resolve_path "${BRAVE_REMOTE_HOME:-.brave-remote}")"
HOST="${BRAVE_GATEWAY_HOST:-127.0.0.1}"
PORT="${BRAVE_GATEWAY_PORT:-8787}"
CDP_ORIGIN="${BRAVE_CDP_ORIGIN:-http://${BRAVE_REMOTE_HOST:-127.0.0.1}:${BRAVE_REMOTE_PORT:-9222}}"
PID_FILE="$REMOTE_HOME/gateway.pid"
TOKEN_FILE="$REMOTE_HOME/gateway-token"
LOG_FILE="$(resolve_path "${BRAVE_GATEWAY_LOG:-$REMOTE_HOME/gateway.log}")"

mkdir -p "$REMOTE_HOME" "$(dirname "$LOG_FILE")"
REMOTE_HOME="$(cd "$REMOTE_HOME" && pwd)"
LOG_FILE="$(cd "$(dirname "$LOG_FILE")" && pwd)/$(basename "$LOG_FILE")"
PID_FILE="$REMOTE_HOME/gateway.pid"
TOKEN_FILE="$REMOTE_HOME/gateway-token"

DISPLAY_HOST="$HOST"
if [[ "$HOST" == "0.0.0.0" ]]; then
  TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
  if [[ -n "$TAILSCALE_IP" ]]; then
    DISPLAY_HOST="$TAILSCALE_IP"
  fi
fi

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if ps -p "$PID" >/dev/null 2>&1; then
    echo "Brave 탭 게이트웨이가 이미 실행 중입니다. PID: $PID"
    echo "접속 주소: http://$DISPLAY_HOST:$PORT/?token=$(cat "$TOKEN_FILE" 2>/dev/null || true)&stream=canvas&quality=66&fps=12&dpr=1"
    exit 0
  fi
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "$PORT 포트가 이미 사용 중입니다. 현재 사용 중인 프로세스:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
  exit 1
fi

if [[ -n "${BRAVE_GATEWAY_TOKEN:-}" ]]; then
  TOKEN="$BRAVE_GATEWAY_TOKEN"
elif [[ -f "$TOKEN_FILE" ]]; then
  TOKEN="$(cat "$TOKEN_FILE")"
else
  TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(18).toString("base64url"))')"
  printf '%s\n' "$TOKEN" > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi

echo "Brave 탭 게이트웨이 시작: http://$HOST:$PORT"
echo "로그: $LOG_FILE"

(
  cd "$ROOT_DIR"
  BRAVE_GATEWAY_TOKEN="$TOKEN" \
  BRAVE_PROFILE_NAME="${BRAVE_PROFILE_NAME:-default}" \
  BRAVE_GATEWAY_HOST="$HOST" \
  BRAVE_GATEWAY_PORT="$PORT" \
  BRAVE_CDP_ORIGIN="$CDP_ORIGIN" \
  BRAVE_VIEW_WIDTH="${BRAVE_VIEW_WIDTH:-1280}" \
  BRAVE_VIEW_HEIGHT="${BRAVE_VIEW_HEIGHT:-720}" \
  BRAVE_FRAME_QUALITY="${BRAVE_FRAME_QUALITY:-66}" \
  BRAVE_MAX_STREAM_WIDTH="${BRAVE_MAX_STREAM_WIDTH:-960}" \
  BRAVE_MAX_STREAM_HEIGHT="${BRAVE_MAX_STREAM_HEIGHT:-540}" \
  BRAVE_MAX_DEVICE_PIXEL_RATIO="${BRAVE_MAX_DEVICE_PIXEL_RATIO:-1}" \
  BRAVE_EVERY_NTH_FRAME="${BRAVE_EVERY_NTH_FRAME:-4}" \
  BRAVE_MIN_FRAME_INTERVAL_MS="${BRAVE_MIN_FRAME_INTERVAL_MS:-83}" \
  BRAVE_SYNC_VIEWPORT_TO_CLIENT="${BRAVE_SYNC_VIEWPORT_TO_CLIENT:-0}" \
  BRAVE_FORCE_PAGE_FIT="${BRAVE_FORCE_PAGE_FIT:-0}" \
  BRAVE_CANVAS_WEBRTC="${BRAVE_CANVAS_WEBRTC:-1}" \
  BRAVE_CANVAS_STREAM_FPS="${BRAVE_CANVAS_STREAM_FPS:-30}" \
  BRAVE_CANVAS_MAX_BITRATE="${BRAVE_CANVAS_MAX_BITRATE:-4000000}" \
  nohup node server/brave-only-gateway.mjs >"$LOG_FILE" 2>&1 &
  echo "$!" > "$PID_FILE"
)

sleep 0.5

PID="$(cat "$PID_FILE")"
if ! kill -0 "$PID" >/dev/null 2>&1; then
  echo "Brave 탭 게이트웨이 시작 실패" >&2
  if [[ -s "$LOG_FILE" ]]; then
    tail -n 40 "$LOG_FILE" >&2
  fi
  if [[ "$HOST" != "127.0.0.1" && "$HOST" != "localhost" && "$HOST" != "0.0.0.0" ]]; then
    echo >&2
    echo "힌트: $HOST 주소가 이 Mac에 할당되어 있어야 합니다." >&2
    echo "이 Mac에서 'tailscale ip -4'를 확인하거나, BRAVE_GATEWAY_HOST=0.0.0.0으로 두고 Mac의 Tailscale IP로 접속하세요." >&2
  fi
  rm -f "$PID_FILE"
  exit 1
fi

echo
echo "원격 PC 접속:"
echo "http://$DISPLAY_HOST:$PORT/?token=$TOKEN&stream=canvas&quality=66&fps=12&dpr=1"
echo
echo "맥에서만 여는 호스트 페이지(선택 사항):"
echo "http://localhost:$PORT/host.html?token=$TOKEN&profile=multi"
echo
echo "관리 대시보드는 별도 서버입니다. 실행: ./scripts/start-dashboard.sh"
if [[ "$HOST" == "127.0.0.1" || "$HOST" == "localhost" ]]; then
  echo "이 게이트웨이는 로컬 전용입니다. 외부 기기에서는 Tailscale 또는 터널이 필요합니다."
else
echo "여러 프로필을 쓸 때는 원격 PC에서 위 주소를 여세요."
fi
