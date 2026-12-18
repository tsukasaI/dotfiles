import { afterEach, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

function outerRepo(): string {
	const top = join(tmp(), "top");
	mkdirSync(top);
	sh(top, "init", "-q");
	return top;
}

// A real repository at top/name, listed in top's index as a gitlink.
function plant(top: string, name: string): string {
	const dir = join(top, name);
	mkdirSync(dir);
	sh(dir, "init", "-q");
	writeFileSync(join(dir, "f"), "1\n");
	sh(dir, "add", "f");
	sh(dir, ...id, "commit", "-qm", "init");
	sh(top, "update-index", "--add", "--cacheinfo", `160000,${sh(dir, "rev-parse", "HEAD")},${name}`);
	return dir;
}

function unplant(top: string, name: string) {
	sh(top, "update-index", "--force-remove", name);
	rmSync(join(top, name), { recursive: true, force: true });
}

type Note = { text: string; level: string };

function harness(cwd: string, opts: { hasUI?: boolean; find?: (cwd: string) => Promise<string[]> } = {}) {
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
	return { notes, emit, handlers };
}

const texts = (notes: Note[]) => notes.map((n) => n.text);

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
		expect(h.notes[0].text).toContain('"sub"');
		expect(h.notes[0].text).toContain("git status");
		expect(h.notes[0].text).toContain(".git");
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
		expect(h.notes[1].text).toContain('"b"');
		expect(h.notes[1].text).not.toContain('"a"');
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(2);

		plant(top, "c");
		await h.emit("agent_settled");
		expect(h.notes).toHaveLength(3);
		expect(h.notes[2].text).toContain('"c"');
	});

	test("several new repos go into one warning, paths quoted as JSON", async () => {
		const top = outerRepo();
		plant(top, "one");
		plant(top, 'two"x');
		const h = harness(top);
		await h.emit("session_start");
		expect(h.notes).toHaveLength(1);
		expect(h.notes[0].text).toContain('"one"');
		expect(h.notes[0].text).toContain(JSON.stringify('two"x'));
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
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) await h.emit(ev);
		expect(h.notes).toEqual([]);
	});

	test("handlers return undefined, so the prompt is left alone", async () => {
		const top = outerRepo();
		plant(top, "sub");
		const h = harness(top);
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) expect(await h.emit(ev)).toEqual([undefined]);
	});

	test("no UI: nothing is checked or said", async () => {
		const top = outerRepo();
		plant(top, "sub");
		let calls = 0;
		const h = harness(top, {
			hasUI: false,
			find: async () => {
				calls++;
				return ["sub"];
			},
		});
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) await h.emit(ev);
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
			const state: { error?: Error; found: string[] } = { found: [] };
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
			state.found = ["sub"];
			const h = harness("/x", { find });
			await h.emit("session_start");
			state.error = new Error("boom");
			await h.emit("before_agent_start");
			state.error = undefined;
			await h.emit("agent_settled");
			expect(texts(h.notes)).toHaveLength(2);
			expect(h.notes[1].text).toContain("boom");
		});

		test("a thrown non-Error is reported too", async () => {
			const h = harness("/x", { find: async () => Promise.reject("plain") });
			await h.emit("session_start");
			expect(texts(h.notes)).toEqual(["nested-repo-warning: could not check: plain"]);
		});
	});

	test("overlapping checks warn once for the same path", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const h = harness("/x", {
			find: async () => {
				await gate;
				return ["sub"];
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
		for (const ev of ["session_start", "before_agent_start", "agent_settled"]) await h.emit(ev);
		expect(h.notes).toHaveLength(1);
		expect(existsSync(marker)).toBe(false);

		sh(top, "status");
		expect(existsSync(marker)).toBe(true);
	});
});
