// Lives outside pi/extensions/ because pi loads every .ts file there.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import gitCheckpoint, { createCheckpoint } from "../extensions/git-checkpoint.ts";
import usageLog, { costTotals, monthFile, readMonth, summarize, toRecord } from "../extensions/usage-log.ts";

// A git hook (lefthook pre-push) exports GIT_DIR and friends; run from a worktree they point at
// the real repo, so `git init` in the temp dir would write the real .git/config. Drop them here,
// before any git call by the test or by the extensions under test.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function fakePi() {
	const handlers = new Map<string, Function[]>();
	const commands = new Map<string, any>();
	const api: any = {
		on: (ev: string, h: Function) => handlers.set(ev, [...(handlers.get(ev) ?? []), h]),
		registerCommand: (name: string, opts: any) => commands.set(name, opts),
	};
	const emit = async (ev: string, payload: any, ctx: any) => {
		for (const h of handlers.get(ev) ?? []) await h(payload, ctx);
	};
	return { api, emit, commands };
}

function fakeCtx(cwd: string, sessionId = "test-session") {
	const notes: string[] = [];
	return {
		notes,
		ctx: {
			cwd,
			hasUI: true,
			sessionManager: { getSessionId: () => sessionId },
			ui: { notify: (t: string) => notes.push(t), setStatus: () => {}, confirm: async () => true },
		},
	};
}

