#!/bin/bash
# Installs the shared Claude Code config (AGENTS.md, CLAUDE.md + the cloud overlay,
# rules/, skills/, agents/) into ~/.claude of a Claude Code cloud container,
# whatever repo the session is for, installs the central gitleaks config and a
# pass-through prepush-sandbox, and turns git commit/tag signing off.
#
#   setup.sh <commit-sha> <manifest-sha256>
#
# Run by the bootstrap in the environment's setup-script box (as root, before
# Claude Code starts); claude-code/cloud/pin.sh prints that bootstrap. Files
# come from raw.githubusercontent.com at the pinned commit and must match
# cloud/manifest.sha256, whose own digest is the second argument. Re-running
# with the same arguments gives the same ~/.claude.
#
# Exit status:
#   1  Anything wrong with the config itself: a bad argument, a fetch that
#      failed, a digest mismatch, a malformed manifest, an install error.
#      Fail closed: nothing is installed when a check fails. Not exit 0,
#      because the environment snapshot is kept for about 7 days and a
#      session without its config should not be cached as "set up"; the
#      platform's SessionStart hook tells the model the setup script failed,
#      and the session still starts.
#   0  Everything installed, or only the signing step or a tool install failed
#      (logged as WARN): a session with the config is still usable, and a
#      missing tool makes the hooks that need it fail closed.
#
# Not user.name/user.email here: the platform rewrites both in ~/.gitconfig
# after this script runs. The identity comes from GIT_AUTHOR_*/GIT_COMMITTER_*
# in the environment's variables, which git ranks above any config file.
# Signing stays off because the platform's key isn't mine, so it would sign
# commits made under my identity.

set -uo pipefail

REPO=tsukasaI/dotfiles
CG_REPO=tsukasaI/coding-guidelines
GITLEAKS_VERSION=8.30.1
ATLAS_VERSION=1.3.0
ATLAS_SHA256=cfc773e5b4e845bc01d680390c174648938a7f88bf30e5a2c83ae85217c21587
CARGO_DENY_VERSION=0.20.2
CARGO_DENY_SHA256=9f12ed4c49936e09b48bf862b595cde2fe64fcbd9d74dfacac6131ca824c8d5f
CARGO_AUDIT_VERSION=0.22.2
CARGO_AUDIT_SHA256=7fb9497f8594b389e5fce5ef9b92db08432996895b2e0c5a0167a69ed445c428
TOOL_DIR=/usr/local/bin

REF=${1-}
MANIFEST_SHA256=${2-}
CLAUDE_DIR=${HOME:-/root}/.claude
STATE=$CLAUDE_DIR/.dotfiles-cloud-files
BASE=https://raw.githubusercontent.com/$REPO/$REF/claude-code

log() { echo "dotfiles-cloud: $*" >&2; }
die() {
  log "FAILED: $*"
  log "the dotfiles config was not installed (or only partly, if the install step failed)"
  exit 1
}

warnings=0
if ! { git config --global commit.gpgsign false && git config --global tag.gpgsign false; }; then
  log "WARN: turning git signing off failed; commits will be signed with the platform's key"
  warnings=1
fi

[[ $REF =~ ^[0-9a-f]{40}$ ]] || die "arg 1 must be a full 40-hex commit SHA, got '$REF'"
[[ $MANIFEST_SHA256 =~ ^[0-9a-f]{64}$ ]] || die "arg 2 must be a sha256 hex digest, got '$MANIFEST_SHA256'"

stage=$(mktemp -d) || die "mktemp failed"
trap 'rm -rf "$stage"' EXIT

fetch() {
  curl -fsSL --proto '=https' --retry 3 --max-time 60 --create-dirs -o "$2" "$BASE/$1"
}

fetch cloud/manifest.sha256 "$stage/manifest" || die "could not fetch the manifest at $REF"
echo "$MANIFEST_SHA256  $stage/manifest" | sha256sum -c --quiet - ||
  die "manifest digest mismatch at $REF"

