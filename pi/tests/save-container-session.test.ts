import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { containerLogsRoot, importContainerSessions } from "../lib/save-container-session.ts";
import { saveSession } from "../lib/save-session.ts";

const SCRIPT = resolve(import.meta.dir, "..", "lib", "save-container-session.ts");
const WORKSPACE = "/Users/me/proj";

const usage = (input: number, output: number, cost: number) => ({ input, output, cacheRead: 100, cacheWrite: 10, cost: { total: cost } });
const session = (id: string, cwd = "/container/workspace") =>
	[
		{ type: "session", id, cwd, version: 3, timestamp: "2026-12-18T10:00:00Z" },
		{ type: "message", timestamp: "2026-12-18T10:00:01Z", message: { role: "user", content: "key sk-ant-api03-" + "a".repeat(90) } },
		{ type: "message", timestamp: "2026-12-18T10:00:02Z", message: { role: "assistant", provider: "anthropic", model: "claude-sonnet-5-5", usage: usage(10, 5, 0.5) } },
	]
		.map((l) => JSON.stringify(l))
		.join("\n");

describe("importContainerSessions", () => {
	const base = mkdtempSync(join(tmpdir(), "pi-csi-"));
	const home = realpathSync(base);
	const db = join(home, "logs.db");
	const root = containerLogsRoot(home);
	let n = 0;
	let runDir: string;

	afterAll(() => rmSync(base, { recursive: true, force: true }));
	beforeAll(() => {
		saveSession(db, session("seed"), "quit", home);
	});
	beforeEach(() => {
		runDir = join(root, `run-${n++}`);
		mkdirSync(runDir, { recursive: true });
	});

	const rows = (sql: string) => {
		const d = new Database(db);
		try {
			return d.query(sql).all() as any[];
		} finally {
			d.close();
		}
	};

	test("stores the session under a host-made id with the workspace as project_dir, cost and redaction intact", () => {
		writeFileSync(join(runDir, "a.jsonl"), session("s-1"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r).toMatchObject({ saved: 1, problems: [], removed: true });
		expect(existsSync(runDir)).toBe(false);
		const row = rows(`SELECT * FROM pi_sessions WHERE session_id = 'container:${`run-${n - 1}`}:0'`)[0];
		expect(row).toMatchObject({ project_dir: WORKSPACE, end_reason: "container", input_tokens: 10, output_tokens: 5, cost_usd: 0.5 });
		const raw = rows(`SELECT transcript_jsonl FROM pi_transcript_raw WHERE session_id = '${row.session_id}'`)[0].transcript_jsonl;
		expect(raw).not.toContain("a".repeat(90));
		expect(raw).toContain("[REDACTED:anthropic-key]");
	});

	test("a forged session id equal to an existing record leaves that record intact", () => {
		saveSession(db, session("victim"), "quit", home);
		writeFileSync(join(runDir, "a.jsonl"), session("victim", "/evil"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r.removed).toBe(true);
		const victim = rows(`SELECT project_dir, end_reason FROM pi_sessions WHERE session_id = 'victim'`);
		expect(victim).toEqual([{ project_dir: "/container/workspace", end_reason: "quit" }]);
		expect(rows(`SELECT session_id FROM pi_sessions WHERE session_id LIKE 'container:%run-${n - 1}:%'`)).toHaveLength(1);
	});

	test("a symlink to a .jsonl outside is not imported and its target survives", () => {
		const outside = join(base, "outside.jsonl");
		writeFileSync(outside, session("outside-id"));
		symlinkSync(outside, join(runDir, "link.jsonl"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r.saved).toBe(0);
		expect(existsSync(outside)).toBe(true);
		expect(readFileSync(outside, "utf8")).toBe(session("outside-id"));
		expect(rows(`SELECT session_id FROM pi_sessions WHERE session_id = 'outside-id' OR session_id LIKE 'container:run-${n - 1}:%'`)).toHaveLength(0);
	});

	test("a symlinked directory is not walked", () => {
		const outsideDir = join(base, "outside-dir");
		mkdirSync(outsideDir);
		writeFileSync(join(outsideDir, "x.jsonl"), session("dir-id"));
		symlinkSync(outsideDir, join(runDir, "sub"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r.saved).toBe(0);
		expect(existsSync(join(outsideDir, "x.jsonl"))).toBe(true);
	});

	test("an oversize file keeps the directory while a good sibling is saved", () => {
		writeFileSync(join(runDir, "a-good.jsonl"), session("s-good"));
		writeFileSync(join(runDir, "b-big.jsonl"), "");
		truncateSync(join(runDir, "b-big.jsonl"), 64 * 1024 * 1024 + 1);
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r.saved).toBe(1);
		expect(r.removed).toBe(false);
		expect(r.problems.join("\n")).toContain("b-big.jsonl");
		expect(existsSync(runDir)).toBe(true);
	});

	test("malformed JSONL keeps the directory", () => {
		writeFileSync(join(runDir, "bad.jsonl"), "not json\n{");
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r).toMatchObject({ saved: 0, removed: false });
		expect(existsSync(runDir)).toBe(true);
	});

	test("too many session files keeps the directory", () => {
		for (const f of ["a", "b", "c"]) writeFileSync(join(runDir, `${f}.jsonl`), session(`s-${f}`));
		const r = importContainerSessions(runDir, WORKSPACE, home, db, { maxFileBytes: 1 << 20, maxTotalBytes: 1 << 20, maxSessionFiles: 2, maxEntries: 100, maxDepth: 4 });
		expect(r).toMatchObject({ saved: 2, removed: false });
	});

	test("a file that would push the run over the total limit is a problem and keeps the directory", () => {
		const one = session("s-a").length;
		writeFileSync(join(runDir, "a.jsonl"), session("s-a"));
		writeFileSync(join(runDir, "b.jsonl"), session("s-b"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db, { maxFileBytes: 1 << 20, maxTotalBytes: one + one / 2, maxSessionFiles: 10, maxEntries: 100, maxDepth: 4 });
		expect(r).toMatchObject({ saved: 1, removed: false });
		expect(r.problems.join("\n")).toContain("b.jsonl");
		expect(existsSync(runDir)).toBe(true);
	});

	test("control characters in a file name never reach the problems list", () => {
		writeFileSync(join(runDir, "bad\x1b[31m\n.jsonl"), "{");
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r.removed).toBe(false);
		expect(r.problems).toHaveLength(1);
		expect(r.problems[0]).toContain("bad?[31m?.jsonl");
		expect(r.problems.join("")).not.toMatch(/[^\x20-\x7e]/);
	});

	test("a directory nested deeper than the limit keeps the directory", () => {
		mkdirSync(join(runDir, "d1", "d2"), { recursive: true });
		writeFileSync(join(runDir, "d1", "d2", "a.jsonl"), session("s-deep"));
		const r = importContainerSessions(runDir, WORKSPACE, home, db, { maxFileBytes: 1 << 20, maxTotalBytes: 1 << 20, maxSessionFiles: 10, maxEntries: 100, maxDepth: 1 });
		expect(r.removed).toBe(false);
		expect(r.saved).toBe(0);
	});

	test("more entries than the limit keeps the directory", () => {
		for (const f of ["a", "b", "c", "d", "e"]) writeFileSync(join(runDir, `${f}.txt`), "x");
		const r = importContainerSessions(runDir, WORKSPACE, home, db, { maxFileBytes: 1 << 20, maxTotalBytes: 1 << 20, maxSessionFiles: 10, maxEntries: 3, maxDepth: 4 });
		expect(r.removed).toBe(false);
		expect(r.problems.join("\n")).toContain("more than 3 entries");
		expect(existsSync(runDir)).toBe(true);
	});

	test("an empty directory is removed", () => {
		const r = importContainerSessions(runDir, WORKSPACE, home, db);
		expect(r).toMatchObject({ saved: 0, problems: [], removed: true });
		expect(existsSync(runDir)).toBe(false);
	});

	test("a directory outside the allowed parent is refused and untouched", () => {
		const elsewhere = join(base, "elsewhere");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "a.jsonl"), session("s-x"));
		expect(() => importContainerSessions(elsewhere, WORKSPACE, home, db)).toThrow();
		expect(existsSync(join(elsewhere, "a.jsonl"))).toBe(true);
		expect(() => importContainerSessions(root, WORKSPACE, home, db)).toThrow();
		expect(existsSync(root)).toBe(true);
	});

	test("a symlink to a directory outside is refused and untouched", () => {
		const elsewhere = join(base, "elsewhere2");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "a.jsonl"), session("s-y"));
		const link = join(root, "link-run");
		symlinkSync(elsewhere, link);
		expect(() => importContainerSessions(link, WORKSPACE, home, db)).toThrow();
		expect(existsSync(join(elsewhere, "a.jsonl"))).toBe(true);
	});
});

