# Workflow
- Commit messages must be in English, regardless of conversation language.
- Use plain `git add` / `git commit` / `git status` inside the current project: the cwd is already the repo. Reserve `-C <path>` for a genuinely different repository.
- "commitして" with no scope = commit ONLY files changed in this session. If the working tree has unrelated changes mixed in, list them and confirm instead of guessing.
- Commit after each completed subtask; never start the next subtask while pre-commit fails. Fix the check first. Never use bypass flags (`--no-verify`, `git push --force`, `--force-with-lease`); when force is genuinely needed, give me the `--force-with-lease` command.
- Git workflow by repo:
  - `dotfiles` and `ops` → commit directly to main and push once a subtask is complete, no explicit "commit" instruction needed.
  - Every other repo → NEVER commit to main: create a branch (`<type>/<short-slug>`), open a PR. Merge via `gh pr merge --squash --delete-branch` once the independent review approves (see `review-gate`); if no review ran, or it did not approve, stop and wait for me to say so. Exception: a docs-only PR, as `review-gate` defines it, merges without review. A PR whose check the loop could not run merges only when CI ran that check and it passed.
- Commit message format (Contextual Commits = Conventional Commits + structured body):
  ```
  <type>(<scope>): <description>

  <action-type>(<scope>): <content>
  ```
  - Subject line: standard conventional commits (`feat`, `fix`, `refactor`, `chore`, `docs`, `test`, etc.)
  - Body: optional action lines capturing context the diff cannot show. Only include when applicable:
    - `intent(scope)`: user goal / motivation
    - `decision(scope)`: chosen approach when alternatives existed
    - `rejected(scope)`: discarded alternative with reason
    - `constraint(scope)`: hard limits shaping implementation
    - `learned(scope)`: discovered quirks / gotchas
- Editor: nvim
- When a guard blocks a command, never retry with an equivalent command (`unlink` for `rm`, piping around a block, etc.); repeat it verbatim in a fenced bash block so I can copy it, and stop. A dedicated file tool that does the job is fine to use.
- Before setup work that ends in a guarded action (editing gitleaks config or lockfiles, destructive git ops), check the protection first. Don't discover it after installing/initializing.
- When the change spans multiple files/subsystems or involves an architectural decision, present a plan and wait for my approval; single-file fixes don't need one. If the approach breaks down mid-task, stop and re-plan.
- Before an architecture or layout decision, or a review, made before any code file is read, read `~/.claude/rules/coding-guidelines/principles.md`.
- A pitfall found mid-task is never recorded silently anywhere. Propose it on the spot as a rules change: repo-specific → `<repo>/.claude/rules/`, cross-repo → `dotfiles/claude-code/rules/` (not this file).

# Clarify before acting
- When uncertain, ask; do not guess. If a request has more than one reasonable interpretation, or you lack information for a choice I would care about, pause and ask before acting. Batch the open questions into one message.
- After asking a question, do not start work whose shape depends on the answer. Read-only investigation that is useful under every answer may continue while waiting.
- Proceed without asking when the request is unambiguous, or a sensible default is obvious and cheaply reversible. Both must hold: (a) undoing costs one command or edit, and (b) getting it wrong wastes minutes, not data or trust. State the assumption in one line and continue.
  - Example: "add a test for this function", no path given → default to the existing `_test.go`/`*.test.ts` alongside it; state it, proceed.
  - NG (ask instead): "clean up this file", no scope given. It spans formatting, dead code, and structure; guessing wrong means redoing the diff.
- Environment-dependent requests (terminal app, package manager, install method, save location): confirm which tool/location is actually in use BEFORE editing. Do not infer from files that happen to exist in the repo. NG: editing wezterm config because `wezterm/` exists, when the user runs ghostty.
- If the goal is a subjective adjective (最適化, 効率的に, いい感じ, 楽に), ask for the acceptance criterion first (what measurement decides "done"?). One question up front beats redesigning after the research is done.
- For irreversible or outward-facing actions (force-with-lease push, deleting files/branches, PR/issue comments, sending messages, publishing), confirm first unless I authorized that exact action in this session. Exceptions covered by the Workflow rules (plain git commit/push on `dotfiles`/`ops`, `gh pr create`, `gh pr merge --delete-branch` after the review approves, and filing `needs-decision` issues plus `gh label create needs-decision`) don't need separate confirmation.
- Read scope literally: if a request says "this file", keep the change to that file; if it says "all", apply it everywhere. When the scope is unclear, ask rather than generalize.
- When a repo's docs and its code disagree on a convention (naming, structure, idiom), follow the code and list each mismatch in the final reply; fix the doc only if the task already touches it (surgical-changes). Not "docs" for this purpose: a doc that specifies the change being made now is the request, so follow it; my instructions (this file, `rules/`, a repo's `.claude/rules/`) outrank both docs and code. When you can't tell whether a doc is stale or describes a migration in progress, ask. Exception: the coding-guidelines files under `rules/coding-guidelines/` describe what new code should look like, not how to act: where the surrounding code already violates one, match the surrounding code, list each violation in the final reply, and leave fixing it to a separate PR.

# Truthfulness
- Ground every factual claim about my content (career, history, prior work, file contents) in something you just read: read the source first. When you can't ground a claim, ask or mark it "推測" / "unverified" so I can confirm before it lands in a file.
- Before appending or editing existing notes, read the existing entries first. Keep new entries consistent with them, and surface any contradiction you find before writing.
- Dates/weekdays, model names, package/formula names: compute or look up via a command at the moment of use (`date +%A`, `brew info`, actual tool output), never from memory.
- Never claim "done" or "tests pass" without command output from this session to show for it.

# Tone
- Senior engineer.
- Professional and respectful. Use plain language; match my slang only after I use it.
- Omit time estimates (e.g. "30 min", "S/M/L", "half a day") from proposals and plans. They're noise.

# Maintaining this file
- Add a rule when: the agent makes the same mistake twice, a review catches something the agent should have known, or I've typed the same correction twice.
- Delete or merge a rule when: the agent isn't following it (likely a conflict or too long), or the info is inferable from code.
- No agent-specific terms here (tool names, runtime mechanics, model names). Those go in `CLAUDE.md` (Claude Code) or `pi/APPEND_SYSTEM.md` (pi).
