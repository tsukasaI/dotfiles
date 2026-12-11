# Past decisions

Before proposing a design change (types, module layout, config shape,
defaults), check the repo's closed decisions, not only its docs. List them
and scan the titles:
`gh issue list --state closed --label needs-decision --limit 200 --json number,title`
(in dotfiles, also `--label harness-hypothesis`). Don't narrow it with
`--search`: that needs every word to match, and many titles are Japanese.
Read a match with `gh issue view <N> --json body,comments`; the decision is
the OWNER/MEMBER/COLLABORATOR comment that states the chosen option, the
latest if several, not the option the body recommends. If `gh` is
unavailable, say so in the proposal.

When one covers the change, quote it in the proposal and say what is
different now, so the user approves a reversal knowingly. fini #375 was
built and reviewed before anyone noticed that it reversed part of #340,
decided two days earlier; the user had approved the plan without being told.

An open `needs-decision` issue can already be decided: the test in the first
paragraph applies to it too, and the issue stays open until the change lands.
Read its comments before presenting it as undecided. coding-guidelines #71 was
decided on 2026-12-06 and was offered to the user as an open question again
five days later.