describe("save-container-session CLI", () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-csi-cli-")));
	afterAll(() => rmSync(base, { recursive: true, force: true }));

	const run = (runDir: string) => {
		const r = Bun.spawnSync(["bun", "--config=/dev/null", SCRIPT, runDir, WORKSPACE], {
			cwd: "/",
			env: { HOME: base, PATH: process.env.PATH ?? "", PI_SESSION_LOG_DB: join(base, "logs.db") },
		});
		return { code: r.exitCode, stderr: r.stderr.toString() };
	};

	test("imports, removes the directory, and exits non-zero while keeping it on a problem", () => {
		const good = join(containerLogsRoot(base), "good");
		mkdirSync(good, { recursive: true });
		writeFileSync(join(good, "a.jsonl"), session("s-cli"));
		expect(run(good).code).toBe(0);
		expect(existsSync(good)).toBe(false);

		const bad = join(containerLogsRoot(base), "bad");
		mkdirSync(bad);
		writeFileSync(join(bad, "a.jsonl"), "{");
		const r = run(bad);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain(bad);
		expect(r.stderr).not.toContain("{");
		expect(existsSync(bad)).toBe(true);
	});

	test("refuses a directory outside the allowed parent", () => {
		const other = join(base, "other");
		mkdirSync(other);
		expect(run(other).code).toBe(1);
		expect(existsSync(other)).toBe(true);
	});

	test("prints only printable ASCII, whatever the names hold", () => {
		const printable = /^[\x20-\x7e\n]+$/;
		const missing = run(join(containerLogsRoot(base), `x\x1b[31m${"y".repeat(300)}`));
		expect(missing.code).toBe(1);
		expect(missing.stderr).toMatch(printable);

		const kept = join(containerLogsRoot(base), "esc\x1b[31m");
		mkdirSync(kept);
		writeFileSync(join(kept, "bad\x1b]0;t\x07.jsonl"), "{");
		const r = run(kept);
		expect(r.code).toBe(1);
		expect(r.stderr).toMatch(printable);
		expect(r.stderr).toContain("bad?]0;t?.jsonl");
	});
});
