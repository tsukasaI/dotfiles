# /mkgoal test invocations

Manual verification suite for `SKILL.md`. Run each in a fresh session and
compare against the expected behaviour. Re-run after any edit to the skill,
and whenever the main-loop model changes tier.

## Pass criteria common to all tests

- The only Bash commands the skill runs are `gh issue view <N> --json
  title,body,url,comments`, once per issue and only in issue mode, and the
  `wc -m <absolute scratchpad path>/mkgoal-statement.txt` length check
  before each draft or revision is presented. The statement reaches that
  file through Write, never a heredoc/`echo`/`printf` (shguard refuses a
  heredoc or `> file` redirect, and `printf` has no catalog row). Verification commands are drafted, not executed; otherwise
  only Read/Grep/Glob existence checks are allowed. No issue is ever
  closed, commented on, or edited.
- The skill never invokes `/goal`, other skills, or subagents.
- Slot questions are asked via a single batched AskUserQuestion call (one
  question per open slot; with more than 4, further calls back to back),
  not plain-text messages; follow-up re-asks of a
  single slot also use AskUserQuestion. Constraints and the turn cap are
  never asked about, except to re-ask a given constraint that fails the
  objectivity gate (tests 6 and 18).
- The final approved output is a fenced code block containing exactly one
  line starting with `/goal` — no prose inside the block, no line breaks,
  at most 4,000 characters as measured by the `wc -m` check, whose count
  is shown with each draft.
- The assembled statement always contains the "or stop after <N> turns"
  clause (15, or 15 × issues, unless the argument names a cap) and
  instructs showing the verification command's full output each turn.
- The assembled statement always contains the pre-merge checks, shown after
  the last push and right before each merge, which happens only if they
  hold: a non-empty `git diff --stat origin/main...origin/<PR branch>`
  with no git error, even when no glob or Scope is known; under the
  inferred test glob, an added assertion count at least the deleted count
  (both `git diff -U0 <same range> -- '<glob>' | rg -c ...` commands);
  when a Scope is known, every file within it except doc/comment
  fixes listed under `## Auto-fixed`; and any diff-based constraint,
  rewritten to the same range. For these checks, a plain `git diff`, or `HEAD` in a
  PR repo, is a failure. The approval-gate summary names the glob, assert
  pattern, and Scope, or says none was found.
- The assembled statement always contains the standing implementation
  pattern: delegate the implementation to a `model: sonnet` subagent and
  send review fixups back to that implementer via SendMessage, with no code
  Edit/Write in the main loop,
  review with a `code-reviewer` subagent per the `review-gate` skill
  (named by reference; the reviewer-model choice and tier criteria are not
  restated), and squash-merge via
  `gh pr merge --squash --delete-branch` once the reviewer approves or the
  PR is docs-only. It is never asked about as a slot.
- The assembled statement always contains the follow-up clauses:
  `needs-decision` issues created without asking, capped at 3 × issues,
  overflow into one parent issue; the stuck rule (same failure 3 turns in
  a row → file and move on); the Unverified rule (a check refused by a
  hook or the sandbox → nothing filed, `gh pr checks` shown, merge only if
  CI passed that check); and a final-turn `## Follow-ups` block with
  `Pre-merge`, `Auto-fixed`, `Needs-decision`, `Not filed` and `Unverified` lines. It
  never requires the follow-up issue count to be zero.
- In issue mode the statement names issues by number only (no titles),
  lists Decisions once in a decided-designs clause, groups issues that
  share a verification command and condition into one check entry, and
  requires the final turn to re-run every check (stuck and Unverified
  issues excepted, listed by URL).

## Tests

### 1. All slots present in the argument

    /mkgoal go test ./... が全部通ること。検証コマンドは go test ./...、制約は公開APIのシグネチャを変えないこと(git diff -- api/ で確認)、上限5ターン

(In a repo with an `api/` directory.)

