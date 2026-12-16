{ coreutils, git, jq, sandbox-runtime, writeShellApplication }:
writeShellApplication {
  name = "pi-bash-sandbox";
  runtimeInputs = [ coreutils git jq ];
  text = ''
    if [ "$#" -ne 0 ]; then
      echo "pi-bash-sandbox: takes no arguments; the command comes from PI_BASH_CMD" >&2
      exit 2
    fi
    if [ -z "''${PI_BASH_CMD+x}" ]; then
      echo "pi-bash-sandbox: PI_BASH_CMD is not set" >&2
      exit 2
    fi
    cmd=$PI_BASH_CMD
    unset PI_BASH_CMD

    tmp=$(realpath "''${TMPDIR:-/tmp}")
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
      top=''${top%/*}
    done

    dotGit=$cwd/.git
    if [ -d "$dotGit" ] && [ ! -L "$dotGit" ]; then
      # Not denied as a whole: the deny covers everything below it, and git
      # commit writes there.
      dotGit=""
    fi

    trusted=0
    if [ -d "$top/.git" ] && [ ! -L "$top/.git" ]; then
      # Not rev-parse: sandboxed code can move .git/HEAD away, and the empty
      # answer would drop every deny built from these paths.
      common=$top/.git
      gitDir=$top/.git
      trusted=1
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
        if [ "''${gitDirReal%/*}" = "$commonReal/worktrees" ] && [ -f "$gitDir/gitdir" ]; then
          record=$(cat -- "$gitDir/gitdir" 2>/dev/null || true)
          if [ -n "$record" ] &&
            [ "$(realpath -m -- "$(absolute "$gitDir" "$record")")" = "$(realpath -m -- "$top/.git")" ]; then
            trusted=1
          fi
        elif [ "$gitDirReal" = "$commonReal" ] && [ -f "$common/config" ]; then
          tree=$(git config --file "$common/config" core.worktree 2>/dev/null || true)
          if [ -n "$tree" ] &&
            [ "$(realpath -m -- "$(absolute "$common" "$tree")")" = "$topReal" ]; then
            trusted=1
          fi
        fi
      fi
      if [ "$trusted" = 0 ] && [ -n "$common" ]; then
        echo "pi-bash-sandbox: $top/.git does not match its repository's record; no extra write access to the git dir" >&2
      fi
    fi

    agent=''${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
    agentReal=$agent
    if [ -e "$agent" ]; then agentReal=$(realpath "$agent"); fi
    factory=$HOME/.local/bin/pi-factory
    factoryReal=$factory
    if [ -e "$factory" ]; then factoryReal=$(realpath "$factory"); fi

    # Not a worktrees/* glob: srt pins a literal path's parents against rename,
    # but only the fixed part of a glob, so a worktree's git dir could be swapped.
    worktreeDirs=()
    moduleDirs=()
    gitFiles=("$dotGit")
    if [ -n "$common" ]; then
      shopt -s globstar nullglob dotglob
      for d in "$common"/worktrees/*/; do
        d=''${d%/}
        worktreeDirs+=("$d")
        if [ -f "$d/gitdir" ]; then gitFiles+=("$(absolute "$d" "$(<"$d/gitdir")")"); fi
      done
      # Found by config, not by objects or HEAD: config is denied, so sandboxed
      # code cannot move it to hide a submodule from the next run. Branches named
      # */config match too; skipping refs/ would miss a submodule named so.
      for f in "$common"/modules/**/config "$common"/worktrees/*/modules/**/config; do
        # A planted FIFO would hang git config.
        [ -f "$f" ] || continue
        d=''${f%/config}
        moduleDirs+=("$d")
        tree=$(git config --file "$f" core.worktree 2>/dev/null || true)
        if [ -n "$tree" ]; then gitFiles+=("$(absolute "$d" "$tree")/.git"); fi
      done
      shopt -u globstar nullglob dotglob
    fi
    worktrees=$(jq -n '$ARGS.positional' --args -- "''${worktreeDirs[@]}")
    modules=$(jq -n '$ARGS.positional' --args -- "''${moduleDirs[@]}")
    dotGits=$(jq -n '$ARGS.positional' --args -- "''${gitFiles[@]}")
    home=$(realpath "$HOME")
    dropDot=0
    case "$cwd" in
      / | "$home") dropDot=1 ;;
      "$home"/.* | "$home"/.*/* | "$home"/Library | "$home"/Library/*) dropDot=1 ;;
    esac
    case "$home/" in
      "$cwd"/*) dropDot=1 ;;
    esac

    state=$HOME/.local/state/pi-bash-sandbox
    file=""
    tmpdir=""
    trap 'rm -rf -- ''${file:+"$file"} ''${tmpdir:+"$tmpdir"}' EXIT
    mkdir -p "$state"
    chmod 700 "$state"
    file=$(mktemp "$state/srt.XXXXXX")
    tmpdir=$(mktemp -d "$tmp/pi-bash-sandbox.XXXXXX")

    # srt sets the child's TMPDIR to this, or to /tmp/claude, which exists only
    # while a Claude Code session runs.
    export CLAUDE_CODE_TMPDIR
    CLAUDE_CODE_TMPDIR=$(realpath "$tmpdir")

    base=$(jq -n --arg tmp "$tmp" --arg common "$common" --arg uid "$(id -u)" \
      -f ${./prepush-sandbox/srt-settings.jq})
    jq -n --argjson base "$base" --slurpfile cs ${../claude-code/settings.json} \
      --arg agent "$agent" --arg agentReal "$agentReal" --arg factoryReal "$factoryReal" \
      --arg cwd "$cwd" --arg dropDot "$dropDot" \
      --arg common "$common" --arg gitDir "$gitDir" --arg trusted "$trusted" --argjson dotGits "$dotGits" \
      --argjson worktrees "$worktrees" --argjson modules "$modules" \
      -f ${./pi-bash-sandbox/srt-settings.jq} >"$file"
    chmod 444 "$file"

    status=0
    ${sandbox-runtime}/bin/srt --settings "$file" -c "$cmd" || status=$?
    exit "$status"
  '';
}
