---
name: review-gate
description: The code-reviewer gate between `gh pr create` and `gh pr merge` in branch+PR repos. Use right after opening a PR for a non-trivial implementation, when settling review findings, or deciding whether a PR may merge. Not for ops or mechanical changes; in dotfiles a config-only PR still gets the gate, unless it is a lock-only PR as defined here.
---

# Review gate

- When: run `code-reviewer` once, automatically, right after `gh pr create`.
  Give it the PR URL, the `<base>...<head>` range, and the issue's Scope if
  any: its default target is the uncommitted diff, which is empty once the
  PR is pushed.
- Model: `opus`; `fable` only for a security boundary or an architectural
  decision, since Fable's weekly quota is the scarce one.
- Approved = no critical/high finding. A classifier refusal or pause, or a
  pass from a fallback model other than the one requested, is not an
  approval.
- A critical/high finding: fix it in the same PR, sending it back to the
  implementer (global CLAUDE.md), and re-review (below);
  once the re-review reports no critical/high left, it counts as approved.
  If the fix fails or the re-review still flags critical/high, stop and
  wait for the user.
- Before merging, settle every remaining medium/low finding by the tier the
  reviewer gave it. The implementer never assigns a tier: letting it judge
  its own work as minor is the reward-hacking opening.
- Outcome table (provenance and kind as the reviewer reported them):

  | provenance | kind | tier |
  |---|---|---|
  | introduced / worsened | any, all auto-fix criteria hold | `auto-fix` |
  | introduced / worsened | behavior / security / data-loss, a criterion fails | `needs-decision` |
  | introduced / worsened | wording / status-quo / formatting / test-hardening / verify, a criterion fails | `note` |
  | existing | behavior / security / data-loss, medium | `needs-decision` |
  | existing | anything else, all low included | `note` |

  A finding the reviewer marked low-confidence, or one that re-asks a
  decided question ("previously decided #N"), is a `note` unless its kind
  is behavior, security, or data-loss. Those are still filed, with the
  earlier decision quoted, since a re-ask can be the real fix (cc-memory
  #222 re-asked part of #189 and shipped).
  A repo whose CLAUDE.md has a `## Quality bar` section settles medium/low
  findings, the implementer's own included, by that section's table
  instead of the provenance rows above and the `needs-decision` rule
  below; critical/high handling is unchanged. The reviewer marks each
  finding inside or outside the bar. An outside finding is a `note`
  whatever its provenance or kind, and its `## Not filed` line ends with
  the token `outside-bar`.
  - Auto-fix criteria, all must hold: stays within Scope (the issue's
    triage `Scope`, plus the files the PR touches, plus any doc or comment
    the PR made false); touches no public API/CLI flag, config schema,
    dependency, or security boundary; adds at least as many test assertion
    lines as it deletes (`mkgoal`'s assertion-count constraint, so a
    call-shape fix to an assertion still qualifies); estimated fix ≤ 30
    lines.
  - `auto-fix`: fix it in the same PR the same way as a critical/high fix,
    re-review (below), and list it under `## Auto-fixed` in the PR body,
    one line per finding (summary, `file:line`, its `git diff --numstat`
    line), so the user can revert it after the fact.
  - `note`: never an issue. List it under `## Not filed` in the PR body,
    with `<!-- not-filed:v1 -->` on the line after the heading, one line
    per note: severity, summary, `file:line`, `A: <recommended>; B:
    <alternative>`. `/triage` picks these up, so keep option B even when
    A is "leave as is".
  - `needs-decision`, and anything the implementer found on its own: file
    a GitHub issue labeled `needs-decision` (`gh label create
    needs-decision` if the label is missing) whose body starts with the
    decision note below, after scanning the titles from `gh issue list
    --state all --label needs-decision --limit 200 --json number,title`
    for a duplicate (`--search` needs every word to match, so it misses
    reworded titles). An open issue asking the same question is a
    duplicate: don't file. A closed one is not: file, quoting its
    decision. Open issues never block the merge.
- Decision note (`/triage` parses this shape; keep the marker and field
  names verbatim; `Severity` was added later, so older notes lack it):
  ```
  <!-- decision-note:v1 -->
  - Decide: <the question, one line>
  - Options: <A (Recommended): ...>; <B: ...>
  - Severity: <critical|high|medium|low>
  - Not auto-fixed because: <the auto-fix criterion it failed, or "found by implementer">
  - Source: <PR URL>, finding <n>
  ```
- Batch fixups: send every critical/high fix and every `auto-fix` finding
  to the implementer in one message, and re-review once after that single
  fixup, not once per finding.
- Re-review after critical/high or `auto-fix` fixups (always, even when
  small): resume the original reviewer via `SendMessage` (agent id from its
  first `Agent` call) and ask only whether the findings are resolved and
  whether the fixup added any critical/high. A new medium/low it raises
  goes under `## Not filed`, so fixups don't breed follow-ups. Its
  "resolved" verdict is less independent than a first pass, so a fixup well
  outside the original findings may warrant a fresh `code-reviewer`. A
  reviewer run inside a Workflow has no agent id, so it always gets a fresh
  one.
- Docs-only PR: no review when every changed path is `*.md` or under
  `docs/`, excluding instruction files: any file whose text an agent loads
  as instructions, such as `CLAUDE.md`, `AGENTS.md`, `.claude/**`,
  `skills/**`, `rules/**`, `agents/**`, `output-styles/**`, and in
  `dotfiles` `claude-code/hooks/compact-instructions.md`,
  `claude-code/cloud/CLAUDE.cloud.md` and `pi/APPEND_SYSTEM.md`. If unsure
  whether a file counts, it gets the review. A docs-only PR may merge
  without review; say so in the PR body. A diff that changes only
  comments in code files still gets reviewed. In `dotfiles` only this and
  the lock-only PR below skip the review: any other config-only PR there
  changes the live harness.
- Lock-only PR (`dotfiles`): no review when all of these hold, because the
  diff is then only revisions and hashes a reviewer can't judge:
  `nix-darwin/flake.lock` is the only changed path; the branch is in this
  repo, not a fork; every changed line is a `rev`, `narHash` or
  `lastModified`; the `shguard` and `pstack` nodes are unchanged
  (`flake.nix` pins them, so a lock-only change there is a moved tag or a
  hand edit). CI does not notice a repointed `owner` or `repo`, so any
  other lock diff gets the review. Merge once `gh pr checks` shows every
  check passed, `flake-check` among them; say in the PR body that no
  review ran.
- A check the loop could not run locally (refused by a hook or the
  sandbox): merge only if `gh pr checks` shows that same check passed in
  CI. "No checks reported" or pending is not a pass; leave the PR open and
  list it for the user.
- Merge via `gh pr merge --squash --delete-branch` once approved and every
  medium/low finding is settled.
- Stacked PRs (one PR's base is another PR's branch): the required check
  must pass on a branch that contains every fixup of every PR below it,
  not on a branch cut before a lower PR's fixup landed (cc-memory #284
  merged with its fixup's smoke assertions never run). Before merging a
  lower PR with `--delete-branch`, retarget the PR above it to `main`
  (`gh pr edit <n> --base main`): deleting its base branch closes it, and
  a closed PR whose base is gone cannot be reopened (cc-memory #285,
  reopened as #292).

## In pi

The gate is the same, including the outcome table and `## Not filed`;
only the mechanics differ.

- Reviewer: `subagent` with agent `reviewer` (Opus, read-only; its prompt
  is `~/.claude/agents/code-reviewer.md`), given the same target as above.
  There is no Fable reviewer: for a
  security boundary or an architectural decision, also send the diff to
  `consult_advisor`.
- Fixes go to a `subagent` worker, not the main loop.
- Re-review: pi cannot resume a subagent, so every re-review is a fresh
  `reviewer`. Give it the original findings and the incremental diff
  (`git diff <reviewed-sha>..HEAD`) and ask only whether they are resolved.
