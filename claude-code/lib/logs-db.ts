// The one place that opens ~/.local/share/claude-logs/logs.db. Both writers
// (hooks/save-transcript.ts for Claude Code, pi/lib/save-session.ts for pi)
// call it, so the file-mode handling cannot drift between them. Each keeps
// its own schema.
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "fs";
import { dirname, join } from "path";

export function logsDbPath(home: string): string {
  return join(home, ".local", "share", "claude-logs", "logs.db");
}

export function openLogsDb(path: string, schema: string): Database {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Pre-create at 0o600 with "wx": Database's own create follows the umask
  // (commonly 0o644), leaving logs.db readable until the chmodSync below. "wx"
  // is race-free; EEXIST from a concurrent create is benign.
  if (!existsSync(path)) {
    try {
      writeFileSync(path, "", { mode: 0o600, flag: "wx" });
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
    }
  }
  const db = new Database(path, { create: true });
  chmodSync(path, 0o600);
  // busy_timeout first: switching to WAL needs a lock, and without the timeout
  // a concurrent writer makes that switch fail at once.
  db.exec("PRAGMA busy_timeout=5000");
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(schema);
  return db;
}

// Warn only, never auto-prune: every Claude Code row still in logs.db is by
// definition not yet pushed to Turso, so age-based pruning would destroy the
// only copy, and pi's rows are never pushed at all. Rows leave only via the
// manual push-to-turso.sh.
const DB_SIZE_WARN_BYTES = 150 * 1024 * 1024;

export function warnIfLogsDbTooLarge(path: string, tag: string): void {
  try {
    const mainSize = statSync(path).size;
    const walPath = `${path}-wal`;
    const walSize = existsSync(walPath) ? statSync(walPath).size : 0;
    if (mainSize + walSize > DB_SIZE_WARN_BYTES) {
      const totalMb = (mainSize + walSize) / 1024 / 1024;
      console.error(
        `[${tag}] warning: logs.db is ${totalMb.toFixed(1)}MB (threshold ${(DB_SIZE_WARN_BYTES / 1024 / 1024).toFixed(0)}MB); run push-to-turso.sh --vacuum by hand, with no session open, to archive and compact`,
      );
    }
  } catch {
    // best-effort; never fail the caller over a size check
  }
}
