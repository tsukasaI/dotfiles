#!/usr/bin/env bash

# -E: without it the ERR trap below does not fire inside functions, and a
# crash in check_path would exit with a non-2 status (= allow).
set -Eeuo pipefail

deny() {
  printf '[BLOCKED: %s] %s\n' "$1" "$2" >&2
  exit 2
}

# Fail closed: the non-2 status `set -e` exits with would read as allow.
trap 'deny "INTERNAL_ERROR" "guardrail hook crashed unexpectedly — failing closed"' ERR

INPUT=$(cat) || deny "INTERNAL_ERROR" "failed to read hook input — failing closed"
PATH_TYPE=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path | type' 2>/dev/null) \
  || deny "INTERNAL_ERROR" "hook input is not valid JSON — failing closed"
case "$PATH_TYPE" in
  string) FILE_PATH=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path') ;;
  null)   exit 0 ;;
  *)      deny "INTERNAL_ERROR" "tool_input.file_path is not a string — failing closed" ;;
esac
[[ -z "$FILE_PATH" ]] && exit 0

# Not normalized here: the suffix globs below would miss `hooks/./x`, `hooks//x`
# or `mod/../mod/x`, and realpath fails on files that don't exist yet (Write).
# Symlinks are resolved separately, below.
case "$FILE_PATH" in
  /*) ;;
  *) deny "PATH_FORM" "file_path must be absolute — failing closed" ;;
esac
case "$FILE_PATH/" in
  *//* | */./* | */../*) deny "PATH_FORM" "file_path must be normalized (no //, ./ or ../ segments) — failing closed" ;;
esac

# Case-insensitive throughout because APFS is: `.GITLEAKS.TOML` is the same
# file as `.gitleaks.toml`.
shopt -s nocasematch

# UTF-8 bytes of every character APFS treats as ASCII (U+00DF, U+017F, U+037E,
# U+1E9E, U+1FEF, U+212A, U+FB00 to U+FB06; all of Unicode tried on macOS 27.2).
# Not left to nocasematch: the globs below would miss most of these spellings.
ASCII_LOOKALIKES=(
  $'\xc3\x9f' $'\xc5\xbf' $'\xcd\xbe' $'\xe1\xba\x9e' $'\xe1\xbf\xaf' $'\xe2\x84\xaa'
  $'\xef\xac\x80' $'\xef\xac\x81' $'\xef\xac\x82' $'\xef\xac\x83' $'\xef\xac\x84' $'\xef\xac\x85' $'\xef\xac\x86'
)

check_spelling() {
  # Not the caller's locale: in UTF-8, nocasematch lowercases U+212A to k and
  # would deny every path with a k in it.
  local LC_ALL=C char
  for char in "${ASCII_LOOKALIKES[@]}"; do
    if [[ "$1" == *"$char"* ]]; then
      deny "PATH_FORM" "\"$1\" contains a character the file system treats as plain ASCII letters or punctuation. Use the ordinary spelling; if the file is really named this way, ask the user to make the change."
    fi
  done
}

check_path() {
  local path=$1 basename
  check_spelling "$path"
  basename=$(basename "$path")

  # Full path, not basename: same-named files in other projects stay editable.
  # Not all of claude-code/mod/: the band/pane modules stay editable by the
  # user's choice (#70). They also register tool.call hooks, so this is an
  # accepted risk, not a safe split.
  # lefthook config and .githooks/ match in any project: git push runs its
  # pre-push hooks outside the Bash sandbox.
  # Not settings.json: an edit to it gets a diff prompt from the
  # permissions.ask rule and Claude Code's protected-path check instead.
  # Not .claude/hooks/, though ~/.claude/hooks/herdr-agent-state.sh runs outside
  # the sandbox: the user chose to rely on that protected-path check alone
  # (#159). In auto, the defaultMode here, that means a classifier decides, not
  # a prompt; default and acceptEdits prompt, bypassPermissions allows the edit.
  # pi runs this script too and has no such check, so its file-guard.ts blocks
  # the edit instead.
  # Not the guards nix-darwin/claude-guards.nix copies into the store (this
  # hook, slop-guard, agent-browser-guard, shguard config.toml, agent-guard):
  # the repo copies run only after the user's darwin-rebuild switch.
  # save-transcript.ts and lib/ still run from the repo, outside the sandbox.
  # The dotfiles/pi rows repeat for session worktrees (.claude/worktrees/<n>/):
  # a change made there reaches the live repo on merge and pull, with no
  # other prompt on the way. The claude-code/ suffix rows already match there.
  case "$path" in
    */claude-code/hooks/save-transcript.ts | \
    */claude-code/mod/hooks/rule-guards.ts | \
    */claude-code/mod/hooks/shell-canon.ts | \
    */claude-code/mod/hooks/register.tsx | \
    */claude-code/mod/hooks/hooks.json | \
    */claude-code/mod/.claude-plugin/* | \
    */claude-code/lib/* | \
    */claude-code/statusline.ts | \
    */claude-code/skills/ja-lint/scripts/* | \
    */.claude/skills/ja-lint/scripts/* | \
    */engineer/ops/scripts/check_career_consistency.py | \
    */dotfiles/pi/pi-container | \
    */dotfiles/pi/Dockerfile.pi | \
    */dotfiles/pi/settings.json | \
    */dotfiles/pi/extensions/file-guard.ts | \
    */dotfiles/pi/extensions/shguard.ts | \
    */dotfiles/pi/extensions/style-guards.ts | \
    */dotfiles/.claude/worktrees/*/pi/pi-container | \
    */dotfiles/.claude/worktrees/*/pi/Dockerfile.pi | \
    */dotfiles/.claude/worktrees/*/pi/settings.json | \
    */dotfiles/.claude/worktrees/*/pi/extensions/file-guard.ts | \
    */dotfiles/.claude/worktrees/*/pi/extensions/shguard.ts | \
    */dotfiles/.claude/worktrees/*/pi/extensions/style-guards.ts | \
    */lefthook.* | */lefthook-local.* | */.lefthook* | \
    */.githooks/*)
      deny "GUARDRAIL_PROTECTION" "\"$basename\" defines the PreToolUse guardrails and must not be edited by Claude.
Ask the user to apply the change manually."
      ;;
  esac

  case "$path" in
    */.gitleaks.toml | */.gitleaksignore | \
    */claude-code/gitleaks/* | */.config/gitleaks/*)
      deny "SECRET_SCAN_PROTECTION" "\"$basename\" configures gitleaks and must not be edited by Claude.
Ask the user to apply the change manually; a real leaked credential is rotated, never allowlisted."
      ;;
  esac

  case "$basename" in
    *.lock | package-lock.json | npm-shrinkwrap.json | pnpm-lock.yaml | bun.lockb | go.sum | \
    go.work.sum | lazy-lock.json | .terraform.lock.hcl | Package.resolved | gradle.lockfile)
      deny "LOCKFILE_PROTECTION" "\"$basename\" is tool-generated; run the tool instead of editing it directly (e.g. npm install, cargo build, go mod tidy). If no tool generates this file, or you cannot run the tool (nix flake lock), ask the user to make the change."
      ;;
  esac
}

# Resolve symlinks in the nearest existing ancestor and re-append the not-yet-
# existing tail, so a Write through a symlinked dir or file is judged by where
# it lands. Not `realpath` on the whole path: it fails for files Write is about
# to create. A dangling symlink is denied rather than resolved, since writing
# through it creates its target.
resolve_path() {
  local probe=$1 tail="" real
  while [[ ! -e "$probe" ]]; do
    [[ -L "$probe" ]] && deny "SYMLINK" "\"$probe\" is a dangling symlink — failing closed"
    tail="/${probe##*/}$tail"
    probe=${probe%/*}
    [[ -z "$probe" ]] && probe=/
  done
  command -v realpath >/dev/null 2>&1 || deny "INTERNAL_ERROR" "realpath not found — failing closed"
  real=$(realpath "$probe") || deny "INTERNAL_ERROR" "realpath failed — failing closed"
  [[ "$real" == / ]] && real=""
  printf '%s%s\n' "$real" "$tail"
}

check_path "$FILE_PATH"
RESOLVED=$(resolve_path "$FILE_PATH") || exit 2
if [[ "$RESOLVED" != "$FILE_PATH" ]]; then
  check_path "$RESOLVED"
fi

exit 0
