#!/bin/bash
# Exit 1 on anything wrong with the config itself (fail closed: nothing is
# installed when a check fails), not 0: the environment snapshot is kept for
# about 7 days, and a session without its config must not be cached as "set up".
# Exit 0 when only the signing step or a tool install failed (logged as WARN):
# the hooks that need a missing tool fail closed.
# Not user.name/user.email here: the platform rewrites ~/.gitconfig after this
# runs, and the identity comes from GIT_AUTHOR_*/GIT_COMMITTER_*. Signing is
# off because the platform's key isn't mine.

set -uo pipefail

CG_URL=https://github.com/tsukasaI/coding-guidelines
GITLEAKS_VERSION=8.30.1
ATLAS_VERSION=1.3.0
ATLAS_SHA256=cfc773e5b4e845bc01d680390c174648938a7f88bf30e5a2c83ae85217c21587
CARGO_DENY_VERSION=0.20.2
CARGO_DENY_SHA256=9f12ed4c49936e09b48bf862b595cde2fe64fcbd9d74dfacac6131ca824c8d5f
CARGO_AUDIT_VERSION=0.22.2
CARGO_AUDIT_SHA256=7fb9497f8594b389e5fce5ef9b92db08432996895b2e0c5a0167a69ed445c428
TOOL_DIR=/usr/local/bin

SRC=${1-}
CLAUDE_DIR=${HOME:?HOME is not set}/.claude
STATE=$CLAUDE_DIR/.dotfiles-cloud-files

log() { echo "dotfiles-cloud: $*" >&2; }
die() {
  log "FAILED: $*"
  log "the dotfiles config was not installed (or only partly, if the install step failed)"
  exit 1
}

warnings=0
warn() {
  log "WARN: $*"
  warnings=1
}

git config --global commit.gpgsign false && git config --global tag.gpgsign false ||
  warn "turning git signing off failed; commits will be signed with the platform's key"

[[ -n $SRC && -f $SRC/claude-code/AGENTS.md ]] || die "arg 1 must be a dotfiles checkout, got '$SRC'"
CC=$SRC/claude-code

stage=$(mktemp -d) || die "mktemp failed"
trap 'rm -rf "$stage"' EXIT

