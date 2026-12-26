# Cloud sessions

What `bootstrap.sh`, `setup.sh` and `exclude.txt` do not show:

- Two environments, split by network and secret boundary, not by repo:
  `personal-dev` (Custom: the default list plus `atlasbinaries.com`, this
  script) and `macromenu-ingest` (Custom: the default list plus
  `www.matsuyafoods.co.jp`, macromenu's own setup script). Repo-specific setup
  belongs in that repo's SessionStart hook. The git identity is set in each
  environment's variables (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`).
- agent-guard does not run there until the image's git reaches 2.54. A newer
  git is not installed: it needs a third-party PPA in the allowed domains or
  a source build on every snapshot (#147). The session's GitHub credential
  has admin rights, so a `main` ruleset that lets admins bypass it would let
  cloud sessions push there.
- The bootstrap is not pinned to a commit: both repos are first-party, only
  the owner pushes to `main`, and a pin needed a hand-pasted update in the
  setup-script box after every change (#147).
- The tool pins at the top of `setup.sh` have no Dependabot coverage. Renew
  them by hand at least quarterly and whenever an upstream security release
  lands: compare each against `gh api repos/<owner>/<repo>/releases/latest`
  (gitleaks/gitleaks, EmbarkStudios/cargo-deny, ariga/atlas; for
  cargo-audit, the newest `cargo-audit/v*` tag in rustsec/rustsec, whose
  latest release may be another crate), then bump the version and, where the pin has
  a SHA256, recompute it from the downloaded artifact.
