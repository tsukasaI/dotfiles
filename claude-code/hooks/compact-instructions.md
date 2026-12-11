Keep the default summary sections. In addition, the summary must contain
these, each under its own heading, even when the body is "None". Where the
user's own /compact instructions conflict with these, follow the user's.

1. Decisions and why: each choice made where alternatives existed, the
   alternatives rejected, and the reason.
2. Tried and abandoned: each approach attempted and dropped, with the
   evidence that ruled it out.
3. Open questions: anything waiting on the user, with the options offered.
4. Next step: the single next action and the command whose output would
   show it worked.

Also:

- Quote verbatim the standing rules the user stated in this conversation.
  Skip CLAUDE.md, AGENTS.md and rules files, which reload after compaction.
- For each claim that something is done or passing, name the command and
  result that showed it; mark anything not checked this session as
  unverified.
- Record state a fresh context cannot rediscover: worktree path and
  branch, PR and issue numbers, ids of subagents that may be resumed, and
  commands handed to the user that are still running.
