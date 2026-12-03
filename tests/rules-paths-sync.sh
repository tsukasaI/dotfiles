#!/usr/bin/env bash

set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
DIR=claude-code/rules
FILES=(code-review comments)

extract() {
  awk '/^paths:$/{f=1} f && /^---$/{exit} f{print}' "$DIR/$1.md"
}

reference=$(extract "${FILES[0]}")
if [[ -z "$reference" ]]; then
  echo "FAIL no 'paths:' block found in $DIR/${FILES[0]}.md - the sync check would pass vacuously" >&2
  exit 1
fi
fails=0

for f in "${FILES[@]:1}"; do
  current=$(extract "$f")
  if [[ -z "$current" ]]; then
    echo "FAIL no 'paths:' block found in $DIR/$f.md - the sync check would pass vacuously" >&2
    exit 1
  fi
  if [[ "$current" != "$reference" ]]; then
    echo "FAIL paths: frontmatter drift: ${FILES[0]}.md vs $f.md"
    diff <(echo "$reference") <(echo "$current")
    fails=$((fails + 1))
  fi
done

echo "---"
if ((fails == 0)); then
  echo "paths: frontmatter identical across ${#FILES[@]} files"
else
  echo "$fails file(s) drifted from ${FILES[0]}.md"
fi
((fails == 0))
