import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "claude-code", "scripts", "push-to-turso.sh");
const root = mkdtempSync(join(tmpdir(), "push-to-turso-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Stands in for `turso db shell <db>`: runs stdin against a local sqlite file, so the push,
// the schema probe and the count gate all execute for real. With RESAVE_ID set, the first
// push batch also re-saves that session in the live DB, as a SessionEnd hook would after
// the snapshot.
const FAKE_TURSO = `#!/bin/bash
in="$(cat)"
if [ -n "\${RESAVE_ID:-}" ] && [[ "$in" == *"INSERT INTO sessions"* ]]; then
  sqlite3 "$LOCAL_DB" "UPDATE sessions SET ended_at='2026-12-09T00:00:00Z' WHERE session_id='$RESAVE_ID';"
fi
printf '%s\\n' "$in" | sqlite3 "$REMOTE_DB"
`;

const SCHEMA = `
  CREATE TABLE sessions (session_id TEXT PRIMARY KEY, project_dir TEXT, git_branch TEXT, model TEXT, claude_version TEXT,
    started_at TEXT, ended_at TEXT, end_reason TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
    num_user_messages INTEGER DEFAULT 0, num_assistant_messages INTEGER DEFAULT 0);
  CREATE TABLE transcript_raw (session_id TEXT PRIMARY KEY, transcript_jsonl TEXT, size_bytes INTEGER);
  CREATE TABLE session_days (session_id TEXT, day TEXT, message_count INTEGER DEFAULT 0, PRIMARY KEY (session_id, day));
`;

function setup(name: string) {
	const home = join(root, name);
	const bin = join(home, "bin");
	const local = join(home, ".local", "share", "claude-logs", "logs.db");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(home, ".local", "share", "claude-logs"), { recursive: true });
	writeFileSync(join(bin, "turso"), FAKE_TURSO);
	chmodSync(join(bin, "turso"), 0o755);
	const db = new Database(local);
	db.exec(SCHEMA);
	for (const id of ["a", "b"]) {
		db.query("INSERT INTO sessions (session_id, ended_at) VALUES (?, '2026-12-08T00:00:00Z')").run(id);
		db.query("INSERT INTO transcript_raw VALUES (?, '{}', 2)").run(id);
		db.query("INSERT INTO session_days VALUES (?, '2026-12-08', 1)").run(id);
	}
	db.close();
	const run = (args: string[], env: Record<string, string> = {}) =>
		Bun.spawnSync(["bash", SCRIPT, ...args], {
			// TMPDIR: the script's temp directory is created inside the test's own root.
			env: { ...process.env, TMPDIR: root, HOME: home, PATH: `${bin}:${process.env.PATH}`, LOCAL_DB: local, REMOTE_DB: join(home, "remote.db"), ...env },
		});
	const ids = (path: string, table = "sessions") => {
		const d = new Database(path, { readonly: true });
		const rows = d.query(`SELECT session_id FROM ${table} ORDER BY session_id`).all().map((r: any) => r.session_id);
		d.close();
		return rows;
	};
	return { run, ids, local, remote: join(home, "remote.db") };
}

// The script itself needs the sqlite3 CLI; a runner without it cannot run this.
describe.skipIf(!Bun.which("sqlite3"))("push-to-turso.sh", () => {
	const expectUntouched = (s: ReturnType<typeof setup>) => {
		expect(existsSync(s.remote)).toBe(false);
		const local = new Database(s.local, { readonly: true });
		const pushState = local.query("SELECT name FROM sqlite_master WHERE name = 'push_state'").values();
		local.close();
		expect(pushState).toEqual([]);
	};

	test("--help covers every flag and the unmasked rows, and sends nothing", () => {
		const s = setup("help");
		const flags = [...readFileSync(SCRIPT, "utf8").matchAll(/^\s+(--[a-z-]+)\) [A-Z_]+=1/gm)].map((m) => m[1]!);
		expect(flags).toContain("--keep-local");
		const out = s.run(["--keep-local", "--help"]);
		expect(out.exitCode).toBe(0);
		for (const flag of flags) expect(out.stdout.toString()).toMatch(new RegExp(`^  ${flag} `, "m"));
		expect(out.stdout.toString()).toContain("マスクされておらず");
		expectUntouched(s);
	});

	test("an unknown flag stops before anything is sent", () => {
		const s = setup("unknown-flag");
		const out = s.run(["--keep-locl"]);
		expect(out.exitCode).toBe(2);
		expect(out.stderr.toString()).toContain("--help");
		expectUntouched(s);
	});

	test("a session re-saved after the snapshot stays local; the rest are pushed and deleted", () => {
		const s = setup("resave");
		const out = s.run([], { RESAVE_ID: "b" });
		expect(out.stderr.toString()).toBe("");
		expect(out.exitCode).toBe(0);
		expect(s.ids(s.remote)).toEqual(["a", "b"]);
		expect(s.ids(s.local)).toEqual(["b"]);
		expect(s.ids(s.local, "transcript_raw")).toEqual(["b"]);
		expect(out.stdout.toString()).toContain("VACUUM は省略");
	});

	describe("a transcript Turso already has", () => {
		const push = (name: string, remoteEndedAt: string | null, remoteSize: number, localEndedAt: string | null = "2026-12-08T00:00:00Z") => {
			const s = setup(name);
			const local = new Database(s.local);
			local.query("UPDATE sessions SET ended_at = ? WHERE session_id = 'a'").run(localEndedAt);
			local.close();
			const remote = new Database(s.remote);
			remote.exec(SCHEMA);
			remote.query("INSERT INTO sessions (session_id, ended_at) VALUES ('a', ?)").run(remoteEndedAt);
			remote.query("INSERT INTO transcript_raw VALUES ('a', 'remote', ?)").run(remoteSize);
			remote.close();
			const out = s.run([]);
			expect(out.stderr.toString()).toBe("");
			expect(out.exitCode).toBe(0);
			const after = new Database(s.remote, { readonly: true });
			const row = after.query("SELECT transcript_jsonl, size_bytes FROM transcript_raw WHERE session_id = 'a'").values();
			after.close();
			return row;
		};

		test("is replaced by a newer one that got smaller", () => {
			expect(push("shrunk", "2026-12-07T00:00:00Z", 100)).toEqual([["{}", 2]]);
		});

		test("is replaced by a smaller one with the same ended_at", () => {
			expect(push("same-end", "2026-12-08T00:00:00Z", 100)).toEqual([["{}", 2]]);
		});

		test("is kept when the local one is older, even if larger", () => {
			expect(push("stale", "2026-12-09T00:00:00Z", 1)).toEqual([["remote", 1]]);
		});

		test("is replaced when neither side has an ended_at", () => {
			expect(push("both-null", null, 100, null)).toEqual([["{}", 2]]);
		});

		test("is kept when only the local one lacks an ended_at", () => {
			expect(push("local-null", "2026-12-07T00:00:00Z", 1, null)).toEqual([["remote", 1]]);
		});
	});

	test("--keep-local --full resends a transcript already marked as sent", () => {
		const s = setup("resend");
		const local = new Database(s.local);
		local.exec("CREATE TABLE push_state (session_id TEXT PRIMARY KEY, ended_at TEXT, size_bytes INTEGER)");
		local.exec("INSERT INTO push_state SELECT session_id, ended_at, 2 FROM sessions");
		local.close();
		const seed = new Database(s.remote);
		seed.exec(SCHEMA);
		seed.exec("INSERT INTO sessions (session_id, ended_at) VALUES ('a', '2026-12-08T00:00:00Z'), ('b', '2026-12-08T00:00:00Z')");
		seed.exec("INSERT INTO transcript_raw VALUES ('a', 'remote', 100), ('b', 'remote', 100)");
		seed.exec("INSERT INTO session_days VALUES ('a', '2026-12-08', 1), ('b', '2026-12-08', 1)");
		seed.close();
		const transcripts = () => {
			const d = new Database(s.remote, { readonly: true });
			const rows = d.query("SELECT transcript_jsonl, size_bytes FROM transcript_raw ORDER BY session_id").values();
			d.close();
			return rows;
		};

		expect(s.run(["--keep-local"]).exitCode).toBe(0);
		expect(transcripts()).toEqual([["remote", 100], ["remote", 100]]);

		const out = s.run(["--keep-local", "--full"]);
		expect(out.stderr.toString()).toBe("");
		expect(out.exitCode).toBe(0);
		expect(transcripts()).toEqual([["{}", 2], ["{}", 2]]);
		expect(s.ids(s.local, "transcript_raw")).toEqual(["a", "b"]);
	});

	test("--vacuum runs VACUUM after the delete", () => {
		const s = setup("vacuum");
		const out = s.run(["--vacuum"]);
		expect(out.exitCode).toBe(0);
		expect(out.stdout.toString()).toContain("VACUUM (reclaiming space)");
		expect(s.ids(s.local)).toEqual([]);
	});

	test("every column of every table reaches the remote unchanged, NULLs and quoting included", () => {
		const s = setup("columns");
		const local = new Database(s.local);
		local.exec("DELETE FROM session_days; DELETE FROM transcript_raw; DELETE FROM sessions;");
		local
			.query("INSERT INTO sessions VALUES ('s1','/p/one','main','opus','2.1.0','2026-12-01T01:00:00Z','2026-12-01T02:00:00Z','clear',111,222,33,44)")
			.run();
		local.query("INSERT INTO sessions VALUES ('s2',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)").run();
		local.query("INSERT INTO sessions VALUES ('s3',?,'feat/it''s','m',NULL,'t0','t1','e',5,6,7,8)").run('/p/"two"\nline');
		local.query("INSERT INTO transcript_raw VALUES ('s1',?,4096)").run("{\"a\":\"it's\"}\nsecond \"line\"");
		local.query("INSERT INTO transcript_raw VALUES ('s2',NULL,NULL)").run();
		local.query("INSERT INTO session_days VALUES ('s1','2026-12-01',9)").run();
		local.query("INSERT INTO session_days VALUES ('s1','2026-12-02',10)").run();
		local.query("INSERT INTO session_days VALUES ('s2','2026-12-03',NULL)").run();
		local.close();

		const out = s.run(["--keep-local"]);
		expect(out.stderr.toString()).toBe("");
		expect(out.exitCode).toBe(0);

		const remote = new Database(s.remote, { readonly: true });
		const rows = (sql: string) => remote.query(sql).values();
		expect(rows("SELECT * FROM sessions ORDER BY session_id")).toEqual([
			["s1", "/p/one", "main", "opus", "2.1.0", "2026-12-01T01:00:00Z", "2026-12-01T02:00:00Z", "clear", 111, 222, 33, 44],
			["s2", null, null, null, null, null, null, null, null, null, null, null],
			["s3", '/p/"two"\nline', "feat/it's", "m", null, "t0", "t1", "e", 5, 6, 7, 8],
		]);
		expect(rows("SELECT * FROM transcript_raw ORDER BY session_id")).toEqual([
			["s1", "{\"a\":\"it's\"}\nsecond \"line\"", 4096],
			["s2", null, null],
		]);
		expect(rows("SELECT * FROM session_days ORDER BY session_id, day")).toEqual([
			["s1", "2026-12-01", 9],
			["s1", "2026-12-02", 10],
			["s2", "2026-12-03", null],
		]);
		remote.close();
		expect(s.ids(s.local)).toEqual(["s1", "s2", "s3"]);
	});
});
