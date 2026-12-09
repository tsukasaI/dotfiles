# CLAUDE.md — dotfiles

Personal macOS (Apple Silicon) configuration for a single machine
(`Ino-macbook-air`, user `inouetsukasa`), managed by nix-darwin plus a
symlink script. Public repo: `tsukasaI/dotfiles`.

**The main checkout is live.** Most directories are symlinked into `$HOME`
by `setup.sh`, and the Claude Code hooks/statusline are referenced from
`settings.json` by absolute `$HOME/dotfiles/...` paths. A file in
`~/dotfiles` is the running system — the shell, this repo's own git hooks
(lefthook), and the guardrails of the very Claude Code session doing the
editing.
Changes go through a branch and PR in a worktree under `.claude/worktrees/`,
like any other repo. They go live when the PR is merged and the main
checkout pulls `origin/main` (the `worktree-flow` skill has the pull steps);
then hooks apply on the next tool call, `settings.json` on the next session.

## Map

| Path | What it is |
|---|---|
| `nix-darwin/flake.nix` | Source of truth for packages, Homebrew, and macOS defaults. Single host config; `system.primaryUser` must equal `whoami`. |
| `claude-code/` | The user's **global** Claude Code config. Symlinked by `setup.sh`: `AGENTS.md` (also into `~/.pi/agent/`), `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `agents/`, `themes/` into `~/.claude/`, and `shguard/config.toml` into `~/.config/shguard/` (the path a plain `shguard` reads; the hook reads a store copy, see Pitfalls). Referenced from `settings.json` by `$HOME/dotfiles/...` (`~/dotfiles/...` for `mod/`) path instead: `hooks/save-transcript.ts`, `statusline.ts` (`~/.claude/hooks` is herdr's own directory), and `mod/` (the `dotfiles-mod` plugin, via `env.CLAUDE_CODE_PLUGIN_DIRS`; see `hooks/README.md`). |
| `claude-code/rules/coding-guidelines/` | Gitignored. `setup.sh` rebuilds it from `install/autoload.txt` in `~/engineer/coding-guidelines` (separate repo `tsukasaI/coding-guidelines`, the owner of code conventions), linking those guides here so they load as user-level rules, except in this repo (`claudeMdExcludes` in `.claude/settings.json`). It also links `~/.claude/coding-guidelines` to the whole checkout, which the `coding-guidelines-pull` launchd agent in `nix-darwin/flake.nix` keeps on `main`. |
| `nix-darwin/pstack-skills.{nix,txt}` | Third-party pstack skills (`cursor/plugins`, flake input `pstack`, pinned by rev in the URL). The listed ones go to `/etc/pstack-skills`; `setup.sh` links each into `claude-code/skills/` (gitignored via a generated `claude-code/skills/.gitignore`) and pi reads the directory. Re-audit the pin quarterly, and read upstream's diff before bumping it (steps: `docs/pstack-adoption.md`). |
| `.claude/` | Project-scoped Claude state for *this repo only* (plans, memory, local settings, skills, rules, worktrees). Not the same thing as `claude-code/`. |
| `nvim/` | lazy.nvim: a plugin's keymaps live inside its own spec in `lua/plugins/`, not in `init.lua`. |
| `git/` | Global gitconfig; `gitconfig-oss` swaps `user.email` for `~/oss/**` via `includeIf`. `agent-guard` checks agent commits (Conventional Commits, English, no main outside ops) in every repo through config-based hooks (`hook.*`, git 2.54+), not `core.hooksPath` (see Pitfalls). |
| `docs/` | Investigation memos specific to this repo (see Personal knowledge store in Concepts). |
| `ghostty/`, `wezterm/` | Terminals: ghostty primary, wezterm fallback, deliberately identical theme/font. |
| `pi/` | Pi coding agent on API-key billing, kept off Claude Code's subscription (details: `.claude/rules/pi.md`, loaded when working under `pi/`). |
| `karabiner/`, `ssh/`, `mise/` | Small configs. `mise/config.toml` is near-empty on purpose — toolchains come from Nix. |

## Commands

- Apply system config: `sudo darwin-rebuild switch --flake ~/dotfiles/nix-darwin`
  (flake output resolved by hostname; macOS `defaults` changes need logout).
- Verify a flake change without activating (the user runs it: `nix` and
  `darwin-rebuild` are strict heads in shguard):
  `darwin-rebuild build --flake ~/dotfiles/nix-darwin#Ino-macbook-air`.
  Name the host: the sandbox sees the LocalHostName `MacBook-Air`.
  `settings.json` lets the Bash sandbox reach the nix daemon, which is safe
  only with `nix.settings.sandbox = true` in `flake.nix`: never set it to
  `false` or `relaxed`, because an unsandboxed builder (or `__noChroot`) is a
  way out of the Bash sandbox. Accepted residual risk: fixed-output
  derivations still get network access around the proxy allowlist.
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
needs no further step once its PR is merged.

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
- **Personal knowledge store**: cc-memory (rules in the global CLAUDE.md)
  holds memory about the owner, including article ideas
  (`blog_candidate: true`); `docs/` holds investigations about this repo
  itself. One store per finding.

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
  copies freely, and nothing changes, even after the merge and pull, until
  the user runs
  `sudo darwin-rebuild switch` after reading `guard-diff`. Testing a change
  before then means running the repo script directly (or `SHGUARD_CONFIG=`
  for shguard), not the installed command.
