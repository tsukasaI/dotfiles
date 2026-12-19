{ callPackage, coreutils, git, jq, lib, sandbox-runtime, writeShellApplication }:
let
  gitSandboxPaths = callPackage ./git-sandbox-paths.nix { };
  sandboxTmpdir = callPackage ./sandbox-tmpdir.nix { };
in
writeShellApplication {
  name = "pi-bash-sandbox";
  text = ''
    # Not runtimeInputs: it changes PATH before this text runs, and the
    # wrapped command has to get the caller's own PATH.
    callerPath=$PATH
    PATH=${lib.makeBinPath [ coreutils git jq ]}:$PATH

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

    tmp=$(${sandboxTmpdir}/bin/sandbox-tmpdir)
    # Not the builtin: it keeps the caller's spelling on a case-insensitive volume.
    cwd=$(env pwd -P)
    git=$(${gitSandboxPaths}/bin/git-sandbox-paths)

    agent=''${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
    agentReal=$agent
    if [ -e "$agent" ]; then agentReal=$(realpath "$agent"); fi
    factory=$HOME/.local/bin/pi-factory
    factoryReal=$factory
    if [ -e "$factory" ]; then factoryReal=$(realpath "$factory"); fi

    home=$(cd "$HOME" && env pwd -P)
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
    # Not in the foreground, and failures are ignored: pi refuses bash for the
    # session when its startup probe fails or takes 15 s. Not on the caller's
    # stderr: pi waits until every holder of that pipe exits.
    (
      /usr/bin/find "$state" -maxdepth 1 -type f -name 'srt.*' -mmin +1440 \
        -exec rm -f -- {} + || true
      /usr/bin/find "$tmp" -maxdepth 1 -type d -name 'pi-bash-sandbox.*' -mmin +1440 \
        -exec rm -rf -- {} + || true
    ) </dev/null >/dev/null 2>&1 &
    file=$(mktemp "$state/srt.XXXXXX")
    tmpdir=$(mktemp -d "$tmp/pi-bash-sandbox.XXXXXX")

    # srt sets the child's TMPDIR to this, or to /tmp/claude, which exists only
    # while a Claude Code session runs.
    export CLAUDE_CODE_TMPDIR
    # Not realpath: $tmp is already resolved, and a second resolution would
    # follow whatever wrapped code put at this path since mktemp.
    CLAUDE_CODE_TMPDIR=$tmpdir

    base=$(jq -n --arg tmp "$tmp" --argjson git "$git" --arg uid "$(id -u)" \
      -f ${./prepush-sandbox/srt-settings.jq})
    jq -n --argjson base "$base" --slurpfile cs ${../claude-code/settings.json} \
      --arg agent "$agent" --arg agentReal "$agentReal" --arg factoryReal "$factoryReal" \
      --arg cwd "$cwd" --arg dropDot "$dropDot" --arg ownTmp "$CLAUDE_CODE_TMPDIR" \
      -f ${./pi-bash-sandbox/srt-settings.jq} >"$file"
    chmod 444 "$file"

    status=0
    # Not PATH=$callerPath on srt itself: srt looks up env in PATH before the
    # sandbox starts, and the caller's PATH can hold a directory that wrapped
    # code writes to (.venv/bin, node_modules/.bin).
    printf -v quotedPath '%q' "$callerPath"
    ${sandbox-runtime}/bin/srt --settings "$file" -c "export PATH=$quotedPath; $cmd" || status=$?
    exit "$status"
  '';
}
