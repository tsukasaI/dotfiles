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

# react.md and solid.md are left out of the list: both use .tsx, so a project
# imports the one it uses.
CODING_GUIDELINES=${CODING_GUIDELINES:-$HOME/engineer/coding-guidelines}
if [[ -d $CODING_GUIDELINES ]]; then
  mkdir -p "$DOTFILES/claude-code/rules/coding-guidelines"
  while read -r f; do
    if [[ ! -f $CODING_GUIDELINES/$f ]]; then
      echo "Error: $CODING_GUIDELINES/$f does not exist" >&2
      exit 1
    fi
    ln -sfn "$CODING_GUIDELINES/$f" \
      "$DOTFILES/claude-code/rules/coding-guidelines/${f//\//-}"
  done <"$DOTFILES/claude-code/cloud/coding-guidelines.txt"
  # Outside rules/ so they never auto-load; a project's CLAUDE.md names the path.
  while read -r f; do
    if [[ ! -f $CODING_GUIDELINES/$f ]]; then
      echo "Error: $CODING_GUIDELINES/$f does not exist" >&2
      exit 1
    fi
    mkdir -p "$(dirname ~/.claude/coding-guidelines/"$f")"
    ln -sfn "$CODING_GUIDELINES/$f" ~/.claude/coding-guidelines/"$f"
  done <"$DOTFILES/claude-code/cloud/coding-guidelines-ref.txt"
else
  echo "WARNING: $CODING_GUIDELINES not found; coding-guidelines rules NOT linked." >&2
  echo "Clone tsukasaI/coding-guidelines there (or set CODING_GUIDELINES) and re-run setup.sh." >&2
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
