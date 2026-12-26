#!/bin/bash

set -euo pipefail

die() { echo "create-auth: $*" >&2; exit 1; }

file="$HOME/.pi/agent/auth.json"
[[ "${USER:-}" =~ ^[A-Za-z0-9._-]+$ ]] || die "unexpected \$USER"
if [[ -e "$file" || -L "$file" ]]; then
  die "$file exists; not overwriting. If it holds only {}, pi wrote it when it started without a key: delete it and run this again"
fi

json="$(jq -n --arg user "$USER" \
  '{anthropic: {type: "api_key", key: "!/usr/bin/security find-generic-password -a \($user) -s claude-factory -w"}}')"

umask 077
mkdir -p "$(dirname "$file")"
set -o noclobber
printf '%s\n' "$json" > "$file"
echo "created $file; it names the Keychain item and holds no key"
