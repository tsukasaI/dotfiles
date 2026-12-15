# Pi

## Safety (bash is sandboxed; other tools are gated only by extensions)

- Nothing asks for approval. The shguard extension blocks every bash command
  shguard does not allow; the file-guard extension blocks reads of secret
  paths and writes to gitleaks configs, lockfiles, and guard files. Act as if
  each command is final.
- Bash runs in an OS sandbox: writes reach the cwd and `$TMPDIR` (a new
  directory for each command), and the network reaches allowlisted domains
  only. If the TUI warned that the sandbox does not run, bash is unsandboxed
  and shguard allows fewer commands.
- `git push/fetch/pull`, `gh` and `go mod`/`go get` need the network or the
  Keychain and run outside the sandbox, but only as the sole command on the
  line: no `&&`, `;` or pipe. For git, put `origin` right after the subcommand
  (`git push origin <branch>`, `git push -u origin <branch>`).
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
