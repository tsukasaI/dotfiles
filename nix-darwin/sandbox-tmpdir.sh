#!/usr/bin/env bash
set -euo pipefail

refuse() {
  echo "sandbox-tmpdir: $1" >&2
  exit 1
}

base=${TMPDIR:-}
if [ -z "$base" ]; then
  base=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR)
fi

case "$base" in
  /*) ;;
  *) refuse "TMPDIR is not an absolute path: $base" ;;
esac
case "$base" in
  *$'\n'*) refuse "TMPDIR contains a newline" ;;
esac

lexical=$(realpath -ms -- "$base")
real=$(realpath -e -- "$base") || refuse "TMPDIR cannot be resolved: $base"
[ -d "$real" ] || refuse "TMPDIR is not a directory: $base"

if [ "$real" != "$lexical" ]; then
  case "$lexical" in
    /tmp | /tmp/* | /var | /var/*)
      [ "$real" = "/private$lexical" ] || refuse "TMPDIR goes through a symbolic link: $base resolves to $real; set TMPDIR to its real path"
      ;;
    *) refuse "TMPDIR goes through a symbolic link: $base resolves to $real; set TMPDIR to its real path" ;;
  esac
fi

printf '%s\n' "$real"
