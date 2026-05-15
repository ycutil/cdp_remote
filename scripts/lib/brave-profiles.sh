#!/usr/bin/env bash

trim_value() {
  local value="$*"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

resolve_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$ROOT_DIR/$1" ;;
  esac
}

load_root_env() {
  if [[ -f "$ROOT_DIR/.env" ]]; then
    # shellcheck disable=SC1091
    source "$ROOT_DIR/.env"
  fi
}

profiles_config_path() {
  resolve_path "${BRAVE_PROFILES_CONFIG:-.brave-profiles}"
}

profiles_home_path() {
  local remote_home
  remote_home="$(resolve_path "${BRAVE_REMOTE_HOME:-.brave-remote}")"
  resolve_path "${BRAVE_PROFILES_HOME:-$remote_home/profiles}"
}

require_profiles_config() {
  local config_file
  config_file="$(profiles_config_path)"
  if [[ ! -f "$config_file" ]]; then
    echo "프로필 설정 파일을 찾을 수 없습니다: $config_file" >&2
    echo "생성 명령: cp .brave-profiles.example .brave-profiles" >&2
    exit 1
  fi
}

validate_profile_name() {
  if [[ ! "$1" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "잘못된 프로필명: $1" >&2
    echo "영문, 숫자, 점, 밑줄, 대시만 사용할 수 있습니다." >&2
    exit 1
  fi
}

for_each_profile() {
  require_profiles_config
  local config_file line name cdp_port gateway_port proxy start_url
  config_file="$(profiles_config_path)"

  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "${line//[[:space:]]/}" ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue

    IFS='|' read -r name cdp_port gateway_port proxy start_url _ <<< "$line"
    name="$(trim_value "$name")"
    cdp_port="$(trim_value "$cdp_port")"
    gateway_port="$(trim_value "$gateway_port")"
    proxy="$(trim_value "$proxy")"
    start_url="$(trim_value "$start_url")"
    [[ -z "$name" ]] && continue

    "$@" "$name" "$cdp_port" "$gateway_port" "$proxy" "$start_url"
  done < "$config_file"
}

load_profile() {
  require_profiles_config
  local target="$1"
  local config_file line name cdp_port gateway_port proxy start_url
  config_file="$(profiles_config_path)"

  validate_profile_name "$target"

  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "${line//[[:space:]]/}" ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue

    IFS='|' read -r name cdp_port gateway_port proxy start_url _ <<< "$line"
    name="$(trim_value "$name")"
    [[ "$name" != "$target" ]] && continue

    PROFILE_NAME="$name"
    PROFILE_CDP_PORT="$(trim_value "$cdp_port")"
    PROFILE_GATEWAY_PORT="$(trim_value "$gateway_port")"
    PROFILE_PROXY="$(trim_value "$proxy")"
    PROFILE_START_URL="$(trim_value "$start_url")"

    if [[ -z "$PROFILE_CDP_PORT" ]]; then
      echo "'$PROFILE_NAME' 프로필에 cdp_port가 없습니다." >&2
      exit 1
    fi

    PROFILE_CDP_HOST="${BRAVE_PROFILES_CDP_HOST:-127.0.0.1}"
    PROFILE_HOME="$(profiles_home_path)/$PROFILE_NAME"
    PROFILE_USER_DATA_DIR="$PROFILE_HOME/user-data"
    PROFILE_LOG_FILE="$PROFILE_HOME/brave.log"
    PROFILE_PID_FILE="$PROFILE_HOME/brave.pid"
    PROFILE_GATEWAY_LOG_FILE="$PROFILE_HOME/gateway.log"
    PROFILE_CDP_ORIGIN="http://$PROFILE_CDP_HOST:$PROFILE_CDP_PORT"
    return 0
  done < "$config_file"

  echo "프로필을 찾을 수 없습니다: $target" >&2
  exit 1
}

profile_display_url_host() {
  local host="$1"
  if [[ "$host" == "0.0.0.0" ]]; then
    local tailscale_ip
    tailscale_ip="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
    if [[ -n "$tailscale_ip" ]]; then
      printf '%s\n' "$tailscale_ip"
      return
    fi
  fi

  printf '%s\n' "$host"
}
