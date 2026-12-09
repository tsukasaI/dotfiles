-- Slash-command usage per name, from the claude-logs DB.
-- Run by hand (Claude cannot read the DB):
--   sqlite3 -header -column ~/.local/share/claude-logs/logs.db < ~/dotfiles/docs/pstack-usage.sql
-- Edit the date below to set the start of the window.
--
-- A typed /<name> is stored in the transcript as <command-name>/<name></command-name>.
-- Every pstack skill sets disable-model-invocation: true, so this count is
-- their whole usage. The model invoking an own skill through the Skill tool is
-- not counted. pi sessions are not in this DB.
-- Built-in commands (/clear, /compact, ...) are listed too. A transcript that
-- quotes the marker as text (a test file, this query) adds a false hit; such
-- names usually look malformed, and the GLOB filter drops most of them.
-- Compare the names against nix-darwin/pstack-skills.txt and claude-code/skills/.
WITH RECURSIVE hits(session_id, rest, name) AS (
  SELECT t.session_id, t.transcript_jsonl, NULL
  FROM transcript_raw AS t
  JOIN sessions AS s USING (session_id)
  WHERE s.started_at >= '2026-12-10'
  UNION ALL
  SELECT
    session_id,
    substr(rest, instr(rest, '<command-name>/') + 15),
    substr(
      rest,
      instr(rest, '<command-name>/') + 15,
      instr(substr(rest, instr(rest, '<command-name>/') + 15), '</command-name>') - 1
    )
  FROM hits
  WHERE instr(rest, '<command-name>/') > 0
)
SELECT name, count(*) AS calls, count(DISTINCT session_id) AS sessions
FROM hits
WHERE name IS NOT NULL
  AND name GLOB '[a-z]*'
  AND name NOT GLOB '*[^a-z0-9:-]*'
GROUP BY name
ORDER BY calls DESC, name;
