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

if [[ -z "$PROFILE_GATEWAY_PORT" ]]; then
  echo "'$PROFILE_NAME' 프로필에 gateway_port가 설정되어 있지 않습니다." >&2
  exit 1
fi

BRAVE_REMOTE_HOME="$PROFILE_HOME" \
BRAVE_PROFILE_NAME="$PROFILE_NAME" \
BRAVE_CDP_ORIGIN="$PROFILE_CDP_ORIGIN" \
BRAVE_GATEWAY_PORT="$PROFILE_GATEWAY_PORT" \
BRAVE_GATEWAY_LOG="$PROFILE_GATEWAY_LOG_FILE" \
"$ROOT_DIR/scripts/start-brave-tab-control.sh"
