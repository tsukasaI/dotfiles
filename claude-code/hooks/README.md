# Claude Code Hooks

Hook scripts for Claude Code, configured in `~/.claude/settings.json`.

The guards (`block-config-edit.sh`, `slop-guard.ts` with `slop-phrases.conf`,
`agent-browser-guard.ts`, shguard's `config.toml` and `git/agent-guard`) do
not run from this repo. `nix-darwin/claude-guards.nix` copies them into the
store, and the hooks call those copies under `/run/current-system/sw/bin/`, so
an edit here takes effect only after `sudo darwin-rebuild switch`. Run
`guard-diff` before the switch to see what it will activate.

## Hooks

### PreToolUse

| Script | Matcher | Description |
|---|---|---|
| (inline) `shguard` | `Bash` | Deny dangerous shell commands per the store copy of `claude-code/shguard/config.toml` and shguard's embedded catalog. Runs `/run/current-system/sw/bin/shguard-hook`, which sets `SHGUARD_CONFIG` to that copy and execs shguard, built from source by `nix-darwin/shguard.nix` at the version of the `shguard` input in `nix-darwin/flake.nix`, with `args: []` (no shell) and `onFailure: "block"`: a crash, timeout, or exit status other than 0/2 refuses the call (needs Claude Code 2.1.295+). A command is allowed only when the parser read all of it, every simple command matches a catalog row, and no rule hits; everything else is an Ask, which `ask_outcome = "deny"` turns into deny. A config that fails to load denies every call (`docs/shguard-migration-deltas.md` gap #26). |
| `block-config-edit.sh` | `Edit\|Write` | Block edits to gitleaks config in any project (`.gitleaks.toml`, `.gitleaksignore`, the central `claude-code/gitleaks/` and its `~/.config/gitleaks/` link), tool-generated lockfiles (any `*.lock`, hand-written ones included, plus the ones named otherwise), and the guardrail files that still run from the repo (`save-transcript.ts`, `claude-code/lib/`, the mod's guard modules, pi's guard extensions, lefthook config in any project, and more; the full list is the script's `case`). Basenames match case-insensitively and a symlinked path is also checked by its resolved target. Requires an absolute, normalized `file_path` without the non-ASCII characters APFS treats as ASCII (`ß` among them); anything else fails closed. Settings files are not on the list: `permissions.ask` in `settings.json` and Claude Code's protected-path check prompt with the diff instead. |
| `slop-guard.ts` | `Edit\|Write` | Deny prose edits (`.md`/`.mdx`/`.txt`) that newly introduce an em dash or a cliché phrase from `slop-phrases.conf`; only the net-new count vs. the pre-edit text is checked, never the whole file. `SLOP_GUARD_DISABLE=1` disables it. |
| `agent-browser-guard.ts` | `mcp__agent-browser__.*` | Fail-closed argument guard for the unsandboxed agent-browser MCP: tool allowlist (no `eval`, whose page script could reach any URL), forbidden launch/state keys, `path`/`output`/`baseline` confined to `/private/tmp/claude-501/`, http(s)/about:blank URLs only. |

### PreCompact

| Script | Matcher | Description |
|---|---|---|
| (inline) `cat compact-instructions.md` | `""` | Prints `compact-instructions.md`, which Claude Code adds to its instructions for the compaction summary: four handover sections the default summary lacks, plus what to quote and record (#179). Not a guard: if the file is missing, `cat` exits 1 and compaction runs with the default summary. |

### SessionEnd

| Script | Matcher | Description |
|---|---|---|
| `save-transcript.ts` | `""` | Save session transcript to SQLite (async) |

### SessionStart

| Script | Matcher | Description |
|---|---|---|
| `~/.claude/hooks/herdr-agent-state.sh session` | `*` (timeout 10s) | Reports agent session state to `herdr`. **Not part of this repo**: self-installed by the `herdr` flake package outside `setup.sh`'s symlinks; see root `README.md` Prerequisites/Troubleshooting. |
| `/bin/sh -c '[ -n "$REX_BLOCK" ] \|\| exit 0; rex __internal session-start --agent claude 2>/dev/null \| head -c 4096; exit 0'` | none, own group (timeout 5s) | Tells the Rex server that a Claude session started in its pane. Runs only when `REX_BLOCK` is set, which Rex sets in its panes; a process that inherits it (tmux started in a pane, a resumed session after the server stopped) runs the hook too, and can still autostart the server (#212, #213). Its stdout becomes session context, capped at 4096 bytes; stderr is discarded and a failure exits 0, but a timeout still shows a hook error. This is not the shape `rex skill setup` writes, so `rex skill status` reports the hook as outdated by design; `rex skill setup` reverts it in the live `settings.json`, so run `git restore claude-code/settings.json` in `~/dotfiles` after it (this also discards any other uncommitted edit to that file). |

## Mod (`claude-code/mod/`)

Behavior that only needs to be *seen* by the user, or that enforces a
mechanically checkable CLAUDE.md rule, lives in the `dotfiles-mod` plugin
(Claude Code function hooks), loaded via `CLAUDE_CODE_PLUGIN_DIRS` in
`settings.json`'s `env`. Mod hooks fail open (a throwing hook is skipped), so
guardrails stay here as settings hooks.

- **Session edits pane** (`/edits`, auto-opens at 144+ columns): files this
  session edited via Edit/Write/NotebookEdit with their `git status`; an
  uncommitted file under `~/dotfiles` (outside `docs/`, `.claude/`, `tests/`,
  `.github/`) is flagged `LIVE`. Replaces the former `mark-session-edit.sh` +
  `warn-uncommitted.sh` Stop reminder, which mostly produced extra
  "not committing because..." turns.
- **Running pane** (`/running`, manual only): the subagent tree and running
  Bash commands with elapsed time (a foreground Bash shows from 10s, a
  background one from its start), plus the last 3 finished.
- **Shell canonicalization**: rewrites `$TMPDIR` (to the sandbox's
  `/private/tmp/claude-<uid>`) and `$HOME` to literal paths before shguard
  sees a Bash command, so shguard checks the real target instead of denying
  an unresolved variable. Skipped inside single quotes; a heredoc or
  here-string (`<<`), `$(...)`/`$((...))`, a backquote, or a `HOME=`/`TMPDIR=`
  assignment anywhere in the command leaves the whole command unrewritten.
  shguard still decides.
- **shguard deny note**: when shguard denies a Bash call, the model is told
  not to route around it and to hand the command over in the hand-off format
  (rule in `AGENTS.md` and `CLAUDE.md`: a fenced block for `/copy`, `! ` when
  it runs in the session). A refused `find` instead gets a note pointing at
  the Glob tool.
- **Rule guards**: deny an Agent call without `model:` (unless the agent
  definition pins one, or it is a fork); deny a `-m` message that isn't
  Conventional Commits or contains Japanese. A message it can't read is denied.
  Commits on main/master outside `tsukasaI/ops` are refused by
  `git/agent-guard` (pre-commit), not here.
- **PR review band**: PRs opened via `gh pr create` and their
  `code-reviewer` state (a wording guess; display only, never a merge gate).

Test with `claude plugin test claude-code/mod`; check with
`claude plugin validate claude-code/mod`.

## Session Log Storage

Session transcripts are persisted to SQLite at `~/.local/share/claude-logs/logs.db`.

**Retention**: no automatic deletion. Every row stays local until the user manually
runs `push-to-turso.sh`, which is the only thing that ever removes rows (and only
after confirming the upload against Turso). The hook prints a stderr warning
(non-fatal) if the DB file + WAL exceed 150MB, prompting a manual push.

### Schema

```sql
sessions (
  session_id TEXT PRIMARY KEY,
  project_dir TEXT,
  git_branch TEXT,
  model TEXT,
  claude_version TEXT,
  started_at TEXT,      -- ISO 8601
  ended_at TEXT,        -- ISO 8601
  end_reason TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  num_user_messages INTEGER,
  num_assistant_messages INTEGER
)

transcript_raw (
  session_id TEXT PRIMARY KEY,
  transcript_jsonl TEXT,  -- raw JSONL content
  size_bytes INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
)

session_days (
  session_id TEXT,
  day TEXT,
  message_count INTEGER DEFAULT 0,
  PRIMARY KEY (session_id, day),
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
)
```

### Quick Commands

```bash
DB=~/.local/share/claude-logs/logs.db

# List all sessions
sqlite3 -header -column "$DB" "SELECT session_id, project_dir, model, started_at, input_tokens + output_tokens AS tokens FROM sessions ORDER BY started_at DESC;"

# Recent 10 sessions
sqlite3 -header -column "$DB" "SELECT session_id, project_dir, model, started_at, num_user_messages AS msgs, input_tokens + output_tokens AS tokens FROM sessions ORDER BY started_at DESC LIMIT 10;"

# Total token usage by project
sqlite3 -header -column "$DB" "SELECT project_dir, COUNT(*) AS sessions, SUM(input_tokens + output_tokens) AS total_tokens FROM sessions GROUP BY project_dir ORDER BY total_tokens DESC;"

# Model usage breakdown
sqlite3 -header -column "$DB" "SELECT model, COUNT(*) AS sessions, SUM(output_tokens) AS output FROM sessions GROUP BY model;"

# Sessions in a date range
sqlite3 -header -column "$DB" "SELECT session_id, project_dir, model, started_at, input_tokens + output_tokens AS tokens FROM sessions WHERE started_at >= '2026-03-01' ORDER BY started_at;"

# Search transcript content
sqlite3 -header -column "$DB" "SELECT s.session_id, s.project_dir, s.started_at FROM transcript_raw t JOIN sessions s ON t.session_id = s.session_id WHERE t.transcript_jsonl LIKE '%keyword%';"

# DB size
ls -lh "$DB"

# Record count
sqlite3 "$DB" "SELECT COUNT(*) || ' sessions, ' || (SELECT COUNT(*) FROM transcript_raw) || ' transcripts' FROM sessions;"
```

### Runtime

- **Runtime**: Bun (uses `bun:sqlite` built-in)
- **Trigger**: `SessionEnd` hook (async, non-blocking)
- **Storage**: `~/.local/share/claude-logs/logs.db`
