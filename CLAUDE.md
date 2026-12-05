# CLAUDE.md — dotfiles

Personal macOS (Apple Silicon) configuration for a single machine
(`Ino-macbook-air`, user `inouetsukasa`), managed by nix-darwin plus a
symlink script. Public repo: `tsukasaI/dotfiles`.

**This repo is live.** Most directories are symlinked into `$HOME` by
`setup.sh`, and the Claude Code hooks/statusline are referenced from
`settings.json` by absolute `$HOME/dotfiles/...` paths. An edit here
immediately changes the running system — the shell, this repo's own git
hooks (lefthook), and the guardrails of the very Claude Code session doing
the editing.
There is no staging or deploy step (hooks apply on the next tool call,
`settings.json` on the next session).

## Map

| Path | What it is |
|---|---|
| `nix-darwin/flake.nix` | Source of truth for packages, Homebrew, and macOS defaults. Single host config; `system.primaryUser` must equal `whoami`. |
| `claude-code/` | The user's **global** Claude Code config. Symlinked by `setup.sh`: `AGENTS.md` (also into `~/.pi/agent/`), `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `agents/`, `themes/` into `~/.claude/`, and `shguard/config.toml` into `~/.config/shguard/` (the path a plain `shguard` reads; the hook reads a store copy, see Pitfalls). Referenced from `settings.json` by `$HOME/dotfiles/...` (`~/dotfiles/...` for `mod/`) path instead: `hooks/save-transcript.ts`, `statusline.ts` (`~/.claude/hooks` is herdr's own directory), and `mod/` (the `dotfiles-mod` plugin, via `env.CLAUDE_CODE_PLUGIN_DIRS`; see `hooks/README.md`). |
| `claude-code/rules/coding-guidelines/` | Gitignored. `setup.sh` links files from `~/engineer/coding-guidelines` (separate repo `tsukasaI/coding-guidelines`, the owner of code conventions) here, so they load as user-level rules, except in this repo (`claudeMdExcludes` in `.claude/settings.json`). |
| `.claude/` | Project-scoped Claude state for *this repo only* (plans, memory, local settings, skills, rules, worktrees). Not the same thing as `claude-code/`. |
| `nvim/` | lazy.nvim: a plugin's keymaps live inside its own spec in `lua/plugins/`, not in `init.lua`. |
| `git/` | Global gitconfig; `gitconfig-oss` swaps `user.email` for `~/oss/**` via `includeIf`. `agent-guard` checks agent commits (Conventional Commits, English, no main outside dotfiles/ops) in every repo through config-based hooks (`hook.*`, git 2.54+), not `core.hooksPath` (see Pitfalls). |
| `docs/` | Investigation memos specific to this repo (see Personal knowledge store in Concepts). |
| `ghostty/`, `wezterm/` | Terminals: ghostty primary, wezterm fallback, deliberately identical theme/font. |
| `pi/` | Pi coding agent on API-key billing, kept off Claude Code's subscription (details: `.claude/rules/pi.md`, loaded when working under `pi/`). |
| `karabiner/`, `ssh/`, `mise/` | Small configs. `mise/config.toml` is near-empty on purpose — toolchains come from Nix. |

## Commands

- Apply system config: `sudo darwin-rebuild switch --flake ~/dotfiles/nix-darwin`
  (flake output resolved by hostname; macOS `defaults` changes need logout).
- Verify a flake change without activating:
  `darwin-rebuild build --flake ~/dotfiles/nix-darwin#Ino-macbook-air`.
  Claude can run it (and `nix build`) in the Bash sandbox: `settings.json`
  allows the nix daemon socket and `~/.cache/nix`. `nix` and `darwin-rebuild`
  are strict heads in shguard's `[sandbox]` table, though, so the user runs
  these. Name the
  host explicitly, because the sandbox sees the LocalHostName `MacBook-Air` and
  hostname resolution fails. That access relies on `nix.settings.sandbox = true` in
  `flake.nix`: never set it to `false` or `relaxed`, because an unsandboxed
  builder (or `__noChroot`) is a way out of the Bash sandbox. Accepted
  residual risk: fixed-output derivations still get network access, a
  channel around the sandbox proxy allowlist.
- Update flake inputs: `nix flake update` (in `nix-darwin/`), then
  `darwin-rebuild switch` to activate.
- Test a hook change with a synthetic payload piped into `shguard`; the
  one-liner and test matrix are in the `hooks-guardrails` skill. Check
  `.hookSpecificOutput.permissionDecision` (`allow`/`ask`/`deny`).
- CI: see `.github/workflows/ci.yaml` and `flake-check.yaml`. CI is a
  backstop, not the only loop — re-run `lefthook install` after pulling
  changes to hooks or lefthook config.

## Cloud sessions

Claude Code on the web loads no `~/.claude` from this machine, so the
environment's setup script installs the shared config instead. Details are in
`claude-code/cloud/CLAUDE.md`, which loads when working under that directory.
A new cloud session installs whatever is on `main` when it is set up; a change
needs no further step once it is pushed.

## Concepts

- **ewc / fini / herdr**: personal tools installed as flake inputs. `fini` is
  the formatter; lefthook's pre-commit runs `fini --check` on staged
  non-code text files, check-only because sandboxed commits can't
  rewrite the live config. `herdr`
  supplies the SessionStart hook (`~/.claude/hooks/`, outside this repo).
- **claude-logs**: the SessionEnd hook (`hooks/save-transcript.ts`) writes
  transcripts to `~/.local/share/claude-logs/logs.db`.
  `claude-code/scripts/push-to-turso.sh` uploads that DB and is
  **intentionally manual** — never run or automate it; its credentials are
  deliberately kept out of Claude's process tree.
