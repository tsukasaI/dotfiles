---
name: git-sandbox
description: How git and gh behave inside this Mac's Claude Code Bash sandbox and shguard. Load before running git or gh commands that create branches, commit, push, pull, open or merge PRs, file issues, or call gh api; and when a git or gh command fails with "Operation not permitted", an SSH or keychain error, or a shguard deny.
---

# git / gh inside the Bash sandbox

Patterns that the sandbox or shguard denies by mechanism, not by policy:

- Never put `secret` or `credential` in a branch name: the ref lock file
  (`.git/refs/heads/...secret....lock`) matches the `**/*secret*` /
  `**/*credential*` sandbox denyRead glob, so `git switch -c` fails.
- Create branches with `--no-track` (`git switch -c <b> --no-track origin/main`,
  `git worktree add --no-track -b <b> <path> origin/main`): the sandbox
  write-protects `.git/config`, so recording the upstream fails. Set the
  upstream with the unsandboxed `git push -u origin <b>` instead.
- The sandbox also write-protects `lefthook*`, `.lefthook*`, `.gitleaks.toml`,
  `.gitleaksignore` and `.git/hooks` in every repo under `~`. A sandboxed
  `git switch`, `merge`, `rebase` or `cherry-pick` that has to rewrite one of
  them fails partway; give the user the command, or use the unsandboxed
  `git pull --rebase origin main` for that case. Avoid the switch altogether
  with a worktree (below).
- A repository initialized during the session stays read-only to sandboxed
  git: `git add` fails creating `.git/index.lock` (Operation not permitted)
  for the rest of the session. After `git init`, hand the first commit to the
  user or restart the session.
- `lefthook install` with no config file creates an all-comments
  `lefthook.yml` and reports "All good" with no hooks registered. Put the
  config (`lefthook.yaml`) in place first, then install.
- shguard refuses `git commit -F`, which its row doesn't list. Pass a multi-part
  message with repeated `-m`, one per paragraph.
- shguard refuses a `gh` body file outside `/private/tmp` and the repository
  (`dotfiles-gh-upload-path`: gh runs unsandboxed and uploads it), and
  `gh api` with `-X`/`-f`/`-F`/`--input`, which turn it into a write.
- shguard refuses `gh` with `-R`/`--repo` or a URL operand, which can send the
  token to another host, so `gh pr` commands reach only the cwd's repository.
  Read another repository with a GET `gh api repos/<o>/<r>/...` (`-H` is refused
  too); give the user the command for a write.

## Branch work in a worktree

Outside `dotfiles`/`ops`, work on a branch in a worktree instead of switching
the main checkout. `.claude/skills`, `.claude/settings*.json`, `.claude/hooks`
and `.git/hooks` are protected by Claude Code itself (`allowWrite` cannot
reopen them), so a sandboxed switch to a branch that differs there fails. A
session's own worktree under `.claude/worktrees/` takes Edit and sandboxed
`git add`/`commit`, lefthook included.

- Start with `EnterWorktree`. It branches from `origin/<default>` and names
  the local branch `worktree-<name>`. Name the remote branch at push time:
  `git push -u origin HEAD:<type>/<slug>`, then
  `gh pr create --head <type>/<slug>`.
- Don't `git switch` inside the worktree either: its `.claude/skills` is
  protected the same way.
- An existing branch (someone else's PR): `git worktree add` fails in the
  sandbox, so give the user `git worktree add <path> <branch>` with a path
  under `.claude/worktrees/`, then enter it with `EnterWorktree` `path`.
- Cleanup after review-gate approves: run
  `gh pr merge --squash --delete-branch` from the worktree, confirm
  `gh pr view --json state` says `MERGED`, then `ExitWorktree` with
  `action: "remove"` and `discard_changes: true` (a squash merge leaves the
  branch's commits unmerged by ancestry; pass it only after `MERGED`).
  Finish with `git pull --rebase origin main` in the main checkout.
- Unverified: whether `gh pr merge --delete-branch` run inside a worktree
  fails on its local step (checking out the default branch, which the main
  checkout holds). The remote merge completes either way; the cleanup
  above recovers. Replace this line with the observed result.

## Excluded commands and what shguard allows

`git push/fetch/pull/ls-remote`, `git remote prune`, `gh`, and
`go mod download`/`go mod tidy`/`go get` run outside the Bash sandbox
(`sandbox.excludedCommands` in `settings.json`): inside it, SSH remotes
can't resolve `github.com` and `gh` can't read the keychain.

- shguard allows everyday git/gh writes (commit, rebase, `reset --soft`,
  switch, stash, fetch/pull, push to a named remote,
  `gh pr create|merge|comment`, `gh issue create|comment`, GET-only
  `gh api`) and refuses what loses work for good or has no row
  (`reset --hard`, `checkout`, `restore`, `clean`, `branch -d`,
  `gh pr merge --admin`, `gh api` writes). Unstage with
  `git reset -- <path>`. For a refused command, follow the hook-blocked
  rule in AGENTS.md (Workflow): stop and give the user the command.
- Only the exact prefixes listed there are excluded: for git, the bare form
  or `origin` after the subcommand or one of the listed flags (`git push`,
  `git push origin <branch>`, `git push -u origin <branch>`,
  `git fetch origin`, `git remote prune origin`,
  `git pull --rebase origin main`). Any other form, and any line with a
  redirect or pipe, runs sandboxed and fails SSH, so put other flags after
  `origin`.
- Every other git command, `git commit` included, runs sandboxed (GPG
  reaches its agent via `sandbox.network.allowUnixSockets`).
- Run excluded commands standalone, not chained after `cd`/`&&`, because
  every command in a chain must match the exclusion or the whole line runs
  sandboxed.
- A newline inside an argument splits the line the same way, so a
  multi-line `gh pr create -b`/`gh issue create -b` fails on the keychain:
  write the body to a file under the scratchpad
  (`/private/tmp/claude-501/...`) and pass `--body-file`.
- A backquote anywhere in the line, even inside single quotes or escaped in
  double quotes, also drops the exclusion (8 of 8 observed `gh` calls ran
  sandboxed): keep backquotes out of `--title`/`--body`/`--comment` and put
  Markdown text in a `--body-file`.
- If `gh auth status` inside the sandbox reports an invalid keyring token,
  that is the sandbox, not a broken login; never run `gh auth refresh` for
  it. shguard refuses `gh auth status` from Claude anyway: check access with
  a read such as `gh issue list` instead.
