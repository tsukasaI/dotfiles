#!/usr/bin/env bash
# Run by hand only. Auth is the `turso` CLI session, not a token from the
# environment, a file or the keychain: the Turso token must never enter Claude's
# process tree (docs/threat-model.md, section 5).

set -euo pipefail

usage() {
  cat <<'EOF'
使い方: bash push-to-turso.sh [--keep-local] [--full] [--vacuum]

ローカルの logs.db を Turso に送り、届いたことを確かめた行をローカルから削除する。
Claude Code の外のターミナルで、手で実行する。途中で失敗しても、再実行すれば未完了の分を最初から送り直し、同じ結果になる。

  (なし)         送信、件数の照合、送信済みの行の削除
  --keep-local   送信と照合だけ。続けてフラグなしで実行すると、送信済みで変化のない行は再送せず、照合して削除する
  --full         送信済みの記録を無視して全行を送り直す（Turso 側を作り直したときなど）
  --vacuum       削除のあとに VACUUM で容量を回収する。先に Claude Code と pi のセッションをすべて閉じる
  -h, --help     この説明

環境変数:
  TURSO_DB_NAME            送信先の DB 名（既定 cc-logs）
  TURSO_PUSH_BATCH_BYTES   1 回に送る量（既定 52428800）

初回の準備:
  turso auth login
  turso db create cc-logs

最初の送信の前に:
  2026-07-13 より前に保存された transcript はマスクされておらず、シークレットを含むことがある（#4）。
  古い行を確認し、まず --keep-local で送る。

認証の入れ替え（マシンの移行、漏洩の疑い）:
  turso db tokens invalidate cc-logs   この DB の既存トークンをすべて失効させる
  turso auth logout
  turso auth login
分析用に発行したトークンは Claude のセッションに貼らず、使い終わったら失効させる。
以前 Keychain に登録した turso-cc-url と turso-cc-token は使わない。残っていれば削除する。
EOF
}

DB="$HOME/.local/share/claude-logs/logs.db"
TURSO_DB="${TURSO_DB_NAME:-cc-logs}"
TABLES=(sessions transcript_raw session_days)
# Not a session count: transcripts range from a few KB to 55MB, so a fixed count either
# stacks large ones past the Hrana stream lifetime or wastes a shell start per handful of
# small ones. Batches of 10 sessions averaging ~36MB each pushed reliably, so 50MB stays
# inside what has been observed to work; a single larger session still goes alone.
BATCH_BYTES="${TURSO_PUSH_BATCH_BYTES:-52428800}"

KEEP_LOCAL=0
FULL=0
VACUUM=0
for arg in "$@"; do
  case "$arg" in
    --keep-local) KEEP_LOCAL=1 ;;
    --full) FULL=1 ;;
    --vacuum) VACUUM=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知の引数: $arg (使い方は --help)" >&2; exit 2 ;;
  esac
done

command -v turso   >/dev/null 2>&1 || { echo "turso CLI が見つかりません。準備の手順は --help にあります。" >&2; exit 1; }
command -v sqlite3 >/dev/null 2>&1 || { echo "sqlite3 が見つかりません。" >&2; exit 1; }
[ -f "$DB" ] || { echo "ローカルDBがありません: $DB" >&2; exit 1; }
sqlite3 "$DB" "CREATE TABLE IF NOT EXISTS push_state (session_id TEXT PRIMARY KEY, ended_at TEXT, size_bytes INTEGER);"

# Not `mktemp -t`: macOS resolves it to the per-user /var/folders dir even when TMPDIR
# points elsewhere, which a sandboxed run (the regression test) cannot write.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/claude-logs-push.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
SNAP="$WORK/snapshot.db"
PUSH_SQL="$WORK/push.sql"
CANDIDATES="$WORK/candidates.txt"
GATE_SQL="$WORK/gate.sql"
sqlite3 "$DB" ".backup '$SNAP'"

