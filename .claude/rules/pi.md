---
paths:
  - "pi/**"
---

# pi/

Pi coding agent on API-key billing, kept off Claude Code's subscription.
Behavior is in the code and in the test names of `pi/tests/` and, under
`tests/`, `pi-bash-sandbox`, `git-sandbox-paths` and `sandbox-tmpdir`; known
gaps are in `docs/threat-model.md` section 5. Below is only what none of them
shows.

- **Key**: `~/.pi/agent/auth.json` names a Keychain command. On a new Mac the
  user runs `bash ~/dotfiles/pi/create-auth.sh` once. Never use `/login`: it
  stores the key in plain text and moves billing unnoticed. pi caches a failed
  Keychain read (locked, 10 s timeout), so restart pi after one; until then it
  falls back to an exported `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_OAUTH_TOKEN` or
  `ANTHROPIC_API_KEY`, in that order.
- **Models**: never add `defaultModel`. Ctrl+S in `/model` writes it and
  `/scoped-models` rewrites `enabledModels`, both into this repo's
  `pi/settings.json`: revert either. pi compares model IDs as text, so an alias
  would pick `5-9` over `5-10`.
- **Guard files are edited by the user**: the `pi/` rows of
  `block-config-edit.sh`. Change `pi/settings.json` here, not through its
  `~/.pi/agent/` link.
- **Never add `.pi/APPEND_SYSTEM.md` to a project**: in a trusted project it
  replaces the global one, safety rules included.
- **Order around `sudo darwin-rebuild switch`**: pi loads its rules once per
  session, so quit running pi sessions before a switch that adds shguard rows.
  When removing rows, switch first and revert the pi side after.
- **Never pair a relaxed shguard verdict with a command that runs outside the
  sandbox**: `[sandbox]` in shguard's config assumes the sandbox is there.
- **Submodules**: the sandbox's denies on git pointer files also stop the first
  `git submodule update`, any ref with `config` or `hooks` as a path component
  in a submodule, and commits and fetches in a submodule whose name has one.
  Run these outside the sandbox.
- **Shared skills** come from `~/.claude/skills/`, and pi finds `rex` by itself
  in `~/.agents/skills/`. pi does not substitute `$ARGUMENTS`: copy the
  fallback from `handover`, and put pi-only steps in an `## In pi` section as
  `review-gate` does.
- **`pi-container`** is for reading untrusted material and loads none of the
  extensions, so none of their guards. Don't use `--rw` for such material.
  `/usage` does not count these runs. Run `pi-container --build` after a pi
  update or a `Dockerfile.pi` change.
- **Themes**: run `/reload` after an edit. When pi updates, compare
  `flat-dark.json` with the built-in `dark.json` for added tokens.
- **New extensions**: pi loads every `.ts` file in `extensions/`, so tests go
  in `tests/`. To check loading without a model call, send
  `{"type":"get_commands"}` to `pi --mode rpc --no-session`.
