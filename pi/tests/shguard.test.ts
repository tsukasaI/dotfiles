import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_SETTINGS } from "../extensions/file-guard.ts";
import shguard, { SHGUARD_HOOK, type AskRule, type Runner, checkCommand, loadBashAsk, matchesAsk, parseVerdict, runShguard } from "../extensions/shguard.ts";

const answer = (permissionDecision?: string, permissionDecisionReason?: string) =>
	JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } });

describe("parseVerdict", () => {
	test("allow passes", () => {
		expect(parseVerdict(answer("allow", "covered by the catalog; no rule hit"))).toEqual({ allow: true });
	});
	test("deny carries the reason", () => {
		expect(parseVerdict(answer("deny", "rule `git-push-force` hit (item 0, link 0, cmd 0)"))).toEqual({
			allow: false,
			reason: "shguard: deny (rule `git-push-force` hit (item 0, link 0, cmd 0))",
		});
	});
	test("ask blocks: pi cannot answer one", () => {
		expect(parseVerdict(answer("ask", "no catalog row matches the command"))).toEqual({
			allow: false,
			reason: "shguard: ask (no catalog row matches the command)",
		});
	});
	test("no decision, other spellings, the 0.9 check shape, and garbage all block", () => {
		expect(parseVerdict(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse" } })).allow).toBe(false);
		expect(parseVerdict(answer("Allow")).allow).toBe(false);
		expect(parseVerdict(JSON.stringify({ decision: "Allow" })).allow).toBe(false);
		expect(parseVerdict(JSON.stringify({ hookSpecificOutput: "allow" })).allow).toBe(false);
		expect(parseVerdict("null").allow).toBe(false);
		expect(parseVerdict("not json").allow).toBe(false);
		expect(parseVerdict("").allow).toBe(false);
	});
});

describe("checkCommand", () => {
	test("sends the hook payload on stdin", async () => {
		let sent = "";
		let project = "";
		const cmd = 'git commit -m "a\nb" \'$x\'';
		await checkCommand(cmd, "/work/repo", async (stdin, projectDir) => ((sent = stdin), (project = projectDir), { stdout: answer("allow") }), []);
		expect(JSON.parse(sent)).toEqual({
			tool_name: "Bash",
			tool_input: { command: cmd, dangerouslyDisableSandbox: true },
			hook_event_name: "PreToolUse",
			cwd: "/work/repo",
		});
		expect(project).toBe("/work/repo");
	});
	test("a failed run with no output blocks", async () => {
		const v = await checkCommand("ls", "/work/repo", async () => ({ stdout: "", error: new Error("spawn shguard ENOENT") }), []);
		expect(v).toEqual({ allow: false, reason: "shguard did not run: spawn shguard ENOENT" });
	});
	test("a nonzero exit with an answer uses the answer", async () => {
		const v = await checkCommand("rm -rf x", "/work/repo", async () => ({ stdout: answer("deny", "rm"), error: new Error("exit 2") }), []);
		expect(v).toEqual({ allow: false, reason: "shguard: deny (rm)" });
	});
});

describe("permissions.ask rules", () => {
	const settings = (ask: unknown) => {
		const dir = mkdtempSync(join(tmpdir(), "pi-shguard-"));
		const path = join(dir, "settings.json");
		writeFileSync(path, JSON.stringify({ permissions: { ask } }));
		return path;
	};
	const rules = loadBashAsk(settings(["Edit(~/x/**)", "Bash(rex run:*)", "Bash(rex window new *)", "Bash(rex send)"]));
	const check = async (cmd: string, askRules: AskRule[] | Error = rules) => {
		let ran = false;
		const v = await checkCommand(cmd, "/work/repo", async () => ((ran = true), { stdout: answer("allow") }), askRules);
		return { v, ran };
	};

	test.each([
		"rex run -- ls",
		"/opt/homebrew/bin/rex run -- ls",
		"true && rex run -- x",
		'rex "run" -- x',
		"rex r''un -- x",
		"rex window  new X",
		"rex send -b x y",
		"rex >/dev/null run -- ls",
		"rex 2>&1 run -- ls",
		"rex>/dev/null run -- ls",
		"rex window 2>&1 new x -- ls",
	])("blocks %s without calling shguard", async (cmd) => {
		const { v, ran } = await check(cmd);
		expect(v.allow).toBe(false);
		expect(v.allow === false && v.reason).toContain("permissions.ask");
		expect(ran).toBe(false);
	});
	test.each(["rex ls", "rex capture -b x", "rex window ls", "echo rex running", "rexx run", "git status"])("passes %s to shguard", async (cmd) => {
		expect(await check(cmd)).toEqual({ v: { allow: true }, ran: true });
	});
	test("a settings file that fails to load blocks every bash call", async () => {
		const err = new Error("boom");
		for (const cmd of ["rex ls", "git status"]) {
			const { v, ran } = await check(cmd, err);
			expect(ran).toBe(false);
			expect(v.allow === false && v.reason).toContain("boom");
		}
	});
	test("a settings file without permissions.ask is an error", () => {
		expect(() => loadBashAsk(settings(undefined))).toThrow();
	});
	test("a rule it cannot read as a prefix is an error", () => {
		for (const bad of ["Bash", "Bash(*)", "Bash(rex * run:*)", "Bash(:*)"]) expect(() => loadBashAsk(settings([bad]))).toThrow();
	});
	test("the real settings.json blocks rex run and leaves rex ls", async () => {
		const real = loadBashAsk();
		const run: Runner = async () => ({ stdout: answer("allow") });
		expect((await checkCommand("rex run -- ls", "/work/repo", run, real)).allow).toBe(false);
		expect(await checkCommand("rex ls", "/work/repo", run, real)).toEqual({ allow: true });
	});
	test("every Bash entry in the real permissions.ask blocks its own prefix text", () => {
		const ask: string[] = JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8")).permissions.ask.filter((e: string) => e.startsWith("Bash("));
		const real = loadBashAsk();
		expect(real.length).toBe(ask.length);
		expect(real.length).toBeGreaterThan(0);
		for (const r of real) expect(matchesAsk(r.prefix, r)).toBe(true);
	});
});

describe("extension", () => {
	function handlerWith(stdout: string) {
		let h: Function | undefined;
		const seen: string[] = [];
		const dirs: string[] = [];
		shguard({ on: (_e: string, fn: Function) => (h = fn) } as any, async (stdin, projectDir) => {
			const payload = JSON.parse(stdin);
			seen.push(payload.tool_input.command);
			dirs.push(payload.cwd, projectDir);
			return { stdout };
		});
		return { call: (event: any) => h!(event, { cwd: "/work/repo" }), seen, dirs };
	}
	test("the session's cwd is sent as the cwd and the project", async () => {
		const { call, dirs } = handlerWith(answer("allow"));
		await call({ toolName: "bash", input: { command: "ls" } });
		expect(dirs).toEqual(["/work/repo", "/work/repo"]);
	});
	test("only bash is checked", async () => {
		const { call, seen } = handlerWith(answer("deny"));
		expect(await call({ toolName: "read", input: { path: "x" } })).toBeUndefined();
		expect(seen).toEqual([]);
	});
	test("allowed bash passes, denied bash is blocked with the reason", async () => {
		expect(await handlerWith(answer("allow")).call({ toolName: "bash", input: { command: "ls" } })).toBeUndefined();
		const res = await handlerWith(answer("deny", "r")).call({ toolName: "bash", input: { command: "git push -f" } });
		expect(res).toEqual({ block: true, reason: "shguard: deny (r)" });
	});
	test("$HOME is checked and run as the literal path; a blocked command is left as written", async () => {
		const home = process.env.HOME!;
		const ok = handlerWith(answer("allow"));
		const input = { command: 'ls "$HOME/x" ${HOME}/y' };
		expect(await ok.call({ toolName: "bash", input })).toBeUndefined();
		expect(ok.seen).toEqual([`ls "${home}/x" ${home}/y`]);
		expect(input.command).toBe(`ls "${home}/x" ${home}/y`);
		const blocked = { command: "cat $HOME/.netrc" };
		await handlerWith(answer("deny")).call({ toolName: "bash", input: blocked });
		expect(blocked.command).toBe("cat $HOME/.netrc");
	});
	test("a rex run is blocked by the real permissions.ask list without running shguard", async () => {
		const h = handlerWith(answer("allow"));
		expect((await h.call({ toolName: "bash", input: { command: "rex run -- ls" } })).block).toBe(true);
		expect(h.seen).toEqual([]);
	});
	test("a bash call without a command string is blocked", async () => {
		expect((await handlerWith(answer("allow")).call({ toolName: "bash", input: {} })).block).toBe(true);
	});
});

// Commands whose decision does not depend on the shguard version or on
// ask_outcome, so this holds before and after a shguard upgrade.
test.skipIf(!existsSync(SHGUARD_HOOK))("real shguard: plain push allowed, force push blocked", async () => {
	expect(await checkCommand("git push origin feat/x", process.cwd(), runShguard, [])).toEqual({ allow: true });
	expect((await checkCommand("git push --force origin main", process.cwd(), runShguard, [])).allow).toBe(false);
});
