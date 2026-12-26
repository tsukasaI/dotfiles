---
paths:
  - "nix-darwin/**"
---

# nix-darwin/

- **flake.nix specifics**: the unfree allowlist contains only `terraform`
  (any other unfree package fails eval until added). Homebrew
  `cleanup = "zap"` uninstalls anything not declared in the flake;
  nix-darwin already passes `--zap --force-cleanup` for it, so no
  `extraFlags` is needed. Key repeat, pointer tracking and scroll speed are
  set beyond the fastest System Settings allows, so moving one of those
  sliders overrides the value until the next switch.
- **Never set `nix.settings.sandbox` to `false` or `relaxed`**, and never
  add `__noChroot`: `settings.json` lets the Bash sandbox reach the nix
  daemon, so an unsandboxed builder is a way out of it. Accepted:
  fixed-output derivations still get network access around the proxy
  allowlist.
- **pstack skills** (`pstack-skills.{nix,txt}`, flake input `pstack`) are
  third-party and pinned by rev. Re-audit the pin quarterly, and read
  upstream's diff before bumping it (steps: `docs/pstack-adoption.md`).
- **Homebrew taps can't be content-pinned.** They are the exception to
  `rules/security.md`'s pin rule. `trusted = true` on each entry of
  `homebrew.taps` is required: Homebrew 5.1+ refuses third-party-tap
  formulae without it (commit `ad07cb8`). Renewal: re-justify each tap
  whenever the list changes, and at least quarterly (issue #25).
