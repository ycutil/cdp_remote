#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/brave-profiles.sh
source "$ROOT_DIR/scripts/lib/brave-profiles.sh"
load_root_env

start_one() {
  "$ROOT_DIR/scripts/start-brave-profile-stack.sh" "$1"
}

for_each_profile start_one
