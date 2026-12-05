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

This guardrail is **live**: `shguard` runs on the very session editing it,
gating every Bash call system-wide, so a mistake here is not contained to
this repo. The hook reads a store copy of `config.toml`
(`nix-darwin/claude-guards.nix`), so Claude edits the repo file and the
change goes live only when the user runs `sudo darwin-rebuild switch` after
reading `guard-diff`. Treat every change as security-rule surgery: narrow
first, widen only on evidence.

## When NOT to use

- Hooks or settings in a different repo.
- `settings.json` permission grants/denials, that's the `update-config` skill.
- Anything that isn't `claude-code/shguard/config.toml`, the inline shguard
  command in `claude-code/settings.json`, or `block-config-edit.sh`.

## Procedure

1. **Classify the change**: new rule / new catalog row / narrowing a false
   positive / edit to the inline settings.json command itself. Each
   has a different blast radius, the inline command wraps every rule at
   once (`args: []`, `onFailure: "block"`).

2. **Read before writing.** Open `config.toml` and its neighboring rules
   first (`Read`). A `[[row]]` allows a command shape: every row widens
   Allow, and the user owns it. A `[[rule]]` (outcome `block` or `ask`) can
   only raise a decision and has no reason text, so its `id` is the reason.
   Heads that run other code or have option syntax the grammar cannot
   express (`find`, `sed`, `awk`, `bun`, `node`, `python*`, `sh`, `env`,
   `xargs`, `sudo`, `ssh`, ...) have no catalog row. A user row for one
   loads with a warning and makes shguard Allow commands under that head
   (reason and log class `allow_user_code_row`); `runs_code = true` keeps
   it an Ask (a refusal here). Treat such a row as a code-execution grant
   and propose it only with the user's explicit decision. Run
   `shguard check --deny-warnings --config <path>` on a candidate to see
   the warnings. Match existing formatting and comments in the
   surrounding `# ─────` section.

3. **Write the rule narrowly.** Prefer a specific command shape over a broad
   one. A new row widens what is allowed, and Allow is not a claim that the
   command is safe. A target matches a basename at any depth
   (`cat sub/.env` is denied), so a bare name in a
   rule also hits a search pattern that is a path word (`rg id_rsa`).

4. **Edit the repo file; it is not live yet.** The hook keeps using the
   store copy until the switch. Claude cannot run the parity suite itself
   (shguard refuses the `SHGUARD_CONFIG=` assignment and has no row for
   `bash`), so ask the user to run `tests/shguard-parity-check.sh` (with
   the new cases added; it reads the repo `config.toml`), then
   `guard-diff` and `sudo darwin-rebuild switch` once it passes.

5. **Run the test matrix** with the synthetic-payload one-liner (safe:
   stdin/stdout only, no real command executes; the `shguard` row takes no
   argument, so only this stdin form is allowed). Plain `shguard` reads the
   repo `config.toml` through the `~/.config/shguard/config.toml` symlink,
   so this tests the candidate before the switch; the hook itself
   (`shguard-hook`) tests the live store copy. Never probe a command you
   expect to be denied by running it through the hook: if the rule is
   wrong, it runs.
   ```
   echo '{"tool_input":{"command":"<CMD>"},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard
   ```
   - (a) The command you intend to deny -> expect `permissionDecision: "deny"`.
   - (b) At least 2 nearby *legitimate* commands that share a substring or
     prefix with the denied pattern -> expect `"allow"` when a catalog or
     user row covers them, or when no row exists for the head and it is not
     in `[sandbox] strict_heads` ("allowed by [sandbox] mode"). A strict head
     with no matching row is denied ("(ask_outcome = deny)").
   - (c) A quoted variant of the denied string (e.g. inside a
     `git commit -m "..."`) -> expect `"allow"`, quoted text must not
     false-positive.
   - Anything outside the parser's subset (`$(...)`, unquoted `$X`, globs,
     `> file`, `<`, heredocs, subshells, `&`) is denied ("outside the
     supported subset").

   Verified working examples (re-run these, don't take them on faith; run
   the `rm` case first, before and after any edit: if it doesn't deny, the
   guardrail itself is broken, so stop):
   ```
   echo '{"tool_input":{"command":"rm -rf foo"},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard        # deny
   echo '{"tool_input":{"command":"rg foo"},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard            # allow
   echo '{"tool_input":{"command":"git commit -m \"fix secret handling\""},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard  # allow (quoted "secret")
   echo '{"tool_input":{"command":"cat foo/.env.local"},"tool_name":"Bash","hook_event_name":"PreToolUse"}' | shguard  # deny (basename target)
   ```

6. **Run the full regression suite** before considering the change done.
   Claude cannot start it (no row for `bash` or a script path); it runs on
   pre-push through lefthook, or the user runs it:
   ```
   tests/shguard-parity-check.sh
   ```
   This pins the expected decision for every historically-tricky case
   (rule hits, credential reads, rows that must stay allowed,
   unsupported syntax, and more). A new failure here means your change
   regressed a previously-fixed case, not just a new-rule sanity check.

7. **`block-config-edit.sh` changes**: same discipline, but it gates
   `Edit`/`Write` tool_input.file_path instead of Bash commands. Test with
   `{"tool_input":{"file_path":"..."}}` piped into
   `bash claude-code/hooks/block-config-edit.sh` (the repo candidate) or
   `block-config-edit` (the live store copy). Like `config.toml`, Claude
   edits the repo file and the switch activates it; the guards copied into
   the store are left off its list on purpose, so a file added to
   `claude-guards.nix` should leave the list in the same change.

8. **Record rationale as Contextual Commit body lines** when committing
   (`intent`/`decision`/`rejected`/`constraint`/`learned`, see global
   CLAUDE.md, Workflow). `learned` is usually the most valuable line for the next
   person hitting the same false positive.

## bypassPermissions caveat

An `ask` verdict from shguard is not a reliable control once this session
runs under `bypassPermissions` mode (Claude Code's own docs: `ask` is no
longer a documented `PreToolUse` value, only `allow`/`deny`; two real
upstream bugs document the ambiguity). If a rule you're writing matters
under `bypassPermissions`, it must resolve to `deny`, not `ask`. See
`docs/shguard-migration-deltas.md`'s "Cutover caveat" section for the
current list of `ask`-only rules that need re-auditing before that switch.

`config.toml` sets `ask_outcome = "deny"`, which turns every Ask (no
matching row, unsupported syntax, an `ask` rule) into `deny`, in every
`permission_mode`. New rules you add still don't need to hand-author around
this (a `[[rule]]` with outcome `ask` is still the right choice when a human
might actually see the prompt); `ask_outcome` is a global floor applied after
evaluation, not something each rule opts into individually. A config that
fails to load denies every Bash call, so a broken edit locks the session
out.

## History (why this is narrow-first, not a design opinion)

This guardrail replaced a hand-written bash script (`block-dangerous.sh`,
deleted 2026-09-06) that accumulated years of false-positive fixes: quoted-
heredoc bodies scanned raw, unnormalized command boundaries letting
`rm;ls`/`bash;ls` bypass word-boundary checks, bare-interpreter detection
false-positiving on flag values like `fd -e sh`, and more. shguard's own
parser-based approach closes most of that class structurally (see
`docs/shguard-migration-deltas.md` for the full list of behavior deltas
found and resolved during the migration), but re-verify with the parity
suite before trusting a change, the lesson (narrow rules, real regression
tests, don't relitigate a fixed case) still applies.
