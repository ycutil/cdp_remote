#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

PROFILE="${1:-}"
if [[ -z "$PROFILE" ]]; then
  echo "사용법: $0 <프로필명>" >&2
  exit 1
fi

"$ROOT_DIR/scripts/start-brave-profile.sh" "$PROFILE"
"$ROOT_DIR/scripts/start-brave-profile-gateway.sh" "$PROFILE"
