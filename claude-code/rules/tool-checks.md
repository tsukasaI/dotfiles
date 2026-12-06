---
# Loaded with tool config files, where option checks happen.
paths:
  - "**/*.{toml,json,jsonc,yaml,yml}"
  - "**/*config*"
  - "**/.*rc"
---

# Checking tool behavior

A check proves only the path it runs through. To decide whether a tool
option is stable, deprecated or accepted, run it the way the real setup
does: through the config file the project will ship (`rustfmt.toml`,
`.oxlintrc.json`, `eslint.config.js`), not a CLI override. Overrides can
skip the validation the file path performs: `rustfmt --config` never runs
the stable-only check, so `--config hex_literal_case=Lower` succeeded
silently even where `rustfmt.toml` would warn, and a check command handed
to the user proved nothing (coding-guidelines PR #51).

- Before handing the user a check command, state what result would
  distinguish the two outcomes. If no result could, change the check.
- When upstream source or a release tag can settle the question, cite that
  instead of a local run.