describe("git-checkpoint", () => {
	let repo: string;
	beforeAll(() => {
		repo = mkdtempSync(join(tmpdir(), "pi-cp-test-"));
		sh(repo, "init", "-q");
		sh(repo, "config", "user.email", "t@example.com");
		sh(repo, "config", "user.name", "t");
		sh(repo, "config", "commit.gpgSign", "false");
		writeFileSync(join(repo, "a.txt"), "v1\n");
		writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
		sh(repo, "add", ".");
		sh(repo, "commit", "-qm", "init");
	});
	afterAll(() => rmSync(repo, { recursive: true, force: true }));

	test("snapshots tracked + untracked files without touching worktree, index, or stash", async () => {
		writeFileSync(join(repo, "a.txt"), "v2-staged\n");
		sh(repo, "add", "a.txt");
		writeFileSync(join(repo, "a.txt"), "v3-unstaged\n");
		writeFileSync(join(repo, "new.txt"), "untracked\n");
		writeFileSync(join(repo, "ignored.txt"), "secret\n");

		const statusBefore = sh(repo, "status", "--porcelain");
		const cachedBefore = sh(repo, "diff", "--cached");
		const headBefore = sh(repo, "rev-parse", "HEAD");

		const cp = await createCheckpoint(repo, "s1", "label");
		expect(cp?.n).toBe(1);
		expect(cp?.ref).toBe("refs/pi-checkpoints/s1/0001");

		expect(sh(repo, "status", "--porcelain")).toBe(statusBefore);
		expect(sh(repo, "diff", "--cached")).toBe(cachedBefore);
		expect(sh(repo, "rev-parse", "HEAD")).toBe(headBefore);
		expect(sh(repo, "stash", "list")).toBe("");

		expect(sh(repo, "show", `${cp!.sha}:a.txt`)).toBe("v3-unstaged");
		expect(sh(repo, "show", `${cp!.sha}:new.txt`)).toBe("untracked");
		expect(sh(repo, "ls-tree", "--name-only", cp!.sha)).not.toContain("ignored.txt");
		expect(sh(repo, "rev-parse", `${cp!.sha}^`)).toBe(headBefore);
	});

	test("skips when nothing changed, numbers the next one", async () => {
		expect(await createCheckpoint(repo, "s1", "same")).toBeUndefined();
		writeFileSync(join(repo, "new.txt"), "changed\n");
		expect((await createCheckpoint(repo, "s1", "next"))?.n).toBe(2);
	});

	// A repo in `dir` that tracks the nested repo `name`; returns the nested repo's HEAD.
	function nestedRepo(top: string, name: string): string {
		const id = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgSign=false"];
		for (const r of [top, join(top, name)]) {
			mkdirSync(r);
			sh(r, "init", "-q");
			writeFileSync(join(r, "f"), "1\n");
			sh(r, "add", "f");
			sh(r, ...id, "commit", "-qm", "init");
		}
		const head = sh(join(top, name), "rev-parse", "HEAD");
		execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: top, input: `160000 ${head}\t${name}\0` });
		return head;
	}
	test.each([["sub"], ["sub-é"]])("a planted nested repo %s never runs its config, and stays in the snapshot", async (name) => {
		const dir = mkdtempSync(join(tmpdir(), "pi-cp-nested-"));
		try {
			const marker = join(dir, "ran");
			const top = join(dir, "top");
			const head = nestedRepo(top, name);
			sh(join(top, name), "config", "core.fsmonitor", `touch ${marker}; false`);

			const cp = await createCheckpoint(top, "s1", "x");
			expect(sh(top, "ls-tree", cp!.sha)).toContain(`160000 commit ${head}`);
			const { api, commands } = fakePi();
			gitCheckpoint(api);
			await commands.get("checkpoints").handler("diff 1", fakeCtx(top, "s1").ctx);
			expect(existsSync(marker)).toBe(false);

			sh(top, "status");
			expect(existsSync(marker)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	test("a SHA-256 repo with a submodule gets a checkpoint", async () => {
		const top = mkdtempSync(join(tmpdir(), "pi-cp-sha256-"));
		try {
			sh(top, "init", "-q", "--object-format=sha256");
			mkdirSync(join(top, "sub"));
			const head = "1".repeat(64);
			execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: top, input: `160000 ${head}\tsub\0` });
			const cp = await createCheckpoint(top, "s1", "x");
			expect(sh(top, "ls-tree", cp!.sha)).toContain(`160000 commit ${head}\tsub`);
		} finally {
			rmSync(top, { recursive: true, force: true });
		}
	});
	test("an uninitialized and an ignored submodule stay in the snapshot, a deleted one does not", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-cp-sub-"));
		try {
			const top = join(dir, "top");
			const head = nestedRepo(top, "ignored");
			writeFileSync(join(top, ".gitignore"), "ignored\n");
			mkdirSync(join(top, "empty"));
			const input = ["empty", "deleted"].map((p) => `160000 ${head}\t${p}\0`).join("");
			execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: top, input });

			const cp = await createCheckpoint(top, "s1", "x");
			const tree = sh(top, "ls-tree", cp!.sha);
			expect(tree).toContain(`160000 commit ${head}\tignored`);
			expect(tree).toContain(`160000 commit ${head}\tempty`);
			expect(tree).not.toContain("deleted");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("outside a git repo: no-op", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-cp-norepo-"));
		try {
			expect(await createCheckpoint(dir, "s1", "x")).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("one checkpoint per prompt even with parallel mutating tool calls", async () => {
		const { api, emit, commands } = fakePi();
		gitCheckpoint(api);
		const { ctx, notes } = fakeCtx(repo, "s2");

		await emit("before_agent_start", { prompt: "do things" }, ctx);
		await emit("agent_start", {}, ctx);
		writeFileSync(join(repo, "a.txt"), "prompt1\n");
		await Promise.all([
			emit("tool_call", { toolName: "read" }, ctx),
			emit("tool_call", { toolName: "edit" }, ctx),
			emit("tool_call", { toolName: "bash" }, ctx),
		]);
		writeFileSync(join(repo, "a.txt"), "during-run\n");
		await emit("tool_call", { toolName: "write" }, ctx);
		expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/s2/")).toBe("refs/pi-checkpoints/s2/0001");

		await emit("agent_start", {}, ctx);
		await emit("tool_call", { toolName: "edit" }, ctx);
		expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/s2/").split("\n")).toHaveLength(2);
		expect(sh(repo, "log", "-1", "--format=%s", "refs/pi-checkpoints/s2/0001")).toBe("pi checkpoint 1: do things");

		await commands.get("checkpoints").handler("list", ctx);
		expect(notes.at(-1)).toContain("s2/0002");
		await commands.get("checkpoints").handler("restore 1", ctx);
		expect(notes.at(-1)).toContain("git restore --source=");
		expect(sh(repo, "status", "--porcelain")).toContain("a.txt");
		await commands.get("checkpoints").handler("prune", ctx);
		expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/")).not.toContain("/s1/");
		expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/")).toContain("/s2/");
	});

	test("subagent call checkpoints in the parent; children register nothing", async () => {
		const { api, emit } = fakePi();
		gitCheckpoint(api);
		const { ctx } = fakeCtx(repo, "s3");
		writeFileSync(join(repo, "a.txt"), "before-subagent\n");
		await emit("agent_start", {}, ctx);
		await emit("tool_call", { toolName: "subagent" }, ctx);
		expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/s3/")).toBe("refs/pi-checkpoints/s3/0001");

		process.env.PI_SUBAGENT = "1";
		try {
			const child = fakePi();
			gitCheckpoint(child.api);
			expect(child.commands.size).toBe(0);
			await child.emit("tool_call", { toolName: "edit" }, fakeCtx(repo, "s4").ctx);
			expect(sh(repo, "for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/s4/")).toBe("");
		} finally {
			delete process.env.PI_SUBAGENT;
		}
	});
});

describe("usage-log", () => {
	let dir: string;
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-usage-test-"));
		process.env.PI_USAGE_LOG_DIR = dir;
	});
	afterAll(() => {
		delete process.env.PI_USAGE_LOG_DIR;
		rmSync(dir, { recursive: true, force: true });
	});

	const assistant = (cost: number) => ({
		role: "assistant",
		provider: "anthropic",
		model: "claude-haiku-5-5",
		stopReason: "stop",
		usage: {
			input: 1000,
			output: 200,
			cacheRead: 5000,
			cacheWrite: 300,
			totalTokens: 6500,
			cost: { input: cost / 2, output: cost / 2, cacheRead: 0, cacheWrite: 0, total: cost },
		},
	});

	test("turn_end appends a JSONL record; /usage summarizes", async () => {
		const { api, emit, commands } = fakePi();
		usageLog(api);
		const { ctx, notes } = fakeCtx("/work", "sess-A");
		await emit("turn_end", { turnIndex: 0, message: assistant(0.01), toolResults: [] }, ctx);
		await emit(
			"turn_end",
			{ turnIndex: 1, message: assistant(0.02), toolResults: [{ usage: { totalTokens: 10, cost: { total: 0.005 } } }] },
			ctx,
		);
		await emit("turn_end", { turnIndex: 2, message: { role: "toolResult" } }, ctx);

		const recs = readMonth(new Date());
		expect(recs).toHaveLength(2);
		expect(recs[1]).toMatchObject({ sessionId: "sess-A", cwd: "/work", turnIndex: 1, model: "claude-haiku-5-5", input: 1000, toolCost: 0.005 });
		const file = readFileSync(monthFile(new Date()), "utf8");
		expect(file.trim().split("\n")).toHaveLength(2);

		await commands.get("usage").handler("", ctx);
		expect(notes.at(-1)).toContain("session   $0.0350  turns 2");
		expect(summarize(recs, "other")).toContain("session   $0.0000  turns 0");
		const totals = costTotals();
		expect(totals.today).toBeCloseTo(0.035, 6);
		expect(totals.month).toBeCloseTo(0.035, 6);
	});

	test("a torn line does not hide other records", () => {
		const f = monthFile(new Date());
		writeFileSync(f, `${readFileSync(f, "utf8")}{"broken\n`);
		expect(readMonth(new Date())).toHaveLength(2);
	});
});