echo "Local DB: $DB"
echo "Turso DB: $TURSO_DB"
echo "Mode:     $([ "$KEEP_LOCAL" -eq 1 ] && echo 'keep-local (削除なし)' || echo 'send + delete')$([ "$FULL" -eq 1 ] && echo ', full (全行再送)')"
echo "--- snapshot counts ---"
for t in "${TABLES[@]}"; do
  printf '  %-15s %s\n' "$t" "$(sqlite3 "$SNAP" "SELECT count(*) FROM $t;")"
done

echo "Ensuring Turso schema..."
# Not the exit status: `turso db shell` exits 0 even when the CLI is logged out, so only
# a value the server computed proves the session reached the DB.
schema_out="$(turso db shell "$TURSO_DB" 2>&1 <<'SQL'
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
SELECT 'probe' || '-ok' AS result;
SQL
)" || true
case "$schema_out" in
  *probe-ok*) ;;
  *) printf '%s\n' "$schema_out" >&2
     echo "Turso に接続できません（未ログインなら turso auth login）。何も送信していません。" >&2
     exit 1 ;;
esac

# Not `.mode insert`: libSQL lacks unistr(), which sqlite emits for control chars, so the
# INSERTs are built with quote(). Not BEGIN/COMMIT or .bail: `turso db shell` honors neither
# and autocommits each statement, so a partial push persists. Not one call for the whole
# snapshot: one Hrana stream expires under large input (upstream #839), so one call per
# batch. Each UPSERT updates only when the incoming row is at least as new: the count gate
# below cannot catch a stale remote row. A transcript is as new as its session's ended_at,
# which the sessions UPSERT earlier in the batch has just settled; not its size, because a
# re-save under new redaction rules can shrink it.
# Break lines only between the concatenated pieces: a break inside a string literal ends up in
# the generated INSERT.
sessions_sql() {
  echo "SELECT
    'INSERT INTO sessions (session_id,project_dir,git_branch,model,claude_version,started_at,ended_at,end_reason,'
    ||'input_tokens,output_tokens,num_user_messages,num_assistant_messages) VALUES ('
    ||quote(session_id)||','||quote(project_dir)||','||quote(git_branch)||','||quote(model)||','
    ||quote(claude_version)||','||quote(started_at)||','||quote(ended_at)||','||quote(end_reason)||','
    ||quote(input_tokens)||','||quote(output_tokens)||','||quote(num_user_messages)||','
    ||quote(num_assistant_messages)
    ||') ON CONFLICT(session_id) DO UPDATE SET '
    ||'project_dir=excluded.project_dir,git_branch=excluded.git_branch,model=excluded.model,'
    ||'claude_version=excluded.claude_version,started_at=excluded.started_at,ended_at=excluded.ended_at,'
    ||'end_reason=excluded.end_reason,input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,'
    ||'num_user_messages=excluded.num_user_messages,num_assistant_messages=excluded.num_assistant_messages '
    ||'WHERE coalesce(excluded.ended_at,'''') >= coalesce(sessions.ended_at,'''');'
  FROM sessions WHERE session_id IN ($1);"
}
transcript_sql() {
  echo "SELECT
    'INSERT INTO transcript_raw (session_id,transcript_jsonl,size_bytes) VALUES ('
    ||quote(session_id)||','||quote(transcript_jsonl)||','||quote(size_bytes)
    ||') ON CONFLICT(session_id) DO UPDATE SET '
    ||'transcript_jsonl=excluded.transcript_jsonl,size_bytes=excluded.size_bytes '
    ||'WHERE (SELECT coalesce(ended_at,'''') FROM sessions WHERE session_id = excluded.session_id) = '
    ||quote(coalesce(ended_at,''))||';'
  FROM transcript_raw JOIN sessions USING (session_id) WHERE session_id IN ($1);"
}
days_sql() {
  echo "SELECT
    'INSERT INTO session_days (session_id,day,message_count) VALUES ('
    ||quote(session_id)||','||quote(day)||','||quote(message_count)
    ||') ON CONFLICT(session_id,day) DO UPDATE SET '
    ||'message_count=max(coalesce(excluded.message_count,0),coalesce(session_days.message_count,0));'
  FROM session_days WHERE session_id IN ($1);"
}

push_batch() {
  # Each producer writes to a shared file rather than feeding a pipe: a brace-group
  # piped into another command only exposes the LAST command's exit status, so an
  # earlier sqlite3 failure would go unnoticed. Chaining with && checks every
  # producer's exit code individually before we ever call this batch a success.
  sqlite3 "$SNAP" "$(sessions_sql "$1")" > "$PUSH_SQL" \
    && sqlite3 "$SNAP" "$(transcript_sql "$1")" >> "$PUSH_SQL" \
    && sqlite3 "$SNAP" "$(days_sql "$1")" >> "$PUSH_SQL" \
    && turso db shell "$TURSO_DB" < "$PUSH_SQL"
}

changed_filter="p.session_id IS NULL
  OR coalesce(s.ended_at,'') <> coalesce(p.ended_at,'')
  OR coalesce(t.size_bytes,-1) <> coalesce(p.size_bytes,-1)"
[ "$FULL" -eq 1 ] && changed_filter="1"
sqlite3 "$SNAP" "SELECT quote(s.session_id), coalesce(t.size_bytes,0)
  FROM sessions s
  LEFT JOIN transcript_raw t USING (session_id)
  LEFT JOIN push_state p USING (session_id)
  WHERE $changed_filter
  ORDER BY s.session_id;" > "$CANDIDATES"

TOTAL_SESSIONS="$(sqlite3 "$SNAP" "SELECT count(*) FROM sessions;")"
PENDING="$(wc -l < "$CANDIDATES" | tr -dc '0-9')"
echo "Pushing $PENDING of $TOTAL_SESSIONS sessions (残りは送信済みで変更なし), up to $((BATCH_BYTES / 1048576))MB per batch..."
batch_num=0
batch_ids=""
batch_count=0
batch_bytes=0
flush_batch() {
  batch_num=$((batch_num + 1))
  if push_batch "$batch_ids"; then
    echo "  batch $batch_num ($batch_count sessions, $((batch_bytes / 1048576))MB) 送信成功。"
  else
    echo "送信に失敗しました（batch $batch_num）。ローカルは無変更（次回は UPSERT で再開可能）。" >&2
    exit 1
  fi
  batch_ids=""
  batch_count=0
  batch_bytes=0
}
while IFS='|' read -r id size <&3; do
  if [ -n "$batch_ids" ] && [ $((batch_bytes + size)) -gt "$BATCH_BYTES" ]; then
    flush_batch
  fi
  batch_ids="${batch_ids:+$batch_ids,}$id"
  batch_count=$((batch_count + 1))
  batch_bytes=$((batch_bytes + size))
done 3< "$CANDIDATES"
[ -n "$batch_ids" ] && flush_batch
echo "送信コマンド成功。"

# Counts this snapshot's rows in Turso, not Turso's total: a total passes on an incremental
# drain (Turso keeps all history) and would allow deleting rows that never arrived.
# The IDs travel on stdin, not argv: thousands of them overflow the argument limit. One
# statement with a VALUES list, not a TEMP table filled by earlier statements: `turso db
# shell` autocommits each statement, and the gate must not depend on the table surviving.
# The (NULL, NULL) row keeps VALUES non-empty; NULL never matches IN.
scoped_count_sql() {
  echo "(SELECT count(*) FROM $1 WHERE session_id IN (SELECT session_id FROM ids WHERE tbl = '$1'))"
}
gate_values="$(sqlite3 "$SNAP" "SELECT group_concat(',(' || quote(tbl) || ',' || quote(session_id) || ')', '') FROM (
  SELECT 'sessions' AS tbl, session_id FROM sessions
  UNION SELECT 'transcript_raw', session_id FROM transcript_raw
  UNION SELECT 'session_days', session_id FROM session_days);")"
{
  printf 'WITH ids(tbl, session_id) AS (VALUES (NULL, NULL)%s)\n' "$gate_values"
  printf "SELECT 'gate=' || %s || '/' || %s || '/' || %s AS result;\n" \
    "$(scoped_count_sql sessions)" "$(scoped_count_sql transcript_raw)" "$(scoped_count_sql session_days)"
} > "$GATE_SQL"

echo "--- snapshot-scoped confirmation (local snapshot vs Turso) ---"
gate_out="$(turso db shell "$TURSO_DB" < "$GATE_SQL" 2>/dev/null | grep -oE 'gate=[0-9]+/[0-9]+/[0-9]+' || true)"
remote_counts=()
if [ -n "$gate_out" ]; then
  IFS='/' read -r -a remote_counts <<< "${gate_out#gate=}"
fi
gate_ok=1
for i in "${!TABLES[@]}"; do
  t="${TABLES[$i]}"
  l="$(sqlite3 "$SNAP" "SELECT count(*) FROM $t;")"
  r="${remote_counts[$i]:-}"
  if [ -n "$r" ] && [ "$r" -ge "$l" ] 2>/dev/null; then
    printf '  %-15s local=%s turso(scoped)=%s OK\n' "$t" "$l" "$r"
  else
    printf '  %-15s local=%s turso(scoped)=%s MISMATCH\n' "$t" "$l" "${r:-?}"
    gate_ok=0
  fi
done

if [ "$gate_ok" -ne 1 ]; then
  echo "件数照合に失敗。ローカルは削除しません。Tursoの内容を確認してください。" >&2
  exit 1
fi

sqlite3 "$DB" <<SQL
ATTACH '$SNAP' AS snap;
INSERT OR REPLACE INTO push_state (session_id, ended_at, size_bytes)
  SELECT s.session_id, s.ended_at, t.size_bytes
  FROM snap.sessions s LEFT JOIN snap.transcript_raw t USING (session_id);
DETACH snap;
SQL

if [ "$KEEP_LOCAL" -eq 1 ]; then
  echo "--keep-local 指定: 送信・照合OKですがローカルは保持します。"
  exit 0
fi

echo "Deleting confirmed rows from local..."
sqlite3 "$DB" <<SQL
ATTACH '$SNAP' AS snap;
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
-- Not every snapshot session_id: a session resumed after the snapshot was re-saved with a
-- newer transcript that never reached Turso, so only sessions whose live row still matches
-- the snapshot are removed. The rest stay, and their stale push_state makes the next run send them.
CREATE TEMP TABLE confirmed AS
  SELECT s.session_id
  FROM snap.sessions s
  LEFT JOIN snap.transcript_raw st ON st.session_id = s.session_id
  JOIN main.sessions l ON l.session_id = s.session_id
  LEFT JOIN main.transcript_raw lt ON lt.session_id = s.session_id
  WHERE coalesce(l.ended_at,'') = coalesce(s.ended_at,'')
    AND coalesce(lt.size_bytes,-1) = coalesce(st.size_bytes,-1);
DELETE FROM transcript_raw WHERE session_id IN (SELECT session_id FROM confirmed);
DELETE FROM session_days   WHERE session_id IN (SELECT session_id FROM confirmed);
DELETE FROM sessions       WHERE session_id IN (SELECT session_id FROM confirmed);
DELETE FROM push_state     WHERE session_id IN (SELECT session_id FROM confirmed);
COMMIT;
DETACH snap;
SQL

# Opt-in: VACUUM holds the write lock for its whole run, and a SessionEnd hook that
# waits past its 5s busy_timeout loses that session's save.
if [ "$VACUUM" -eq 1 ]; then
  echo "VACUUM (reclaiming space)..."
  sqlite3 "$DB" "VACUUM;"
else
  echo "VACUUM は省略（領域を回収するには、セッションを閉じてから --vacuum で実行）。"
fi

echo "--- remaining local rows (added or re-saved after snapshot, if any) ---"
for t in "${TABLES[@]}"; do
  printf '  %-15s %s\n' "$t" "$(sqlite3 "$DB" "SELECT count(*) FROM $t;")"
done
echo "完了: 送信済み行をローカルから削除しました。"
