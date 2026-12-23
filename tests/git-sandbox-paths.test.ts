import { expect, test as bunTest } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
	denyCommons: string[];
	denyGitDirs: string[];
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

function runFail(cwd: string, extraEnv: Record<string, string> = {}): { exitCode: number; stdout: string; stderr: string } {
	const r = Bun.spawnSync(["bash", SCRIPT], { cwd, env: { ...baseEnv, ...extraEnv } });
	return { exitCode: r.exitCode ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function expectStops(cwd: string, culprit: string, extraEnv: Record<string, string> = {}) {
	const r = runFail(cwd, extraEnv);
	expect(r.exitCode).not.toBe(0);
	expect(r.stdout).toBe("");
	expect(r.stderr).toContain(culprit);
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

test("GIT_DIR from the caller does not change what is granted, and its repository is denied", () => {
	const a = repo("env-a");
	const b = repo("env-b");
	const leak = { GIT_DIR: join(b, ".git"), GIT_COMMON_DIR: join(b, ".git"), GIT_WORK_TREE: b };
	const plain = run(a).paths;
	const leaked = run(a, leak).paths;
	expect({ ...leaked, denyCommons: [] }).toEqual({ ...plain, denyCommons: [] });
	expect(norm(leaked.denyCommons)).toEqual([real(join(b, ".git"))]);

	const wt = join(dir("env-wt-parent"), "wt");
	git(a, "worktree", "add", "-q", "-b", "feat", wt);
	const own = { GIT_DIR: join(a, ".git", "worktrees", "wt") };
	expect(run(wt, own).paths).toEqual(run(wt).paths);
	const wtLeaked = run(wt, leak).paths;
	expect({ ...wtLeaked, denyCommons: [] }).toEqual({ ...run(wt).paths, denyCommons: [] });
	expect(norm(wtLeaked.denyCommons)).toContain(real(join(b, ".git")));

	const none = dir("env-none");
	const noneLeaked = run(none, leak).paths;
	expect(noneLeaked.common).toBe("");
	expect(noneLeaked.trusted).toBe(false);
	expect(norm(noneLeaked.denyCommons)).toEqual([real(join(b, ".git"))]);
});

test("a submodule stays trusted after sparse-checkout moves core.worktree to config.worktree", () => {
	const lib = repo("sparse-lib");
	mkdirSync(join(lib, "x"));
	writeFileSync(join(lib, "x", "f"), "1");
	git(lib, "add", "x/f");
	git(lib, "commit", "-q", "-m", "x");
	const sup = repo("sparse-super");
	git(sup, "submodule", "add", "-q", lib, "sub");
	git(sup, "commit", "-q", "-m", "add sub");
	git(join(sup, "sub"), "sparse-checkout", "set", "x");
	const modules = join(sup, ".git", "modules", "sub");
	expectTrusted(join(sup, "sub"), modules);
	const top = expectTrusted(sup, join(sup, ".git"));
	expect(norm(top.dotGits)).toContain(real(join(sup, "sub", ".git")));
});

test("a nested .git directory does not hide the repository above it", () => {
	const a = repo("nested-a");
	const deep = join(a, "sub", "deep");
	mkdirSync(deep, { recursive: true });
	mkdirSync(join(a, "sub", ".git"));
	const wt = join(dir("nested-wt-parent"), "wt");
	git(a, "worktree", "add", "-q", "-b", "feat", wt);
	const lib = repo("nested-lib");
	git(a, "submodule", "add", "-q", lib, "msub");
	git(a, "commit", "-q", "-m", "add msub");
	const { paths } = run(deep);
	expect(paths.common).toBe(join(a, "sub", ".git"));
	expect(norm(paths.denyCommons)).toEqual([real(join(a, ".git"))]);
	expect(norm(paths.worktrees)).toEqual([real(join(a, ".git", "worktrees", "wt"))]);
	expect(norm(paths.modules)).toEqual([real(join(a, ".git", "modules", "msub"))]);
	expect(norm(paths.dotGits)).toContain(real(join(wt, ".git")));
	expect(norm(paths.dotGits)).toContain(real(join(a, "msub", ".git")));
	const fs = render(paths);
	expect(fs.denyWrite).toContain(`${paths.denyCommons[0]}/config`);
	expect(fs.denyWrite).toContain(`${paths.denyCommons[0]}/hooks`);
	expect(fs.allowWrite).not.toContain(paths.denyCommons[0]);
});

test("a relative GIT_DIR is resolved against the cwd and denied", () => {
	const a = repo("rel-a");
	const b = repo("rel-b");
	const { paths } = run(a, { GIT_DIR: relative(a, join(b, ".git")) });
	expect(norm(paths.denyCommons)).toEqual([real(join(b, ".git"))]);
});

test("config.worktree is ignored while extensions.worktreeConfig is off", () => {
	const lib = repo("wtcfg-lib");
	const sup = repo("wtcfg-super");
	git(sup, "submodule", "add", "-q", lib, "sub");
	git(sup, "commit", "-q", "-m", "add sub");
	const modules = join(sup, ".git", "modules", "sub");
	writeFileSync(join(modules, "config.worktree"), "[core]\n\tworktree = /nonexistent\n");
	expectTrusted(join(sup, "sub"), modules);
	expect(norm(expectTrusted(sup, join(sup, ".git")).dotGits)).toContain(real(join(sup, "sub", ".git")));
});

test("a worktree record naming another file in the cwd is not trusted", () => {
	const r = repo("record-main");
	const wt = join(dir("record-wt-parent"), "wt");
	git(r, "worktree", "add", "-q", "-b", "feat", wt);
	writeFileSync(join(r, ".git", "worktrees", "wt", "gitdir"), `${join(wt, "other")}\n`);
	expectUntrusted(wt, wt);
});

test("denyCommons does not list the common dir again, however it is spelled", () => {
	const a = repo("dedupe");
	const wt = join(dir("dedupe-wt-parent"), "wt");
	git(a, "worktree", "add", "-q", "-b", "feat", wt);
	const link = join(dir("dedupe-link"), "alias");
	symlinkSync(join(a, ".git"), link);
	const { paths } = run(wt, { GIT_DIR: link });
	expect(paths.denyCommons).toEqual([]);
});

test("a GIT_DIR with another name is denied, alone and inside an outer repository", () => {
	for (const outer of [false, true]) {
		const base = `env-cfg-${outer ? "outer" : "alone"}`;
		const parent = outer ? repo(base) : dir(base);
		const w = join(parent, "w");
		mkdirSync(w);
		git(w, "init", "-q", "--bare", ".cfg");
		const { paths } = run(w, { GIT_DIR: join(w, ".cfg"), GIT_WORK_TREE: w });
		expect(paths.common).toBe(outer ? join(parent, ".git") : "");
		expect(norm(paths.denyCommons)).toEqual([real(join(w, ".cfg"))]);
		const fs = render(paths);
		expect(fs.denyWrite).toContain(`${paths.denyCommons[0]}/config`);
		expect(fs.denyWrite).toContain(`${paths.denyCommons[0]}/hooks`);
		expect(fs.allowWrite).not.toContain(paths.denyCommons[0]);
	}
});

test("a GIT_DIR that cannot be resolved stops the script", () => {
	const a = repo("env-broken");
	expectStops(a, "missing-gitdir", { GIT_DIR: join(a, "missing-gitdir") });
	const w = dir("env-broken-head");
	git(w, "init", "-q", "--bare", ".cfg");
	rmSync(join(w, ".cfg", "HEAD"));
	expectStops(w, ".cfg", { GIT_DIR: join(w, ".cfg") });
});

for (const kind of ["file", "symlink"]) {
	for (const outer of [false, true]) {
		test(`a ${kind} .git that cannot be resolved stops the script${outer ? ", inside an outer repository" : ""}`, () => {
			const base = `unresolvable-${kind}-${outer ? "outer" : "alone"}`;
			const parent = outer ? repo(base) : dir(base);
			const proj = join(parent, "proj");
			mkdirSync(proj);
			git(proj, "init", "-q", "--bare", ".bare");
			if (kind === "file") writeFileSync(join(proj, ".git"), "gitdir: ./.bare\n");
			else symlinkSync(".bare", join(proj, ".git"));
			expect(run(proj).paths.common).not.toBe("");
			rmSync(join(proj, ".bare", "HEAD"));
			expectStops(proj, join(proj, ".git"));
		});
	}
}

test("an unresolvable .git above a healthy repository stops the script", () => {
	const proj = join(dir("unresolvable-above"), "proj");
	mkdirSync(proj);
	git(proj, "init", "-q", "--bare", ".bare");
	writeFileSync(join(proj, ".git"), "gitdir: ./.bare\n");
	rmSync(join(proj, ".bare", "HEAD"));
	const inner = join(proj, "inner");
	mkdirSync(inner);
	git(inner, "init", "-q");
	expectStops(inner, join(proj, ".git"));
});

test("a .git file that is a hard link to another repository's .git file is not trusted", () => {
	const other = repo("hardlink-other");
	const w = join(dir("hardlink-wt-parent"), "w");
	git(other, "worktree", "add", "-q", "-b", "feat", w);
	const victim = dir("hardlink-victim");
	linkSync(join(w, ".git"), join(victim, ".git"));
	expectUntrusted(victim, victim);
});

const caseProbe = dir("case-probe");
mkdirSync(join(caseProbe, "Probe"));
const caseInsensitive = existsSync(join(caseProbe, "probe"));
const caseTest = gnuRealpath || process.env.CI ? (caseInsensitive ? bunTest : bunTest.skip) : bunTest.skip;

caseTest("a worktree is trusted when the cwd differs from its record only in case", () => {
	const r = repo("case-main");
	const parent = dir("case-wt-parent");
	git(r, "worktree", "add", "-q", "-b", "feat", join(parent, "Foo"));
	const lower = join(parent, "foo");
	const { paths, stderr } = run(lower, { PWD: lower });
	expect(paths.trusted).toBe(true);
	expect(stderr).not.toContain(WARNING);
});

caseTest("the common dir is printed as it is named on disk, not as the .git file spells it", () => {
	const r = repo("case-common");
	const wt = join(dir("case-common-parent"), "wt");
	git(r, "worktree", "add", "-q", "-b", "feat", wt);
	const misspelled = join(dirname(r), basename(r).toUpperCase(), ".git", "worktrees", "wt");
	writeFileSync(join(wt, ".git"), `gitdir: ${misspelled}\n`);
	const { paths } = run(wt);
	expect(paths.trusted).toBe(true);
	expect(paths.common).toBe(join(r, ".git"));
});

const POINTERS = ["commondir", "gitdir", "config.worktree"];

function replacedWorktree(name: string): { outer: string; foo: string } {
	const outer = repo(name);
	const foo = join(outer, "foo");
	git(outer, "worktree", "add", "-q", "-b", "gone", foo);
	rmSync(foo, { recursive: true });
	mkdirSync(foo);
	git(foo, "init", "-q");
	git(foo, "commit", "-q", "--allow-empty", "-m", "init");
	return { outer, foo };
}

test("a linked worktree of a submodule is denied from the superproject", () => {
	const lib = repo("subwt-lib");
	const r = repo("subwt-super");
	git(r, "submodule", "add", "-q", lib, "sub");
	git(r, "commit", "-q", "-m", "add sub");
	const wt = join(dir("subwt-parent"), "swt");
	git(join(r, "sub"), "worktree", "add", "-q", "-b", "feat", wt);
	const admin = join(r, ".git", "modules", "sub", "worktrees", "swt");
	const { paths } = run(r);
	expect(norm(paths.worktrees)).toContain(real(admin));
	expect(norm(paths.dotGits)).toContain(real(join(wt, ".git")));
	const denied = render(paths).denyWrite;
	for (const n of POINTERS) expect(denied).toContain(`${paths.worktrees.find((w) => real(w) === real(admin))}/${n}`);
});

test("a directory .git where a worktree was is the trusted common, and denied from the repository above", () => {
	const { outer, foo } = replacedWorktree("replaced");
	const live = join(dir("replaced-live-parent"), "live");
	git(outer, "worktree", "add", "-q", "-b", "live", live);

	const inner = run(foo);
	expect(inner.paths.trusted).toBe(true);
	expect(norm(inner.paths.dotGits)).not.toContain(real(join(foo, ".git")));
	expect(norm(inner.paths.denyCommons)).not.toContain(real(join(foo, ".git")));
	const innerDenied = render(inner.paths).denyWrite;
	expect(innerDenied).not.toContain(join(foo, ".git"));
	expect(innerDenied).toContain(join(foo, ".git", "config"));

	const { paths } = run(outer);
	expect(norm(paths.denyCommons)).toContain(real(join(foo, ".git")));
	expect(norm(paths.dotGits)).not.toContain(real(join(foo, ".git")));
	expect(norm(paths.dotGits)).toContain(real(join(live, ".git")));
	const denied = render(paths).denyWrite;
	expect(denied).toContain(join(foo, ".git", "config"));
	expect(denied).toContain(join(foo, ".git", "hooks"));
});

test("a record that reaches a replaced worktree through a symlink does not hide its real path", () => {
	const { outer, foo } = replacedWorktree("replaced-alias");
	const link = join(dir("replaced-alias-link"), "link");
	symlinkSync(foo, link);
	const planted = join(outer, ".git", "worktrees", "aaa");
	mkdirSync(planted);
	writeFileSync(join(planted, "gitdir"), `${join(link, ".git")}\n`);
	const { paths } = run(outer);
	expect(paths.denyCommons).toEqual([join(foo, ".git")]);
	expect(render(paths).denyWrite).toContain(join(foo, ".git", "config"));
});

test("a symlinked GIT_DIR is denied by its real path", () => {
	const other = repo("hand-alias-other");
	const hand = dir("hand-alias");
	const gd = join(hand, "gd");
	mkdirSync(gd);
	writeFileSync(join(gd, "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(gd, "commondir"), `${join(other, ".git")}\n`);
	const link = join(dir("hand-alias-link"), "link");
	symlinkSync(hand, link);
	expect(run(hand, { GIT_DIR: join(link, "gd") }).paths.denyGitDirs).toEqual([gd]);
});

test("the worktrees of a repository that replaced a worktree are listed from the outer repository", () => {
	const { outer, foo } = replacedWorktree("replaced-transitive");
	const w = join(dir("replaced-transitive-parent"), "w");
	git(foo, "worktree", "add", "-q", "-b", "feat", w);
	const { paths } = run(outer);
	expect(norm(paths.worktrees)).toContain(real(join(foo, ".git", "worktrees", "w")));
});

test("a plain clone where a submodule was is trusted, with no deny on its .git itself", () => {
	const lib = repo("replaced-sub-lib");
	const sup = repo("replaced-sub-super");
	git(sup, "submodule", "add", "-q", lib, "sub");
	git(sup, "commit", "-q", "-m", "add sub");
	const sub = join(sup, "sub");
	rmSync(sub, { recursive: true });
	mkdirSync(sub);
	git(sub, "init", "-q");
	git(sub, "commit", "-q", "--allow-empty", "-m", "init");
	const { paths } = run(sub);
	expect(paths.trusted).toBe(true);
	expect(norm(paths.dotGits)).not.toContain(real(join(sub, ".git")));
	expect(norm(paths.denyCommons)).not.toContain(real(join(sub, ".git")));
});

test("a relative or unresolvable GIT_DIR names itself and the cwd in the error", () => {
	const r = repo("env-rel-stop");
	const sub = join(r, "a");
	mkdirSync(sub);
	const relative = runFail(sub, { GIT_DIR: ".git" });
	expect(relative.exitCode).not.toBe(0);
	expect(relative.stderr).toContain("GIT_DIR=.git");
	expect(relative.stderr).toContain(real(sub));
	const missing = join(r, "missing-gitdir");
	expectStops(r, `GIT_DIR=${missing}`, { GIT_DIR: missing });
});

test("a git dir reached through GIT_DIR or an outer .git file is denied with its pointers", () => {
	const other = repo("hand-other");
	const hand = dir("hand");
	const gd = join(hand, "gd");
	mkdirSync(gd);
	writeFileSync(join(gd, "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(gd, "commondir"), `${join(other, ".git")}\n`);
	const { paths } = run(hand, { GIT_DIR: gd });
	expect(norm(paths.denyGitDirs)).toContain(real(gd));
	expect(norm(paths.denyCommons)).toContain(real(join(other, ".git")));
	const denied = render(paths).denyWrite;
	for (const n of POINTERS) expect(denied).toContain(`${paths.denyGitDirs.find((d) => real(d) === real(gd))}/${n}`);

	const parent = dir("hand-parent");
	writeFileSync(join(parent, ".git"), `gitdir: ${gd}\n`);
	const inner = join(parent, "inner");
	mkdirSync(inner);
	git(inner, "init", "-q");
	expect(norm(run(inner).paths.denyGitDirs)).toContain(real(gd));

	const plain = repo("hand-plain");
	expect(run(plain, { GIT_DIR: join(plain, ".git") }).paths.denyGitDirs).toEqual([]);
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

bunTest("the template denies worktree records under any repository below home", () => {
	const none: Paths = { common: "", gitDir: "", trusted: false, denyCommons: [], denyGitDirs: [], dotGits: [], worktrees: [], modules: [] };
	const denied = render(none).denyWrite;
	for (const n of ["gitdir", "commondir", "config.worktree"]) expect(denied).toContain(`~/**/.git/worktrees/*/${n}`);
});

bunTest("the template denies submodule git dirs under any repository below home", () => {
	const none: Paths = { common: "", gitDir: "", trusted: false, denyCommons: [], denyGitDirs: [], dotGits: [], worktrees: [], modules: [] };
	const denied = render(none).denyWrite;
	for (const n of ["config", "hooks", "commondir", "gitdir", "config.worktree"]) {
		expect(denied).toContain(`~/**/.git/modules/**/${n}`);
		expect(denied).toContain(`~/**/.git/worktrees/*/modules/**/${n}`);
	}
	for (const n of ["branches", "remotes"]) {
		expect(denied).toContain(`~/**/.git/${n}`);
		expect(denied).not.toContain(`~/**/.git/modules/**/${n}`);
		expect(denied).not.toContain(`~/**/.git/worktrees/*/modules/**/${n}`);
	}
});

bunTest("the template denies every pointer file under each path it is given", () => {
	const paths: Paths = {
		common: "/c/.git",
		gitDir: "/g/.git",
		trusted: true,
		denyCommons: ["/o/.git"],
		denyGitDirs: ["/gd/x"],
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
		...under(paths.denyCommons[0], [...pointers, "branches", "remotes", "hooks", "config"]),
		...under(paths.denyCommons[0], pointers.map((p) => `worktrees/*/${p}`)),
		...under(paths.worktrees[0], pointers),
		...under(paths.denyGitDirs[0], pointers),
		...under(paths.modules[0], [...pointers, "config", "hooks", "branches", "remotes"]),
		...under(paths.modules[0], pointers.map((p) => `worktrees/*/${p}`)),
		...under("~/**/.git", [...pointers, "branches", "remotes"]),
		...under("~/**/.git/modules/**", [...pointers, "config", "hooks"]),
		...under("~/**/.git", pointers.map((p) => `worktrees/*/${p}`)),
	];
	const denied = render(paths).denyWrite;
	for (const p of expected) expect(denied, p).toContain(p);
});
