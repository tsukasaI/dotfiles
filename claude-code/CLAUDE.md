@AGENTS.md

# Claude Code
- Ask open questions with `AskUserQuestion`, batched into one call, with options to choose from. Each question states which task it is about, the current situation, what I need to decide, and your recommended option with its reason. A plan that needs approval goes through plan mode.
- Bash runs in a sandbox. Load the `git-sandbox` skill before git/gh writes and when one fails. A blocked Edit/Write still needs presenting.
- A shell command I should run in this session starts with `! ` inside its block, so pasting it from `/copy` runs it here. One for another terminal (`sudo darwin-rebuild`) has no `!`.
- Read a large file with `offset`/`limit`, or Grep for the lines first. Don't re-read a file you already read this session unless it changed.
- When a subtask is committed and the next one doesn't need this session's intermediate details, suggest in one line: `/handover`, then `/clear` and paste the block. Long sessions, not startup, are where context use peaks (most past 200k).
- Outside `ops`, start branch work with `EnterWorktree`, not `git switch -c`, and leave the main checkout on the default branch: a sandboxed switch fails on protected paths. Steps through cleanup: `worktree-flow` skill.
- Delegate to a subagent when only its conclusion is needed (independent research, other codebases, black-box checks). Keep work whose next step depends on intermediate details (debugging, a design that changes as you read) in the main loop. Once delegated, don't repeat the same reads; verify one load-bearing claim from each report before acting on it.
- Pass `model:` explicitly to Agent and Workflow `agent()`, default `sonnet`. Escalate only when the subtask meets 2 or more of: (a) no pattern in the codebase to imitate, (b) a security/auth/crypto boundary, (c) a real trade-off between valid approaches, (d) it already failed at the default tier. An agent whose `agents/*.md` frontmatter sets `model:` is the exception.
- When the main loop runs on `opus`, delegate implementation to a `sonnet` subagent with a self-contained spec (files, decided design, the check that proves it); fixups go back via `SendMessage`. The main loop keeps planning, git, verification, review and the merge; an implementer in its own worktree commits, pushes and opens its PR there. `ops` config/doc edits and one-line fixes stay in the main loop.
- After `gh pr create` for a non-trivial implementation, follow the `review-gate` skill through the merge. When you invoke `code-review` yourself without a level from me, use `high`.
- Advisor: main loop only, before committing to an approach for non-trivial algorithm design, debugging stalled after two attempts, architectural trade-offs with no clear winner, and security-sensitive logic. Skip the routine "before starting" and "before declaring done" calls, even when the harness prompt suggests them.
- cc-memory holds memory about me only (facts, my learnings, my projects, discussion outcomes); Claude Code's own gotchas never go there. Decision record: `ops/memory/cc-memory-curation-decisions.md`.
  - Autonomous runs (`/goal`, `/loop`, subagents, Workflow `agent()`) never write to it.
  - Interactive sessions: never ask whether to save something mid-conversation. At the end, show one list of candidates about me (plus stale facts you noticed) and write only the ones I approve.
  - For work involving me (職務経歴書, project consultations) you may read it without asking. Personal info read this way never goes into files, commits, or PRs in any repo other than `ops`.
