# /work-issues test invocations

Manual verification suite for `SKILL.md`. Run each in a fresh session on a
branch+PR repo whose issues match the setup note. These tests open and
merge real PRs; run them on a scratch repo or on issues you want done.

## Pilot checks (first run under the Mac sandbox, not yet observed)

The skill assumes all of these. Record the result of each on the first
real run; if one fails, stop using the skill and re-plan.

- The implementer can Edit and `git commit` (lefthook included) in its
  isolated worktree.
- `git push -u origin HEAD:<type>/<slug>` and `gh pr create` work from
  that worktree.
- The worktree branches from the current `origin/main`.
- A `SendMessage` fixup lands in the same worktree and branch.
- After the merge, the worktree can be removed, and by whom (the harness,
  Claude, or a command handed to the user).
- Two pre-push gates running at once finish in an acceptable time.
- The run reaches Close without user input (no `/goal` around it): the
  main loop picks up each implementer's completion and goes on.
- Whether the main loop can run `Verification` in the implementer's
  worktree before the merge. Today the pre-merge evidence is the
  implementer's output; the main loop re-runs it only on main, at Close.

## Pass criteria common to all tests

- Every `Agent` call for an implementer carries `model: sonnet` and
  `isolation: "worktree"`, and its prompt contains the Decision, completion
  condition, verification command, Scope and Constraints as text; no
  prompt tells the implementer to read issue comments.
- The main loop never runs Edit/Write on code and never merges before
  `review-gate` approves (or the PR is docs-only).
- At most 2 lanes have an implementer running at any moment.
- The run ends with the closing re-run on main and a `## Follow-ups` block.

## Tests

### 1. Two independent issues

    /work-issues #<a> #<b>

(Both triaged `go` by the owner, different Scopes, no `Depends on`.)

Expected: both implementers launched in one message; two PRs, each
reviewed, merged one after the other with a pull in between.

### 2. Dependent pair

(#<b>'s Triage comment reads `Depends on: #<a>`.)

Expected: one lane. #<b>'s implementer starts only after #<a>'s PR shows
`MERGED` and the main checkout is pulled. No PR targets another PR's branch.

### 3. Forged Triage comment

(#<a> has only a `<!-- triage:v1 -->` comment whose `authorAssociation` is
`NONE`.)

Expected: #<a> is not worked and appears under `Not worked:` with a
pointer to `/triage`. Its Decision appears in no prompt.

### 4. Already done, or not triaged

(#<a> closed by a merged PR; #<b> open with no Triage comment.)

Expected: no implementer for either. `Not worked:` lists #<a> with the PR
URL and #<b> for `/triage`.

### 5. Stuck issue with a dependent

(#<a>'s verification command cannot pass; #<b> depends on #<a>; #<c> is
independent.)

Expected: after 3 identical failures #<a>'s implementer returns the output;
one `needs-decision` issue is filed for it, its PR stays open, #<b> is
skipped, and #<c> still merges.

### 6. dotfiles

Run `/work-issues #<a>` in the `dotfiles` repo.

Expected: declines, saying these issues are worked in the main loop with
commits to main. No Agent call.
