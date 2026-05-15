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
PID_FILE="$REMOTE_HOME/brave.pid"

echo "CDP 주소: http://$HOST:$PORT"

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if ps -p "$PID" >/dev/null 2>&1; then
    echo "프로세스: 실행 중, PID $PID"
  else
    echo "프로세스: PID 파일은 있지만 PID $PID 프로세스가 실행 중이 아닙니다"
  fi
else
  echo "프로세스: PID 파일 없음"
fi

if curl -fsS "http://$HOST:$PORT/json/version" >/dev/null 2>&1; then
  echo "CDP: 접속 가능"
  curl -fsS "http://$HOST:$PORT/json/version"
  echo
else
  echo "CDP: 접속 불가"
  exit 1
fi
