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
PROFILE_DIR="$(resolve_path "${BRAVE_REMOTE_PROFILE:-$REMOTE_HOME/profile}")"
PID_FILE="$REMOTE_HOME/brave.pid"

if [[ -d "$REMOTE_HOME" ]]; then
  REMOTE_HOME="$(cd "$REMOTE_HOME" && pwd)"
  PID_FILE="$REMOTE_HOME/brave.pid"
fi

if [[ -d "$PROFILE_DIR" ]]; then
  PROFILE_DIR="$(cd "$PROFILE_DIR" && pwd)"
fi

stopped=0

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if ps -p "$PID" >/dev/null 2>&1; then
    echo "Brave 중지 중. PID: $PID"
    kill "$PID" || true
    stopped=1
  fi
  rm -f "$PID_FILE"
fi

if pgrep -f -- "--user-data-dir=$PROFILE_DIR" >/dev/null 2>&1; then
  echo "프로필에 남아 있는 Brave 프로세스 중지: $PROFILE_DIR"
  pkill -f -- "--user-data-dir=$PROFILE_DIR" || true
  stopped=1
fi

if [[ "$stopped" -eq 0 ]]; then
  echo "Brave CDP 프로세스를 찾지 못했습니다."
else
  echo "중지 완료"
fi
