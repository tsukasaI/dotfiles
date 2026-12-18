import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLAUDE_SETTINGS } from "../extensions/file-guard.ts";
import type { AskRule, Runner } from "../extensions/shguard.ts";
import { bashToolFake, piCodingAgentFake, spawned } from "./pi-coding-agent-fake.ts";

for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];

mock.module("@earendil-works/pi-coding-agent", () => piCodingAgentFake);
const {
	default: shguard,
	BASH_SANDBOX,
	SHGUARD_HOOK,
	checkCommand,
	childEnv,
	loadBashAsk,
	loadExcluded,
	matchesAsk,
	nestedRepos,
	parseVerdict,
	probeSandbox,
	runShguard,
	runsUnsandboxed,
	WrapperMissing,
} = await import("../extensions/shguard.ts");
const SHGUARD_TS = join(import.meta.dir, "../extensions/shguard.ts");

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
	beforeEach(() => {
		spawned.length = 0;
	});

	function load({ stdout = answer("allow"), settingsPath = CLAUDE_SETTINGS, probe = async (): Promise<Error | undefined> => undefined, cwd = "/work/repo" } = {}) {
		let tool: any;
		let source = SHGUARD_TS;
		const handlers: Record<string, Function> = {};
		const payloads: any[] = [];
		const projects: string[] = [];
		const probes: string[] = [];
		const warnings: string[] = [];
		const ctx = { cwd, hasUI: true, ui: { notify: (text: string) => warnings.push(text) } };
		shguard(
			{
				on: (e: string, fn: Function) => (handlers[e] = fn),
				registerTool: (t: any) => (tool = t),
				getAllTools: () => [{ name: "read" }, { name: "bash", sourceInfo: { path: source } }],
			} as any,
			async (stdin, projectDir) => {
				payloads.push(JSON.parse(stdin));
				projects.push(projectDir);
				return { stdout };
			},
			settingsPath,
			(cwd) => (probes.push(cwd), probe()),
		);
		const bash = (params: any, signal?: AbortSignal) => tool.execute("id", params, signal, undefined, ctx);
		const start = (hasUI = true) => handlers.session_start({}, { ...ctx, hasUI });
		const toolCall = (toolName: string, registeredBy = SHGUARD_TS) => ((source = registeredBy), handlers.tool_call({ toolName, input: {} }, ctx));
		return { tool, bash, start, toolCall, payloads, projects, probes, warnings };
	}

	test("bash registered by another extension is blocked; this one's and other tools pass", async () => {
		const h = load();
		expect(await h.toolCall("bash")).toBeUndefined();
		expect((await h.toolCall("bash", CLAUDE_SETTINGS)).block).toBe(true);
		expect((await h.toolCall("bash", "builtin:bash")).block).toBe(true);
		expect(await h.toolCall("read", CLAUDE_SETTINGS)).toBeUndefined();
	});
	test.each(["bun test", "git push origin feat/x"])("%s keeps the timeout and abort signal, and loses the API key", async (command) => {
		const before = process.env.ANTHROPIC_API_KEY;
		process.env.ANTHROPIC_API_KEY = "k";
		try {
			const { signal } = new AbortController();
			await load().bash({ command, timeout: 7 }, signal);
			expect(spawned[0].timeout).toBe(7);
			expect(spawned[0].signal).toBe(signal);
			expect(spawned[0].env.PATH).toBe(process.env.PATH);
			expect("ANTHROPIC_API_KEY" in spawned[0].env).toBe(false);
		} finally {
			if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
			else process.env.ANTHROPIC_API_KEY = before;
		}
	});
	test.each([
		["~/x", join(homedir(), "x")],
		["rel/x", resolve(process.cwd(), "rel/x")],
	])("a bash command gets PI_CODING_AGENT_DIR=%s as an absolute path, sandboxed or not", async (value, expected) => {
		const before = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = value;
		try {
			const h = load();
			await h.bash({ command: "bun test" });
			await h.bash({ command: "git push origin feat/x" });
			expect(spawned.map((s) => s.command)).toEqual([BASH_SANDBOX, "git push origin feat/x"]);
			expect(spawned.map((s) => s.env.PI_CODING_AGENT_DIR)).toEqual([expected, expected]);
		} finally {
			if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = before;
		}
	});
	test("the wrapper itself is the command, so a hook pi never calls cannot run the model's command", async () => {
		bashToolFake.ignoresSpawnHook = true;
		try {
			await load().bash({ command: "bun test" });
			expect(spawned[0].command).toBe(BASH_SANDBOX);
			expect(spawned[0].env.PI_BASH_CMD).toBeUndefined();
		} finally {
			bashToolFake.ignoresSpawnHook = false;
		}
	});
	test("a pi without the bash tool factory still blocks every bash call", async () => {
		bashToolFake.throws = true;
		try {
			const h = load();
			expect(h.tool).toBeUndefined();
			expect((await h.toolCall("bash", "builtin:bash")).block).toBe(true);
		} finally {
			bashToolFake.throws = false;
		}
	});
	test("git and gh outside the sandbox are refused while the index lists a nested repo", async () => {
		const top = mkdtempSync(join(tmpdir(), "pi-shguard-"));
		const git = (...args: string[]) => execFileSync("git", args, { cwd: top, stdio: "pipe" });
		git("init", "-q");
		mkdirSync(join(top, "sub"));
		mkdirSync(join(top, "dir"));
		git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
		await load({ cwd: top }).bash({ command: "git fetch origin" });
		expect(spawned).toHaveLength(1);

		writeFileSync(join(top, "sub/.git"), "gitdir: ../x\n");
		expect(await nestedRepos(join(top, "dir"))).toEqual(["sub"]);
		for (const command of ["git fetch origin", "git pull origin", "gh pr create --fill"]) {
			await expect(load({ cwd: top }).bash({ command })).rejects.toThrow('nested repository "sub"');
		}
		expect(spawned).toHaveLength(1);
		await load({ cwd: top }).bash({ command: "rex ls" });
		await load({ cwd: top }).bash({ command: "git status" });
		expect(spawned.map((s) => s.command).slice(1)).toEqual(["rex ls", BASH_SANDBOX]);

		const unsandboxed = load({ cwd: top, probe: async () => new WrapperMissing("absent") });
		for (const command of ["git status", "ls && git status", "ls; /usr/bin/git status"]) {
			await expect(unsandboxed.bash({ command })).rejects.toThrow('nested repository "sub"');
		}
		expect(spawned).toHaveLength(3);
	});
	test("a denial without the wrapper says the sandbox is not installed", async () => {
		const h = load({ stdout: answer("deny", "r"), probe: async () => new WrapperMissing("absent") });
		await expect(h.bash({ command: "bun test" })).rejects.toThrow("bash sandbox not installed");
		await expect(load({ stdout: answer("deny", "r") }).bash({ command: "bun test" })).rejects.toThrow(/^shguard: deny \(r\)$/);
	});
	test("no warning without a UI", async () => {
		const h = load({ probe: async () => new Error("exit 71") });
		await h.start(false);
		expect(h.warnings).toEqual([]);
	});

	test("replaces the built-in bash and keeps its prompt text", () => {
		const { tool } = load();
		expect(tool.name).toBe("bash");
		expect(tool.promptSnippet).toBe("built-in snippet");
		expect(tool.promptGuidelines).toEqual(["built-in guideline"]);
	});
	test("a command runs in the sandbox under the relaxed verdict", async () => {
		const h = load();
		await h.bash({ command: "bun test" });
		expect(h.payloads[0].tool_input).toEqual({ command: "bun test", dangerouslyDisableSandbox: false });
		expect([h.payloads[0].cwd, h.projects[0]]).toEqual(["/work/repo", "/work/repo"]);
		expect(spawned).toHaveLength(1);
		expect(spawned[0].command).toBe(BASH_SANDBOX);
		expect(spawned[0].env.PI_BASH_CMD).toBe("bun test");
	});
	test("an excluded command runs as is under the strict verdict", async () => {
		const h = load();
		await h.bash({ command: "git push origin feat/x" });
		expect(h.payloads[0].tool_input.dangerouslyDisableSandbox).toBe(true);
		expect(spawned[0].command).toBe("git push origin feat/x");
		expect(spawned[0].env.PI_BASH_CMD).toBeUndefined();
	});
	test("a compound line starting with an excluded command stays in the sandbox", async () => {
		const h = load();
		await h.bash({ command: "git push origin feat/x && node x.js" });
		expect(h.payloads[0].tool_input.dangerouslyDisableSandbox).toBe(false);
		expect(spawned[0].command).toBe(BASH_SANDBOX);
	});
	test("a denied command is an error with the reason and never spawns", async () => {
		await expect(load({ stdout: answer("deny", "r") }).bash({ command: "git push -f" })).rejects.toThrow("shguard: deny (r)");
		expect(spawned).toEqual([]);
	});
	test("a missing wrapper returns to the strict verdict without the sandbox, and warns", async () => {
		const h = load({ probe: async () => new WrapperMissing("spawn x ENOENT") });
		await h.start();
		expect(h.warnings).toHaveLength(1);
		expect(h.warnings[0]).toContain("not installed");
		await h.bash({ command: "bun test" });
		expect(h.payloads[0].tool_input.dangerouslyDisableSandbox).toBe(true);
		expect(spawned[0].command).toBe("bun test");
	});
	test("any other probe failure refuses every bash call, also those that run outside the sandbox", async () => {
		const h = load({ probe: async () => new Error("exit 71") });
		for (const command of ["bun test", "git push origin feat/x", "gh pr view 1"]) {
			const err = await h.bash({ command }).catch((e: Error) => e);
			expect(err).toBeInstanceOf(Error);
			expect((err as Error).message).toContain("exit 71");
			expect((err as Error).message).toContain("bash is disabled this session");
		}
		expect(h.payloads).toEqual([]);
		expect(spawned).toEqual([]);
	});
	test("a later session_start whose probe passes makes bash work again", async () => {
		let fail = true;
		const h = load({ probe: async () => (fail ? new Error("exit 71") : undefined) });
		await expect(h.bash({ command: "bun test" })).rejects.toThrow("bash is disabled this session");
		fail = false;
		await h.start();
		await h.bash({ command: "bun test" });
		expect(spawned[0].command).toBe(BASH_SANDBOX);
	});
	test("the two session_start warnings differ", async () => {
		const missing = load({ probe: async () => new WrapperMissing("absent") });
		await missing.start();
		const failed = load({ probe: async () => new Error("exit 71") });
		await failed.start();
		expect(failed.warnings).toHaveLength(1);
		expect(failed.warnings[0]).toContain("exit 71");
		expect(failed.warnings[0]).toContain("every bash call is refused");
		expect(failed.warnings[0]).not.toBe(missing.warnings[0]);
	});
	test("a probe that throws refuses bash", async () => {
		const h = load({
			probe: async () => {
				throw new Error("boom");
			},
		});
		await expect(h.bash({ command: "bun test" })).rejects.toThrow("boom");
		expect(h.payloads).toEqual([]);
	});
	test("the probe runs once per session, also when no session_start came first", async () => {
		const h = load();
		await h.bash({ command: "ls" });
		await h.bash({ command: "ls" });
		expect(h.probes).toEqual(["/work/repo"]);
		await h.start();
		await h.bash({ command: "ls" });
		expect(h.probes).toHaveLength(2);
		expect(h.warnings).toEqual([]);
	});
	test("without a readable excludedCommands every command runs sandboxed, with a warning", async () => {
		const path = join(mkdtempSync(join(tmpdir(), "pi-shguard-")), "settings.json");
		writeFileSync(path, JSON.stringify({ permissions: { ask: [] } }));
		const h = load({ settingsPath: path });
		await h.start();
		expect(h.warnings[0]).toContain("excludedCommands");
		await h.bash({ command: "git push origin feat/x" });
		expect(spawned[0].command).toBe(BASH_SANDBOX);
	});
	test("$HOME is checked and run as the literal path", async () => {
		const home = process.env.HOME!;
		const h = load();
		await h.bash({ command: 'ls "$HOME/x" ${HOME}/y' });
		expect(h.payloads[0].tool_input.command).toBe(`ls "${home}/x" ${home}/y`);
		expect(spawned[0].env.PI_BASH_CMD).toBe(`ls "${home}/x" ${home}/y`);
		await h.bash({ command: 'gh pr create --body-file "$HOME/x"' });
		expect(h.payloads[1].tool_input.command).toBe(`gh pr create --body-file "${home}/x"`);
		expect(spawned[1].command).toBe(`gh pr create --body-file "${home}/x"`);
	});
	test("a rex run is blocked by the real permissions.ask list without running shguard", async () => {
		const h = load();
		await expect(h.bash({ command: "rex run -- ls" })).rejects.toThrow("permissions.ask");
		expect(h.payloads).toEqual([]);
		expect(spawned).toEqual([]);
	});
	test("a bash call without a command string is blocked", async () => {
		await expect(load().bash({})).rejects.toThrow("without a command string");
		expect(spawned).toEqual([]);
	});
});

