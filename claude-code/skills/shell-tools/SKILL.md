---
name: shell-tools
description: What shguard lets a Bash command contain on this Mac (the parsed shell subset, strict heads, find/rg path limits, the $HOME/$TMPDIR rewrite). Load when a Bash command is refused by shguard, before writing a command with $(...), redirects, globs, heredocs, loops or ~ paths, or when a search or count needs shell idioms beyond the Grep and Glob tools.
---

# Shell tooling

shguard must parse the whole command. A command with a catalog row must match
it; one with no row runs inside the sandbox, except the strict heads in
`config.toml` (`[sandbox]`): `git`/`gh` subcommands without a row, `find`,
shells, `sudo`/`xargs` and other wrappers, and tools that reach outside the
sandbox (`security`, `nix`, `mv`). Where the session has the `Grep` and `Glob`
tools, use them first; otherwise use `rg` for content and `fd` for filenames.
`grep` ignores `.gitignore`, so prefer `rg`. `fd` and `rg` work on a directory
named relative to the working directory; absolute paths under `/Users` are
refused.

## A row-less command needs a line of its own

shguard hands a command with no row to the sandbox only when nothing on the
line is strict. Otherwise every row-less command on the line is refused with
"no catalog row matches the command". That refusal is not a missing allow
row, so don't propose adding one. A line is strict when any command on it,
across `;`, `&&` and `|`:

- starts with a strict head, even one with a matching row (`git status`,
  `gh`, `find`, `cd`, `xargs`);
- has a word that starts with `~` or contains `"${NAME}"`;
- has a word whose part after the last `/` is a strict head. A lone `.` is
  one, and so is the last part of `/abs/x/open`.

Refused: `du -sh /abs/path; git status`, `du -sh ~/.cache`, `du -sh .`,
`jq . /abs/f.json`. Runs: `du -sh /abs/path`, `du -sh x/y`,
`du -sh $HOME/.cache`, `jq -r .name /abs/f.json`, `python3 -c "import sys"`.
So run `du`, `python3`, `jq` and other row-less commands on a line of their
own. Write the directory's path instead of `.`, and `$HOME/...` or an
absolute path instead of `~`. With `jq`, use a filter other than `.`, or
read the file with the Read tool.

## Idioms the built-ins can't do

- `rg -l pattern | wc -l`, `rg --count-matches`: counts via pipes (use
  relative paths)
- `ls`: one-level directory listing (no built-in)
- `tokei .`: language-wise LOC; prefer over reading many files just to gauge size
- `cmd 2>&1 | tail -n 20`: the count takes `-n`; the `tail -20`/`head -80` form is refused as an unlisted option
- `rg -n -e "日本語" path`: a non-ASCII pattern passed as rg's first positional is checked as a path and refused (`PathNonAscii`); pass it with `-e`. The path itself must still be ASCII

## Unsupported shell syntax is refused

The parser accepts only simple commands, pipelines, `&&`, `||`, `;`, quoting,
`"${NAME}"`, a leading `~`, and the redirects `2>&1`, `>&2`, `>/dev/null`,
`2>/dev/null`. `$(...)`, unquoted `$X`, globs, `> file`, `<`, heredocs,
subshells, braces, assignments, and `&` are refused (`ask_outcome = "deny"`).
`$TMPDIR` and `$HOME` are the exception: the `dotfiles-mod` plugin rewrites
them to literal paths before shguard sees the command (not inside single
quotes; any heredoc/here-string, `$(...)`, backquote, or `HOME=`/`TMPDIR=`
assignment anywhere in the command disables the rewrite for the whole
command). A word starting with `~` in option position is also refused, so
`cat ~/x` fails.

## In pi

pi's bash runs in an OS sandbox with the same shguard relaxation as Claude
Code. If the sandbox is not installed, shguard relaxes nothing: a command
with no catalog row is refused, as are `sed`, `awk`, `curl` and
interpreters. If it is installed but fails at session start, every bash call
is refused ("bash is disabled this session"). `$HOME` is rewritten in pi,
`$TMPDIR` is not.
