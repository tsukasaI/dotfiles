# Search tools

On this Mac, when there is no Grep/Glob tool, search file contents with
`rg` and file names with `fd`, not `grep` or `find`, even where the
harness's own instructions suggest those. shguard refuses common `grep`
forms (an option after an operand, an unquoted `--include=*.md`), and the
`shell-tools` skill that says so is usually loaded only after a refusal.

- Pass a non-ASCII pattern with `-e`: `rg -n -e "日本語" <path>`. As the
  first positional it is checked as a path and refused.
- Name directories relative to the working directory; absolute paths under
  `/Users` are refused.
