# Delegated renames

When a spec handed to an implementer subagent renames or moves a tracked
file, tell it to use `git mv <old> <new>`, even where the spec otherwise
says not to touch git. Have it run from the repo or worktree root with
repo-relative paths: shguard denies `git mv` with absolute paths, after
`cd`, or as `git -C`. Writing the new file and deleting the old one hits
the file-deletion guard, and the old file stays behind for the user to
`git rm` (tennisnote PR #90). `git mv` keeps the content and the history as
a rename; committing, and the hooks that run then, stay with the main loop.
