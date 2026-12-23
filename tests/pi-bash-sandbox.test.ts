import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PREPUSH = resolve(import.meta.dir, "../nix-darwin/prepush-sandbox/srt-settings.jq");
const PI = resolve(import.meta.dir, "../nix-darwin/pi-bash-sandbox/srt-settings.jq");
const SETTINGS = resolve(import.meta.dir, "../claude-code/settings.json");

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "pi-bash-sandbox-")));
const env = { PATH: process.env.PATH ?? "", HOME: ROOT };

const NO_GIT = JSON.stringify({ common: "", gitDir: "", trusted: false, denyCommons: [], denyGitDirs: [], dotGits: [], worktrees: [], modules: [] });
const OWN_TMP = "/private/tmp/claude-501/x/pi-bash-sandbox.AbCdEf";

type Settings = {
	permissions: { deny?: string[]; ask?: string[] };
	sandbox: { network: { allowUnixSockets: string[] } };
};

type Rendered = { exitCode: number; stdout: string; stderr: string };

function jq(args: string[], file: string): Rendered {
	const r = Bun.spawnSync(["jq", "-n", ...args, "-f", file], { env });
	return { exitCode: r.exitCode ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function render(opts: { settings?: string; tmp?: string; agent?: string; agentReal?: string; git?: string } = {}): Rendered {
	const tmp = opts.tmp ?? "/tmp";
	const git = opts.git ?? NO_GIT;
	const base = jq(["--arg", "tmp", tmp, "--argjson", "git", git, "--arg", "uid", "501"], PREPUSH);
	if (base.exitCode !== 0) throw new Error(base.stderr);
	const agent = opts.agent ?? "/h/.pi/agent";
	return jq(
		[
			"--argjson", "base", base.stdout,
			"--argjson", "git", git,
			"--slurpfile", "cs", opts.settings ?? SETTINGS,
			"--arg", "agent", agent,
			"--arg", "agentReal", opts.agentReal ?? agent,
			"--arg", "cwd", "/h/proj",
			"--arg", "dropDot", "0",
			"--arg", "ownTmp", OWN_TMP,
		],
		PI,
	);
}

function fs(opts: Parameters<typeof render>[0] = {}) {
	const r = render(opts);
	if (r.exitCode !== 0) throw new Error(r.stderr);
	return JSON.parse(r.stdout) as {
		network: { allowUnixSockets: string[] };
		filesystem: { denyRead: string[]; denyWrite: string[]; allowWrite: string[] };
	};
}

const real = JSON.parse(await Bun.file(SETTINGS).text()) as Settings;

function body(rule: string, tool: string): string | null {
	const m = rule.match(new RegExp(`^${tool}\\((.*)\\)$`));
	return m ? m[1].replace(/\/\*\*$/, "") : null;
}

function rules(list: string[] | undefined, tool: string): string[] {
	return (list ?? []).flatMap((r) => body(r, tool) ?? []);
}

let n = 0;
function fixture(edit: (s: Settings) => void): string {
	const s = structuredClone(real);
	edit(s);
	const p = join(ROOT, `settings-${n++}.json`);
	writeFileSync(p, JSON.stringify(s));
	return p;
}

test("every Read rule of permissions.deny is in denyRead", () => {
	const denyRead = fs().filesystem.denyRead;
	const expected = rules(real.permissions.deny, "Read");
	expect(expected.length).toBeGreaterThan(10);
	for (const p of expected) expect(denyRead, p).toContain(p);
	expect(denyRead).toContain("~/**/.wrangler");
});

test("every Edit rule of permissions.deny and permissions.ask is in denyWrite", () => {
	const denyWrite = fs().filesystem.denyWrite;
	const expected = [...rules(real.permissions.deny, "Edit"), ...rules(real.permissions.ask, "Edit")];
	expect(expected.length).toBeGreaterThan(5);
	for (const p of expected) expect(denyWrite, p).toContain(p);
	expect(denyWrite).toContain("~/dotfiles/.github");
});

test("the launchers' directories are denied as a whole", () => {
	const denyWrite = fs().filesystem.denyWrite;
	expect(denyWrite).toContain("~/.local/bin");
	expect(denyWrite).toContain("~/dotfiles/pi");
});

test("no Bash rule leaks into either list", () => {
	const { denyRead, denyWrite } = fs().filesystem;
	for (const p of [...denyRead, ...denyWrite]) {
		expect(p.startsWith("Bash(")).toBe(false);
		expect(p).not.toContain("rex ");
	}
});

test("the agent dir's auth.json and sessions are denied for both spellings", () => {
	const denyRead = fs({ agent: "/h/custom/agent", agentReal: "/real/agent" }).filesystem.denyRead;
	for (const d of ["/h/custom/agent", "/real/agent"]) {
		expect(denyRead).toContain(`${d}/auth.json`);
		expect(denyRead).toContain(`${d}/sessions`);
	}
});

test("allowWrite keeps no Claude Code directory except the wrapper's own", () => {
	for (const tmp of ["/tmp", "/private/tmp/claude-501/x"]) {
		const allowWrite = fs({ tmp }).filesystem.allowWrite;
		expect(allowWrite.filter((p) => p.startsWith("/private/tmp/claude-") && p !== OWN_TMP)).toEqual([]);
		expect(allowWrite).toContain(OWN_TMP);
	}
});

test("a git common dir in Claude Code's directory is writable only when trusted and inside a .git", () => {
	const claudeDirs = (common: string, trusted: boolean) => {
		const git = JSON.stringify({ ...JSON.parse(NO_GIT), common, gitDir: common, trusted });
		const { allowWrite, denyWrite } = fs({ git, tmp: "/private/tmp/claude-501/x" }).filesystem;
		for (const n of ["config", "hooks", "commondir"]) expect(denyWrite).toContain(`${common}/${n}`);
		return allowWrite.filter((p) => p.startsWith("/private/tmp/claude-")).sort();
	};
	for (const common of ["/private/tmp/claude-501/x/repo/.git", "/private/tmp/claude-501/x/repo/.git/modules/sub"]) {
		expect(claudeDirs(common, true)).toEqual([OWN_TMP, common].sort());
		expect(claudeDirs(common, false)).toEqual([OWN_TMP]);
	}
	for (const common of ["/private/tmp/claude-501", "/private/tmp/claude-501/x/session", "/private/tmp/claude-501/x/bare.git", "/private/tmp/claude-501/x/.github", "/private/tmp/claude-501/[!-~/.git/]**", "/private/tmp/claude-501/x?/.git"]) {
		expect(claudeDirs(common, true)).toEqual([OWN_TMP]);
	}
});

test("both sandboxes deny a path in the writable temp dir, which keeps the temp dir itself in place, and pi's caches", () => {
	const tmp = "/private/var/folders/x/T";
	const base = jq(["--arg", "tmp", tmp, "--argjson", "git", NO_GIT, "--arg", "uid", "501"], PREPUSH);
	const prepush = JSON.parse(base.stdout) as { filesystem: { denyWrite: string[]; allowWrite: string[] } };
	for (const { allowWrite, denyWrite } of [prepush.filesystem, fs({ tmp }).filesystem]) {
		expect(allowWrite).toContain(tmp);
		expect(denyWrite).toContain(`${tmp}/node-compile-cache`);
		expect(denyWrite).toContain("~/.cache/pi");
	}
});

test("the prepush render allows its temp dir and pnpm's locks, not Claude Code's directory", () => {
	const tmp = "/private/var/folders/x/T";
	const base = jq(["--arg", "tmp", tmp, "--argjson", "git", NO_GIT, "--arg", "uid", "501"], PREPUSH);
	const { allowWrite } = (JSON.parse(base.stdout) as { filesystem: { allowWrite: string[] } }).filesystem;
	expect(allowWrite.filter((p) => /^(\/private)?\/tmp(\/|$)/.test(p))).toEqual([
		"/private/tmp/pnpm-dir-locks-501",
		"/private/tmp/pnpm-store-operation-locks-501",
	]);
	expect(allowWrite).toContain(tmp);
});

test("both renders deny reading and writing both wrappers' state directories", () => {
	const base = jq(["--arg", "tmp", "/tmp", "--argjson", "git", NO_GIT, "--arg", "uid", "501"], PREPUSH);
	const prepush = JSON.parse(base.stdout) as { filesystem: { denyRead: string[]; denyWrite: string[] } };
	const states = ["prepush-sandbox.nix", "pi-bash-sandbox.nix"].map((f) => {
		const text = readFileSync(resolve(import.meta.dir, "../nix-darwin", f), "utf8");
		const found = [...text.matchAll(/^\s*state=\$HOME\/(\S+)$/gm)];
		expect(found.length, f).toBe(1);
		return `~/${found[0][1]}`;
	});
	expect(states[0]).not.toBe(states[1]);
	for (const { denyRead, denyWrite } of [prepush.filesystem, fs().filesystem]) {
		for (const state of states) {
			expect(denyRead, state).toContain(state);
			expect(denyWrite, state).toContain(state);
		}
	}
});

test("the sockets drop the Claude Code directories and keep the ones pi needs", () => {
	const socks = fs().network.allowUnixSockets;
	expect(socks).not.toContain("/tmp/claude-501");
	expect(socks).not.toContain("/private/tmp/claude-501");
	for (const s of [
		"/nix/var/nix/daemon-socket/socket",
		"~/.gnupg/S.gpg-agent",
		"~/.gnupg/S.keyboxd",
		"/private/tmp/claude-501/why3server*",
		"/tmp/claude-501/why3server*",
	]) expect(socks, s).toContain(s);
});

const malformed: [string, (s: Settings) => void][] = [
	["permissions.deny is missing", (s) => delete s.permissions.deny],
	["permissions.ask is missing", (s) => delete s.permissions.ask],
	["permissions.deny has no Read rule", (s) => (s.permissions.deny = ["Edit(~/.pi/agent/**)"])],
	["a Read rule is relative", (s) => s.permissions.deny!.push("Read(.env)")],
	["a Read rule is absolute with a double slash", (s) => s.permissions.deny!.push("Read(//etc/x)")],
	["an Edit rule is absolute", (s) => s.permissions.deny!.push("Edit(/x)")],
	["an Edit rule in ask is relative", (s) => s.permissions.ask!.push("Edit(x/y)")],
];

for (const [name, edit] of malformed) {
	test(`the render fails when ${name}`, () => {
		const r = render({ settings: fixture(edit) });
		expect(r.exitCode).not.toBe(0);
		expect(r.stdout).toBe("");
	});
}
