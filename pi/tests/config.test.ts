import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PI = resolve(import.meta.dir, "..");
const json = (path: string) => JSON.parse(readFileSync(join(PI, path), "utf8"));

describe("settings.json follows new model releases", () => {
	const settings = json("settings.json");
	test("no defaultModel: it takes one exact ID and overrides the enabledModels order", () => {
		expect(settings).not.toHaveProperty("defaultModel");
	});
	test("enabledModels holds aliases, Opus first because the first entry is the default", () => {
		expect(settings.enabledModels[0]).toBe("anthropic/opus");
		for (const model of settings.enabledModels) expect(model).toMatch(/^anthropic\/[a-z]+$/);
	});
});

test("flat-dark leaves user message and tool backgrounds unset: Ghostty shows any explicit one as an opaque band", () => {
	const { colors } = json("themes/flat-dark.json");
	for (const key of ["userMessageBg", "toolPendingBg", "toolSuccessBg", "toolErrorBg"]) expect(colors[key]).toBe("");
});

describe("create-auth.sh", () => {
	let tmp: string;
	beforeAll(() => {
		tmp = realpathSync(mkdtempSync(join(tmpdir(), "create-auth-")));
	});
	afterAll(() => rmSync(tmp, { recursive: true, force: true }));

	const setup = (name: string) => {
		const home = join(tmp, name);
		const agent = join(home, ".pi", "agent");
		return { home, agent, file: join(agent, "auth.json") };
	};
	const run = (home: string, user = "testuser", path = process.env.PATH ?? "") => {
		const r = Bun.spawnSync(["/bin/bash", join(PI, "create-auth.sh")], { env: { HOME: home, USER: user, PATH: path } });
		return { code: r.exitCode, stderr: r.stderr.toString() };
	};

	test("writes a private file that names the Keychain command, not a key", () => {
		const { home, file } = setup("fresh");
		expect(run(home).code).toBe(0);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
			anthropic: { type: "api_key", key: "!/usr/bin/security find-generic-password -a testuser -s claude-factory -w" },
		});
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});
	test("never overwrites an existing file, and says what to do with pi's empty one", () => {
		const { home, agent, file } = setup("existing");
		mkdirSync(agent, { recursive: true });
		writeFileSync(file, "{}");
		const r = run(home);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("holds only {}");
		expect(readFileSync(file, "utf8")).toBe("{}");
	});
	test("does not write through a dangling symlink", () => {
		const { home, agent, file } = setup("dangling");
		const target = join(tmp, "elsewhere.json");
		mkdirSync(agent, { recursive: true });
		symlinkSync(target, file);
		expect(run(home).code).toBe(1);
		expect(lstatSync(file).isSymbolicLink()).toBe(true);
		expect(existsSync(target)).toBe(false);
	});
	test("leaves no file behind when jq fails, so a retry is not refused", () => {
		const { home, file } = setup("nojq");
		const bin = join(tmp, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "jq"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		expect(run(home, "testuser", `${bin}:${process.env.PATH ?? ""}`).code).not.toBe(0);
		expect(existsSync(file)).toBe(false);
	});
	test("refuses a USER that could add to the command pi runs through a shell", () => {
		const { home, file } = setup("user");
		expect(run(home, "a; b").code).toBe(1);
		expect(existsSync(file)).toBe(false);
	});
});
