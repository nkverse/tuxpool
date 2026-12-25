#!/bin/sh
# Write a relay SSH key passed through env to a private file, or keep a mounted
# key path, then exec the Runner process. Never echo the key or its contents.
set -eu

key_value="${TUXPOOL_RELAY_SSH_KEY:-}"
if [ -n "$key_value" ]; then
  key_path="${TUXPOOL_RELAY_KEY_PATH:-/run/tuxpool/relay_key}"
  key_dir="$(dirname "$key_path")"
  mkdir -p "$key_dir"
  chmod 700 "$key_dir" 2>/dev/null || true
  umask 077
  printf '%s\n' "$key_value" > "$key_path"
  chmod 600 "$key_path"
  export TUXPOOL_RELAY_KEY_PATH="$key_path"
  unset TUXPOOL_RELAY_SSH_KEY
else
  unset TUXPOOL_RELAY_SSH_KEY 2>/dev/null || true
fi

if [ -n "${TUXPOOL_RELAY_KEY_PATH:-}" ] && [ -f "$TUXPOOL_RELAY_KEY_PATH" ]; then
  chmod 600 "$TUXPOOL_RELAY_KEY_PATH" 2>/dev/null || true
fi

exec "$@"
