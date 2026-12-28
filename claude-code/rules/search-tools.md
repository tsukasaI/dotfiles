# Search tools

On this Mac, when the session has no built-in search tool, search from the
shell with `rg` (contents) and `fd` (file names), not the `grep` or `find`
commands, even where the harness's own instructions suggest those. shguard
refuses common `grep` forms (an option after an operand), and the
`shell-tools` skill that says so is usually loaded only after a refusal.

- Pass the pattern with `-e`: `rg -n -e "日本語" <path>`. As the first
  positional it is checked as a path, so a non-ASCII or path-like one is
  refused.
- Quote globs: `rg -g "*.md"`.
- Name directories relative to the working directory; absolute paths under
  `/Users` are refused.
