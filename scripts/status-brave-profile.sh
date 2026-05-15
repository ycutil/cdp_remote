#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/brave-profiles.sh
source "$ROOT_DIR/scripts/lib/brave-profiles.sh"
load_root_env

status_one() {
  load_profile "$1"
  echo "프로필: $PROFILE_NAME"
  echo "  CDP: $PROFILE_CDP_ORIGIN"
  echo "  게이트웨이 포트: ${PROFILE_GATEWAY_PORT:-비활성}"
  echo "  프록시: ${PROFILE_PROXY:-direct}"
  echo "  프로필 경로: $PROFILE_USER_DATA_DIR"

  if [[ -f "$PROFILE_PID_FILE" ]]; then
    PID="$(cat "$PROFILE_PID_FILE")"
    if kill -0 "$PID" >/dev/null 2>&1; then
      echo "  프로세스: 실행 중, PID $PID"
    else
      echo "  프로세스: PID 파일은 있지만 PID $PID 상태를 확인할 수 없습니다"
    fi
  else
    echo "  프로세스: PID 파일 없음"
  fi

  if lsof -nP -iTCP:"$PROFILE_CDP_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  포트: 열려 있음"
  else
    echo "  포트: 닫혀 있음"
  fi
}

if [[ -n "${1:-}" ]]; then
  status_one "$1"
else
  for_each_profile status_one
fi
