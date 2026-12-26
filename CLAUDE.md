# CLAUDE.md — dotfiles

Personal macOS configuration for one machine, managed by nix-darwin plus
`setup.sh`. Public repo: `tsukasaI/dotfiles`.

**The main checkout is live.** `setup.sh` symlinks it into `$HOME`, and
`settings.json` references hooks by `$HOME/dotfiles/...` paths, so a file in
`~/dotfiles` is the running system, including the guardrails of the session
editing it. Changes go through a PR from a worktree and go live when the
main checkout pulls `origin/main` (steps: `worktree-flow` skill).

- **Worktrees only under `.claude/worktrees/`** (what `EnterWorktree` does):
  the sandbox and the Edit guards cover only that path. Never run `setup.sh`
  inside a worktree: it repoints the `$HOME` symlinks at the worktree, which
  `ExitWorktree remove` then deletes.
- **`claude-code/` is the global Claude Code config; `.claude/` is this
  repo's own.** `~/.claude/skills` points at the main checkout, so an edit
  there is live at once, committed or not. Check `git status` in
  `~/dotfiles` before assuming `main` equals the running state.
- **Guards run from store copies** (the list: `nix-darwin/claude-guards.nix`).
  An edit to one changes nothing, even after merge and pull, until the user
  reads `guard-diff` and switches. To test before then, run the repo script
  directly, not the installed command; for `config.toml`, the parity suite.
- **Edit live config with Edit/Write, never from Bash**: `denyWrite` in
  `claude-code/settings.json` covers it. Sandboxed git operations that
  rewrite the worktree (`stash`, `merge`) fail on those paths, and
  `git log --show-signature` can't verify in the sandbox; both are expected.
- **Never reintroduce a global `core.hooksPath`.** lefthook and `pre-commit`
  refuse to `install` while one is set, which breaks every other repo on
  this machine.
- **When a doc disagrees with the code, the code wins, and the same PR fixes
  the doc** (not the global report-only default): docs here are live config.
- `.claude/rules/` holds the pitfalls for `nix-darwin/`, `pi/`, the sandbox
  and shguard, loaded when a matching file is read. Read them first when a
  task touches those areas through Bash alone.
- Before filing a finding, run `gh issue list --state all`: past problems
  are recorded in closed issues. Issue bodies follow 問題の所在 →
  推奨される対応方針.

## Commands only the user runs

- Apply: `sudo darwin-rebuild switch --flake ~/dotfiles/nix-darwin`
- Build without activating:
  `darwin-rebuild build --flake ~/dotfiles/nix-darwin#Ino-macbook-air`.
  Name the host: the sandbox sees the LocalHostName `MacBook-Air`.
- Update flake inputs: `nix flake update` in `nix-darwin/`, then switch.
- `lefthook install`, after a pull that changes hooks or lefthook config.
- `claude-code/scripts/push-to-turso.sh`: never run or automate it. Its
  credentials are kept out of Claude's process tree on purpose.
