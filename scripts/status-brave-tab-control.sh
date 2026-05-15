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
HOST="${BRAVE_GATEWAY_HOST:-127.0.0.1}"
PORT="${BRAVE_GATEWAY_PORT:-8787}"
PID_FILE="$REMOTE_HOME/gateway.pid"
TOKEN_FILE="$REMOTE_HOME/gateway-token"

DISPLAY_HOST="$HOST"
if [[ "$HOST" == "0.0.0.0" ]]; then
  TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
  if [[ -n "$TAILSCALE_IP" ]]; then
    DISPLAY_HOST="$TAILSCALE_IP"
  fi
fi

echo "게이트웨이 주소: http://$DISPLAY_HOST:$PORT"

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if kill -0 "$PID" >/dev/null 2>&1; then
    echo "프로세스: 실행 중, PID $PID"
  else
    echo "프로세스: PID 파일은 있지만 PID $PID 상태를 확인할 수 없습니다"
  fi
else
  echo "프로세스: PID 파일 없음"
fi

if [[ -f "$TOKEN_FILE" ]]; then
  echo
  echo "원격 PC 접속:"
  echo "http://$DISPLAY_HOST:$PORT/?token=$(cat "$TOKEN_FILE")&stream=canvas&quality=66&fps=12&dpr=1"
  echo
  echo "맥에서만 여는 호스트 페이지(선택 사항):"
  echo "http://localhost:$PORT/host.html?token=$(cat "$TOKEN_FILE")&profile=multi"
  echo
  echo "관리 대시보드 상태: ./scripts/status-dashboard.sh"
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "포트: 열려 있음"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
else
  echo "포트: 닫혀 있음"
  exit 1
fi
