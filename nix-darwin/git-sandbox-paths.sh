#!/usr/bin/env bash
set -euo pipefail

# git exports GIT_DIR in a worktree's pre-push; the grant must come from the
# cwd alone. The caller's value is kept only to deny that repository too.
callerGitDir=${GIT_DIR:-}
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE

cwd=$(pwd -P)
absolute() {
  case "$2" in
    /*) printf '%s' "$2" ;;
    *) realpath -m -- "$1/$2" ;;
  esac
}

# Sets resolvedCommon and resolvedGitDir. Not found by walking from the cwd:
# that falls through to an outer repository when this one is unusable.
resolve() {
  local out
  if ! out=$(GIT_DIR=$1 git rev-parse --path-format=absolute --git-common-dir --git-dir 2>/dev/null) ||
    [ "$(printf '%s\n' "$out" | wc -l)" -ne 2 ]; then
    echo "git-sandbox-paths: ${2:-$1} cannot be resolved to a git directory" >&2
    exit 1
  fi
  resolvedCommon=${out%%$'\n'*}
  resolvedGitDir=${out#*$'\n'}
  # On-disk names: pi-bash-sandbox compares the common dir by prefix, and git
  # keeps the case a .git file spells it in. Here, so that trust is decided on
  # the path that is printed.
  if ! resolvedCommon=$(cd -- "$resolvedCommon" && env pwd -P) ||
    ! resolvedGitDir=$(cd -- "$resolvedGitDir" && env pwd -P); then
    echo "git-sandbox-paths: ${2:-$1} cannot be resolved to a git directory" >&2
    exit 1
  fi
}

# A worktree-specific config overrides core.worktree, and sparse-checkout
# moves a submodule's value there. -f: a planted FIFO would hang git config.
coreWorktree() {
  local v=""
  if [ -f "$1/config.worktree" ] && [ -f "$1/config" ] &&
    [ "$(git config --file "$1/config" --type=bool extensions.worktreeConfig 2>/dev/null || true)" = true ]; then
    v=$(git config --file "$1/config.worktree" core.worktree 2>/dev/null || true)
  fi
  if [ -z "$v" ] && [ -f "$1/config" ]; then
    v=$(git config --file "$1/config" core.worktree 2>/dev/null || true)
  fi
  printf '%s' "$v"
}

gits=()
d=$cwd
while :; do
  if [ -e "$d/.git" ] || [ -L "$d/.git" ]; then gits+=("$d"); fi
  [ -n "$d" ] || break
  d=${d%/*}
done

dotGit=$cwd/.git
if [ -d "$dotGit" ] && [ ! -L "$dotGit" ]; then
  # Not denied as a whole: the deny covers everything below it, and git
  # commit writes there.
  dotGit=""
fi

common=""
gitDir=""
trusted=false
denyCommons=()

addDeny() {
  local c e
  [ -n "$1" ] || return 0
  # On-disk name first: only one spelling per directory is kept below, and a
  # deny spelled through a symlink matches nothing.
  c=$(cd -- "$1" && env pwd -P)
  if [ -n "$common" ] && [ "$c" -ef "$common" ]; then return 0; fi
  for e in "${denyCommons[@]}"; do
    if [ "$c" -ef "$e" ]; then return 0; fi
  done
  denyCommons+=("$c")
}

denyGitDirs=()
addDenyGitDir() {
  if [ "$1" -ef "$2" ] || [ "$1" -ef "$gitDir" ]; then return 0; fi
  denyGitDirs+=("$1")
}

gitFiles=("$dotGit")
# Only the dangerous files inside a directory are denied, so a repository
# that replaced the worktree or submodule there can still commit.
addDotGit() {
  if [ -d "$1" ] && [ ! -L "$1" ]; then
    addDeny "$1"
  else
    gitFiles+=("$1")
  fi
}

for top in "${gits[@]}"; do
  if [ -d "$top/.git" ] && [ ! -L "$top/.git" ]; then
    # Not rev-parse: sandboxed code can move .git/HEAD away, and the empty
    # answer would drop every deny built from these paths.
    c=$top/.git
    g=$top/.git
  else
    resolve "$top/.git"
    c=$resolvedCommon
    g=$resolvedGitDir
  fi

  if [ "$top" != "${gits[0]}" ]; then
    addDenyGitDir "$g" "$c"
    addDeny "$c"
    continue
  fi

  common=$c
  gitDir=$g
  if [ -d "$top/.git" ] && [ ! -L "$top/.git" ]; then
    trusted=true
    continue
  fi

  # Not trusted on rev-parse alone: a .git file planted in a subdirectory can
  # name any repository. That repository's own record points back, and this
  # invocation's sandbox cannot write it (one started elsewhere could have).
  # Directories are compared by inode, since a path can differ in case. Never
  # .git file against .git file: a hard link to another repository's would pass.
  if [ -f "$top/.git" ] && [ ! -L "$top/.git" ]; then
    commonReal=$(realpath -m -- "$common")
    gitDirReal=$(realpath -m -- "$gitDir")
    if [ "${gitDirReal%/*}" = "$commonReal/worktrees" ] && [ -f "$gitDir/gitdir" ]; then
      record=$(cat -- "$gitDir/gitdir" 2>/dev/null || true)
      if [ -n "$record" ]; then
        recorded=$(absolute "$gitDir" "$record")
        if [ "${recorded##*/}" = .git ] && [ "${recorded%/*}" -ef "$top" ]; then
          trusted=true
        fi
      fi
    elif [ "$gitDirReal" = "$commonReal" ]; then
      tree=$(coreWorktree "$common")
      if [ -n "$tree" ] && [ "$(absolute "$common" "$tree")" -ef "$top" ]; then
        trusted=true
      fi
    fi
  fi
  if [ "$trusted" = false ]; then
    echo "git-sandbox-paths: $top/.git does not match its repository's record; no extra write access to the git dir" >&2
  fi
done

if [ -n "$callerGitDir" ]; then
  case "$callerGitDir" in
    /*) resolve "$callerGitDir" "GIT_DIR=$callerGitDir" ;;
    *) resolve "$cwd/$callerGitDir" "GIT_DIR=$callerGitDir (relative, resolved from $cwd)" ;;
  esac
  addDenyGitDir "$resolvedGitDir" "$resolvedCommon"
  addDeny "$resolvedCommon"
fi

# Not a worktrees/* glob: srt pins a literal path's parents against rename,
# but only the fixed part of a glob, so a worktree's git dir could be swapped.
worktreeDirs=()
moduleDirs=()
scanWorktrees() {
  local d
  for d in "$1"/worktrees/*/; do
    d=${d%/}
    worktreeDirs+=("$d")
    if [ -f "$d/gitdir" ]; then addDotGit "$(absolute "$d" "$(<"$d/gitdir")")"; fi
  done
}
scanCommon() {
  local c=$1 d f tree
  scanWorktrees "$c"
  # Found by config, not by objects or HEAD: config is denied, so sandboxed
  # code cannot move it to hide a submodule from the next run. Branches named
  # */config match too; skipping refs/ would miss a submodule named so.
  for f in "$c"/modules/**/config "$c"/worktrees/*/modules/**/config; do
    [ -f "$f" ] || continue
    d=${f%/config}
    moduleDirs+=("$d")
    tree=$(coreWorktree "$d")
    if [ -n "$tree" ]; then addDotGit "$(absolute "$d" "$tree")/.git"; fi
    scanWorktrees "$d"
  done
}
shopt -s globstar nullglob dotglob
if [ -n "$common" ]; then scanCommon "$common"; fi
# Re-reads the length: scanning can append (a repository found where a
# worktree or submodule was). addDeny's -ef check keeps it finite.
for ((i = 0; i < ${#denyCommons[@]}; i++)); do scanCommon "${denyCommons[i]}"; done
shopt -u globstar nullglob dotglob

jq -n --arg common "$common" --arg gitDir "$gitDir" --argjson trusted "$trusted" \
  --argjson denyCommons "$(jq -n '$ARGS.positional' --args -- "${denyCommons[@]}")" \
  --argjson denyGitDirs "$(jq -n '$ARGS.positional' --args -- "${denyGitDirs[@]}")" \
  --argjson dotGits "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${gitFiles[@]}")" \
  --argjson worktrees "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${worktreeDirs[@]}")" \
  --argjson modules "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${moduleDirs[@]}")" \
  '{common: $common, gitDir: $gitDir, trusted: $trusted, denyCommons: $denyCommons, denyGitDirs: $denyGitDirs, dotGits: $dotGits, worktrees: $worktrees, modules: $modules}'
