#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/brave-profiles.sh
source "$ROOT_DIR/scripts/lib/brave-profiles.sh"
load_root_env

stop_one() {
  load_profile "$1"

  if [[ ! -f "$PROFILE_PID_FILE" ]]; then
    echo "'$PROFILE_NAME' 프로필: PID 파일 없음"
    return 0
  fi

  PID="$(cat "$PROFILE_PID_FILE")"
  if kill -0 "$PID" >/dev/null 2>&1; then
    echo "'$PROFILE_NAME' 프로필 중지 중. PID: $PID"
    kill "$PID" || true
    for _ in {1..20}; do
      if ! kill -0 "$PID" >/dev/null 2>&1; then
        break
      fi
      sleep 0.2
    done
  else
    echo "'$PROFILE_NAME' 프로필: PID $PID 프로세스가 실행 중이 아닙니다"
  fi

  rm -f "$PROFILE_PID_FILE"
}

if [[ "${1:-}" == "--all" || -z "${1:-}" ]]; then
  for_each_profile stop_one
else
  stop_one "$1"
fi