describe("routing", () => {
	const real = loadExcluded();
	test.each([
		"git push",
		"git push origin feat/x",
		"git push origin feat/x 2>&1",
		"gh pr view 1 2>/dev/null",
		'gh pr create --title "a; b | c && (d)" --body "x\ny"',
		"gh pr create --title 'costs $(5) `x`'",
		"gh issue list --search a\\;b",
		"rex ls",
	])("runs %s outside the sandbox", (cmd) => {
		expect(runsUnsandboxed(cmd, real)).toBe(true);
	});
	test.each([
		"",
		"ls",
		"git status",
		"git push --force origin main",
		"ghx pr",
		"git push && node x.js",
		"gh pr view 1 | sh",
		"gh pr view 1; node x.js",
		"gh pr view 1 & node x.js",
		"gh pr view 1 &> x",
		"gh pr view 1\nnode x.js",
		"gh pr view $(node x.js)",
		'gh pr view "$(node x.js)"',
		'gh pr view "`node x.js`"',
		"gh pr view <(node x.js)",
		"gh pr view 'open",
		"cd x && git push",
	])("keeps %s in the sandbox", (cmd) => {
		expect(runsUnsandboxed(cmd, real)).toBe(false);
	});
});

test("childEnv drops the key, billing and self-update variables, the rest stays", () => {
	const env = { PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "u", PI_PACKAGE_DIR: "d", PI_SELF_UPDATE_COMMAND: "c", PI_CODING_AGENT_DIR: "/a" };
	expect(childEnv(env)).toEqual({ PATH: "/bin", PI_CODING_AGENT_DIR: "/a" });
});

