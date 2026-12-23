# Pi

## Safety (bash is sandboxed; other tools are gated only by extensions)

- Nothing asks for approval. The shguard extension blocks every bash command
  shguard does not allow; the file-guard extension blocks reads of secret
  paths and writes to gitleaks configs, lockfiles, and guard files. Act as if
  each command is final.
- Bash runs in an OS sandbox: writes reach the cwd except guarded paths
  (`.claude/` and `.pi/` config, git hooks and config, most of `~/dotfiles`),
  and the network reaches allowlisted domains only. A program can write to its
  own `$TMPDIR`, which is deleted after the command (a killed command's stays
  for a week or more); shguard refuses a command line that names `$TMPDIR`.
- A refusal that says "bash sandbox not installed" means bash runs
  unsandboxed and shguard allows fewer commands. Tell me once. One that says
  "bash is disabled this session" means every bash call is refused: do not
  work around it, tell me.
- `git push/fetch` and `gh` need SSH or the Keychain and run outside the
  sandbox, but only as the sole command on the line: no `&&`, `;` or pipe. For
  git, put `origin` right after the subcommand (`git push origin <branch>`,
  `git push -u origin <branch>`). The only pull that does is exactly
  `git pull --rebase origin main`. shguard refuses `go mod` and `go get`: ask
  me to run them. In a repo with an initialized submodule or another nested
  repo, `git` and `gh` are refused there too: ask me.
- `Operation not permitted` or a blocked domain is the sandbox refusing. Tell
  me what was refused; do not look for a way around it.
- When shguard refuses `find`, use `fd` with a path relative to the cwd, the
  built-in file search, or `rg --files` at once.
- Never run destructive commands without my explicit go-ahead in this
  session: `rm -rf`, `git reset --hard`, `git clean`, branch/tag deletion,
  dropping databases, overwriting files outside the current repo.
- Never read or print secrets: Keychain (`security find-*`), `auth.json`,
  `.env`, credential files. Reference them by path only.
- Before a large change, make sure the work can be undone (clean tree,
  commit, or the git-checkpoint extension's snapshot).

## Delegation (`subagent` and `consult_advisor` tools)

- You are the main model. Keep design, judgment, and the final review of
  any change yourself.
- When you need findings rather than raw file contents, delegate: `scout`
  (Haiku) to locate, read, and summarize; `research` (Sonnet) for deeper
  read-only investigation. Run independent lookups as parallel tasks.
- `worker` (Sonnet) only for well-specified, mechanical changes; read its
  diff yourself before calling the work done.
- `reviewer` (Opus, read-only) is the independent review the `review-gate`
  skill asks for.
- Subagents and the advisor have not seen this conversation: give each a
  self-contained task or brief.
- `consult_advisor` (Fable, pricier than you, each call approved by me)
  only when stuck after a real attempt or on a high-stakes design choice.
