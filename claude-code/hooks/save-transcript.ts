#!/usr/bin/env bun

import { Database } from "bun:sqlite";
import { readFileSync, mkdirSync, realpathSync, chmodSync, statSync, existsSync, writeFileSync } from "fs";
import { join } from "path";
import { abbreviateHome } from "../lib/home-path";
import { redactTranscript } from "../lib/redact";
import { parseTranscript, validateHookInput, type SessionMeta } from "../lib/transcript-parse";

// Computed lazily (not at module scope) so a missing HOME throws inside the
// top-level try/catch below instead of crashing the process before the
// fail-safe is installed (both callers below only run inside that try).
function dbDir(): string {
  return join(Bun.env.HOME!, ".local", "share", "claude-logs");
}
function dbPath(): string {
  return join(dbDir(), "logs.db");
}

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

// Warn only, never auto-prune: every row still in logs.db is by definition not
// yet pushed to Turso, so age-based pruning would destroy the only copy. Rows
// leave only via the manual push-to-turso.sh.
const DB_SIZE_WARN_BYTES = 150 * 1024 * 1024;

function warnIfDbTooLarge(): void {
  try {
    const DB_PATH = dbPath();
    const mainSize = statSync(DB_PATH).size;
    const walPath = `${DB_PATH}-wal`;
    const walSize = existsSync(walPath) ? statSync(walPath).size : 0;
    const totalMb = (mainSize + walSize) / 1024 / 1024;
    if (mainSize + walSize > DB_SIZE_WARN_BYTES) {
      console.error(
        `[save-transcript] warning: logs.db is ${totalMb.toFixed(1)}MB (threshold ${(DB_SIZE_WARN_BYTES / 1024 / 1024).toFixed(0)}MB) — run push-to-turso.sh by hand to archive and compact`,
      );
    }
  } catch {
    // best-effort; never fail the hook over a size check
  }
}

function openDb(): Database {
  const DB_DIR = dbDir();
  const DB_PATH = dbPath();
  mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });
  // Pre-create at 0o600 with "wx": Database's own create follows the umask
  // (commonly 0o644), leaving logs.db readable until the chmodSync below. "wx"
  // is race-free; EEXIST from a concurrent create is benign.
  if (!existsSync(DB_PATH)) {
    try {
      writeFileSync(DB_PATH, "", { mode: 0o600, flag: "wx" });
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
    }
  }
  const db = new Database(DB_PATH, { create: true });
  chmodSync(DB_PATH, 0o600);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(SCHEMA);
  return db;
}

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

try {
  const checked = validateHookInput(await Bun.stdin.json());
  if (!checked.ok) {
    console.error(`[save-transcript] skipped: ${checked.error}`);
    process.exit(0);
  }
  const input = checked.value;

  const claudeDir = join(Bun.env.HOME!, ".claude");
  const resolved = realpathSync(input.transcriptPath);
  if (!resolved.startsWith(claudeDir + "/")) process.exit(0);

  const transcript = readFileSync(resolved, "utf-8");
  const lines = transcript.split("\n").filter((l) => l.trim());
  const meta = parseTranscript(lines);

  const endReason = input.reason ?? input.hookEventName;
  const db = openDb();
  db.transaction(() => {
    saveSession(db, input.sessionId, redactHome(input.cwd), endReason, meta);
    saveTranscript(db, input.sessionId, redactTranscript(transcript));
    saveSessionDays(db, input.sessionId, meta.dayCounts);
  })();
  db.close();
  warnIfDbTooLarge();
} catch (err) {
  console.error(`[save-transcript] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(0);
}
