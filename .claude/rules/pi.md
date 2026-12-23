---
paths:
  - "pi/**"
---

# pi/

Pi coding agent on API-key billing, kept off Claude Code's subscription.

- Plain `pi` is the normal start. Its key comes from
  `~/.pi/agent/auth.json`, whose `anthropic.key` is a
  `!/usr/bin/security find-generic-password -a <user> -s claude-factory -w`
  command: pi runs it through a shell and keeps the result in memory
  (checked in 1.9.0; pi re-reads the file when it changes). A failed run
  (10 s timeout, locked Keychain, empty item) is cached, so that session
  has no key until pi restarts, and after such a failure pi falls back to
  an exported `ANTHROPIC_AUTH_TOKEN`, then `ANTHROPIC_OAUTH_TOKEN`, then
  `ANTHROPIC_API_KEY`. Nothing checks `auth.json`, `models.json`,
  flags or env at start any more (accepted: `docs/threat-model.md`
  section 5). Never use `/login` for the key: it stores it in plain text
  and moves billing unnoticed. `shguard.ts` pins `PI_CODING_AGENT_DIR` in pi's
  own env as an absolute path with `~` expanded as pi does (once at load,
  only when the variable is non-empty), so bash, the sandbox wrapper and
  child pi processes (subagents) all inherit that value; file-guard also
  matches the agent dir's resolved path. A new Mac needs `auth.json` once;
  the command refuses to overwrite an existing file and writes nothing if
  `jq` fails. pi writes `{}` there when it starts without the file: if the
  file holds only `{}`, delete it and run the command again.

  ```bash
  f=~/.pi/agent/auth.json; if [ -e "$f" ] || [ -L "$f" ]; then echo "$f exists; not overwriting"; else j=$(jq -cn --arg k '!/usr/bin/security find-generic-password -a '"$USER"' -s claude-factory -w' '{anthropic: {type: "api_key", key: $k}}') && (umask 077 && mkdir -p ~/.pi/agent && printf '%s\n' "$j" > "$f") && ls -l "$f"; fi
  ```
- `pi-container` (→ `~/.local/bin`) is the container-only launcher for
  reading untrusted material. `--build` builds
  `pi-sandbox:<host pi --version>` from `Dockerfile.pi` (the host's nixpkgs
  Pi is the only version source); the launcher refuses if the tag is
  missing. Container runs load none of the extensions here, so none of the
  guards below apply to them. It reads the key from Keychain service
  `claude-factory` and passes it in the env, since the container cannot
  reach the Keychain. It mounts the
  resolved `$PWD` read-only (refused when `/`, `$HOME` or above, when it is,
  holds or lies inside `~/.local/share/claude-logs` (created first, so an
  absent one cannot appear later inside the mount), or when the path holds
  `:`; the refusal does not print the path); `--rw` as the first argument
  makes it writable, which lets the container write `.git/config`, so not
  for untrusted material. No
  persistent agent dir: nothing carries over
  except session logs. Pi writes them to a per-run directory under
  `~/.local/share/claude-logs/pi-container/`. On exit the launcher runs
  `container stop` and `container delete --force` on the run's container and
  imports only if `container list --all --quiet` exits 0 and its output
  does not contain that name; otherwise it says the container may still be running and keeps
  the directory. The import (`lib/save-container-session.ts`, bun, run from
  `/`) puts the sessions into `logs.db` under host-made ids
  `container:<run>:<n>` (an id from the file could replace another record),
  with the workspace as `project_dir`, then deletes the directory. It keeps
  the directory, prints the reasons (names reduced to printable ASCII) and
  exits non-zero when a file is over 64 MiB, the run's files total over 64
  MiB, there are more than 100 session files or 5000 entries or a level
  deeper than 6, a file is not a session or fails to save. The launcher also
  says the directory was kept when `bun` is missing or when deleting the
  directory itself fails. Symlinks and other
  files are ignored and deleted with the directory. No `-c`/`-r` resume, and
  `/usage` does not count these runs. The key is in the container's env and
  egress is unrestricted. HUP, INT and TERM sent to
  the launcher act only when `container run` returns (bash defers the trap),
  then try `container stop`; the log directory has no write quota.
- `settings.json` → `~/.pi/agent/settings.json`. It points pi at
  `extensions/` here and at skills read directly from
  `~/.claude/skills/` (`ja-lint`, `handover`, `grill`, `review-gate`,
  `visual-explain`, `shell-tools`, `user-handoff`, `commit-format`;
  read-only reuse, no copies), plus the whole `/etc/pstack-skills` directory
  (pstack, see `docs/pstack-adoption.md`). Pi also discovers
  `~/.agents/skills/` on its own, so it loads `rex` from Rex's unmanaged copy
  there, not from `claude-code/skills/rex`. Pi ignores `allowed-tools`/`argument-hint`
  and, for skills, does not substitute `$ARGUMENTS` (it appends args after
  the body), so shared skills must work
  under both: copy the literal-`$ARGUMENTS` fallback from `handover`, and
  put pi-only mechanics in an `## In pi` section as `review-gate` does.
  The other skills under `claude-code/skills/` (besides `rex`, which pi finds through `~/.agents/skills/`) depend on Claude Code features (Workflow, MCP,
  AskUserQuestion, SendMessage, `/goal`) and are not wired in. The unused built-in `mcp` and `llama.cpp` extensions are
  disabled there (`-builtin:<name>`).