# The manifest is pinned by digest, but its paths still decide where files
# are written, so a path that could escape ~/.claude is refused anyway.
paths=()
while read -r digest path; do
  [[ $digest =~ ^[0-9a-f]{64}$ ]] || die "malformed manifest line: $digest $path"
  [[ $path =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$ && /$path/ != */../* ]] ||
    die "unsafe path in manifest: $path"
  case $path in
    AGENTS.md | CLAUDE.md | cloud/CLAUDE.cloud.md | cloud/coding-guidelines.ref) ;;
    cloud/coding-guidelines.sha256 | rules/* | skills/* | agents/* | gitleaks/gitleaks.toml) ;;
    *) die "path outside the installed set: $path" ;;
  esac
  paths+=("$path")
done <"$stage/manifest"
((${#paths[@]} > 0)) || die "empty manifest"
printf '%s\n' "${paths[@]}" | grep -Fxq AGENTS.md || die "the manifest lacks AGENTS.md, which CLAUDE.md imports"

for path in "${paths[@]}"; do
  fetch "$path" "$stage/files/$path" || die "could not fetch $path at $REF"
done
(cd "$stage/files" && sha256sum -c --quiet --strict -) <"$stage/manifest" ||
  die "file digest mismatch at $REF"

# coding-guidelines, a separate repo, installed as user-level rules. Its
# commit and per-file digests come from the two cloud/coding-guidelines.*
# files just verified above, so the chain of trust stays this pin.
# Both files are required: a manifest that drops them must not install a
# session silently missing the guidelines.
cg_paths=()
[[ -f $stage/files/cloud/coding-guidelines.ref && -f $stage/files/cloud/coding-guidelines.sha256 ]] ||
  die "the manifest lacks cloud/coding-guidelines.ref or cloud/coding-guidelines.sha256"
cg_ref=$(<"$stage/files/cloud/coding-guidelines.ref")
[[ $cg_ref =~ ^[0-9a-f]{40}$ ]] || die "malformed cloud/coding-guidelines.ref"
while read -r digest path; do
  [[ $digest =~ ^[0-9a-f]{64}$ ]] || die "malformed coding-guidelines line: $digest $path"
  [[ $path =~ ^(principles|languages/[a-z]+|frontend/[a-z]+)\.md$ ]] ||
    die "coding-guidelines path outside the installed set: $path"
  cg_paths+=("$path")
done <"$stage/files/cloud/coding-guidelines.sha256"
((${#cg_paths[@]} > 0)) || die "empty coding-guidelines manifest"
for path in "${cg_paths[@]}"; do
  curl -fsSL --proto '=https' --retry 3 --max-time 60 --create-dirs \
    -o "$stage/cg/$path" "https://raw.githubusercontent.com/$CG_REPO/$cg_ref/$path" ||
    die "could not fetch coding-guidelines $path at $cg_ref"
done
(cd "$stage/cg" && sha256sum -c --quiet --strict -) <"$stage/files/cloud/coding-guidelines.sha256" ||
  die "coding-guidelines digest mismatch at $cg_ref"

mkdir -p "$CLAUDE_DIR" || die "cannot create $CLAUDE_DIR"
installed=()
for path in "${paths[@]}"; do
  case $path in
    CLAUDE.md | cloud/*) ;;
    # Not under ~/.claude: lefthook passes --config ~/.config/gitleaks/gitleaks.toml
    # on the Mac too, where setup.sh links it there.
    gitleaks/gitleaks.toml)
      install -D -m 644 "$stage/files/$path" "$HOME/.config/gitleaks/gitleaks.toml" || die "install $path"
      ;;
    *)
      install -D -m 644 "$stage/files/$path" "$CLAUDE_DIR/$path" || die "install $path"
      installed+=("$path")
      ;;
  esac
done
for path in "${cg_paths[@]}"; do
  dest=rules/coding-guidelines/${path//\//-}
  install -D -m 644 "$stage/cg/$path" "$CLAUDE_DIR/$dest" || die "install $dest"
  installed+=("$dest")
done
{ cat "$stage/files/CLAUDE.md" && echo && cat "$stage/files/cloud/CLAUDE.cloud.md"; } >"$CLAUDE_DIR/CLAUDE.md.tmp" &&
  mv "$CLAUDE_DIR/CLAUDE.md.tmp" "$CLAUDE_DIR/CLAUDE.md" || die "install CLAUDE.md"

# Remove what an earlier run installed and this manifest dropped. Only paths
# from our own state file are touched: ~/.claude/skills also holds the
# platform's own skills.
if [[ -f $STATE ]]; then
  while IFS= read -r old; do
    [[ $old =~ ^(rules|skills|agents)/[A-Za-z0-9._/-]+$ && /$old/ != */../* ]] || continue
    printf '%s\n' "${installed[@]}" | grep -Fxq -- "$old" && continue
    rm -f -- "${CLAUDE_DIR:?}/$old"
    rmdir -p --ignore-fail-on-non-empty -- "$(dirname "$CLAUDE_DIR/$old")" 2>/dev/null
  done <"$STATE"
fi
printf '%s\n' "${installed[@]}" >"$STATE" || die "write $STATE"

warn() {
  log "WARN: $*"
  warnings=1
}

# Pass-through: on the Mac prepush-sandbox runs a repo's pre-push commands
# under srt because git push runs outside Claude Code's sandbox; here the
# container is the boundary, and lefthook calls the same name in both places.
printf '#!/bin/sh\nexec "$@"\n' >"$TOOL_DIR/prepush-sandbox" && chmod 755 "$TOOL_DIR/prepush-sandbox" ||
  warn "prepush-sandbox was not installed"

{ apt-get update -qq && apt-get install -y -qq sqlite3; } || warn "sqlite3 was not installed"

# Not a release tarball: go verifies the module against its checksum database,
# so there is no digest to maintain here.
GOBIN=$TOOL_DIR go install "github.com/zricethezav/gitleaks/v8@v$GITLEAKS_VERSION" ||
  warn "gitleaks was not installed"

# Not go install: atlas's command module has a replace directive, which go
# install refuses. Needs atlasbinaries.com in the environment's allowed domains.
{
  curl -fsSL --proto '=https' --retry 3 --max-time 120 -o "$stage/atlas" \
    "https://atlasbinaries.com/atlas/atlas-linux-amd64-v$ATLAS_VERSION" &&
    echo "$ATLAS_SHA256  $stage/atlas" | sha256sum -c --quiet - &&
    install -m 755 "$stage/atlas" "$TOOL_DIR/atlas"
} || warn "atlas was not installed"

# Not cargo install: building from source would eat into the setup script's
# time limit on every snapshot rebuild.
install_cargo_tool() {
  local name=$1 url=$2 sha=$3
  curl -fsSL --proto '=https' --retry 3 --max-time 120 -o "$stage/$name.tar.gz" "$url" &&
    echo "$sha  $stage/$name.tar.gz" | sha256sum -c --quiet - &&
    mkdir -p "$stage/$name" &&
    tar -xzf "$stage/$name.tar.gz" -C "$stage/$name" --strip-components=1 &&
    install -m 755 "$stage/$name/$name" "$TOOL_DIR/$name"
}

install_cargo_tool cargo-deny \
  "https://github.com/EmbarkStudios/cargo-deny/releases/download/$CARGO_DENY_VERSION/cargo-deny-$CARGO_DENY_VERSION-x86_64-unknown-linux-musl.tar.gz" \
  "$CARGO_DENY_SHA256" || warn "cargo-deny was not installed"
install_cargo_tool cargo-audit \
  "https://github.com/rustsec/rustsec/releases/download/cargo-audit/v$CARGO_AUDIT_VERSION/cargo-audit-x86_64-unknown-linux-musl-v$CARGO_AUDIT_VERSION.tgz" \
  "$CARGO_AUDIT_SHA256" || warn "cargo-audit was not installed"

log "installed ${#installed[@]} files + CLAUDE.md from $REPO@$REF into $CLAUDE_DIR"
((warnings == 0)) || log "finished with warnings (see WARN above)"
exit 0
