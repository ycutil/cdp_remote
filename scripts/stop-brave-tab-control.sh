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
PID_FILE="$REMOTE_HOME/gateway.pid"

if [[ ! -f "$PID_FILE" ]]; then
  echo "Brave 탭 게이트웨이 PID 파일이 없습니다."
  exit 0
fi

PID="$(cat "$PID_FILE")"
if kill -0 "$PID" >/dev/null 2>&1; then
  echo "Brave 탭 게이트웨이 중지 중. PID: $PID"
  kill "$PID" || true
else
  echo "PID $PID 프로세스가 실행 중이 아닙니다."
fi

rm -f "$PID_FILE"
