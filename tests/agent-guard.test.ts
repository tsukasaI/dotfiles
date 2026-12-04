import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const GUARD = resolve(import.meta.dir, "../git/agent-guard");

function repo(branch: string, origin?: string): string {
	const dir = mkdtempSync(join(tmpdir(), "agent-guard-"));
	const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "" } });
	git("init", "-q", "-b", branch);
	if (origin !== undefined) git("remote", "add", "origin", origin);
	return dir;
}

function run(dir: string, env: Record<string, string>, ...args: string[]): { code: number; stderr: string } {
	const r = Bun.spawnSync(["sh", GUARD, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", ...env } });
	return { code: r.exitCode, stderr: r.stderr.toString() };
}

function message(dir: string, text: string): string {
	const file = join(dir, "MSG");
	writeFileSync(file, text);
	return file;
}

const AGENT = { CLAUDECODE: "1" };
const APP = "git@github.com:tsukasaI/app.git";

test("an agent's message must be Conventional Commits and English", () => {
	const dir = repo("feat/x", APP);
	expect(run(dir, AGENT, "commit-msg", message(dir, "feat(git): add guard\n\nintent(git): x\n")).code).toBe(0);
	expect(run(dir, AGENT, "commit-msg", message(dir, "fix!: drop flag\n")).code).toBe(0);
	expect(run(dir, AGENT, "commit-msg", message(dir, "Add guard\n")).stderr).toContain("Conventional");
	expect(run(dir, AGENT, "commit-msg", message(dir, "feat: ガードを追加\n")).stderr).toContain("Japanese");
	expect(run(dir, AGENT, "commit-msg", message(dir, "feat: add guard\n\n背景: なし\n")).stderr).toContain("Japanese");
	expect(run(dir, AGENT, "commit-msg", message(dir, "# comment\nfeat: add guard\n")).code).toBe(0);
});

test("subjects git writes itself pass", () => {
	const dir = repo("feat/x", APP);
	for (const subject of ["Merge branch 'x'", 'Revert "feat: x"', "fixup! feat: x", "squash! feat: x"]) {
		expect(run(dir, AGENT, "commit-msg", message(dir, `${subject}\n`)).code, subject).toBe(0);
	}
});

test("pi is checked like Claude Code; a human commit is not", () => {
	const dir = repo("main", APP);
	expect(run(dir, { PI_AGENT: "1" }, "pre-commit").code).toBe(1);
	expect(run(dir, {}, "pre-commit").code).toBe(0);
	expect(run(dir, {}, "commit-msg", message(dir, "更新\n")).code).toBe(0);
});

test("main is refused except in dotfiles and ops", () => {
	expect(run(repo("main", APP), AGENT, "pre-commit").stderr).toContain("branch + PR");
	expect(run(repo("master", APP), AGENT, "pre-commit").code).toBe(1);
	expect(run(repo("feat/x", APP), AGENT, "pre-commit").code).toBe(0);
	expect(run(repo("main", "git@github.com:tsukasaI/dotfiles.git"), AGENT, "pre-commit").code).toBe(0);
	expect(run(repo("main", "https://github.com/tsukasaI/ops"), AGENT, "pre-commit").code).toBe(0);
	expect(run(repo("main", "git@github.com:tsukasaI/dotfiles-fork.git"), AGENT, "pre-commit").code).toBe(1);
});

test("a repo without an origin is not checked", () => {
	const dir = repo("main");
	expect(run(dir, AGENT, "pre-commit").code).toBe(0);
	expect(run(dir, AGENT, "commit-msg", message(dir, "init\n")).code).toBe(0);
});

test("the gitconfig wiring runs the guard on a real commit", () => {
	const dir = repo("main", APP);
	const r = Bun.spawnSync(
		["git", "-c", `hook.g.event=pre-commit`, "-c", `hook.g.command=sh ${GUARD} pre-commit`, "-c", "commit.gpgsign=false",
			"-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "feat: x"],
		{ cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, ...AGENT } },
	);
	expect(r.exitCode).not.toBe(0);
	expect(r.stderr.toString()).toContain("branch + PR");
});
