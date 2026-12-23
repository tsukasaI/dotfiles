import { afterEach, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piCodingAgentFake } from "./pi-coding-agent-fake.ts";

for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];

mock.module("@earendil-works/pi-coding-agent", () => piCodingAgentFake);
const { default: nestedRepoWarning } = await import("../extensions/nested-repo-warning.ts");
const { SUBAGENT_ENV } = await import("../extensions/usage-log.ts");

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "pi-nested-warn-"));
	dirs.push(d);
	return d;
};
afterEach(() => {
	delete process.env[SUBAGENT_ENV];
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const id = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgSign=false"];

function outerRepo(name = "top", parent = tmp()): string {
	const top = join(parent, name);
	mkdirSync(top);
	sh(top, "init", "-q");
	return top;
}

function commit(dir: string, file = "f") {
	writeFileSync(join(dir, file), `${Math.random()}\n`);
	sh(dir, "add", file);
	sh(dir, ...id, "commit", "-qm", "c");
}

// A real repository at top/name, listed as a gitlink in the index of the worktree at top.
function plant(top: string, name: string): string {
	const dir = join(top, name);
	mkdirSync(dir, { recursive: true });
	sh(dir, "init", "-q");
	commit(dir);
	sh(top, "update-index", "--add", "--cacheinfo", `160000,${sh(dir, "rev-parse", "HEAD")},${name}`);
	return dir;
}

function unplant(top: string, name: string) {
	sh(top, "update-index", "--force-remove", name);
	rmSync(join(top, name), { recursive: true, force: true });
}

const abs = (top: string, name: string) => join(realpathSync(top), name);

function mainWithWorktree() {
	const parent = tmp();
	const main = outerRepo("main", parent);
	commit(main);
	const wt = join(parent, "wt");
	sh(main, "worktree", "add", "-q", "-b", "side", wt);
	return { main, wt, parent };
}

type Note = { text: string; level: string };
type Found = { path: string; id: string };

function harness(cwd: string, opts: { hasUI?: boolean; find?: (cwd: string) => Promise<Found[]> } = {}) {
	const handlers = new Map<string, Function[]>();
	const api: any = { on: (ev: string, h: Function) => handlers.set(ev, [...(handlers.get(ev) ?? []), h]) };
	if (opts.find) nestedRepoWarning(api, opts.find);
	else nestedRepoWarning(api);
	const notes: Note[] = [];
	const ctx = { cwd, hasUI: opts.hasUI ?? true, ui: { notify: (text: string, level: string) => notes.push({ text, level }) } };
	const emit = async (ev: string) => {
		const results: unknown[] = [];
		for (const h of handlers.get(ev) ?? []) results.push(await h({ type: ev, prompt: "p" }, ctx));
		return results;
	};
	const all = async () => {
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) await emit(ev);
	};
	return { notes, emit, all, handlers };
}

const texts = (notes: Note[]) => notes.map((n) => n.text);
const f = (path: string, n = "1"): Found => ({ path, id: n });

describe("nested-repo-warning", () => {
	test("session_start warns about a nested repo and stays quiet without one", async () => {
		const top = outerRepo();
		const quiet = harness(top);
		await quiet.emit("session_start");
		expect(quiet.notes).toEqual([]);

		plant(top, "sub");
		const h = harness(top);
		await h.emit("session_start");
		expect(h.notes).toHaveLength(1);
		expect(h.notes[0].level).toBe("warning");
		expect(h.notes[0].text).toContain(JSON.stringify(abs(top, "sub")));
		expect(h.notes[0].text).toContain("git status");
		expect(h.notes[0].text).toContain(".git/config");
	});

	test("the advice says not to cd and comes before the paths", async () => {
		const top = outerRepo();
		plant(top, "sub");
		const h = harness(top);
		await h.emit("session_start");
		const text = h.notes[0].text;
		expect(text).toContain("do not cd");
		expect(text).toContain("cat -v");
		expect(text.indexOf("do not cd")).toBeLessThan(text.indexOf(JSON.stringify(abs(top, "sub"))));
	});

	test("a known repo is not warned about again; only a new one is, at the prompt and at settle", async () => {
		const top = outerRepo();
		plant(top, "a");
		const h = harness(top);
		await h.emit("session_start");
		await h.emit("before_agent_start");
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(1);

		plant(top, "b");
		await h.emit("before_agent_start");
		expect(h.notes).toHaveLength(2);
		expect(h.notes[1].text).toContain(JSON.stringify(abs(top, "b")));
		expect(h.notes[1].text).not.toContain(JSON.stringify(abs(top, "a")));
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(2);

		plant(top, "c");
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(3);
		expect(h.notes[2].text).toContain(JSON.stringify(abs(top, "c")));
	});

	test("several new repos go into one warning", async () => {
		const top = outerRepo();
		plant(top, "one");
		plant(top, "two");
		const h = harness(top);
		await h.emit("session_start");
		expect(h.notes).toHaveLength(1);
		expect(h.notes[0].text).toContain(JSON.stringify(abs(top, "one")));
		expect(h.notes[0].text).toContain(JSON.stringify(abs(top, "two")));
	});

	test("a repo that disappears and comes back is warned about again", async () => {
		const top = outerRepo();
		plant(top, "sub");
		const h = harness(top);
		await h.emit("session_start");
		unplant(top, "sub");
		await h.emit("before_agent_start");
		expect(h.notes).toHaveLength(1);
		plant(top, "sub");
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(2);
	});

	test("a repository replaced at the same path warns again; a commit inside the same one does not", async () => {
		const top = outerRepo();
		const dir = plant(top, "sub");
		const h = harness(top);
		await h.emit("session_start");
		commit(dir, "g");
		await h.emit("before_agent_start");
		expect(h.notes).toHaveLength(1);

		renameSync(join(dir, ".git"), join(dir, ".git-old"));
		sh(dir, "init", "-q");
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(2);
		expect(h.notes[1].text).toContain(JSON.stringify(abs(top, "sub")));
	});

	test("session_start forgets what it saw, so a restarted session warns again", async () => {
		const top = outerRepo();
		plant(top, "sub");
		const h = harness(top);
		await h.emit("session_start");
		await h.emit("before_agent_start");
		expect(h.notes).toHaveLength(1);
		await h.emit("session_start");
		expect(h.notes).toHaveLength(2);
	});

	test("outside a git repository nothing is said", async () => {
		const h = harness(tmp());
		await h.all();
		expect(h.notes).toEqual([]);
	});

	test("handlers return undefined, so the prompt is left alone", async () => {
		const top = outerRepo();
		plant(top, "sub");
		const h = harness(top);
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) expect(await h.emit(ev)).toEqual([undefined]);
	});

	test("no UI: nothing is checked or said", async () => {
		let calls = 0;
		const h = harness("/x", {
			hasUI: false,
			find: async () => {
				calls++;
				return [f("/x/sub")];
			},
		});
		await h.all();
		expect(h.notes).toEqual([]);
		expect(calls).toBe(0);
	});

	test("a subagent child registers nothing", () => {
		process.env[SUBAGENT_ENV] = "1";
		const h = harness(outerRepo());
		expect(h.handlers.size).toBe(0);
	});

	describe("a failed check", () => {
		function failing() {
			const state: { error?: Error; found: Found[] } = { found: [] };
			const find = async () => {
				if (state.error) throw state.error;
				return state.found;
			};
			return { state, find };
		}

		test("warns once without throwing, then stays quiet while the same error lasts", async () => {
			const { state, find } = failing();
			state.error = new Error("timed out");
			const h = harness("/x", { find });
			expect(await h.emit("session_start")).toEqual([undefined]);
			await h.emit("before_agent_start");
			await h.emit("agent_settled");
			expect(h.notes).toEqual([{ text: "nested-repo-warning: could not check: timed out", level: "warning" }]);
		});

		test("warns again after a successful check or with a different message", async () => {
			const { state, find } = failing();
			const h = harness("/x", { find });
			state.error = new Error("e1");
			await h.emit("session_start");
			state.error = new Error("e2");
			await h.emit("before_agent_start");
			expect(texts(h.notes)).toEqual(["nested-repo-warning: could not check: e1", "nested-repo-warning: could not check: e2"]);
			state.error = undefined;
			await h.emit("agent_settled");
			state.error = new Error("e2");
			await h.emit("before_agent_start");
			expect(texts(h.notes)).toHaveLength(3);
			expect(h.notes[2].text).toContain("e2");
		});

		test("keeps the remembered paths, so recovery does not repeat an old warning", async () => {
			const { state, find } = failing();
			state.found = [f("/x/sub")];
			const h = harness("/x", { find });
			await h.emit("session_start");
			state.error = new Error("boom");
			await h.emit("before_agent_start");
			state.error = undefined;
			await h.emit("agent_settled");
			expect(texts(h.notes)).toHaveLength(2);
			expect(h.notes[1].text).toContain("boom");
		});

		test("a thrown non-Error is reported too, and its control characters are escaped", async () => {
			const h = harness("/x", { find: async () => Promise.reject("plain\u009b\u202e") });
			await h.emit("session_start");
			expect(texts(h.notes)).toEqual(["nested-repo-warning: could not check: plain\\u009b\\u202e"]);
		});
	});

	test("overlapping checks warn once for the same path", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const h = harness("/x", {
			find: async () => {
				await gate;
				return [f("/x/sub")];
			},
		});
		const a = h.emit("agent_settled");
		const b = h.emit("before_agent_start");
		release();
		await Promise.all([a, b]);
		expect(h.notes).toHaveLength(1);
	});

	test("core.fsmonitor in a nested repo never runs during the checks", async () => {
		const top = outerRepo();
		const marker = join(tmp(), "ran");
		const dir = plant(top, "sub");
		sh(dir, "config", "core.fsmonitor", `touch ${marker}; false`);

		const h = harness(top);
		await h.all();
		expect(h.notes).toHaveLength(1);
		expect(existsSync(marker)).toBe(false);

		sh(top, "status");
		expect(existsSync(marker)).toBe(true);
	});

	describe("display", () => {
		test("control and bidi characters are shown escaped", async () => {
			const top = outerRepo();
			plant(top, "a\u009bb\u202ec");
			const h = harness(top);
			await h.emit("session_start");
			const text = h.notes[0].text;
			expect(text).toContain("a\\u009bb\\u202ec");
			expect(text).not.toMatch(/[\u009b\u202e]/);
		});

		test("at most 10 paths are listed, then the rest are counted", async () => {
			const top = outerRepo();
			for (let i = 1; i <= 12; i++) plant(top, `r${String(i).padStart(2, "0")}`);
			const h = harness(top);
			await h.emit("session_start");
			const text = h.notes[0].text;
			expect(text).toContain("and 2 more");
			expect(text).toContain("r10");
			expect(text).not.toContain("r11");
			expect(text).not.toContain("r12");
		});

		test("a long path is cut to 200 characters with an ellipsis", async () => {
			const top = outerRepo();
			plant(top, `${"x".repeat(90)}/${"y".repeat(90)}/leaf`);
			const h = harness(top);
			await h.emit("session_start");
			const text = h.notes[0].text;
			expect(text).toContain("…");
			expect(text).not.toContain("leaf");
			const shown = text.slice(text.indexOf("Paths: ") + 7);
			expect([...shown].length).toBe(200 + 3);
		});
	});

	describe("other worktrees", () => {
		test("pi in a linked worktree sees a gitlink listed only in the main checkout's index", async () => {
			const { main, wt } = mainWithWorktree();
			const marker = join(tmp(), "ran");
			const dir = plant(main, "sub");
			sh(dir, "config", "core.fsmonitor", `touch ${marker}; false`);
			expect(sh(wt, "ls-files")).not.toContain("sub");

			const h = harness(wt);
			await h.all();
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain(JSON.stringify(abs(main, "sub")));
			expect(existsSync(marker)).toBe(false);

			sh(main, "status");
			expect(existsSync(marker)).toBe(true);
		});

		test("a repo planted inside a worktree under the main checkout is seen when only main's index lists it", async () => {
			const main = outerRepo("main");
			commit(main);
			const wt = join(main, "trees/wt");
			sh(main, "worktree", "add", "-q", "-b", "side", wt);
			const dir = plant(main, "trees/wt/evil");
			const marker = join(tmp(), "ran");
			sh(dir, "config", "core.fsmonitor", `touch ${marker}; false`);

			const h = harness(wt);
			await h.all();
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain(JSON.stringify(abs(main, "trees/wt/evil")));
			expect(existsSync(marker)).toBe(false);

			sh(main, "status");
			expect(existsSync(marker)).toBe(true);
		});

		test("a worktree record that is a FIFO is reported, not read", async () => {
			const { main } = mainWithWorktree();
			plant(main, "sub");
			const record = join(main, ".git/worktrees/fifo/gitdir");
			mkdirSync(join(main, ".git/worktrees/fifo"));
			execFileSync("mkfifo", [record]);

			// git's own read of the FIFO would take the full 10 s timeout.
			const shim = tmp();
			const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
			writeFileSync(join(shim, "git"), `#!/bin/sh\n[ "$1" = worktree ] && exit 1\nexec "${realGit}" "$@"\n`);
			chmodSync(join(shim, "git"), 0o755);
			const path = process.env.PATH;
			process.env.PATH = `${shim}:${path}`;
			const h = harness(main);
			try {
				await h.emit("session_start");
			} finally {
				process.env.PATH = path;
			}
			expect(h.notes).toHaveLength(2);
			expect(h.notes[0].text).toContain(".git/worktrees/fifo/gitdir: not a regular file");
			expect(h.notes[1].text).toContain(JSON.stringify(abs(main, "sub")));
		});

		test("an unreadable index is named once and does not hide what the others list", async () => {
			const { main } = mainWithWorktree();
			writeFileSync(join(main, ".git/worktrees/wt/index"), "garbage");
			const h = harness(main);
			await h.all();
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain("could not check");
			expect(h.notes[0].text).toContain(".git/worktrees/wt/index");

			plant(main, "sub");
			await h.emit("before_agent_start");
			await h.emit("agent_settled");
			expect(h.notes).toHaveLength(2);
			expect(h.notes[1].text).toContain(JSON.stringify(abs(main, "sub")));
		});

		test("pi in the main checkout sees a gitlink listed only in a linked worktree's index", async () => {
			const { main, wt } = mainWithWorktree();
			plant(wt, "sub");
			expect(sh(main, "ls-files", "-s")).not.toContain("160000");

			const h = harness(main);
			await h.all();
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain(JSON.stringify(abs(wt, "sub")));
		});

		test("a forged worktree record never makes git run in the repository it names", async () => {
			const { main } = mainWithWorktree();
			const hostile = outerRepo("hostile");
			const marker = join(tmp(), "ran");
			const sub = plant(hostile, "sub");
			sh(sub, "config", "core.fsmonitor", `touch ${marker}; false`);
			sh(hostile, "config", "core.fsmonitor", `touch ${marker}; false`);
			const admin = join(main, ".git/worktrees/evil");
			mkdirSync(admin);
			writeFileSync(join(admin, "gitdir"), `${join(hostile, ".git")}\n`);
			writeFileSync(join(admin, "index"), readFileSync(join(hostile, ".git/index")));

			const shim = tmp();
			const log = join(shim, "log");
			const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
			writeFileSync(join(shim, "git"), `#!/bin/sh\npwd >> "${log}"\nexec "${realGit}" "$@"\n`);
			chmodSync(join(shim, "git"), 0o755);
			const path = process.env.PATH;
			process.env.PATH = `${shim}:${path}`;
			const h = harness(main);
			try {
				await h.all();
			} finally {
				process.env.PATH = path;
			}
			const cwds = readFileSync(log, "utf8").trim().split("\n");
			expect(cwds.length).toBeGreaterThan(0);
			expect(cwds.filter((c) => c.includes("hostile"))).toEqual([]);
			expect(existsSync(marker)).toBe(false);
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain(JSON.stringify(abs(hostile, "sub")));
		});

		test("a bare main repository with a linked worktree checks the worktree without failing", async () => {
			const parent = tmp();
			const seed = outerRepo("seed", parent);
			commit(seed);
			const bare = join(parent, "bare.git");
			sh(parent, "clone", "-q", "--bare", seed, bare);
			const wt = join(parent, "wt");
			sh(parent, `--git-dir=${bare}`, "worktree", "add", "-q", "--detach", wt, "HEAD");
			plant(wt, "sub");

			const h = harness(wt);
			await h.all();
			expect(h.notes).toHaveLength(1);
			expect(h.notes[0].text).toContain(JSON.stringify(abs(wt, "sub")));
			expect(h.notes[0].text).not.toContain("could not check");
		});

		test("a removed worktree directory with its record left is no failure", async () => {
			const { main, wt } = mainWithWorktree();
			plant(wt, "sub");
			rmSync(wt, { recursive: true, force: true });
			const h = harness(main);
			await h.all();
			expect(h.notes).toEqual([]);
		});
	});
});
