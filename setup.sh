#!/bin/bash

set -euo pipefail

DOTFILES="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Setting up symlinks..."

# Fails closed when $1 doesn't exist: a wrong $DOTFILES must abort, not leave a
# dangling symlink.
link_with_backup() {
  local src="$1" dest="$2"
  if [[ ! -e "$src" ]]; then
    echo "Error: source '$src' does not exist (is \$DOTFILES correct?)" >&2
    exit 1
  fi
  if [[ -e "$dest" && ! -L "$dest" ]]; then
    local backup
    backup="${dest}.backup.$(date +%Y%m%d-%H%M%S)"
    mv "$dest" "$backup"
    echo "Backed up existing $dest to $backup"
  fi
  ln -sfn "$src" "$dest"
}

mkdir -p ~/.config
link_with_backup "$DOTFILES/nvim" ~/.config/nvim
link_with_backup "$DOTFILES/ghostty" ~/.config/ghostty
link_with_backup "$DOTFILES/wezterm" ~/.config/wezterm
mkdir -p ~/.config/mise
link_with_backup "$DOTFILES/mise/config.toml" ~/.config/mise/config.toml
mkdir -p ~/.config/karabiner
link_with_backup "$DOTFILES/karabiner/karabiner.json" ~/.config/karabiner/karabiner.json

link_with_backup "$DOTFILES/zsh/zshrc" ~/.zshrc
link_with_backup "$DOTFILES/git/gitconfig" ~/.gitconfig
mkdir -p ~/.config/git
link_with_backup "$DOTFILES/git/ignore" ~/.config/git/ignore
link_with_backup "$DOTFILES/git/gitconfig-oss" ~/.config/git/gitconfig-oss
# shguard's own default config lookup path (it does not read XDG_CONFIG_HOME).
# The settings.json PreToolUse hook runs `shguard` without SHGUARD_CONFIG,
# relying on this symlink instead.
mkdir -p ~/.config/shguard
link_with_backup "$DOTFILES/claude-code/shguard/config.toml" ~/.config/shguard/config.toml
# decision_log in that config; the log holds raw command lines.
mkdir -p ~/.local/state/shguard && chmod 700 ~/.local/state/shguard
# The --config path every repo's lefthook passes to gitleaks; cloud/setup.sh
# installs the same file at the same path.
mkdir -p ~/.config/gitleaks
link_with_backup "$DOTFILES/claude-code/gitleaks/gitleaks.toml" ~/.config/gitleaks/gitleaks.toml

mkdir -p ~/.ssh && chmod 700 ~/.ssh
link_with_backup "$DOTFILES/ssh/config" ~/.ssh/config

mkdir -p ~/.claude
link_with_backup "$DOTFILES/claude-code/skills" ~/.claude/skills
link_with_backup "$DOTFILES/claude-code/rules" ~/.claude/rules
link_with_backup "$DOTFILES/claude-code/agents" ~/.claude/agents
link_with_backup "$DOTFILES/claude-code/themes" ~/.claude/themes
link_with_backup "$DOTFILES/claude-code/settings.json" ~/.claude/settings.json
link_with_backup "$DOTFILES/claude-code/CLAUDE.md" ~/.claude/CLAUDE.md
link_with_backup "$DOTFILES/claude-code/AGENTS.md" ~/.claude/AGENTS.md
chmod +x "$DOTFILES/claude-code/hooks/"*.sh 2>/dev/null || true