describe("PI_CODING_AGENT_DIR reaches the wrapper as an absolute path", () => {
	const prev = process.env.PI_CODING_AGENT_DIR;
	afterEach(() => {
		if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prev;
	});
	const spellings: [string, string][] = [
		["~", homedir()],
		["~/x", join(homedir(), "x")],
		["rel/x", resolve(process.cwd(), "rel/x")],
		["/abs/x", "/abs/x"],
	];

	test.each(spellings)("childEnv turns %s into its absolute path", (value, expected) => {
		process.env.PI_CODING_AGENT_DIR = value;
		expect(childEnv({ ...process.env }).PI_CODING_AGENT_DIR).toBe(expected);
	});
	test("empty and unset stay unset", () => {
		process.env.PI_CODING_AGENT_DIR = "";
		expect("PI_CODING_AGENT_DIR" in childEnv({ PATH: "/bin" })).toBe(false);
		delete process.env.PI_CODING_AGENT_DIR;
		expect("PI_CODING_AGENT_DIR" in childEnv({ PATH: "/bin" })).toBe(false);
	});
	test.each(spellings)("the probe gets %s as its absolute path", async (value, expected) => {
		process.env.PI_CODING_AGENT_DIR = value;
		const dir = mkdtempSync(join(tmpdir(), "pi-shguard-"));
		const out = join(dir, "out");
		const bin = join(dir, "wrapper");
		writeFileSync(bin, `#!/bin/sh\nprintf %s "$PI_CODING_AGENT_DIR" > ${out}\n`, { mode: 0o755 });
		expect(await probeSandbox(dir, bin)).toBeUndefined();
		expect(readFileSync(out, "utf8")).toBe(expected);
	});
});

