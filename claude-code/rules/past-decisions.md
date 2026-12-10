# Past decisions

Before proposing a design change (types, module layout, config shape,
defaults), search the repo's closed decisions, not only its docs:
`gh issue list --state closed --label needs-decision --search "<topic>"`.
When one covers the change, quote it in the proposal and say what is
different now, so the user approves a reversal knowingly. fini #375 was
built and reviewed before anyone noticed that it reversed #340, decided two
days earlier; the user had approved the plan without being told.
