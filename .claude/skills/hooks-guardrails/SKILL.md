---
name: hooks-guardrails
description: >
  Safe-change procedure for the dotfiles PreToolUse guardrail
  (claude-code/shguard/config.toml, the inline shguard command in
  claude-code/settings.json, block-config-edit.sh). Use when: adding or
  narrowing a rule in config.toml, fixing a false positive ("hookがブロック
  した" / a legitimate command got blocked), or config.tomlへのルール追加.
  NOT for: hooks in other repos, settings.json permission changes (see
  update-config skill instead), or changes unrelated to these files.
allowed-tools: Bash, Read, Edit, Write, Grep, Glob
---

# hooks-guardrails

`shguard` gates every Bash call on this machine, including the session
editing it. The hook reads a store copy of `config.toml`
(`nix-darwin/claude-guards.nix`): Claude edits the repo file, and the change
goes live only when the user runs `sudo darwin-rebuild switch` after reading
`guard-diff`. Narrow first; widen only on evidence. A config that fails to
load denies every Bash call.

1. **Classify the change**: new rule, new catalog row, narrowing a false
   positive, or an edit to the inline `settings.json` command, which wraps
   every rule at once.

2. **Read `config.toml` and the neighboring rules first.** A `[[row]]`
   allows a command shape: every row widens Allow, and the user owns it. A
   `[[rule]]` (outcome `block` or `ask`) can only raise a decision; its `id`
   is its reason. A row for a head that runs other code (`find`, `sed`,
   `bun`, `sh`, `env`, `xargs`, `sudo`, ...) loads with a warning and is a
   code-execution grant (`runs_code = true` keeps it an Ask): propose one
   only with the user's explicit decision.
   `shguard check --deny-warnings --config <path>` shows the warnings. The
   reason for a row, or for an option it leaves out, goes in the note of a
   parity case, not in a comment. A new row or rule fails the suite's count
   cap, which only the user raises (#227).

3. **Write the rule narrowly.** A target matches a basename at any depth, so
   a bare name in a rule also hits a search pattern that is a path word
   (`rg id_rsa`). Under `ask_outcome = "deny"` an `ask` rule denies and
   shows no prompt; use `block` when the rule must hold even if that
   setting changes.

4. **Add parity cases** to `tests/shguard-parity-check.sh`: the command you
   intend to deny, at least 2 nearby legitimate commands that share a
   prefix or substring with it, and a quoted variant
   (`git commit -m "..."`), which must stay allowed.

5. **Probe with a synthetic payload**; nothing executes. Plain `shguard`
   reads the main checkout's `config.toml` through the
   `~/.config/shguard/config.toml` symlink, so it does not see a worktree
   edit: only the parity suite (step 6) tests that. Never probe a command
   you expect to be denied by running it through the hook: if the rule is
   wrong, it runs.
   ```
   echo '{"tool_input":{"command":"<CMD>"},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard
   ```
   Check `.hookSpecificOutput.permissionDecision`. Run `rm -rf foo` first:
   if it is not `deny`, the guardrail itself is broken, so stop.

6. **Hand the suite to the user.** Claude cannot start
   `tests/shguard-parity-check.sh` (no row for `bash` or a script path, and
   shguard refuses the `SHGUARD_CONFIG=` assignment); it also runs on
   pre-push. Once it passes, the user reads `guard-diff` and switches.

7. **`block-config-edit.sh`** gates the `file_path` of Edit/Write. Test with
   `{"tool_input":{"file_path":"..."}}` piped into
   `bash claude-code/hooks/block-config-edit.sh` (the repo candidate) or
   `block-config-edit` (the live store copy), and add the case to
   `tests/block-config-edit.test.ts`. The guards copied into the store are
   left off its list on purpose, so a file added to `claude-guards.nix`
   leaves the list in the same change.
