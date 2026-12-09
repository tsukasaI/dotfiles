-- Skill and slash-command usage per name, from the claude-logs DB.
-- Run by hand (Claude cannot read the DB):
--   sqlite3 -header -column ~/.local/share/claude-logs/logs.db < ~/dotfiles/docs/pstack-usage.sql
-- Edit the two dates below to set the start of the window.
--
-- Claude Code: a typed /<name> is stored as <command-name>/<name></command-name>.
-- pi: a typed /skill:<name> is expanded into a user message starting with
-- <skill name="<name>" location="...">, stored JSON-escaped (\") in the JSONL
-- (pi 1.7.0 dist/core/agent-session.js).
-- Every pstack skill sets disable-model-invocation: true, so these are their
-- whole usage. The model invoking an own skill (Skill tool in Claude Code, a
-- read of SKILL.md in pi) is not counted.
-- Claude Code built-ins (/clear, /compact, ...) are listed too. A transcript
-- that quotes a marker as text (a test file, this query) adds a false hit;
-- such names usually look malformed, and the GLOB filter drops most of them.
-- Compare the names against nix-darwin/pstack-skills.txt and claude-code/skills/.
WITH RECURSIVE
src(harness, session_id, rest, open_tag, close_tag) AS (
  SELECT 'claude-code', t.session_id, t.transcript_jsonl, '<command-name>/', '</command-name>'
  FROM transcript_raw AS t
  JOIN sessions AS s USING (session_id)
  WHERE s.started_at >= '2026-12-10'
  UNION ALL
  SELECT 'pi', t.session_id, t.transcript_jsonl, '<skill name=\"', '\"'
  FROM pi_transcript_raw AS t
  JOIN pi_sessions AS s USING (session_id)
  WHERE s.started_at >= '2026-12-10'
),
hits(harness, session_id, rest, open_tag, close_tag, name) AS (
  SELECT harness, session_id, rest, open_tag, close_tag, NULL FROM src
  UNION ALL
  SELECT
    harness, session_id,
    substr(rest, instr(rest, open_tag) + length(open_tag)),
    open_tag, close_tag,
    substr(
      rest,
      instr(rest, open_tag) + length(open_tag),
      instr(substr(rest, instr(rest, open_tag) + length(open_tag)), close_tag) - 1
    )
  FROM hits
  WHERE instr(rest, open_tag) > 0
)
SELECT harness, name, count(*) AS calls, count(DISTINCT session_id) AS sessions
FROM hits
WHERE name IS NOT NULL
  AND name GLOB '[a-z]*'
  AND name NOT GLOB '*[^a-z0-9:-]*'
GROUP BY harness, name
ORDER BY harness, calls DESC, name;