excluded() {
  local path=$1 prefix
  while read -r prefix _; do
    [[ -z $prefix || $prefix == \#* ]] && continue
    [[ $path == "$prefix"* ]] && return 0
  done <"$CC/cloud/exclude.txt"
  return 1
}

paths=()
has_agents_md=0
while IFS= read -r path; do
  excluded "$path" && continue
  paths+=("$path")
  [[ $path == AGENTS.md ]] && has_agents_md=1
done < <(git -C "$CC" ls-files -- AGENTS.md rules skills agents gitleaks/gitleaks.toml)
((has_agents_md)) || die "the checkout lacks AGENTS.md, which CLAUDE.md imports"

git clone -q --depth 1 "$CG_URL" "$stage/cg" || die "could not clone $CG_URL"
cg_list=$stage/cg/install/autoload.txt
[[ -f $cg_list ]] || die "coding-guidelines lacks install/autoload.txt"
cg_paths=()
while IFS= read -r path || [[ -n $path ]]; do
  [[ $path =~ ^[a-z0-9-]+(/[a-z0-9-]+)*\.md$ ]] || die "bad entry '$path' in coding-guidelines install/autoload.txt"
  [[ -f $stage/cg/$path && ! -L $stage/cg/$path ]] || die "coding-guidelines lacks $path"
  cg_paths+=("$path")
done <"$cg_list"
((${#cg_paths[@]} > 0)) || die "empty coding-guidelines install/autoload.txt"
rm -rf "$stage/cg/.git" || die "could not drop the coding-guidelines .git"

mkdir -p "$CLAUDE_DIR" || die "cannot create $CLAUDE_DIR"
installed=()
for path in "${paths[@]}"; do
  case $path in
    # Not under ~/.claude: lefthook passes --config ~/.config/gitleaks/gitleaks.toml
    # on the Mac too, where setup.sh links it there.
    gitleaks/gitleaks.toml)
      install -D -m 644 "$CC/$path" "$HOME/.config/gitleaks/gitleaks.toml" || die "install $path"
      ;;
    *)
      install -D -m 644 "$CC/$path" "$CLAUDE_DIR/$path" || die "install $path"
      installed+=("$path")
      ;;
  esac
done
# The whole repo, so every path a guide mentions resolves from one root. It is
# replaced wholesale each run, so it stays out of the state file.
rm -rf -- "${CLAUDE_DIR:?}/coding-guidelines" &&
  cp -R "$stage/cg" "$CLAUDE_DIR/coding-guidelines" || die "install coding-guidelines"
mkdir -p "$CLAUDE_DIR/rules/coding-guidelines" || die "create rules/coding-guidelines"
for path in "${cg_paths[@]}"; do
  dest=rules/coding-guidelines/${path//\//-}
  ln -sfn "$CLAUDE_DIR/coding-guidelines/$path" "$CLAUDE_DIR/$dest" || die "link $dest"
  installed+=("$dest")
done
{ cat "$CC/CLAUDE.md" && echo && cat "$CC/cloud/CLAUDE.cloud.md"; } >"$CLAUDE_DIR/CLAUDE.md.tmp" &&
  mv "$CLAUDE_DIR/CLAUDE.md.tmp" "$CLAUDE_DIR/CLAUDE.md" || die "install CLAUDE.md"

# Remove what an earlier run installed and this one dropped. Only paths
# from our own state file are touched: ~/.claude/skills also holds the
# platform's own skills.
if [[ -f $STATE ]]; then
  declare -A is_installed
  for path in "${installed[@]}"; do is_installed[$path]=1; done
  while IFS= read -r old; do
    [[ $old =~ ^(rules|skills|agents)/[A-Za-z0-9._/-]+$ && /$old/ != */../* ]] || continue
    [[ -n ${is_installed[$old]-} ]] && continue
    rm -f -- "${CLAUDE_DIR:?}/$old"
    rmdir -p --ignore-fail-on-non-empty -- "$(dirname "$CLAUDE_DIR/$old")" 2>/dev/null
  done <"$STATE"
fi
printf '%s\n' "${installed[@]}" >"$STATE" || die "write $STATE"

# Pass-through: on the Mac prepush-sandbox runs a repo's pre-push commands
# under srt because git push runs outside Claude Code's sandbox; here the
# container is the boundary, and lefthook calls the same name in both places.
printf '#!/bin/sh\nexec "$@"\n' >"$TOOL_DIR/prepush-sandbox" && chmod 755 "$TOOL_DIR/prepush-sandbox" ||
  warn "prepush-sandbox was not installed"

# --system, not --global: the platform rewrites ~/.gitconfig after this runs.
{
  install -m 755 "$SRC/git/agent-guard" "$TOOL_DIR/agent-guard" &&
    git config --system hook.agent-commit-msg.event commit-msg &&
    git config --system hook.agent-commit-msg.command "sh $TOOL_DIR/agent-guard commit-msg" &&
    git config --system hook.agent-pre-commit.event pre-commit &&
    git config --system hook.agent-pre-commit.command "sh $TOOL_DIR/agent-guard pre-commit"
} || warn "agent-guard was not installed; commit messages and main commits go unchecked"
# Still installed below 2.54 so the guard starts working once the image's git
# is upgraded; until then git ignores hook.* without an error.
git_version=$(git --version | cut -d' ' -f3)
printf '%s\n' 2.54 "$git_version" | sort -V -C ||
  warn "git $git_version ignores config-based hooks (needs 2.54+); agent-guard does not run, so commit messages and main commits go unchecked"

{ apt-get update -qq && apt-get install -y -qq sqlite3; } || warn "sqlite3 was not installed"

# Not a release tarball: go verifies the module against its checksum database,
# so there is no digest to maintain here.
GOBIN=$TOOL_DIR go install "github.com/zricethezav/gitleaks/v8@v$GITLEAKS_VERSION" ||
  warn "gitleaks was not installed"

fetch_verified() {
  local url=$1 sha=$2 dest=$3
  curl -fsSL --proto '=https' --retry 3 --max-time 120 -o "$dest" "$url" &&
    echo "$sha  $dest" | sha256sum -c --quiet -
}

# Not go install: atlas's command module has a replace directive, which go
# install refuses. Needs atlasbinaries.com in the environment's allowed domains.
{
  fetch_verified "https://atlasbinaries.com/atlas/atlas-linux-amd64-v$ATLAS_VERSION" "$ATLAS_SHA256" "$stage/atlas" &&
    install -m 755 "$stage/atlas" "$TOOL_DIR/atlas"
} || warn "atlas was not installed"

# Not cargo install: building from source would eat into the setup script's
# time limit on every snapshot rebuild.
install_cargo_tool() {
  local name=$1 url=$2 sha=$3
  fetch_verified "$url" "$sha" "$stage/$name.tar.gz" &&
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

log "installed ${#installed[@]} files + CLAUDE.md from $(git -C "$SRC" rev-parse --short HEAD) into $CLAUDE_DIR"
((warnings == 0)) || log "finished with warnings (see WARN above)"
exit 0
