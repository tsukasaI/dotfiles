# Delegated renames

When a spec handed to an implementer subagent renames or moves a tracked
file, tell it to use `git mv <old> <new>`, even where the spec otherwise
says not to touch git. Have it run from the repo or worktree root with
repo-relative paths: shguard denies `git mv` with absolute paths, after
`cd`, or as `git -C`. Where shguard or the sandbox blocks it anyway (paths
under `.claude/` or `.git/`, live-config paths in dotfiles), have the
implementer report the exact `git mv` command instead. Writing the new file
and deleting the old one fails: shguard blocks `rm` (`dotfiles-file-rm`)
and has no row for `git rm`, so the old file stays behind for the user to
`git rm` (tennisnote PR #90). `git mv` keeps the content and the history as
a rename and stages it; the commit stays with whoever the spec gives git
to.
