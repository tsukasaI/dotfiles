---
name: git-sandbox
description: How git and gh behave inside this Mac's Claude Code Bash sandbox and shguard. Load before running git or gh commands that create branches, commit, push, pull, open or merge PRs, file issues, or call gh api; and when a git or gh command fails with "Operation not permitted", an SSH or keychain error, or a shguard deny. Also before running rex, and when a rex command is refused.
---

# git / gh inside the Bash sandbox

Patterns that the sandbox or shguard denies by mechanism, not by policy:

- Never use a branch name with a segment that is exactly `secrets` or
  `credentials`, or whose last segment is a denied file name
  (`fix/client-secret.json`): the ref file under `.git/refs/heads/` matches a
  sandbox denyRead glob, so sandboxed git can fail on it. `secret` or
  `credential` inside a longer segment (`fix/secret-mask`) matches none.
- `git worktree add` fails in the sandbox: create worktrees as the
  `worktree-flow` skill says. Create other branches with `--no-track`
  (`git switch -c <b> --no-track origin/main`): the sandbox
  write-protects `.git/config`, so recording the upstream fails. Set the
  upstream with the unsandboxed `git push -u origin <b>` instead.
- The sandbox also write-protects `lefthook*`, `.lefthook*`, `.gitleaks.toml`,
  `.gitleaksignore` and `.git/hooks` in every repo under `~`. A sandboxed
  `git switch`, `merge`, `rebase` or `cherry-pick` that has to rewrite one of
  them fails partway; give the user the command, or use the unsandboxed
  `git pull --rebase origin main` for that case. Outside `ops`,
  avoid the switch altogether with the `worktree-flow` skill.
  The Write guardrail for these files matches the file name, not the
  directory: a scratchpad copy named `lefthook.yaml` is refused too. Give a
  file the user will `cp` into place another name (`issue128-hooks.yaml`).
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

## Excluded commands and what shguard allows

`git push/fetch/ls-remote`, `git pull --rebase origin main`, `git remote prune`, `gh`,
`go mod download`/`go mod tidy`/`go get`, and the rex reads plus
`rex session rename` (`whoami`, `ls`/`list`, `capture`, `ls`/`list`/`inspect`
under `session`/`window`/`block`, `block types`) run outside the Bash
sandbox (`sandbox.excludedCommands` in `settings.json`): inside it, SSH
remotes can't resolve `github.com`, `gh` can't read the keychain, and `rex`
can't reach the Rex server socket. Run each `rex` command standalone.
`capture` returns the block's whole scrollback, so pick the block with `-b`;
`rex --help` and `rex version` are refused.
The execution and layout commands (`run`, `split`, `new`, `send`, `send-key`,
`wait`, `zoom`, `focus`, `window new`/`close`, `block close`) are excluded
too, but each call asks for approval, even in auto mode. `--env`,
`--interactive` and the global options are refused. Never `send`/`send-key`
to your own pane (`$REX_BLOCK`).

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
  `git fetch origin`, `git remote prune origin`). Any other form, and any
  line with a redirect or pipe, runs sandboxed and fails SSH, so put other
  flags after `origin`. For pull, only the exact
  `git pull --rebase origin main` is excluded; for another branch, run
  `git fetch origin`, then a sandboxed `git merge` or `git rebase`.
- Every other git command, `git commit` included, runs sandboxed. GPG
  signing there needs both `sandbox.network.allowUnixSockets` (the agent
  sockets) and `~/.gnupg` in `sandbox.filesystem.allowRead`; without the
  latter it fails with `No secret key`.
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