CODING_GUIDELINES=${CODING_GUIDELINES:-$HOME/engineer/coding-guidelines}
if [[ -d $CODING_GUIDELINES ]]; then
  cg_list=$CODING_GUIDELINES/install/autoload.txt
  if [[ ! -f $cg_list ]]; then
    echo "Error: $cg_list does not exist; pull $CODING_GUIDELINES and re-run setup.sh." >&2
    exit 1
  fi
  cg_rules=$DOTFILES/claude-code/rules/coding-guidelines
  # Rebuilt, not updated in place: a link left for a guide dropped from the
  # list keeps loading, and a dangling one makes pi skip every global rule.
  rm -rf "$cg_rules"
  mkdir -p "$cg_rules"
  while IFS= read -r f || [[ -n $f ]]; do
    if [[ ! $f =~ ^[a-z0-9-]+(/[a-z0-9-]+)*\.md$ || ! -f $CODING_GUIDELINES/$f || -L $CODING_GUIDELINES/$f ]]; then
      echo "Error: bad entry '$f' in $cg_list" >&2
      exit 1
    fi
    ln -sfn "$CODING_GUIDELINES/$f" "$cg_rules/${f//\//-}"
  done <"$cg_list"
  # Before the whole-repo link this was a directory of per-file links, which
  # `ln -sfn` would link into instead of replacing.
  if [[ -d ~/.claude/coding-guidelines && ! -L ~/.claude/coding-guidelines ]]; then
    mv ~/.claude/coding-guidelines ~/.claude/coding-guidelines.backup."$(date +%Y%m%d-%H%M%S)"
  fi
  ln -sfn "$CODING_GUIDELINES" ~/.claude/coding-guidelines
else
  echo "WARNING: $CODING_GUIDELINES not found; coding-guidelines rules NOT linked." >&2
  echo "Clone tsukasaI/coding-guidelines there (or set CODING_GUIDELINES) and re-run setup.sh." >&2
fi

# pstack skills (docs/pstack-adoption.md): darwin-rebuild switch installs the
# listed ones at $PSTACK_SKILLS. claude-code/skills/ also holds this repo's own
# skills, so only links into $PSTACK_SKILLS are removed and rebuilt; a skill
# dropped from the list loses its link here. The generated .gitignore keeps
# the links out of git without a second copy of the list.
PSTACK_SKILLS=/etc/pstack-skills
skills_dir=$DOTFILES/claude-code/skills
is_pstack_link() {
  [[ -L $1 && $(readlink "$1") == "$PSTACK_SKILLS"/* ]]
}
if [[ -d $PSTACK_SKILLS ]]; then
  # Check every name before changing anything, so a collision leaves the
  # previous links in place.
  for d in "$PSTACK_SKILLS"/*/; do
    [[ -d $d ]] || continue
    name=$(basename "$d")
    if [[ -e $skills_dir/$name || -L $skills_dir/$name ]] && ! is_pstack_link "$skills_dir/$name"; then
      echo "Error: $skills_dir/$name already exists; rename it or drop $name from nix-darwin/pstack-skills.txt." >&2
      exit 1
    fi
  done
fi
for l in "$skills_dir"/*; do
  if is_pstack_link "$l"; then
    rm "$l"
  fi
done
if [[ -d $PSTACK_SKILLS ]]; then
  echo "/.gitignore" >"$skills_dir/.gitignore"
  for d in "$PSTACK_SKILLS"/*/; do
    # Without nullglob an empty directory leaves the pattern itself here.
    [[ -d $d ]] || continue
    name=$(basename "$d")
    ln -s "$PSTACK_SKILLS/$name" "$skills_dir/$name"
    echo "/$name" >>"$skills_dir/.gitignore"
  done
else
  rm -f "$skills_dir/.gitignore"
  echo "WARNING: $PSTACK_SKILLS not found; pstack skills NOT linked." >&2
  echo "Run 'darwin-rebuild switch' first, then re-run setup.sh." >&2
fi

mkdir -p ~/.local/bin ~/.pi/agent
link_with_backup "$DOTFILES/pi/pi-factory" ~/.local/bin/pi-factory
link_with_backup "$DOTFILES/pi/settings.json" ~/.pi/agent/settings.json
# Context files have no settings.json path option, so they need links;
# extensions/prompts/skills are referenced from settings.json instead.
link_with_backup "$DOTFILES/claude-code/AGENTS.md" ~/.pi/agent/AGENTS.md
link_with_backup "$DOTFILES/pi/APPEND_SYSTEM.md" ~/.pi/agent/APPEND_SYSTEM.md

# setup.sh runs before darwin-rebuild switch on a fresh machine, so lefthook may
# not be on PATH yet: warn, never skip silently (security.md).
if command -v lefthook >/dev/null 2>&1; then
  (cd "$DOTFILES" && lefthook install)
else
  echo "WARNING: lefthook not on PATH — pre-commit gitleaks hook NOT installed." >&2
  echo "Run 'darwin-rebuild switch' first, then re-run setup.sh (or 'lefthook install' directly)." >&2
fi

echo "Done."
