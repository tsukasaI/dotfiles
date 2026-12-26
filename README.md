# dotfiles

Personal dotfiles for macOS (Apple Silicon) managed with nix-darwin.

## Prerequisites

- macOS (Apple Silicon)
- [Nix](https://nixos.org/download) with flakes enabled
- [Homebrew](https://brew.sh)
- Claude Code (native installer)
- After the first `darwin-rebuild switch`, `herdr`'s own integration setup for
  Claude Code. It installs `~/.claude/hooks/herdr-agent-state.sh`, which a
  `SessionStart` hook in `claude-code/settings.json` runs; without `herdr`,
  remove that hook.

## Installation

```sh
# setup.sh links coding-guidelines into claude-code/rules;
# set CODING_GUIDELINES to use another path
git clone https://github.com/tsukasaI/dotfiles.git ~/dotfiles
git clone https://github.com/tsukasaI/coding-guidelines.git ~/engineer/coding-guidelines

# Symlink configs
bash ~/dotfiles/setup.sh

# First run (darwin-rebuild not on PATH yet)
sudo nix run nix-darwin/master#darwin-rebuild -- switch --flake ~/dotfiles/nix-darwin
```

## Update

```sh
nix flake update --flake ~/dotfiles/nix-darwin && sudo darwin-rebuild switch --flake ~/dotfiles/nix-darwin
```

macOS defaults take effect after a logout.

## License

MIT