describe("probeSandbox", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-shguard-"));
	const script = (name: string, body: string) => {
		const path = join(dir, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return path;
	};
	test("exit 0 with PI_BASH_CMD=true passes", async () => {
		expect(await probeSandbox(dir, script("ok", '[ "$PI_BASH_CMD" = true ]'))).toBeUndefined();
	});
	test("a nonzero exit fails with its stderr", async () => {
		expect((await probeSandbox(dir, script("bad", "echo no seatbelt >&2; exit 71")))?.message).toBe("exit 71: no seatbelt");
	});
	test("a missing wrapper is WrapperMissing", async () => {
		const r = await probeSandbox(dir, join(dir, "absent"));
		expect(r).toBeInstanceOf(WrapperMissing);
		expect(r?.message).toContain("ENOENT");
	});
	test("a wrapper that is present but cannot start is an ordinary failure", async () => {
		const ok = script("present", "true");
		const cases = {
			"a missing cwd": probeSandbox(join(dir, "no-such-cwd"), ok),
			"a path below a file": probeSandbox(dir, join(ok, "x")),
			"a dangling symlink": probeSandbox(dir, (symlinkSync(join(dir, "nowhere"), join(dir, "dangling")), join(dir, "dangling"))),
			"a missing interpreter": probeSandbox(dir, (writeFileSync(join(dir, "noint"), "#!/no/such/interpreter\n", { mode: 0o755 }), join(dir, "noint"))),
		};
		for (const [name, promise] of Object.entries(cases)) {
			const r = await promise;
			expect(r, name).toBeInstanceOf(Error);
			expect(r, name).not.toBeInstanceOf(WrapperMissing);
		}
	});
	test("a hang whose child holds stderr open fails at the timeout", async () => {
		const started = Date.now();
		const survived = join(dir, "survived");
		expect((await probeSandbox(dir, script("hang", `(sleep 1; touch ${survived}) & sleep 4; :`), 200))?.message).toContain("no answer");
		expect(Date.now() - started).toBeLessThan(2000);
		await Bun.sleep(1500);
		expect(existsSync(survived)).toBe(false);
	});
});

test.skipIf(!existsSync(SHGUARD_HOOK))("real shguard: a command with no row is allowed only in the sandbox", async () => {
	expect((await checkCommand("bun test", process.cwd(), runShguard, [], true)).allow).toBe(true);
	expect((await checkCommand("bun test", process.cwd(), runShguard, [], false)).allow).toBe(false);
});

// Commands whose decision does not depend on the shguard version or on
// ask_outcome, so this holds before and after a shguard upgrade.
test.skipIf(!existsSync(SHGUARD_HOOK))("real shguard: plain push allowed, force push blocked", async () => {
	expect(await checkCommand("git push origin feat/x", process.cwd(), runShguard, [])).toEqual({ allow: true });
	expect((await checkCommand("git push --force origin main", process.cwd(), runShguard, [])).allow).toBe(false);
});
