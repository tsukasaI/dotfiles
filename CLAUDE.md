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
| `claude-code/` | The user's **global** Claude Code config. Symlinked by `setup.sh`: `AGENTS.md` (also into `~/.pi/agent/`), `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `agents/`, `themes/`, `output-styles/` into `~/.claude/`, and `shguard/config.toml` into `~/.config/shguard/` (the path a plain `shguard` reads; the hook reads a store copy, see Pitfalls). Referenced from `settings.json` by `$HOME/dotfiles/...` (`~/dotfiles/...` for `mod/`) path instead: `hooks/save-transcript.ts`, `hooks/compact-instructions.md`, `statusline.ts` (`~/.claude/hooks` is herdr's own directory), and `mod/` (the `dotfiles-mod` plugin, via `env.CLAUDE_CODE_PLUGIN_DIRS`; see `hooks/README.md`). |
| `claude-code/rules/coding-guidelines/` | Gitignored. `setup.sh` rebuilds it from `install/autoload.txt` in `~/engineer/coding-guidelines` (separate repo `tsukasaI/coding-guidelines`, the owner of code conventions), linking those guides here so they load as user-level rules, except in this repo (`claudeMdExcludes` in `.claude/settings.json`). It also links `~/.claude/coding-guidelines` to the whole checkout, which the `coding-guidelines-pull` launchd agent in `nix-darwin/flake.nix` keeps on `main`. |
| `nix-darwin/pstack-skills.{nix,txt}` | Third-party pstack skills (`cursor/plugins`, flake input `pstack`, pinned by rev in the URL). The listed ones go to `/etc/pstack-skills`; `setup.sh` links each into `claude-code/skills/` (gitignored via a generated `claude-code/skills/.gitignore`) and pi reads the directory. Re-audit the pin quarterly, and read upstream's diff before bumping it (steps: `docs/pstack-adoption.md`). |
| `claude-code/skills/rex/` | The stub `rex skill setup` writes; tracked so a fresh clone has it and a change to it is reviewed. If Rex rewrites it, commit that change through its own PR. The guide the stub loads comes from the installed Rex version, neither pinned nor reviewed: the `rex` commands it suggests are limited only by the shguard rows and the `permissions.ask` prompts in `claude-code/settings.json` (#214). `setup.sh` does not run `rex skill setup`, which reformats the linked `settings.json`. Rex's own copy in `~/.agents/skills/rex` and its state in `~/Library/Application Support/rex/` stay unmanaged. |
| `.claude/` | Project-scoped Claude state for *this repo only* (plans, memory, local settings, skills, rules, worktrees). Not the same thing as `claude-code/`. |
| `nvim/` | lazy.nvim: a plugin's keymaps live inside its own spec in `lua/plugins/`, not in `init.lua`. |
| `git/` | Global gitconfig; `gitconfig-oss` swaps `user.email` for `~/oss/**` via `includeIf`. `agent-guard` checks agent commits (Conventional Commits, English, no main outside ops) in every repo through config-based hooks (`hook.*`, git 2.54+), not `core.hooksPath` (see Pitfalls). |
| `docs/` | Investigation memos specific to this repo (see Personal knowledge store in Concepts). |
| `ghostty/` | Terminal config. |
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
  supplies a SessionStart hook (`~/.claude/hooks/`, outside this repo).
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
- **More pitfalls load by path.** Those for `nix-darwin/` (flake.nix,
  Homebrew taps) and for the sandbox, `permissions` and shguard files
  (Keychain access, `Read` rule vs `denyRead`, shguard) are in
  `.claude/rules/`, loaded when a matching file is read. Read them first
  when a task touches those areas through Bash alone.
- **Known debt is catalogued.** Closed GitHub issues (security /
  architecture / quality / claude-config) document past structural
  problems, in Japanese. Run `gh issue list --state all` before filing a
  "new" finding, and follow the issue body structure `/maintain-sweep` sets
  for its triage agent (問題の所在 → 推奨される対応方針).
