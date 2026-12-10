---
name: worktree-flow
description: Branch → PR → merge → cleanup in a git worktree, for every repo except ops (it commits to main). Load before starting branch work there, before resuming a branch from an earlier session, and when merging a PR or cleaning up worktrees and branches afterwards.
---

# Branch work in a worktree

Work on a branch in a worktree and leave the main checkout on the default
branch. `.claude/skills`, `.claude/settings*.json`, `.claude/hooks` and
`.git/hooks` are protected by Claude Code itself (`allowWrite` cannot reopen
them), so a sandboxed `git switch` to a branch that differs there fails
partway. A session's own worktree under `.claude/worktrees/` takes Edit and
sandboxed `git add`/`commit`, lefthook included. Sandbox mechanics for the
git/gh commands below: `git-sandbox` skill.

## Start

- New work: `EnterWorktree` with a `name`. It branches from
  `origin/<default>` and names the local branch `worktree-<name>`. Name the
  remote branch at push time: `git push -u origin HEAD:<type>/<slug>`, then
  `gh pr create --head <type>/<slug>`.
- Run `gh pr create` only after the push succeeds, not alongside it. A new
  branch rejected as `non-fast-forward` or `fetch first` means an old remote
  branch has that name (coding-guidelines #80 opened on that branch's stale
  commit): push under another name and use it in `--head`; never pull or force.
- An existing branch (someone else's PR): `git worktree add` fails in the
  sandbox. Give the user `git worktree add .claude/worktrees/<name> <branch>`,
  then enter it with `EnterWorktree` `path`.
- Resuming a worktree from an earlier session: `git worktree list`, then
  `EnterWorktree` `path`.
- A branch cut before `main` changed `lefthook.yaml`: the pre-commit hook
  runs the worktree's own copy, so the old hook can block every commit
  (slotfinder #127 kept checking a removed submodule). Merge `main` in
  before committing. That merge rewrites a protected `lefthook*` file, so
  give the user `git -C <worktree> merge --no-edit origin/main`; a merge, not
  a rebase, so no force push is needed, and the squash merge drops it.
- Never `git switch` inside a worktree either: its `.claude/skills` is
  protected the same way. One worktree per branch.

## Merge and cleanup

After review-gate approves:

1. `gh pr merge --squash --delete-branch` from the worktree. It deletes the
   remote branch.
2. Confirm `gh pr view --json state` says `MERGED`.
3. `ExitWorktree` with `action: "remove"` and `discard_changes: true`. It
   deletes the worktree and the local branch. The flag is needed because a
   squash merge leaves the branch's commits unmerged by ancestry; pass it
   only after step 2.
4. In the main checkout: `git pull --rebase origin main`, then
   `git remote prune origin` to drop tracking refs of deleted remote
   branches.

In `dotfiles` the main checkout is the live config, so the merge is not
live until step 4, and step 4 has two limits:

- First run `git status --short` in `~/dotfiles`. If any line other than
  `??` shows (a tracked file changed), stop and report it instead of
  pulling: the pull's autostash could leave conflict markers in a live
  file.
- Pull `origin main` only, never another remote or branch.

Then tell the user when the merged diff touches a file that runs from a
store copy (the `nix-darwin/claude-guards.nix` list): that change waits for
`guard-diff` and `sudo darwin-rebuild switch`. A merged
`nix-darwin/flake.lock` change waits for the switch too, unless the user
already switched to it; `guard-diff` does not show it.

Observed (slotfinder #129, #127, #131): step 1 run inside a worktree
merges and deletes the remote branch without error. For a worktree entered
by `path`, gh prints "skipping local delete" for the checked-out branch;
hand the user the cleanup commands below.

## What Claude can't remove

`ExitWorktree` removes only a worktree this session created. One entered by
`path` (an earlier session's, or one the user added) stays, and sandboxed
`git worktree remove` and `git branch -d/-D` fail or are refused by shguard.

- At the session's end, if such a worktree's PR is `MERGED`, give the user
  `git worktree remove <path>` and `git branch -D <branch>` for it.
- When the user asks to tidy up: list `git worktree list` and `git branch`,
  check each branch's PR with `gh pr list --state all --head <remote-branch>`
  (a `worktree-<name>` branch's remote name is its upstream,
  `git rev-parse --abbrev-ref <branch>@{upstream}`), and
  hand over the commands above for the merged or closed ones only. Never for
  a branch with no PR or an open one.
- When a session ends while still in a worktree, Claude Code asks the user
  to keep or remove it; keep it only if work remains.
