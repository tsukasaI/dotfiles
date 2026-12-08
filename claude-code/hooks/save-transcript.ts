#!/usr/bin/env bun

import type { Database } from "bun:sqlite";
import { readFileSync, realpathSync } from "fs";
import { join } from "path";
import { abbreviateHome } from "../lib/home-path";
import { logsDbPath, openLogsDb, warnIfLogsDbTooLarge } from "../lib/logs-db";
import { redactTranscript } from "../lib/redact";
import { parseTranscript, validateHookInput, type SessionMeta } from "../lib/transcript-parse";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    project_dir TEXT,
    git_branch TEXT,
    model TEXT,
    claude_version TEXT,
    started_at TEXT,
    ended_at TEXT,
    end_reason TEXT,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    num_user_messages INTEGER DEFAULT 0,
    num_assistant_messages INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS transcript_raw (
    session_id TEXT PRIMARY KEY,
    transcript_jsonl TEXT,
    size_bytes INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(session_id)
  );
  CREATE TABLE IF NOT EXISTS session_days (
    session_id TEXT,
    day TEXT,
    message_count INTEGER DEFAULT 0,
    PRIMARY KEY (session_id, day),
    FOREIGN KEY (session_id) REFERENCES sessions(session_id)
  );
  CREATE INDEX IF NOT EXISTS idx_session_days_day ON session_days(day);
  CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at);
`;

// Redact the HOME prefix here: project_dir may be pushed to a shared store
// (push-to-turso.sh). Prefix only, not a /Users/<name>-old sibling: this is a
// single-user machine, and a wider match over-redacts other project paths.
function redactHome(path: string): string {
  return abbreviateHome(path, Bun.env.HOME ?? "");
}

function saveSession(
  db: Database,
  sessionId: string,
  projectDir: string,
  endReason: string,
  meta: SessionMeta,
): void {
  db.prepare(
    `INSERT OR REPLACE INTO sessions
     (session_id, project_dir, git_branch, model, claude_version,
      started_at, ended_at, end_reason,
      input_tokens, output_tokens, num_user_messages, num_assistant_messages)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sessionId,
    projectDir,
    meta.gitBranch,
    meta.model,
    meta.version,
    meta.startedAt,
    meta.endedAt,
    endReason,
    meta.inputTokens,
    meta.outputTokens,
    meta.numUser,
    meta.numAssistant,
  );
}

function saveTranscript(
  db: Database,
  sessionId: string,
  transcript: string,
): void {
  db.prepare(
    `INSERT OR REPLACE INTO transcript_raw
     (session_id, transcript_jsonl, size_bytes)
     VALUES (?, ?, ?)`,
  ).run(sessionId, transcript, Buffer.byteLength(transcript, "utf-8"));
}

function saveSessionDays(
  db: Database,
  sessionId: string,
  dayCounts: Map<string, number>,
): void {
  db.prepare(`DELETE FROM session_days WHERE session_id = ?`).run(sessionId);
  const insert = db.prepare(
    `INSERT INTO session_days (session_id, day, message_count) VALUES (?, ?, ?)`,
  );
  for (const [day, count] of dayCounts) {
    insert.run(sessionId, day, count);
  }
}

// HOME is read inside this try (not at module scope), so a missing HOME is
// logged by the fail-safe below instead of crashing the hook.
try {
  const checked = validateHookInput(await Bun.stdin.json());
  if (!checked.ok) {
    console.error(`[save-transcript] skipped: ${checked.error}`);
    process.exit(0);
  }
  const input = checked.value;

  // Both sides resolved: with ~/.claude a symlink, the resolved transcript path
  // never starts with the unresolved dir and every save is skipped silently.
  const claudeDir = realpathSync(join(Bun.env.HOME!, ".claude"));
  const resolved = realpathSync(input.transcriptPath);
  if (!resolved.startsWith(claudeDir + "/")) process.exit(0);

  const transcript = readFileSync(resolved, "utf-8");
  const lines = transcript.split("\n").filter((l) => l.trim());
  const meta = parseTranscript(lines);

  const endReason = input.reason ?? input.hookEventName;
  const dbPath = logsDbPath(Bun.env.HOME!);
  const db = openLogsDb(dbPath, SCHEMA);
  db.transaction(() => {
    saveSession(db, input.sessionId, redactHome(input.cwd), endReason, meta);
    saveTranscript(db, input.sessionId, redactTranscript(transcript));
    saveSessionDays(db, input.sessionId, meta.dayCounts);
  })();
  db.close();
  warnIfLogsDbTooLarge(dbPath, "save-transcript");
} catch (err) {
  console.error(`[save-transcript] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(0);
}
