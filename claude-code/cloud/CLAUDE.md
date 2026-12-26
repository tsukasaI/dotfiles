# Cloud sessions

- The environment's setup-script box holds `cloud/bootstrap.sh`, which clones
  `main` of this repo and runs `cloud/setup.sh` on the checkout. It never
  needs re-pasting: the config travels with `main`.
- `cloud/setup.sh` installs `AGENTS.md` (imported by `CLAUDE.md`), `rules/`,
  `skills/` and `agents/` from the checkout (tracked files only, minus the
  prefixes in `cloud/exclude.txt`), writes `CLAUDE.md` with
  `cloud/CLAUDE.cloud.md` (the cloud-only deltas) appended, installs
  `gitleaks/gitleaks.toml` at `~/.config/gitleaks/gitleaks.toml` (the path
  lefthook passes to `--config`) and a pass-through `prepush-sandbox` (on the
  Mac it runs pre-push commands under srt; here the container is the
  boundary), turns git signing off, wires `git/agent-guard` into the system
  gitconfig as on the Mac, and installs sqlite3, gitleaks, atlas,
  cargo-deny and cargo-audit at the versions pinned in the script.
- agent-guard does not run in the cloud yet: the image's git is 2.43, and
  config-based hooks need 2.54+, so git ignores them without an error
  (verified 2026-12-04; `setup.sh` logs a WARN for it). Commit messages and
  commits on `main` there rest on the instructions alone, accepted under
  harness-evaluation section 11. The session's GitHub credential has admin
  rights, so a `main` ruleset that lets admins bypass it would let cloud
  sessions push there. Not fixed by installing a newer git: that
  needs a third-party PPA in the allowed domains or a source build on every
  snapshot (#147).
- Not pinned to a commit: both repos are first-party and only the owner
  pushes to `main`, and a pin needed a hand-pasted update in the box after
  every change (#147). Third-party downloads stay pinned by version and digest.
- Two environments, split by network and secret boundary rather than by repo:
  `personal-dev` (Custom: the default list plus `atlasbinaries.com`, this
  script) and `macromenu-ingest` (Custom: the default list plus
  `www.matsuyafoods.co.jp`, macromenu's own setup script). Repo-specific setup
  belongs in that repo's SessionStart hook.
- The git identity is not in the script: the platform rewrites
  `user.name`/`user.email` in `~/.gitconfig` after it runs. Set
  `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and
  `GIT_COMMITTER_EMAIL` in the environment's variables instead.
- `tsukasaI/coding-guidelines` is copied whole, from a clone of its `main`,
  to `~/.claude/coding-guidelines/` (on the Mac, `setup.sh` links that path
  to the checkout, which a launchd agent pulls). The guides listed in that
  repo's `install/autoload.txt` are linked into
  `~/.claude/rules/coding-guidelines/` and auto-load; a project's CLAUDE.md
  names any other guide by its `~/.claude/coding-guidelines/` path.
- The tool pins at the top of `cloud/setup.sh` (gitleaks, atlas, cargo-deny,
  cargo-audit) have no Dependabot coverage, so renew them by hand at least
  quarterly and whenever an upstream security release lands: compare each
  against `gh api repos/<owner>/<repo>/releases/latest` (gitleaks/gitleaks,
  EmbarkStudios/cargo-deny, ariga/atlas; for cargo-audit, the newest
  `cargo-audit/v*` tag in rustsec/rustsec, whose latest release may be
  another crate), then bump the version. atlas, cargo-deny and cargo-audit
  also carry a SHA256: recompute it from the downloaded artifact. gitleaks is
  pinned by version only (`go install`).
- `cloud/exclude.txt` lists the Mac-only skills left out, with reasons.