describe("usage-log month is the UTC month", () => {
	let dir: string;
	const tz = process.env.TZ;
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-usage-utc-test-"));
		process.env.PI_USAGE_LOG_DIR = dir;
		process.env.TZ = "Asia/Tokyo";
	});
	afterAll(() => {
		delete process.env.PI_USAGE_LOG_DIR;
		if (tz === undefined) delete process.env.TZ;
		else process.env.TZ = tz;
		rmSync(dir, { recursive: true, force: true });
	});

	const rec = (ts: string, total: number) => JSON.stringify({ ts, cost: { total }, toolCost: 0 });

	test("the file is named by the local month, not the UTC month", () => {
		// 2026-12-01 05:00 JST is still November in UTC.
		expect(monthFile(new Date("2026-11-30T20:00:00.000Z"))).toBe(join(dir, "2026-12.jsonl"));
	});

	test("spans two local-month files and keeps today local", () => {
		// Files are named by JST month; UTC October ends at 2026-11-01 09:00 JST.
		writeFileSync(
			join(dir, "2026-10.jsonl"),
			`${rec("2026-09-30T14:00:00.000Z", 1)}\n${rec("2026-10-15T00:00:00.000Z", 2)}\n`,
		);
		writeFileSync(join(dir, "2026-11.jsonl"), `${rec("2026-10-31T15:30:00.000Z", 4)}\n`);

		// 2026-11-01 00:40 JST: local month is November, UTC month is still October.
		const t = costTotals(new Date("2026-10-31T15:40:00.000Z"));
		expect(t.month).toBe(6);
		expect(t.today).toBe(4);

		writeFileSync(join(dir, "2026-11.jsonl"), `${rec("2026-10-31T15:30:00.000Z", 4)}\n${rec("2026-11-01T01:00:00.000Z", 8)}\n`);
		// 2026-11-01 10:10 JST: both months are November.
		const u = costTotals(new Date("2026-11-01T01:10:00.000Z"));
		expect(u.month).toBe(8);
		expect(u.today).toBe(12);
	});
});
