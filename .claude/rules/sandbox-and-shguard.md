---
paths:
  - "claude-code/settings.json"
  - "claude-code/shguard/**"
  - "claude-code/hooks/**"
  - ".claude/settings*.json"
  - "tests/shguard-*"
  - "nix-darwin/shguard.nix"
  - "nix-darwin/claude-guards.nix"
  - "nix-darwin/prepush-sandbox/**"
  - "pi/extensions/shguard.ts"
  - "pi/extensions/file-guard.ts"
  - "pi/pi-container"
  - "claude-code/mod/hooks/**"
  - "claude-code/skills/shell-tools/**"
  - "claude-code/skills/git-sandbox/**"
  - ".claude/skills/hooks-guardrails/**"
---

# Sandbox, permissions and shguard

- **Sandboxed Bash can read the Keychain.** The sandbox profile allows
  `com.apple.SecurityServer`, so `security find-generic-password -w` returns
  any item whose ACL trusts `/usr/bin/security` (the default for items
  created with `security add-*`) without a prompt. `gh`'s keyring failure in
  the sandbox is a different mechanism. shguard denies the direct calls; a
  script file calling `security` is not caught.
- **Deny a read with a `Read(...)` rule in `permissions.deny`, not with
  `sandbox.filesystem.denyRead`.** `denyRead` stops Bash only, so a path
  listed only there stays open to the Read tool: transcripts under
  `~/.claude/projects` were until commit `2985a12`. A `Read` rule covers
  both, because Claude Code adds it to the sandbox's read denials (checked
  2026-12-09 with a rule on a dummy path: `EPERM` from a sandboxed process).
  `denyRead` keeps only what a `Read` rule does not express the same way:
  `~/.kube` and `~/.claude/projects` (wider than their `Read` rules) and the
  `**/` globs (the two lists anchor a bare pattern differently). The
  wildcard `~/` rows for secret names are in both lists too, because the copy
  was checked only for literal paths; change both together. Don't add
  `~/**/credentials`: it also matches directories such as `grpc@.../credentials`
  in the Go module cache. A wider `allowRead` does not reopen a match, and a
  `~/` `Read` rule can't have exceptions. Keep the
  transcript rule narrowed to `**/*.jsonl`: large Bash output is saved under
  `tool-results/` in the same directory and has to stay readable. A settings
  edit takes a moment to reach the sandbox: a Bash call sent in the same
  turn as the edit still ran under the old policy.
- **Test a worktree's `permissions` rule in a new session.** A rule added to a
  worktree's `.claude/settings.json` did not apply to the session that had
  entered the worktree and made the edit: an `ask` rule for
  `gh label list` let the command run without a prompt there, and prompted
  in a new session started in that worktree, in default and auto mode alike
  (2026-12-13). The command ran two user turns after the edit, so the delay
  above does not explain it; the settings docs say `permissions` edits
  reload into the running session, so the cause is unknown.
- **Three settings look redundant and are not.** `bun --config=/dev/null` in
  the hooks and statusline: without it, a `bunfig.toml` in any project's cwd
  preloads code into those unsandboxed processes. `denyWrite` on
  `.git/branches` and `.git/remotes`: git still reads these legacy remote
  files, so a remote name could point anywhere. `~/.gnupg` is in `allowRead`
  but must stay out of `allowWrite`: the pinentry program named in
  `gpg-agent.conf` runs outside the sandbox.
- **The Rex `SessionStart` hook differs from what `rex skill setup` writes, on
  purpose** (#212): it caps the output that becomes session context and runs
  only when `REX_BLOCK` is set. A process started from a Rex pane inherits
  that variable, so the hook can still autostart the server (accepted, #213).
  `rex skill status` reports the hook as outdated, and `rex skill setup`
  overwrites it in the live `settings.json`. The user then runs
  `git restore claude-code/settings.json` in `~/dotfiles`, which also discards
  any other uncommitted edit to that file. The guide that the tracked stub
  (`claude-code/skills/rex/`) loads comes from the installed Rex, neither
  pinned nor reviewed: only the shguard rows and the `permissions.ask`
  prompts limit the commands it suggests (#214). If Rex rewrites the stub,
  commit that change through its own PR.
- **shguard is the PreToolUse Bash enforcer** (wiring: `shguard-hook` in
  `nix-darwin/claude-guards.nix`; what a command may contain: `shell-tools`
  skill). It fails closed: anything it can't parse or match is denied, and
  so is every call when the config fails to load. A crash or timeout of the
  hook is refused by `onFailure: "block"`, which needs Claude Code 2.1.295 or
  later. Allow is not a claim that
  a command is safe. A strict head in `[sandbox]` also matches by prefix, so
  `sh` covers `sha256sum`. `ask` verdicts are not a reliable control under
  `bypassPermissions` mode, so `config.toml` turns them into `deny`. The rex
  execution and layout rows are the exception: shguard allows them and only
  `permissions.ask` prompts, untested in that mode. Remove those rows or
  their `sandbox.excludedCommands` entries before switching to it.
