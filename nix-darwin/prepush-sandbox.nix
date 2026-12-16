{ callPackage, coreutils, git, gnused, jq, sandbox-runtime, writeShellApplication }:
let
  gitSandboxPaths = callPackage ./git-sandbox-paths.nix { };
in
writeShellApplication {
  name = "prepush-sandbox";
  runtimeInputs = [ coreutils git gnused jq ];
  # Confines a repo's pre-push commands, which git push runs outside Claude
  # Code's Bash sandbox. cloud/setup.sh installs a pass-through under this same
  # name: keep the two names in sync.
  text = ''
    if [ "$#" -eq 0 ]; then
      echo "prepush-sandbox: usage: prepush-sandbox <command> [args...]" >&2
      exit 2
    fi
    git=$(${gitSandboxPaths}/bin/git-sandbox-paths)
    dir=$(mktemp -d)
    trap 'rm -rf "$dir"' EXIT
    # Not $TMPDIR as given: it can be /var/... or /tmp/..., and the kernel
    # checks the resolved /private/... path.
    tmp=$(realpath "''${TMPDIR:-/tmp}")
    # srt sets the child's TMPDIR to this, or to /tmp/claude, which exists only
    # while a Claude Code session runs; a push from a plain terminal then fails.
    mkdir "$dir/tmp"
    export CLAUDE_CODE_TMPDIR
    CLAUDE_CODE_TMPDIR=$(realpath "$dir/tmp")
    jq -n --arg tmp "$tmp" --argjson git "$git" --arg uid "$(id -u)" \
      -f ${./prepush-sandbox/srt-settings.jq} >"$dir/srt.json"
    # Not srt's own argv: it dropped operands in a test (sh -c '...' _ 'a b'
    # printed nothing), so each word is single-quoted into one -c string.
    cmd=""
    for word in "$@"; do
      cmd="$cmd '$(printf '%s' "$word" | sed "s/'/'\\\\'''/g")'"
    done
    # Network is denied, so a pnpm/npm fetch (pnpm audit in a verify script)
    # only waits out its timeout: 71s of a 108s verify in a measured run, and
    # retries=0 alone did not shorten it. Both prefixes: pnpm 11 reads pnpm_config_*.
    export npm_config_fetch_retries=0 npm_config_fetch_timeout=5000
    export pnpm_config_fetch_retries=0 pnpm_config_fetch_timeout=5000
    # Not left to pnpm 12's auto-pick: its hard-link probe into the store fails
    # here (the store is read-only, see srt-settings.jq), so it switches to an
    # empty node_modules/.pnpm-store and refetches every tarball with no network.
    # An explicit store skips the probe; an up-to-date install then only reads it.
    store="$HOME/Library/pnpm/store/v11"
    if [ -z "''${pnpm_config_store_dir:-}" ] && [ -d "$store" ]; then
      export pnpm_config_store_dir="$store"
    fi
    debug=()
    [ "''${PREPUSH_SANDBOX_DEBUG:-}" = 1 ] && debug=(--debug)
    status=0
    ${sandbox-runtime}/bin/srt "''${debug[@]}" --settings "$dir/srt.json" -c "$cmd" || status=$?
    exit "$status"
  '';
}
