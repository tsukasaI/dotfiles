#!/usr/bin/env bash
set -euo pipefail

# git exports GIT_DIR in a worktree's pre-push; the answer must come from the cwd alone.
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE

cwd=$(pwd -P)
absolute() {
  case "$2" in
    /*) printf '%s' "$2" ;;
    *) realpath -m -- "$1/$2" ;;
  esac
}

top=$cwd
while [ ! -e "$top/.git" ] && [ ! -L "$top/.git" ]; do
  [ -n "$top" ] || break
  top=${top%/*}
done

dotGit=$cwd/.git
if [ -d "$dotGit" ] && [ ! -L "$dotGit" ]; then
  # Not denied as a whole: the deny covers everything below it, and git
  # commit writes there.
  dotGit=""
fi

trusted=false
if [ -d "$top/.git" ] && [ ! -L "$top/.git" ]; then
  # Not rev-parse: sandboxed code can move .git/HEAD away, and the empty
  # answer would drop every deny built from these paths.
  common=$top/.git
  gitDir=$top/.git
  trusted=true
else
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  gitDir=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null || true)
  # Not trusted on rev-parse alone: a .git file planted in a subdirectory can
  # name any repository. That repository's own record points back, and this
  # sandbox cannot write it.
  if [ -f "$top/.git" ] && [ ! -L "$top/.git" ] && [ -n "$common" ] && [ -n "$gitDir" ]; then
    commonReal=$(realpath -m -- "$common")
    gitDirReal=$(realpath -m -- "$gitDir")
    topReal=$(realpath -m -- "$top")
    if [ "${gitDirReal%/*}" = "$commonReal/worktrees" ] && [ -f "$gitDir/gitdir" ]; then
      record=$(cat -- "$gitDir/gitdir" 2>/dev/null || true)
      if [ -n "$record" ] &&
        [ "$(realpath -m -- "$(absolute "$gitDir" "$record")")" = "$(realpath -m -- "$top/.git")" ]; then
        trusted=true
      fi
    elif [ "$gitDirReal" = "$commonReal" ] && [ -f "$common/config" ]; then
      tree=$(git config --file "$common/config" core.worktree 2>/dev/null || true)
      if [ -n "$tree" ] &&
        [ "$(realpath -m -- "$(absolute "$common" "$tree")")" = "$topReal" ]; then
        trusted=true
      fi
    fi
  fi
  if [ "$trusted" = false ] && [ -n "$common" ]; then
    echo "git-sandbox-paths: $top/.git does not match its repository's record; no extra write access to the git dir" >&2
  fi
fi

# Not a worktrees/* glob: srt pins a literal path's parents against rename,
# but only the fixed part of a glob, so a worktree's git dir could be swapped.
worktreeDirs=()
moduleDirs=()
gitFiles=("$dotGit")
if [ -n "$common" ]; then
  shopt -s globstar nullglob dotglob
  for d in "$common"/worktrees/*/; do
    d=${d%/}
    worktreeDirs+=("$d")
    if [ -f "$d/gitdir" ]; then gitFiles+=("$(absolute "$d" "$(<"$d/gitdir")")"); fi
  done
  # Found by config, not by objects or HEAD: config is denied, so sandboxed
  # code cannot move it to hide a submodule from the next run. Branches named
  # */config match too; skipping refs/ would miss a submodule named so.
  for f in "$common"/modules/**/config "$common"/worktrees/*/modules/**/config; do
    # A planted FIFO would hang git config.
    [ -f "$f" ] || continue
    d=${f%/config}
    moduleDirs+=("$d")
    tree=$(git config --file "$f" core.worktree 2>/dev/null || true)
    if [ -n "$tree" ]; then gitFiles+=("$(absolute "$d" "$tree")/.git"); fi
  done
  shopt -u globstar nullglob dotglob
fi

jq -n --arg common "$common" --arg gitDir "$gitDir" --argjson trusted "$trusted" \
  --argjson dotGits "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${gitFiles[@]}")" \
  --argjson worktrees "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${worktreeDirs[@]}")" \
  --argjson modules "$(jq -n '$ARGS.positional | map(select(. != ""))' --args -- "${moduleDirs[@]}")" \
  '{common: $common, gitDir: $gitDir, trusted: $trusted, dotGits: $dotGits, worktrees: $worktrees, modules: $modules}'
