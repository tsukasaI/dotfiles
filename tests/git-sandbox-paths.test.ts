import { expect, test as bunTest } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../nix-darwin/git-sandbox-paths.sh");
const TEMPLATE = resolve(import.meta.dir, "../nix-darwin/prepush-sandbox/srt-settings.jq");

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "git-sandbox-paths-")));

const path = [process.env.GNU_COREUTILS_BIN, process.env.PATH].filter(Boolean).join(":");
const baseEnv = {
	PATH: path,
	HOME: ROOT,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
};

const gnuRealpath = Bun.spawnSync(["realpath", "-m", "/"], { env: baseEnv }).exitCode === 0;
if (!gnuRealpath && !process.env.CI) console.warn("git-sandbox-paths tests skipped: no GNU realpath on PATH (set GNU_COREUTILS_BIN)");
const test = gnuRealpath || process.env.CI ? bunTest : bunTest.skip;

type Paths = {
	common: string;
	gitDir: string;
	trusted: boolean;
	dotGits: string[];
	worktrees: string[];
	modules: string[];
};

let counter = 0;
function dir(name: string): string {
	const d = join(ROOT, `${counter++}-${name}`);
	mkdirSync(d, { recursive: true });
	return d;
}

function git(cwd: string, ...args: string[]): string {
	const r = Bun.spawnSync(
		["git", "-c", "protocol.file.allow=always", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args],
		{ cwd, env: baseEnv },
	);
	if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${r.stderr.toString()}`);
	return r.stdout.toString();
}

function repo(name: string): string {
	const d = dir(name);
	git(d, "init", "-q");
	git(d, "commit", "-q", "--allow-empty", "-m", "init");
	return d;
}

function run(cwd: string, extraEnv: Record<string, string> = {}): { paths: Paths; stderr: string } {
	const r = Bun.spawnSync(["bash", SCRIPT], { cwd, env: { ...baseEnv, ...extraEnv } });
	if (r.exitCode !== 0) throw new Error(`script failed in ${cwd}: ${r.stderr.toString()}`);
	return { paths: JSON.parse(r.stdout.toString()) as Paths, stderr: r.stderr.toString() };
}

function real(p: string): string {
	if (p === "") return "";
	try {
		return realpathSync(p);
	} catch {
		return join(realpathSync(dirname(p)), basename(p));
	}
}

function norm(list: string[]): string[] {
	return list.map(real).sort();
}

const WARNING = "does not match its repository's record";

function expectTrusted(cwd: string, common: string): Paths {
	const { paths, stderr } = run(cwd);
	expect(paths.trusted).toBe(true);
	expect(real(paths.common)).toBe(real(common));
	expect(stderr).not.toContain(WARNING);
	return paths;
}

function expectUntrusted(cwd: string, planted: string): Paths {
	const { paths, stderr } = run(cwd);
	expect(paths.trusted).toBe(false);
	expect(paths.common).not.toBe("");
	expect(stderr).toContain(WARNING);
	expect(norm(paths.dotGits)).toContain(real(join(planted, ".git")));
	return paths;
}

test("a real .git directory is trusted, from the top and from a subdirectory", () => {
	const r = repo("plain");
	const top = expectTrusted(r, join(r, ".git"));
	expect(real(top.gitDir)).toBe(join(r, ".git"));
	expect(top.dotGits).toEqual([]);
	const sub = join(r, "a", "b");
	mkdirSync(sub, { recursive: true });
	const nested = expectTrusted(sub, join(r, ".git"));
	expect(norm(nested.dotGits)).toEqual([real(join(sub, ".git"))]);
});

test("a linked worktree is trusted with an absolute and with a relative record", () => {
	const r = repo("main-wt");
	const wt = join(dir("wt-parent"), "wt");
	git(r, "worktree", "add", "-q", "-b", "feat", wt);
	const paths = expectTrusted(wt, join(r, ".git"));
	expect(real(paths.gitDir)).toBe(join(r, ".git", "worktrees", "wt"));
	expect(norm(paths.worktrees)).toEqual([real(join(r, ".git", "worktrees", "wt"))]);
	expect(norm(paths.dotGits)).toContain(real(join(wt, ".git")));

	const record = join(r, ".git", "worktrees", "wt", "gitdir");
	writeFileSync(record, `${relative(dirname(record), join(wt, ".git"))}\n`);
	expectTrusted(wt, join(r, ".git"));
});

test("a submodule is trusted, and so is one inside a linked worktree", () => {
	const lib = repo("lib");
	const r = repo("super");
	git(r, "submodule", "add", "-q", lib, "sub");
	git(r, "commit", "-q", "-m", "add sub");
	const modules = join(r, ".git", "modules", "sub");
	const paths = expectTrusted(join(r, "sub"), modules);
	expect(real(paths.gitDir)).toBe(real(modules));

	const top = expectTrusted(r, join(r, ".git"));
	expect(norm(top.modules)).toEqual([real(modules)]);
	expect(norm(top.dotGits)).toContain(real(join(r, "sub", ".git")));

	const wt = join(dir("sub-wt-parent"), "wt");
	git(r, "worktree", "add", "-q", "-b", "feat", wt);
	git(wt, "submodule", "update", "--init", "-q");
	expectTrusted(join(wt, "sub"), join(r, ".git", "worktrees", "wt", "modules", "sub"));
});

test("a .git file naming another repository is not trusted, and the denies still have their inputs", () => {
	const other = repo("other");
	const victim = dir("victim");
	writeFileSync(join(victim, ".git"), `gitdir: ${join(other, ".git")}\n`);
	const paths = expectUntrusted(victim, victim);
	expect(real(paths.common)).toBe(join(other, ".git"));
});

test("a .git file naming another repository's worktree is not trusted", () => {
	const other = repo("other-wt");
	git(other, "worktree", "add", "-q", "-b", "feat", join(dir("other-wt-parent"), "w"));
	const victim = dir("victim-wt");
	writeFileSync(join(victim, ".git"), `gitdir: ${join(other, ".git", "worktrees", "w")}\n`);
	const paths = expectUntrusted(victim, victim);
	expect(norm(paths.worktrees)).toEqual([real(join(other, ".git", "worktrees", "w"))]);
});

test("a .git file naming a fake git directory is not trusted", () => {
	const fake = dir("fake-gitdir");
	for (const sub of ["objects", "refs"]) mkdirSync(join(fake, sub));
	writeFileSync(join(fake, "HEAD"), "ref: refs/heads/main\n");
	const victim = dir("victim-fake");
	writeFileSync(join(victim, ".git"), `gitdir: ${fake}\n`);
	expectUntrusted(victim, victim);
});

test("a .git symlink is not trusted", () => {
	const other = repo("other-link");
	const victim = dir("victim-link");
	symlinkSync(join(other, ".git"), join(victim, ".git"));
	expectUntrusted(victim, victim);
});

test("outside a repository common is empty and nothing is trusted", () => {
	const d = dir("none");
	const { paths } = run(d);
	expect(paths.common).toBe("");
	expect(paths.gitDir).toBe("");
	expect(paths.trusted).toBe(false);
	expect(paths.worktrees).toEqual([]);
	expect(paths.modules).toEqual([]);
});

test("GIT_DIR from the caller does not change the result", () => {
	const a = repo("env-a");
	const b = repo("env-b");
	const leak = { GIT_DIR: join(b, ".git"), GIT_COMMON_DIR: join(b, ".git"), GIT_WORK_TREE: b };
	expect(run(a, leak).paths).toEqual(run(a).paths);

	const wt = join(dir("env-wt-parent"), "wt");
	git(a, "worktree", "add", "-q", "-b", "feat", wt);
	expect(run(wt, leak).paths).toEqual(run(wt).paths);

	const none = dir("env-none");
	expect(run(none, leak).paths).toEqual(run(none).paths);
	expect(run(none, leak).paths.common).toBe("");
});

function render(paths: Paths): { allowWrite: string[]; denyWrite: string[]; denyRead: string[] } {
	const r = Bun.spawnSync(
		["jq", "-n", "--arg", "tmp", "/tmp", "--argjson", "git", JSON.stringify(paths), "--arg", "uid", "501", "-f", TEMPLATE],
		{ env: baseEnv },
	);
	if (r.exitCode !== 0) throw new Error(r.stderr.toString());
	return JSON.parse(r.stdout.toString()).filesystem;
}

function expectNoBrokenPaths(fs: ReturnType<typeof render>) {
	for (const p of [...fs.allowWrite, ...fs.denyWrite, ...fs.denyRead]) {
		expect(p).not.toBe("");
		expect(p.startsWith("/hooks")).toBe(false);
		expect(p.startsWith("/config")).toBe(false);
	}
}

test("the template grants the common dir only when trusted, and denies its hooks and pointers always", () => {
	const r = repo("render");
	const trusted = run(r).paths;
	const fsTrusted = render(trusted);
	expect(fsTrusted.allowWrite).toContain(trusted.common);
	expect(fsTrusted.denyWrite).toContain(`${trusted.common}/hooks`);
	expect(fsTrusted.denyWrite).toContain(`${trusted.common}/config`);
	expect(fsTrusted.denyWrite).toContain(`${trusted.common}/commondir`);
	expectNoBrokenPaths(fsTrusted);

	const other = repo("render-other");
	const victim = dir("render-victim");
	writeFileSync(join(victim, ".git"), `gitdir: ${join(other, ".git")}\n`);
	const untrusted = run(victim).paths;
	const fsUntrusted = render(untrusted);
	expect(untrusted.trusted).toBe(false);
	expect(fsUntrusted.allowWrite).not.toContain(untrusted.common);
	expect(fsUntrusted.denyWrite).toContain(`${untrusted.common}/hooks`);
	expect(fsUntrusted.denyWrite).toContain(`${untrusted.common}/config`);
	expect(fsUntrusted.denyWrite).toContain(`${untrusted.common}/commondir`);
	expect(fsUntrusted.denyWrite).toContain(join(victim, ".git"));
	expectNoBrokenPaths(fsUntrusted);

	const none = run(dir("render-none")).paths;
	const fsNone = render(none);
	expect(none.common).toBe("");
	expectNoBrokenPaths(fsNone);
	expect(fsNone.allowWrite).not.toContain("");
});

bunTest("the template denies every pointer file under each path it is given", () => {
	const paths: Paths = {
		common: "/c/.git",
		gitDir: "/g/.git",
		trusted: true,
		dotGits: ["/d/sub/.git"],
		worktrees: ["/c/.git/worktrees/w"],
		modules: ["/c/.git/modules/m"],
	};
	const pointers = ["commondir", "gitdir", "config.worktree"];
	const under = (dir: string, names: string[]) => names.map((n) => `${dir}/${n}`);
	const expected = [
		...paths.dotGits,
		...under(paths.gitDir, pointers),
		...under(paths.common, [...pointers, "branches", "remotes", "hooks", "config"]),
		...under(paths.common, pointers.map((p) => `worktrees/*/${p}`)),
		...under(paths.worktrees[0], pointers),
		...under(paths.modules[0], [...pointers, "config", "hooks", "branches", "remotes"]),
		...under("~/**/.git", pointers),
	];
	const denied = render(paths).denyWrite;
	for (const p of expected) expect(denied, p).toContain(p);
});
