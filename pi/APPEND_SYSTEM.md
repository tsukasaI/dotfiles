# Pi

## Safety (pi has no sandbox; tools are gated only by extensions)

- Every tool call runs with my user's permissions and nothing asks for
  approval. The shguard extension blocks every bash command shguard does not
  allow; the file-guard extension blocks reads of secret paths and writes to
  gitleaks configs, lockfiles, and guard files. Neither is a sandbox. Act as
  if each command is final.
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