- **Personal knowledge store**: cc-memory (MCP) is the sole store for
  memory about the owner, including article-idea candidates
  (`blog_candidate: true`); what it holds and where Claude Code's own
  pitfalls go is owned by the global CLAUDE.md and AGENTS.md. A repo's own `docs/` holds investigations specific to that
  repo's own subject matter (e.g. `docs/turso-investigation.md` here). One
  store per finding — don't duplicate across them.

## Pitfalls

- **`block-config-edit.sh` hard-blocks Edit/Write** on gitleaks config
  (`.gitleaks.toml`, `.gitleaksignore`, `claude-code/gitleaks/`) and
  lockfiles in any project, and on the guard files that still run from the
  repo. Linter and formatter configs are editable: loosening one is caught
  in review, not here.
- **Guards run from store copies.** `nix-darwin/claude-guards.nix` copies
  `block-config-edit.sh`, `slop-guard.ts`, `agent-browser-guard.ts`,
  `shguard/config.toml` and `git/agent-guard` into the store; hooks, gitconfig
  and pi call them under `/run/current-system/sw/bin/`. Claude edits the repo
  copies freely, and nothing changes until the user runs
  `sudo darwin-rebuild switch` after reading `guard-diff`. Testing a change
  before then means running the repo script directly (or `SHGUARD_CONFIG=`
  for shguard), not the installed command.
- **`permissions.ask` covers `nix-darwin/`, `git/`, `.github/` and
  `claude-code/settings.json`**: an Edit there prompts with the diff. pi
  cannot prompt, so its file-guard blocks the same paths.
- **Skills run live through the `~/.claude/skills` symlink**: an edit is in
  production immediately, committed or not. Check `git status` before assuming
  committed state equals running state.
- **Global git hooks were retired, on purpose.** `core.hooksPath` used to
  chain into each repo's own lefthook config, but lefthook (and Python
  `pre-commit`) refuse to `install` while a global hooksPath is set — a
  structural conflict with normal `lefthook install` usage, not a one-off
  bug. Each repo carries its own lefthook config, installed via
  `lefthook install` (see `setup.sh`); a gitleaks pre-commit is not in
  every one yet (cc-go, my-go-template and oyasumi-ai lack it). Don't
  reintroduce a global `core.hooksPath` — it will silently break
  `lefthook install` in every other repo on this machine again.
- **Trust files over docs.** When any doc — including this one — disagrees
  with reality, reality wins. Unlike the global report-only default
  (*Clarify before acting* in the global CLAUDE.md), fix the doc in the
  same commit: this repo commits straight to main and its docs are part of
  the live config.
- **Live config is write-protected from Bash.** `sandbox.filesystem.denyWrite`
  in `claude-code/settings.json` covers every path an unsandboxed process
  runs or evaluates (lefthook config, `setup.sh`, `tests/`, `git/`, `ssh/`,
  `zsh/`, `nvim/`, the terminal/karabiner/mise configs, `nix-darwin/`, all
  of `claude-code/` and `.claude/`; see
  `docs/shguard-migration-deltas.md` #26). Edit these with the Edit/Write
  tools, never `sed -i`/`mv`/redirects. Sandboxed git operations that
  rewrite the worktree (`stash`, `checkout <branch>`, `merge`) fail on those
  paths, and `git log --show-signature` can't verify inside the sandbox;
  both are expected, not a broken sandbox.
- **Sandboxed Bash can read the Keychain.** The sandbox profile allows
  `com.apple.SecurityServer`, so `security find-generic-password -w` returns
  any item whose ACL trusts `/usr/bin/security` (the default for items
  created with `security add-*`) without a prompt. `gh`'s keyring failure in
  the sandbox is a different mechanism. shguard denies the direct calls; a
  script file calling `security` is not caught.
- **shguard is the PreToolUse Bash enforcer** (wiring:
  `claude-code/hooks/README.md`). Allow needs the whole command parsed and
  no rule hit; a command with a catalog row must match it, and one with no
  row runs inside the Bash sandbox unless its head is strict (`[sandbox]` in
  `config.toml`; a strict head also matches by prefix, so `sh` covers
  `sha256sum`). Everything else is denied (`ask_outcome = "deny"`), and so
  is every call when the config fails to load. Allow is not a claim that a command is safe.
  The hook reads the store copy of `config.toml` (see "Guards run from
  store copies"). `ask`
  verdicts are not a reliable control under `bypassPermissions` mode
  (`docs/shguard-migration-deltas.md`, "Cutover caveat"); re-audit before
  switching.
- **flake.nix specifics**: the unfree allowlist contains only `terraform`
  (any other unfree package fails eval until added). Homebrew
  `cleanup = "zap"` uninstalls anything not declared in the flake;
  nix-darwin already passes `--zap --force-cleanup` for it, so no
  `extraFlags` is needed.
- **Homebrew taps can't be content-pinned** — the exception to
  `rules/security.md`'s pin rule. The taps in `nix-darwin/flake.nix`
  (`homebrew.taps`, the single list)
  have no content-hash mechanism, and `trusted = true`
  on each is not optional: Homebrew 5.1+ refuses to install third-party-tap
  formulae without it (confirmed live in commit `ad07cb8`). Renewal
  mechanism: re-justify each tap's necessity whenever the tap list changes,
  and at least quarterly regardless (originally issue #25).
- **Known debt is catalogued.** Closed GitHub issues (security /
  architecture / quality / claude-config) document past structural
  problems, in Japanese. Run `gh issue list --state all` before filing a
  "new" finding, and follow the issue body structure `/maintain-sweep` sets
  for its triage agent (問題の所在 → 推奨される対応方針).
