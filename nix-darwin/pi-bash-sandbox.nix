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
    common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)

    agent=''${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
    agentReal=$agent
    if [ -e "$agent" ]; then agentReal=$(realpath "$agent"); fi
    factory=$HOME/.local/bin/pi-factory
    factoryReal=$factory
    if [ -e "$factory" ]; then factoryReal=$(realpath "$factory"); fi

    state=$HOME/.local/state/pi-bash-sandbox
    mkdir -p "$state"
    chmod 700 "$state"
    file=$(mktemp "$state/srt.XXXXXX")
    tmpdir=$(mktemp -d "$tmp/pi-bash-sandbox.XXXXXX")
    trap 'rm -rf "$file" "$tmpdir"' EXIT

    # srt sets the child's TMPDIR to this, or to /tmp/claude, which exists only
    # while a Claude Code session runs.
    export CLAUDE_CODE_TMPDIR
    CLAUDE_CODE_TMPDIR=$(realpath "$tmpdir")

    base=$(jq -n --arg tmp "$tmp" --arg common "$common" --arg uid "$(id -u)" \
      -f ${./prepush-sandbox/srt-settings.jq})
    jq -n --argjson base "$base" --slurpfile cs ${../claude-code/settings.json} \
      --arg agent "$agent" --arg agentReal "$agentReal" --arg factoryReal "$factoryReal" \
      -f ${./pi-bash-sandbox/srt-settings.jq} >"$file"
    chmod 444 "$file"

    status=0
    ${sandbox-runtime}/bin/srt --settings "$file" -c "$cmd" || status=$?
    exit "$status"
  '';
}
