#!/usr/bin/env bash
# PreToolUse hook: blocks Edit/Write to the guardrail files, secret-scan
# config, and package-manager lockfiles.
# exit 0 -> allow, exit 2 -> block (stderr is fed back to the model as the reason)

# -E: without it the ERR trap below does not fire inside functions, and a
# crash in check_path would exit with a non-2 status (= allow).
set -Eeuo pipefail

deny() {
  printf '[BLOCKED: %s] %s\n' "$1" "$2" >&2
  exit 2
}

# Fail closed (#32-class): unhandled failures must exit 2 (block), not the
# non-2 status `set -e` produces, which the harness treats as allow.
trap 'deny "INTERNAL_ERROR" "guardrail hook crashed unexpectedly — failing closed"' ERR

INPUT=$(cat) || deny "INTERNAL_ERROR" "failed to read hook input — failing closed"
PATH_TYPE=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path | type' 2>/dev/null) \
  || deny "INTERNAL_ERROR" "hook input is not valid JSON — failing closed"
case "$PATH_TYPE" in
  string) FILE_PATH=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path') ;;
  null)   exit 0 ;;  # payload has no file_path field — nothing to check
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

# Package-manager lockfiles: tool-generated, hand-edits drift from what the
# tool would produce and get silently clobbered on the next install —
# regenerate via the tool that owns the file instead.
LOCKFILES=(
  'package-lock.json'
  'pnpm-lock.yaml'
  'yarn.lock'
  'bun.lock'
  'bun.lockb'
  'Cargo.lock'
  'go.sum'
)

check_path() {
  local path=$1 basename pattern
  basename=$(basename "$path")

  # Guardrail self-protection (#34, #70): the files that define these guardrails
  # must not be editable by the agent they police — otherwise a single Edit
  # can disarm every rule. Matched on the full path (not basename) so
  # same-named files in other projects stay editable. Both path forms are
  # covered: the repo path (claude-code/hooks/) and the deployed symlink path
  # (.claude/hooks/). Changing these files is a manual, human action.
  # Not all of claude-code/mod/: the band/pane modules stay editable by the
  # user's choice (#70). They also register tool.call hooks, so this is an
  # accepted risk, not a safe split.
  # Exception to full-path matching: lefthook config in any project (every
  # name/extension lefthook reads, plus its .lefthook*/ dirs) and .githooks/
  # dirs, because git push runs its pre-push hooks outside the Bash sandbox.
  case "$path" in
    */.claude/hooks/block-config-edit.sh | \
    */claude-code/hooks/* | \
    */claude-code/mod/hooks/rule-guards.ts | \
    */claude-code/mod/hooks/shell-canon.ts | \
    */claude-code/mod/hooks/register.tsx | \
    */claude-code/mod/hooks/hooks.json | \
    */claude-code/mod/.claude-plugin/* | \
    */claude-code/lib/* | \
    */claude-code/statusline.ts | \
    */claude-code/settings.json | \
    */.claude/settings.json | \
    */.claude/settings.local.json | \
    */claude-code/shguard/config.toml | \
    */claude-code/skills/ja-lint/scripts/* | \
    */.claude/skills/ja-lint/scripts/* | \
    */engineer/ops/scripts/check_career_consistency.py | \
    */.claude/shguard/config.toml | \
    */.config/shguard/config.toml | \
    */dotfiles/pi/pi-factory | \
    */dotfiles/pi/Dockerfile.pi | \
    */dotfiles/pi/settings.json | \
    */dotfiles/pi/extensions/file-guard.ts | \
    */dotfiles/pi/extensions/shguard.ts | \
    */dotfiles/pi/extensions/style-guards.ts | \
    */lefthook.* | */lefthook-local.* | */.lefthook* | \
    */.githooks/*)
      printf '[BLOCKED: GUARDRAIL_PROTECTION] "%s" defines the PreToolUse guardrails and must not be edited by Claude.\nAsk the user to apply the change manually (for shguard config.toml and this hook, the hooks-guardrails skill has the procedure).\n' "$basename" >&2
      exit 2
      ;;
  esac

  # Secret scanning in any project, plus the central config every lefthook
  # passes with --config: an allowlist entry here hides a leaked credential.
  case "$path" in
    */.gitleaks.toml | */.gitleaksignore | \
    */claude-code/gitleaks/* | */.config/gitleaks/*)
      printf '[BLOCKED: SECRET_SCAN_PROTECTION] "%s" configures gitleaks and must not be edited by Claude.\nAsk the user to apply the change manually; a real leaked credential is rotated, never allowlisted.\n' "$basename" >&2
      exit 2
      ;;
  esac

  for pattern in "${LOCKFILES[@]}"; do
    # shellcheck disable=SC2254
    case "$basename" in
      $pattern)
        printf '[BLOCKED: LOCKFILE_PROTECTION] "%s" is tool-generated; run the tool instead of editing it directly (e.g. npm install, cargo build, go mod tidy).\n' "$basename" >&2
        exit 2
        ;;
    esac
  done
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
