---
name: commit-format
description: The commit message format for every repo (Conventional Commits subject plus optional Contextual Commits body lines). Load before writing any git commit message.
---

# Commit message format

Contextual Commits = Conventional Commits + structured body:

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
