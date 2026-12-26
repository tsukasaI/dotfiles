Monthly harness review. Procedure and rationale: `docs/harness-evaluation.md`. Write only aggregate numbers and hypotheses here (public repo).

- [ ] The owner runs `bun claude-code/scripts/harness-metrics/main.ts` locally (`--month YYYY-MM`; default: the previous month) and paste the table (each axis, top handoffs, hypotheses past their review date, watchdogs)
- [ ] Have a light model (haiku/sonnet) summarize denial trends; classify 5 sampled sessions by hand (interventions needed/unneeded, and whether the session started because a human noticed something merged was broken)
- [ ] After aggregating, drop lines older than 60 days from `~/.local/state/shguard/decisions.jsonl` (it holds raw command lines)
- [ ] Judge each `harness-hypothesis` issue past its review date: keep / extend once / revert
- [ ] Budgets (`docs/harness-evaluation.md` section 13): paste the `wc -c` / `wc -l` numbers and flag any over its ceiling
- [ ] Watchdogs: guard-file commits without an issue ref, `harness-urgent` count, harness commits clustered when weekly quota was high
- [ ] Understanding check: pick one merged PR and explain it yourself (5 min)
- [ ] Propose career material candidates (owner decides; adopted ones go to cc-memory as `blog_candidate` learnings)
- [ ] Record the results here and close this issue
