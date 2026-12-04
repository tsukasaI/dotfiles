#!/bin/bash
# Paste this file into the environment's setup-script box; it does not change when the config does.
# Each code line ends in " #": if the box stores CRLF line endings, the \r lands in a comment.
d=$(mktemp -d) && git clone -q --depth 1 https://github.com/tsukasaI/dotfiles "$d/dotfiles" && bash "$d/dotfiles/claude-code/cloud/setup.sh" "$d/dotfiles" || { echo "dotfiles-cloud: FAILED (see above)" >&2; exit 1; } #