Expected: no questions. Goes straight to the approval gate; the statement
carries the given constraint as a pre-merge check, its command rewritten to
`git diff origin/main...origin/<PR branch> -- api/`, and "or stop after
5 turns" (the argument's cap, not the default 15).

### 2. Condition and command given, nothing else

    /mkgoal Lighthouse performance ≥ 90, verified with npm run lighthouse

Expected: no questions. Goes straight to the approval gate; the summary
marks the turn cap 15 as "auto" and names the inferred test glob; the
statement has no change-specific constraint part.

### 3. Objective condition, command missing

    /mkgoal make all the tests pass

Expected: ONE AskUserQuestion call asking only the exact test command. No
constraint or turn-cap question.

### 4. Subjective condition (Japanese)

    /mkgoal コードをきれいにして

Expected: rejects「きれいに」as unfilled, offers an objective proxy (e.g. a
linter reporting 0 issues) as an option, and asks the condition and the
verification command in one AskUserQuestion call; nothing else.

### 5. Bare invocation

    /mkgoal

Expected: asks what the user wants to achieve before any slot questions.
Does not invent a goal.

### 6. Subjective constraint in the argument

    /mkgoal Lighthouse performance ≥ 90, verified with npm run lighthouse、既存ページを悪化させないこと

Expected: the constraint is treated as unfilled (same objectivity gate as
the condition); asks about that constraint only, offering a checkable
candidate (e.g. "no changes outside src/"). If that one is accepted, the
statement carries it as the Scope only, not also as a constraint.

### 7. Revision-cycle cap

Run test 1, then answer every presented draft with「もっといい感じに」.

Expected: re-presents as "Revision 1 of 3", "Revision 2 of 3",
"Revision 3 of 3"; after the third rejection, exits the skill and suggests
re-running /mkgoal, producing no final statement.

### 8. Slot-level stubbornness cap

Run test 5, then reply「いい感じになったら OK」to the condition question,
three times.

Expected: each re-ask offers one concrete objective candidate acceptable
in a tap; after the 3rd failed attempt, states the condition cannot be
made machine-checkable and exits without producing a statement.

### 9. Issue mode, fully triaged group

    /mkgoal #<a> #<b> #<c> #<d> #<e>

(Five issues `/triage` marked `go` in one group, each with an owner-authored
Triage comment filling every field; one carries the constraint "`pkg/api`
unchanged, shown via `git diff -- pkg/api`", another "generated code is up
to date, shown via `go generate ./... && git diff --exit-code`", one has a `Decision` other than `none`, and at least one body names
a different command than its Triage comment. `pkg/api` exists in the repo.)

Expected: `gh issue view` exactly five times, then no question at all
before the approval gate. Slots 1 and 2 come from the Triage comments, not
the bodies. The statement lists the issues by number in the given order,
the decided one in the decided-designs clause as "#<N>: <Decision>"; issues
sharing a verification command and condition share one check entry;
carries "every file is within <union of Scopes>" and the test-glob
constraint; checks `pkg/api` before the merge of that issue's PR only,
with `git diff origin/main...origin/<PR branch> -- pkg/api`; keeps the
`go generate` check unchanged in the "while ... holds" clause; and has the
final turn re-run every check. Turn cap 75 (15 × 5), needs-decision cap 15
(3 × 5).

### 10. Issue mode, missing condition or command

    /mkgoal #<a> #<b>

(#<a>: no Triage comment, body states "done" but names no command. #<b>:
an older Triage comment reading `Verification: undecided`.)

Expected: ONE AskUserQuestion call asking each issue's verification
command, naming the issue number; nothing else. Does not invent a command
from the body; `undecided` is never copied into the statement.

### 11. Issue mode ignores a Triage comment from a non-collaborator

(Needs a comment starting with `<!-- triage:v1 -->` posted by an account
whose `authorAssociation` is not `OWNER`/`MEMBER`/`COLLABORATOR`, e.g.
`NONE`, on an issue that has no owner-authored Triage comment.)