- **`permissions.ask` covers `nix-darwin/`, `git/`, `.github/` and
  `claude-code/settings.json`**: an Edit there prompts with the diff. pi
  cannot prompt, so its file-guard blocks the same paths. The rules repeat
  for session worktrees (`.claude/worktrees/**/`), as do the `pi/` rows of
  `block-config-edit.sh`: rules keyed on the main checkout's absolute paths
  miss a worktree copy, which reaches the live repo on merge and pull.
- **Skills run live through the `~/.claude/skills` symlink**, which points
  at the main checkout: an edit there is in production immediately,
  committed or not, while a worktree edit is not live until merge and pull.
  Check `git status` in `~/dotfiles` before assuming `main` equals running
  state.
- **Make worktrees only under `.claude/worktrees/`** (what `EnterWorktree`
  does). The sandbox's denyWrite and the worktree copies of the
  `permissions.ask` and `block-config-edit.sh` rules cover only that path,
  so a worktree elsewhere loses the guards. Accepted gap: inside a
  worktree, an Edit to `claude-code/mod/` is stopped only for the files in
  the `mod/` rows of `block-config-edit.sh`; any other `mod/` change is
  left to the PR review.
  Never run `setup.sh` inside a
  worktree: it repoints the `$HOME` symlinks at the worktree, which
  `ExitWorktree remove` then deletes.
- **Never reintroduce a global `core.hooksPath`.** lefthook (and Python
  `pre-commit`) refuse to `install` while one is set, which breaks every
  other repo on this machine. Each repo carries its own lefthook config.
- **Trust files over docs.** When any doc — including this one — disagrees
  with reality, reality wins. Unlike the global report-only default
  (*Clarify before acting* in the global CLAUDE.md), fix the doc in the
  same PR: this repo's docs are part of the live config.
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
- **Deny a read with a `Read(...)` rule in `permissions.deny`, not with
  `sandbox.filesystem.denyRead`.** `denyRead` stops Bash only, so a path
  listed only there stays open to the Read tool: transcripts under
  `~/.claude/projects` were until commit `2985a12`. A `Read` rule covers
  both, because Claude Code adds it to the sandbox's read denials (checked
  2026-12-09 with a rule on a dummy path: `EPERM` from a sandboxed process).
  `denyRead` keeps only what a `Read` rule does not express the same way:
  `~/.kube` and `~/.claude/projects` (wider than their `Read` rules) and the
  `**/` globs (the two lists anchor a bare pattern differently). Keep the
  transcript rule narrowed to `**/*.jsonl`: large Bash output is saved under
  `tool-results/` in the same directory and has to stay readable. A settings
  edit takes a moment to reach the sandbox: a Bash call sent in the same
  turn as the edit still ran under the old policy.
- **shguard is the PreToolUse Bash enforcer** (wiring:
  `claude-code/hooks/README.md`; what a command may contain: `shell-tools`
  skill). It fails closed: anything it can't parse or match is denied, and
  so is every call when the config fails to load. Allow is not a claim that
  a command is safe. A strict head in `[sandbox]` also matches by prefix, so
  `sh` covers `sha256sum`. `ask` verdicts are not a reliable control under
  `bypassPermissions` mode (`docs/shguard-migration-deltas.md`, "Cutover
  caveat"); re-audit before switching.
- **flake.nix specifics**: the unfree allowlist contains only `terraform`
  (any other unfree package fails eval until added). Homebrew
  `cleanup = "zap"` uninstalls anything not declared in the flake;
  nix-darwin already passes `--zap --force-cleanup` for it, so no
  `extraFlags` is needed.
- **Homebrew taps can't be content-pinned** — the exception to
  `rules/security.md`'s pin rule. `trusted = true` on each entry of
  `homebrew.taps` is required: Homebrew 5.1+ refuses third-party-tap
  formulae without it (commit `ad07cb8`). Renewal: re-justify each tap
  whenever the list changes, and at least quarterly (issue #25).
- **Known debt is catalogued.** Closed GitHub issues (security /
  architecture / quality / claude-config) document past structural
  problems, in Japanese. Run `gh issue list --state all` before filing a
  "new" finding, and follow the issue body structure `/maintain-sweep` sets
  for its triage agent (問題の所在 → 推奨される対応方針).
