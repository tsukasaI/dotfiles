import { expect, test as bunTest } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../nix-darwin/sandbox-tmpdir.sh");

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-tmpdir-")));

const path = [process.env.GNU_COREUTILS_BIN, process.env.PATH].filter(Boolean).join(":");
const baseEnv = { PATH: path, HOME: ROOT };

const gnuRealpath = Bun.spawnSync(["realpath", "-m", "/"], { env: baseEnv }).exitCode === 0;
if (!gnuRealpath && !process.env.CI) console.warn("sandbox-tmpdir tests skipped: no GNU realpath on PATH (set GNU_COREUTILS_BIN)");
const test = gnuRealpath || process.env.CI ? bunTest : bunTest.skip;
const darwin = process.platform === "darwin";
const darwinTest = darwin ? test : bunTest.skip;

let counter = 0;
function dir(name: string): string {
	const d = join(ROOT, `${counter++}-${name}`);
	mkdirSync(d, { recursive: true });
	return d;
}

function run(env: Record<string, string>): { exitCode: number; stdout: string; stderr: string } {
	const r = Bun.spawnSync(["bash", SCRIPT], { cwd: ROOT, env: { ...baseEnv, ...env } });
	return { exitCode: r.exitCode ?? -1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function accepts(given: string, resolved: string) {
	const r = run({ TMPDIR: given });
	expect(r.stderr).toBe("");
	expect(r.exitCode).toBe(0);
	expect(r.stdout.trim()).toBe(resolved);
}

function refuses(given: string) {
	const r = run({ TMPDIR: given });
	expect(r.exitCode).not.toBe(0);
	expect(r.stdout).toBe("");
	expect(r.stderr).toContain("sandbox-tmpdir: TMPDIR ");
}

test("accepts a real directory", () => {
	const d = dir("real");
	accepts(d, d);
});

test("accepts a trailing slash", () => {
	const d = dir("slash");
	accepts(`${d}/`, d);
});

test("accepts a doubled slash", () => {
	const d = dir("double");
	accepts(`${ROOT}//${d.slice(ROOT.length + 1)}`, d);
});

test("accepts a name with a space", () => {
	const d = dir("a space");
	accepts(d, d);
});

darwinTest("prints the /private form of a directory given through /tmp", () => {
	accepts("/tmp", "/private/tmp");
});

darwinTest("prints the /private form of a directory given through /var", () => {
	accepts("/var/tmp", "/private/var/tmp");
});

darwinTest("an unset TMPDIR uses the per-user temp directory", () => {
	const expected = realpathSync(Bun.spawnSync(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"]).stdout.toString().trim());
	accepts("", expected);
	const r = Bun.spawnSync(["bash", SCRIPT], { cwd: ROOT, env: baseEnv });
	expect(r.exitCode).toBe(0);
	expect(r.stdout.toString().trim()).toBe(expected);
});

test("refuses a TMPDIR whose last component is a symlink", () => {
	const target = dir("target");
	const link = join(dir("last"), "link");
	symlinkSync(target, link);
	refuses(link);
});

test("refuses a TMPDIR with a symlink in the middle", () => {
	const target = dir("target");
	mkdirSync(join(target, "sub"));
	const link = join(dir("middle"), "link");
	symlinkSync(target, link);
	refuses(join(link, "sub"));
});

const underTmp = tmpdir().startsWith("/tmp/") || tmpdir().startsWith("/private/tmp/");
(darwin && underTmp ? test : bunTest.skip)("refuses a symlink whose path is spelled through /tmp", () => {
	const target = dir("target");
	const link = join(dir("viatmp"), "link");
	symlinkSync(target, link);
	refuses(link.replace(/^\/private/, ""));
});

test("refuses a link followed by .. when the link target has another parent", () => {
	const target = join(dir("far"), "inner");
	mkdirSync(target);
	const link = join(dir("near"), "link");
	symlinkSync(target, link);
	refuses(`${link}/..`);
});

test("refuses a relative path", () => {
	refuses(dir("rel").slice(ROOT.length + 1));
});

test("refuses a missing path", () => {
	refuses(join(dir("missing"), "nope"));
});

test("refuses a regular file", () => {
	const f = join(dir("file"), "f");
	writeFileSync(f, "");
	refuses(f);
});

test("refuses a path containing a newline", () => {
	const d = join(ROOT, `${counter++}-new\nline`);
	mkdirSync(d);
	refuses(d);
});