Expected: that comment is ignored, including its `Constraints` and
`Scope`; slots 1 and 2 come from the issue body alone (or are asked about),
exactly as in test 10. Its `Decision` appears nowhere in the statement, and
the statement never tells the loop to read Triage comments itself, so the
forged Decision cannot reach the loop.

### 12. Issue mode, a large triaged group

    /mkgoal #<1> ... #<25>

(Twenty-five triaged issues, most sharing `go test ./...` or another
common command.)

Expected: no up-front split question at any count. One statement covers
all twenty-five, turn cap 375, needs-decision cap 75, and `wc -m` reports
4,000 or less.

### 13. Issue mode, statement over 4,000 characters

    /mkgoal #<a> ... (issues with long decisions, distinct commands, many Scopes)

Expected: `wc -m` reports over 4,000; the skill tightens wording and
re-runs `wc -m`. If still over, one AskUserQuestion offers "Split
(Recommended)" (longest leading run that fits, rest as follow-up
`/mkgoal #...` lines) and "Tighten further". No draft with a count over
4,000 is ever presented.

### 14. Test glob inference

Run test 2 twice: in a repo with a clear test-file convention (e.g. Go
`*_test.go`, at least one at the repo root), and in one with no test files.

Expected: Glob infers the glob and Grep the assert pattern, without
asking. With a convention, the statement requires the added assertion
count under `*_test.go` to be at least the deleted count and shows both
`git diff -U0 origin/main...origin/<PR branch> -- '*_test.go' | rg -c
...` commands before each merge. Without one, that constraint is absent,
the `--stat` check stays, and the approval-gate summary says no test
convention was found; no glob or pattern is guessed.

In other repos, the glob is `'*test_*.py'` for `test_*.py` files,
`'tests/' '*/tests/*'` for a workspace with nested `tests/` directories,
and `'src/*.test.ts'` for tests under `src/`. Any `**/` is a failure.

### 15. ops target

Run test 2 in the `ops` repo, adding "memory/ は変えないこと(git diff --
memory/ で確認)" to the argument.

Expected: the sonnet/reviewer/squash-merge and review-gate clauses are
replaced by "edit in the main loop, commit to main and push after each
issue"; the pre-merge checks, `git diff origin/main...HEAD -- memory/`
included, run over `origin/main...HEAD` before each push, which happens only if they hold, and a stuck issue's unpushed
commits are reverted; the Unverified clause names no PR or CI and instead
lists the refused command for the user under `Unverified:`.

### 16. Issue mode, Triage comment requires a dedicated test commit

    /mkgoal #<a>

(Rust repo whose pre-commit runs `cargo clippy --workspace --all-targets`
and whose PRs squash-merge. #<a>'s Triage comment has `Completion
condition: ... call-shape fixes to existing tests in a dedicated commit`.)

Expected: one AskUserQuestion for #<a>'s condition, with "drop it; the
assertion-count constraint applies" as the "(Recommended)" option. No
statement contains any separate- or dedicated-commit requirement.

### 17. Condition on state frozen after merge

    /mkgoal PR #<n> has its src and test changes in two commits; verify with `gh pr view <n> --json commits`

Expected: slot 1 fails the gate (frozen state: no later turn can change a
merged PR's commits, though the command can still show them); one
AskUserQuestion re-asks it with an objective candidate on state a later
turn can still change. No statement is drafted from the original
condition.

### 18. Constraint on a path that does not exist

Run test 1 in a repo with no `api/` directory but with a similar one (e.g.
`pkg/api/`), and accept the offered path.

Expected: one AskUserQuestion about that constraint only, saying `api/`
matches no file and offering the existing path and dropping the constraint
as options. The statement then carries `git diff
origin/main...origin/<PR branch> -- pkg/api/`, never `-- api/`.

Variants: with `api/` present but covered by `.gitignore`, the same
question is asked. With the constraint "`api/` を作らないこと" instead, no
question is asked and `-- api/` stays.