- Models follow new releases without an edit. `enabledModels` in
  `settings.json` and the `opus`/`sonnet` aliases in `subagent.ts` resolve to
  the newest ID in pi's model catalog, and the first `enabledModels` entry is
  the default. Don't add `defaultModel`: it takes only an exact ID and
  overrides that order while the aliases resolve to that ID. Ctrl+S in
  `/model` writes it and `/scoped-models` rewrites `enabledModels`, both in
  this repo's `pi/settings.json`; revert either there. pi compares IDs as text (checked in 1.10.0), so a `5-10`
  would lose to `5-9`; `advisor.ts` picks the newest Fable itself and compares
  numbers. scout stays pinned to an exact Haiku ID. pi refreshes the catalog
  from pi.dev on `pi update --models`, and in the background in TUI and RPC
  mode after the startup model is chosen, so a new release can take until the
  next session. `pi -p`, which the subagents use, reads the saved copy. The container keeps no saved copy, so
  the entrypoint in `Dockerfile.pi` refreshes it at every start and falls back
  to the bundled list with a warning; run `pi-container --build` after
  changing that file.
- `themes/`: loaded through the `themes` setting. `flat-dark.json` is the
  built-in `dark.json` with `userMessageBg` and `tool*Bg` set to `""`
  (terminal default) and a pale blue `userMessageText` to mark user turns.
  Any explicit cell background shows as an opaque band under Ghostty's
  `background-opacity` even when it equals the window color, because
  `background-opacity-cells` composites it over the already-translucent
  window (ghostty discussion #8642), so don't reintroduce faint panel colors. Themes outside
  `~/.pi/agent/themes/` are not hot-reloaded: run `/reload` after editing.
  When pi updates, diff against the new built-in `dark.json` for added tokens.
- Context files are symlinks (no settings path option):
  `claude-code/AGENTS.md`, the instructions shared with Claude Code, →
  `~/.pi/agent/AGENTS.md`, and `APPEND_SYSTEM.md` (pi-only safety and
  delegation) → `~/.pi/agent/APPEND_SYSTEM.md`. A trusted project's
  `.pi/APPEND_SYSTEM.md` replaces the global one. `claude-rules.ts` loads
  `~/.claude/rules` itself, so neither file repeats their content.
- `extensions/`: every `.ts` file here is loaded, so tests live in `tests/`
  (`bun test pi/tests`, offline). `git-checkpoint.ts` snapshots the repo to
  `refs/pi-checkpoints/<session>/<n>` once per prompt before the first
  edit/write/bash; `usage-log.ts` appends per-turn tokens/cost to
  `~/.pi/agent/usage/YYYY-MM.jsonl` (local month; `PI_USAGE_LOG_DIR`
  overrides). "today" is the local day but "month" is the UTC month,
  matching Anthropic's billing reset, so it can read two files;
  `/checkpoints` and `/usage` inspect them.
  `statusline.ts` replaces the TUI footer (theme colors; today's cost is
  read from usage-log's JSONL, so it imports `./usage-log.ts`).
  `claude-rules.ts` puts `~/.claude/rules/` and the project's
  `.claude/rules/` into the system prompt (bodies of rules without
  `paths:`, a read-on-demand list for the rest), read once per session so
  the prompt stays fixed: a rule edit takes effect in the next session.
  Pi itself (checked in 1.8.0) reads neither directory, and the extension never
  matches `paths:` against files: the model decides which listed rule to read.
  `shguard.ts` replaces the built-in `bash` tool. Each command runs inside
  `pi-bash-sandbox` (`nix-darwin/pi-bash-sandbox.nix`: srt, with the sandbox
  settings of `claude-code/settings.json` plus pi's own write denials),
  except a single command matching `sandbox.excludedCommands` there (git
  push/fetch, the exact `git pull --rebase origin main`, gh, go mod/get, rex reads), which runs outside it. A
  compound line or a pipe always runs inside. The verdict comes first, in the
  tool's `execute()`: `shguard-hook` gets the same PreToolUse JSON on stdin as
  from the Claude Code hook (same store copy of `config.toml`), with
  `dangerouslyDisableSandbox: false` for a sandboxed command, so shguard's
  `[sandbox]` relaxation applies, and `true` otherwise. Keep that pairing:
  nothing may run outside the sandbox on a relaxed verdict. It reads
  `hookSpecificOutput.permissionDecision`, and blocks anything but `allow`
  (including `ask`), fail-closed. `ANTHROPIC_*`, `PI_PACKAGE_DIR` and
  `PI_SELF_UPDATE_COMMAND` are dropped from every command's environment.
  The wrapper also takes the `Read(...)` rules of `permissions.deny` as read
  denials and the `Edit(...)` rules of `permissions.deny` and `permissions.ask`
  as write denials (a trailing `/**` removed). srt anchors a `**/` rule at the
  cwd, so a name with only a `**/` rule, such as `*.pem`, stays readable
  outside the cwd. Names with a `~/**/` rule are denied under all of `~`, and
  so is `.wrangler`, except the paths inside it that
  `sandbox.filesystem.allowRead` lists. A missing list, no `Read` rule,
  or a rule not starting with `~/` or `**/` stops the wrapper. Claude Code's
  own temp directory is not writable, except the cwd, the command's own
  `TMPDIR` and a trusted git common dir (below) that is or lies inside a
  `.git` and has no glob character in its path, and its sockets are not reachable; an
  unset `TMPDIR` falls back to the per-user temp dir, but an explicit
  `TMPDIR=/tmp` still makes `/private/tmp` writable. A `TMPDIR` that passes
  through a symlink other than `/tmp` or `/var` stops the wrapper; the check is
  `nix-darwin/sandbox-tmpdir.sh`, shared with `prepush-sandbox`. The command
  runs with the `PATH` pi was started with, set inside the sandbox; srt itself
  keeps the wrapper's store `PATH`, because it looks up `env` there before the sandbox
  starts. pi kills an aborted or timed-out command with SIGKILL, so the
  wrapper cannot delete its own files then; each start deletes those older
  than 7 days in the background, in the `TMPDIR` of that run only. A command
  that runs for more than 7 days can lose its `TMPDIR` this way.
  `session_start` runs `true` in the sandbox. If the wrapper file is absent,
  the session's commands all run unsandboxed under the strict verdict, with a
  TUI warning; if it exists and the run fails for any reason, every bash call
  of the session is refused, git and gh included, with a TUI warning (a
  session without a UI shows none). `!` commands are neither gated nor
  sandboxed, and `shellPath`/`shellCommandPrefix` in pi's settings do not
  reach the replaced tool. If another extension registered `bash` first (a
  trusted project's `.pi/extensions` load earlier), a `tool_call` handler
  blocks every bash call; that matters after `/reload`, since at startup pi
  exits on the conflict. Known gap: the sandbox can still read the Keychain
  from a script. Git run outside the sandbox trusts files the sandbox can
  write, and runs inside nested repos its index lists, under their own
  config. So the wrapper denies git's pointer files (the paths come from
  `nix-darwin/git-sandbox-paths.sh` and the deny list from
  `nix-darwin/prepush-sandbox/srt-settings.jq`, both shared with
  `prepush-sandbox`) and adds the git common
  dir to the writable paths only when a real `.git` directory is at or above
  the cwd (accepted without a back-pointer check), or when the repository's
  own record (a worktree's `gitdir`, a submodule's `core.worktree`) points
  back to the `.git` file; with a symlinked `.git` or `--separate-git-dir`,
  the git dir gets no write access of its own. Every `.git` above the cwd,
  and the repository a caller's `GIT_DIR` names, gets the same denies; a
  `.git` or `GIT_DIR` that cannot be resolved stops the script, so the wrapper
  fails and pi's bash is refused. A repository a stale worktree or submodule
  record points at gets the same denies, not a deny on its whole `.git`.
  Submodule git dirs below `~` are matched by `~/**/.git/modules/**` and
  `~/**/.git/worktrees/*/modules/**`. So in the sandbox a ref with `config` or
  `hooks` as a path component (`hooks/foo`) cannot be written in a submodule,
  a submodule whose name has such a component (`vendor/config`) can neither
  commit nor fetch, and the first `git submodule update` of a submodule fails:
  run these outside the sandbox. The globs leave out `branches` and `remotes`,
  which would match `refs/remotes` and break fetch. Known gap: srt pins only the fixed part of a
  glob against rename, so a directory made elsewhere can be renamed into
  `.git/worktrees/` of any repository the sandbox can write (one under the cwd,
  or the trusted common dir), and a later session started
  where its forged record points gets write access to that repository's git
  dir. Those globs cover only `~`. `git-checkpoint.ts` drops
  nested repos from its index before `git add`, and `shguard.ts` refuses an
  unsandboxed `git` or `gh` while the index lists a nested repo with a `.git`
  (initialized submodules included: ask the user to run it).
  `nested-repo-warning.ts` warns in the TUI, at session start, before each
  prompt and when a run settles, about a nested repo that the index of any
  worktree of the repository lists and the previous check did not (sandboxed
  code in a linked worktree can write the shared git dir). It reads the other
  worktrees' indexes with `GIT_INDEX_FILE` and runs git only in the current
  root, since a forged worktree record can name a hostile repository. A repo
  counts as new when its path or its `.git` identity (dev and inode) changes.
  The list is kept in memory, so a repo with real submodules warns once per
  session start, `/new`, `/resume`, `/fork` and `/reload` included. A gitlink
  committed only to another branch is not seen until it is checked out. Git
  the user types only gets that warning, and a background process that races
  the checks is not covered.
  `shguard.ts` first rewrites `$HOME` with `claude-code/mod/hooks/shell-canon.ts`
  (imported, not copied) and runs the rewritten command. It also blocks any
  command matching a `Bash(...)` entry in `permissions.ask` of
  `claude-code/settings.json` (pi cannot prompt), by ordered word match; if
  that list fails to load, every bash call is blocked. The rules load once per
  pi session: quit running pi sessions before `sudo darwin-rebuild switch`
  makes new shguard rows live, and when removing rows, switch first and revert
  the pi side after.
  `file-guard.ts` gates read/grep/find/ls by the `Read(...)` rules in
  `claude-code/settings.json` (plus `~/.pi/agent/auth.json`) and write/edit
  by the `Edit(...)` deny and ask rules there (ask blocks, since pi cannot
  prompt; plus `settings.json`, `settings.local.json` and `hooks/` in any
  `.claude/`, and pi's whole agent dir, whose `auth.json`, `settings.json`,
  `models.json`, `mcp.json`, `trust.json` and `extensions/` can run commands or move
  billing; Claude Code denies `Edit(~/.pi/agent/**)` too, so edit
  `pi/settings.json` here, not through its `~/.pi/agent/` link) and the store copy of `block-config-edit.sh`, and also protects pi's own
  guards and the files that run unsandboxed (`file-guard.ts`, `shguard.ts`,
  `style-guards.ts`, `settings.json`, `pi-container`, `Dockerfile.pi`, `.pi`
  extension dirs), so changing those is a manual edit, as on the Claude
  Code side. It strips a leading `/System/Volumes/Data` before matching,
  from the tested path and from the home, repo and agent dir paths it is
  matched against, and blocks `/.vol`, `/.nofollow` and `/.resolve` paths
  outright: macOS opens the same files under them.
  Known gaps: grep/find/ls on a parent of a denied path still reach it,
  and a new file in `extensions/` can register its own tools.
  `compact-diff.ts` (`registerToolRenderer`, display only) collapses edit
  and write to a one-line summary (`+N -M` / line count) and shows the
  built-in diff or content on `Ctrl+O`; the built-in edit renderer still
  runs while collapsed because it holds the diff preview in renderer state.
  `copy-code.ts` adds `/copy-code [n]`: walks the branch back to the newest
  assistant reply with a fenced block (CommonMark fences, so a ```` block
  quoting ``` stays whole) and `pbcopy`s block n, else the longest.
  `format.ts` runs `fini` after write/edit (Claude Code no longer does;
  it relies on lefthook's `fini --check`) and tells the model when the file changed. `style-guards.ts` runs
  the store copy of `slop-guard.ts` on prose writes (fail open) and sets
  `PI_AGENT=1`, which makes `git/agent-guard` check pi's commits.
  `subagent.ts` runs scout (Haiku) / research / worker (Sonnet) / reviewer
  (Opus; prompt = body of `claude-code/agents/code-reviewer.md`) as child
  `pi --mode json -p` processes with `PI_SUBAGENT=1`, which stops the
  child from registering these tools, logging usage (the parent counts it
  as `toolCost`), and taking checkpoints (the parent
  checkpoints on the `subagent` call). Children time out after 30 min.
  scout and research keep bash (git log/diff, test runs); "read-only" is a
  prompt rule, and the real limit on their bash is the shguard and
  file-guard extensions every child loads, the same as the parent's.
  `session-log.ts` starts `lib/save-session.ts` (bun, detached) on
  `session_shutdown`; it writes the redacted session to `pi_sessions` /
  `pi_transcript_raw` / `pi_session_days` in Claude Code's
  `~/.local/share/claude-logs/logs.db` (`PI_SESSION_LOG_DB` overrides).
  `push-to-turso.sh` copies only its own three tables, so these rows stay
  local and are never pruned. `advisor.ts` sends a structured brief, no
  history, to Fable after a TUI confirmation.
- `bun test pi/tests` runs on pre-push (lefthook) and in CI.
- Load check without model calls: send `{"type":"get_commands"}` to
  `pi --mode rpc --no-session`.
- The `pi` binary itself comes from nixpkgs (`pi-coding-agent`).
