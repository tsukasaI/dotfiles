import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fileGuard, {
	CLAUDE_SETTINGS,
	agentDirSpellings,
	canonicalPath,
	checkRead,
	checkWrite,
	globToRegex,
	hookRunner,
	isPiGuardFile,
	loadEditBlock,
	loadReadDeny,
	matchesAny,
	resolveToolPath,
} from "../extensions/file-guard.ts";

const HOME = "/Users/me";

describe("resolveToolPath", () => {
	test("expands ~, strips @, resolves relative to cwd, normalizes", () => {
		expect(resolveToolPath("~/.ssh/id_rsa", "/w", HOME)).toBe("/Users/me/.ssh/id_rsa");
		expect(resolveToolPath("@src/a.ts", "/w", HOME)).toBe("/w/src/a.ts");
		expect(resolveToolPath("../x/./y", "/w/sub", HOME)).toBe("/w/x/y");
		expect(resolveToolPath("~", "/w", HOME)).toBe(HOME);
	});
});

describe("read deny rules", () => {
	const rules = ["**/.env*", "**/*secret*", "**/.wrangler/**", "~/.ssh/**", "~/.netrc", "~/Library/Application Support/turso/**"].map((g) =>
		globToRegex(g, HOME),
	);
	const denied = (p: string) => matchesAny(p, rules);

	test("basename globs match in any directory, case-insensitively", () => {
		expect(denied("/w/.env")).toBe(true);
		expect(denied("/w/app/.ENV.local")).toBe(true);
		expect(denied("/w/my-secret.txt")).toBe(true);
		expect(denied("/w/environment.ts")).toBe(false);
	});
	test("a denied directory covers everything below it", () => {
		expect(denied("/w/secrets/db.json")).toBe(true);
		expect(denied("/w/.wrangler/state/x")).toBe(true);
		expect(denied("/Users/me/.ssh")).toBe(true);
		expect(denied("/Users/me/.SSH/id_ed25519")).toBe(true);
		expect(denied("/Users/me/Library/Application Support/turso/db")).toBe(true);
	});
	test("~ rules are anchored at home", () => {
		expect(denied("/Users/me/.netrc")).toBe(true);
		expect(denied("/w/.netrc")).toBe(false);
		expect(denied("/tmp/.ssh/x")).toBe(false);
	});
	test("the real settings.json yields rules, including pi's auth.json", () => {
		const real = loadReadDeny(CLAUDE_SETTINGS, HOME);
		expect(matchesAny("/Users/me/.aws/credentials", real)).toBe(true);
		expect(matchesAny("/Users/me/.pi/agent/auth.json", real)).toBe(true);
		expect(matchesAny("/Users/me/dotfiles/README.md", real)).toBe(false);
	});
	test("auth.json is denied where PI_CODING_AGENT_DIR puts it", () => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = "/x/agent";
		try {
			expect(matchesAny("/x/agent/auth.json", loadReadDeny(CLAUDE_SETTINGS, HOME))).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	test("a missing or ruleless settings file fails closed", () => {
		expect(() => loadReadDeny("/nonexistent/settings.json")).toThrow();
		const v = checkRead("/w/README.md", new Error("boom"));
		expect(v?.block).toBe(true);
	});
});

describe("edit rules", () => {
	test("the real settings.json blocks its Edit ask/deny paths and any project's settings files", () => {
		const real = loadEditBlock(CLAUDE_SETTINGS, HOME);
		expect(matchesAny("/Users/me/dotfiles/claude-code/settings.json", real)).toBe(true);
		expect(matchesAny("/Users/me/dotfiles/nix-darwin/flake.nix", real)).toBe(true);
		expect(matchesAny("/Users/me/dotfiles/git/gitconfig", real)).toBe(true);
		expect(matchesAny("/w/.claude/settings.json", real)).toBe(true);
		expect(matchesAny("/w/.claude/settings.local.json", real)).toBe(true);
		expect(matchesAny("/Users/me/dotfiles/README.md", real)).toBe(false);
		expect(matchesAny("/w/settings.json", real)).toBe(false);
	});
	test("the whole agent dir is blocked, by default and where PI_CODING_AGENT_DIR puts it", async () => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = "/x/agent";
		try {
			const edit = loadEditBlock(CLAUDE_SETTINGS, HOME);
			for (const p of ["/x/agent", "/x/agent/auth.json", "/x/agent/models.json", "/x/agent/mcp.json", "/x/agent/trust.json", "/x/agent/new.txt", "/x/agent/usage/2026-12.jsonl"])
				expect(matchesAny(p, edit)).toBe(true);
			expect(matchesAny("/x/agent2/models.json", edit)).toBe(false);
			expect(matchesAny("/x/models.json", edit)).toBe(false);
			const allow = async () => ({ code: 0, stderr: "" });
			expect((await checkWrite("/x/agent/models.json", allow, "/r/pi", edit))?.block).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
		const byDefault = loadEditBlock(CLAUDE_SETTINGS, HOME);
		expect(matchesAny("/Users/me/.pi/agent/auth.json", byDefault)).toBe(true);
		expect(matchesAny("/Users/me/.pi/agent/models.json", byDefault)).toBe(true);
	});
	test("a ~/ PI_CODING_AGENT_DIR still puts auth.json under home", () => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = "~/alt";
		try {
			expect(matchesAny("/Users/me/alt/auth.json", loadEditBlock(CLAUDE_SETTINGS, HOME))).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	test("the hooks in any .claude directory are blocked, other hooks directories are not", () => {
		const real = loadEditBlock(CLAUDE_SETTINGS, HOME);
		expect(matchesAny("/Users/me/.claude/hooks/herdr-agent-state.sh", real)).toBe(true);
		expect(matchesAny("/w/.claude/hooks/sub/new.ts", real)).toBe(true);
		expect(matchesAny("/w/.claude/hooks", real)).toBe(true);
		expect(matchesAny("/w/.CLAUDE/Hooks/x.sh", real)).toBe(true);
		expect(matchesAny("/w/.claude/hooks-notes.md", real)).toBe(false);
		expect(matchesAny("/w/src/hooks/useThing.ts", real)).toBe(false);
		expect(matchesAny("/w/x.claude/hooks/y", real)).toBe(false);
		expect(matchesAny("/w/claude-code/hooks/x.ts", real)).toBe(false);
	});
	// Strings only: bun's realpathSync returns the on-disk spelling and would hide this; pi runs on node, whose realpathSync does not.
	test("non-ASCII spellings that APFS folds to a guarded name are blocked", () => {
		const longS = String.fromCodePoint(0x17f);
		const kelvin = String.fromCodePoint(0x212a);
		const fi = String.fromCodePoint(0xfb01);
		const real = loadEditBlock(CLAUDE_SETTINGS, HOME);
		expect(matchesAny(`/w/.claude/hook${longS}/x.sh`, real)).toBe(true);
		expect(matchesAny(`/w/.claude/hoo${kelvin}s/x.sh`, real)).toBe(true);
		expect(matchesAny(`/Users/me/.aw${longS}/config`, loadReadDeny(CLAUDE_SETTINGS, HOME))).toBe(true);
		expect(isPiGuardFile(`/r/pi/exten${longS}ions/${fi}le-guard.ts`, "/r/pi")).toBe(true);
	});
	test("the data volume prefix does not hide a guarded path", () => {
		const data = "/System/Volumes/Data";
		const edit = loadEditBlock(CLAUDE_SETTINGS, HOME);
		const read = loadReadDeny(CLAUDE_SETTINGS, HOME);
		expect(matchesAny(`${data}/Users/me/dotfiles/claude-code/settings.json`, edit)).toBe(true);
		expect(matchesAny(`${data}/Users/me/dotfiles/nix-darwin/flake.nix`, edit)).toBe(true);
		expect(matchesAny(`${data}${data}/Users/me/dotfiles/nix-darwin/flake.nix`, edit)).toBe(true);
		expect(matchesAny(`${data}/Users/me/.aws/config`, read)).toBe(true);
		expect(matchesAny(`/SYSTEM/Volume${String.fromCodePoint(0x17f)}/data/Users/me/.aws/config`, read)).toBe(true);
		expect(isPiGuardFile(`${data}/r/pi/settings.json`, "/r/pi")).toBe(true);
		expect(matchesAny(`${data}/Users/me/dotfiles/README.md`, edit)).toBe(false);
		expect(matchesAny(`${data}.env`, read)).toBe(false);
		expect(matchesAny(data, read)).toBe(false);
	});
	test("paths that name a file by inode or resolver flag are blocked whatever they point at", async () => {
		const allow = async () => ({ code: 0, stderr: "" });
		for (const p of ["/.vol/16777234/2", "/.nofollow/w/a.ts", "/.resolve/1/w/a.ts", "/.VOL/1/2", "/System/Volumes/Data/.vol/1/2"]) {
			expect(checkRead(p, [])?.block).toBe(true);
			expect((await checkWrite(p, allow, "/r/pi"))?.block).toBe(true);
		}
		expect(checkRead("/w/.vol/a.ts", [])).toBeUndefined();
		expect(checkRead("/.volume/a.ts", [])).toBeUndefined();
	});
	test("an unreadable settings file fails closed", async () => {
		expect(() => loadEditBlock("/nonexistent/settings.json")).toThrow();
		const v = await checkWrite("/w/a.ts", async () => ({ code: 0, stderr: "" }), "/r/pi", new Error("boom"));
		expect(v?.block).toBe(true);
	});
});

describe("pi guard files", () => {
	test("own guards, pi settings, and pi extension dirs are protected", () => {
		expect(isPiGuardFile("/r/pi/extensions/shguard.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/PI/Extensions/File-Guard.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/pi/settings.json", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/pi/pi-container", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/pi/Dockerfile.pi", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/pi/extensions/style-guards.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/Users/me/.pi/agent/settings.json", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/Users/me/.pi/agent/extensions/x.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/proj/.pi/extensions/x.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/pi/extensions/statusline.ts", "/r/pi")).toBe(false);
		expect(isPiGuardFile("/r/pi/AGENTS.md", "/r/pi")).toBe(false);
	});
	test("a session worktree's copies of the own guards are protected", () => {
		expect(isPiGuardFile("/r/.claude/worktrees/wt/pi/settings.json", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/.claude/worktrees/wt/pi/extensions/file-guard.ts", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/.claude/worktrees/a/b/pi/Dockerfile.pi", "/r/pi")).toBe(true);
		expect(isPiGuardFile("/r/.claude/worktrees/wt/pi/extensions/statusline.ts", "/r/pi")).toBe(false);
		expect(isPiGuardFile("/other/.claude/worktrees/wt/pi/settings.json", "/r/pi")).toBe(false);
	});
	test("a PI_CODING_AGENT_DIR agent dir is protected too", () => {
		expect(isPiGuardFile("/x/agent/settings.json", "/r/pi", "/x/agent")).toBe(true);
		expect(isPiGuardFile("/x/agent/extensions/a.ts", "/r/pi", "/x/agent")).toBe(true);
		expect(isPiGuardFile("/x/agent/usage/2026-12.jsonl", "/r/pi", "/x/agent")).toBe(false);
	});
});

describe("base paths in a variant spelling", () => {
	const data = "/System/Volumes/Data";
	const longS = String.fromCodePoint(0x17f);

	test("a data volume home still anchors the read and edit rules", () => {
		const read = loadReadDeny(CLAUDE_SETTINGS, `${data}${HOME}`);
		const edit = loadEditBlock(CLAUDE_SETTINGS, `${data}${HOME}`);
		for (const prefix of ["", data]) {
			expect(matchesAny(`${prefix}/Users/me/.aws/config`, read)).toBe(true);
			expect(matchesAny(`${prefix}/Users/me/dotfiles/nix-darwin/flake.nix`, edit)).toBe(true);
			expect(matchesAny(`${prefix}/Users/me/dotfiles/README.md`, read)).toBe(false);
			expect(matchesAny(`${prefix}/Users/me/dotfiles/README.md`, edit)).toBe(false);
			expect(matchesAny(`${prefix}/Users/other/.aws/config`, read)).toBe(false);
		}
	});
	test("a data volume PI_CODING_AGENT_DIR still guards the agent dir", () => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = `${data}/x/agent`;
		try {
			const read = loadReadDeny(CLAUDE_SETTINGS, HOME);
			const edit = loadEditBlock(CLAUDE_SETTINGS, HOME);
			for (const prefix of ["", data]) {
				expect(matchesAny(`${prefix}/x/agent/auth.json`, read)).toBe(true);
				expect(matchesAny(`${prefix}/x/agent/models.json`, edit)).toBe(true);
				expect(matchesAny(`${prefix}/x/agent2/models.json`, edit)).toBe(false);
			}
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	test("a data volume repo or agent dir still guards pi's own files", () => {
		for (const prefix of ["", data]) {
			expect(isPiGuardFile(`${prefix}/r/pi/settings.json`, `${data}/r/pi`, "/x/agent")).toBe(true);
			expect(isPiGuardFile(`${prefix}/r/.claude/worktrees/wt/pi/settings.json`, `${data}/r/pi`, "/x/agent")).toBe(true);
			expect(isPiGuardFile(`${prefix}/x/agent/settings.json`, "/r/pi", `${data}/x/agent`)).toBe(true);
			expect(isPiGuardFile(`${prefix}/x/agent/extensions/a.ts`, "/r/pi", `${data}/x/agent`)).toBe(true);
			expect(isPiGuardFile(`${prefix}/r/pi/AGENTS.md`, `${data}/r/pi`, `${data}/x/agent`)).toBe(false);
		}
	});
	test("a base path with a letter APFS folds matches both spellings", () => {
		const home = `/Users/ro${longS}e`;
		const read = loadReadDeny(CLAUDE_SETTINGS, home);
		for (const h of [home, "/Users/rose"]) {
			expect(matchesAny(`${h}/.aws/config`, read)).toBe(true);
			expect(isPiGuardFile(`${h}/pi/settings.json`, `${home}/pi`, "/x/agent")).toBe(true);
			expect(isPiGuardFile(`${h}/.claude/worktrees/wt/pi/settings.json`, `${home}/pi`, "/x/agent")).toBe(true);
			expect(isPiGuardFile(`${h}/agent/settings.json`, "/r/pi", `${home}/agent`)).toBe(true);
		}
	});
	test("sharp s, capital sharp s and ss match each other in every direction", () => {
		const spellings = [String.fromCodePoint(0xdf), String.fromCodePoint(0x1e9e), "ss"].map((s) => `/Users/x${s}`);
		for (const base of spellings) {
			const read = loadReadDeny(CLAUDE_SETTINGS, base);
			for (const tested of spellings) {
				expect(matchesAny(`${tested}/.aws/config`, read)).toBe(true);
				expect(isPiGuardFile(`${tested}/pi/settings.json`, `${base}/pi`, "/x/agent")).toBe(true);
			}
			expect(matchesAny("/Users/xs/.aws/config", read)).toBe(false);
		}
	});
});

describe("deleted cwd", () => {
	const prevEnv = process.env.PI_CODING_AGENT_DIR;
	const prevCwd = process.cwd();
	const allow = async () => ({ code: 0, stderr: "" });
	beforeEach(() => {
		const gone = mkdtempSync(join(tmpdir(), "pi-fg-gone-"));
		process.chdir(gone);
		rmdirSync(gone);
	});
	afterEach(() => {
		process.chdir(prevCwd);
		if (prevEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevEnv;
	});

	test("writes are still judged when the agent dir does not depend on the cwd", async () => {
		expect(() => process.cwd()).toThrow();
		for (const v of [undefined, "", "/x/agent", "~/agent"]) {
			if (v === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = v;
			expect(await checkWrite("/w/a.ts", allow, "/r/pi")).toBeUndefined();
			expect((await checkWrite("/r/pi/settings.json", allow, "/r/pi"))?.block).toBe(true);
		}
	});
	test("a relative agent dir fails closed: it has no absolute path to match", async () => {
		process.env.PI_CODING_AGENT_DIR = "rel/agent";
		expect(() => agentDirSpellings(HOME)).toThrow();
		await expect(checkWrite("/w/a.ts", allow, "/r/pi")).rejects.toThrow();
	});
});

describe("filesystem", () => {
	let dir: string;
	beforeAll(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-fg-")));
		mkdirSync(join(dir, "pi", "extensions"), { recursive: true });
		writeFileSync(join(dir, "pi", "settings.json"), "{}");
		symlinkSync(join(dir, "pi", "settings.json"), join(dir, "link.json"));
		symlinkSync(join(dir, "nowhere"), join(dir, "dangling"));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	const allow = async () => ({ code: 0, stderr: "" });

	test("canonicalPath follows symlinks and keeps a not-yet-existing tail", () => {
		expect(canonicalPath(join(dir, "link.json"))).toBe(join(dir, "pi", "settings.json"));
		expect(canonicalPath(join(dir, "new", "deep", "f.ts"))).toBe(join(dir, "new", "deep", "f.ts"));
		expect(canonicalPath(join(dir, "dangling"))).toBeUndefined();
	});
	test("writing through a symlink to a guard file is blocked", async () => {
		expect((await checkWrite(join(dir, "link.json"), allow, join(dir, "pi")))?.block).toBe(true);
		expect((await checkWrite(join(dir, "dangling"), allow, join(dir, "pi")))?.block).toBe(true);
		expect(await checkWrite(join(dir, "ok.ts"), allow, join(dir, "pi"))).toBeUndefined();
	});
	test("writing through a symlink into a .claude/hooks directory is blocked", async () => {
		const hooks = join(dir, "proj", ".claude", "hooks");
		mkdirSync(hooks, { recursive: true });
		symlinkSync(hooks, join(dir, "hlink"));
		expect((await checkWrite(join(dir, "hlink", "new.sh"), allow, join(dir, "pi"), loadEditBlock(CLAUDE_SETTINGS, HOME)))?.block).toBe(true);
	});
	test("writing through a symlink to the agent dir's auth.json is blocked", async () => {
		const agent = join(dir, "agent");
		mkdirSync(agent, { recursive: true });
		writeFileSync(join(agent, "auth.json"), "{}");
		symlinkSync(join(agent, "auth.json"), join(dir, "alias.json"));
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = agent;
		try {
			const edit = loadEditBlock(CLAUDE_SETTINGS, HOME);
			expect((await checkWrite(join(dir, "alias.json"), allow, join(dir, "pi"), edit))?.block).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	test("a symlinked PI_CODING_AGENT_DIR still guards writes through its real path", async () => {
		const real = join(dir, "agent-real");
		mkdirSync(join(real, "extensions"), { recursive: true });
		writeFileSync(join(real, "auth.json"), "{}");
		writeFileSync(join(real, "settings.json"), "{}");
		symlinkSync(real, join(dir, "agent-link"));
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = join(dir, "agent-link");
		try {
			const edit = loadEditBlock(CLAUDE_SETTINGS, HOME);
			expect((await checkWrite(join(real, "auth.json"), allow, join(dir, "pi"), edit))?.block).toBe(true);
			expect((await checkWrite(join(real, "models.json"), allow, join(dir, "pi"), edit))?.block).toBe(true);
			expect((await checkWrite(join(real, "new", "x.txt"), allow, join(dir, "pi"), edit))?.block).toBe(true);
			expect((await checkWrite(join(real, "settings.json"), allow, join(dir, "pi"), []))?.block).toBe(true);
			expect((await checkWrite(join(real, "extensions", "x.ts"), allow, join(dir, "pi"), []))?.block).toBe(true);
			expect(matchesAny(join(real, "auth.json"), loadReadDeny(CLAUDE_SETTINGS, HOME))).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	test("agentDirSpellings lists the literal dir and its resolved path once each", () => {
		const real = join(dir, "spell-real");
		mkdirSync(real, { recursive: true });
		symlinkSync(real, join(dir, "spell-link"));
		symlinkSync(join(dir, "spell-nowhere"), join(dir, "spell-dangling"));
		const prev = process.env.PI_CODING_AGENT_DIR;
		try {
			const missing = join(dir, "missing", "agent");
			process.env.PI_CODING_AGENT_DIR = missing;
			expect(agentDirSpellings(HOME)).toEqual([missing]);
			process.env.PI_CODING_AGENT_DIR = join(dir, "spell-dangling");
			expect(agentDirSpellings(HOME)).toEqual([join(dir, "spell-dangling")]);
			process.env.PI_CODING_AGENT_DIR = join(dir, "spell-link");
			expect(agentDirSpellings(HOME)).toEqual([join(dir, "spell-link"), real]);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	// macOS only: /.vol does not exist elsewhere, so the link would be dangling.
	test.if(process.platform === "darwin")("a symlink to an inode path prefix is blocked", async () => {
		symlinkSync("/.vol", join(dir, "vlink"));
		const p = join(dir, "vlink", "1", "2");
		expect(checkRead(p, [])?.block).toBe(true);
		expect((await checkWrite(p, allow, join(dir, "pi")))?.reason).toContain("hides which file it names");
	});
	test("hook verdicts: exit 2 carries stderr, a crash or timeout blocks", async () => {
		const v = await checkWrite(join(dir, "ok.ts"), async () => ({ code: 2, stderr: "[BLOCKED: X] no" }), join(dir, "pi"));
		expect(v).toEqual({ block: true, reason: "[BLOCKED: X] no" });
		expect((await checkWrite(join(dir, "ok.ts"), async () => ({ code: null, stderr: "" }), join(dir, "pi")))?.block).toBe(true);
		expect((await checkWrite(join(dir, "ok.ts"), async () => ({ code: 1, stderr: "" }), join(dir, "pi")))?.block).toBe(true);
	});
});

describe("extension", () => {
	function handler(run = async () => ({ code: 0, stderr: "" })) {
		let h: Function | undefined;
		fileGuard({ on: (_e: string, fn: Function) => (h = fn) } as any, run);
		return (toolName: string, input: object) => h!({ toolName, input }, { cwd: "/w" });
	}

	test("other tools pass untouched", async () => {
		expect(await handler()("bash", { command: "cat .env" })).toBeUndefined();
	});
	test("read of a denied path is blocked, ordinary reads pass", async () => {
		const h = handler();
		expect((await h("read", { path: ".env" }))?.block).toBe(true);
		expect((await h("grep", { pattern: "x", path: "~/.aws" }))?.block).toBe(true);
		expect(await h("read", { path: "README.md" })).toBeUndefined();
		expect(await h("ls", {})).toBeUndefined();
	});
	test("write/edit without a string path is blocked", async () => {
		const h = handler();
		expect((await h("write", {}))?.block).toBe(true);
		expect((await h("edit", { path: 1 }))?.block).toBe(true);
	});
	test("write to a settings or .claude/hooks file is blocked before the hook runs", async () => {
		const h = handler();
		expect((await h("write", { path: ".claude/settings.local.json" }))?.block).toBe(true);
		expect((await h("edit", { path: ".claude/hooks/x.sh" }))?.block).toBe(true);
		expect(await h("write", { path: "src/a.ts" })).toBeUndefined();
	});
});

describe("real block-config-edit.sh", () => {
	test("pi's write guard calls the real block-config-edit.sh", async () => {
		// The repo script, not the installed store copy: CI has no /run/current-system.
		const run = hookRunner("bash", [join(CLAUDE_SETTINGS, "..", "hooks", "block-config-edit.sh")]);
		expect((await checkWrite(join(CLAUDE_SETTINGS, "..", "statusline.ts"), run))?.reason).toContain("GUARDRAIL_PROTECTION");
		expect(await checkWrite("/tmp/pi-fg-proj/src/a.ts", run)).toBeUndefined();
	});
});
