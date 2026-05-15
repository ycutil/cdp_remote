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

PID_FILE="$PROFILE_HOME/gateway.pid"
if [[ ! -f "$PID_FILE" ]]; then
  echo "'$PROFILE_NAME' 게이트웨이: PID 파일 없음"
  exit 0
fi

PID="$(cat "$PID_FILE")"
if kill -0 "$PID" >/dev/null 2>&1; then
  echo "'$PROFILE_NAME' 게이트웨이 중지 중. PID: $PID"
  kill "$PID" || true
else
  echo "'$PROFILE_NAME' 게이트웨이: PID $PID 프로세스가 실행 중이 아닙니다"
fi

rm -f "$PID_FILE"
