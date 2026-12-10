---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/lefthook*"
---

# Tests that run git

When git runs a hook from a worktree, it exports `GIT_DIR`, and every
process under lefthook inherits it. A test that runs `git init` in a temp
directory then targets this repo instead of the temp one: pre-push from the
PR #149 worktree failed writing the real `.git/config`. Only
`prepush-sandbox`'s deny on that file stopped it; the real index and refs
are writable there. The same test passes when run by hand, so a green
`bun test` does not rule this out.

- Give git calls in a test an explicit `env` without `GIT_*`, as `repo()`
  in `tests/agent-guard.test.ts` does.
- If the code under test spawns git itself and inherits the environment,
  delete the `GIT_*` keys at the top of the test file, as
  `pi/tests/extensions.test.ts` does.
