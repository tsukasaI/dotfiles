import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FACTORY = resolve(import.meta.dir, "..", "pi-factory");

describe("pi-factory host mode", () => {
	let tmp: string;
	beforeAll(() => {
		tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-factory-")));
	});
	afterAll(() => rmSync(tmp, { recursive: true, force: true }));

	const run = (args: string[], extra: Record<string, string> = {}) => {
		const r = Bun.spawnSync(["bash", FACTORY, ...args], {
			cwd: tmp,
			env: { HOME: tmp, USER: "testuser", PATH: process.env.PATH ?? "", ...extra },
		});
		return { code: r.exitCode, stderr: r.stderr.toString() };
	};

	for (const args of [["--agent-dir", "x"], ["--agent-dir=x"], ["--api-key=k"], ["--api-key", "k"], ["--provider", "p"]]) {
		test(`refuses ${args.join(" ")}`, () => {
			const r = run(args);
			expect(r.code).toBe(1);
			expect(r.stderr.startsWith("pi-factory:")).toBe(true);
			expect(r.stderr).toContain("refusing");
		});
	}

	test("a ~/ PI_CODING_AGENT_DIR is checked under HOME", () => {
		mkdirSync(join(tmp, "x"), { recursive: true });
		writeFileSync(join(tmp, "x", "auth.json"), '{"a":1}');
		const r = run([], { PI_CODING_AGENT_DIR: "~/x" });
		expect(r.code).toBe(1);
		expect(r.stderr.startsWith("pi-factory:")).toBe(true);
		expect(r.stderr).toContain(join(tmp, "x", "auth.json"));
	});

	test("a relative PI_CODING_AGENT_DIR is checked under the cwd", () => {
		mkdirSync(join(tmp, "rel"), { recursive: true });
		writeFileSync(join(tmp, "rel", "auth.json"), '{"a":1}');
		const r = run([], { PI_CODING_AGENT_DIR: "rel" });
		expect(r.code).toBe(1);
		expect(r.stderr.startsWith("pi-factory:")).toBe(true);
		expect(r.stderr).toContain(join(tmp, "rel", "auth.json"));
	});
});
