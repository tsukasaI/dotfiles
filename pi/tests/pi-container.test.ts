import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LAUNCHER = resolve(import.meta.dir, "..", "pi-container");

describe("pi-container refusals", () => {
	let tmp: string;
	let bin: string;
	let home: string;
	let calls: string;

	beforeAll(() => {
		tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-container-")));
		bin = join(tmp, "bin");
		home = join(tmp, "home");
		calls = join(tmp, "calls");
		mkdirSync(bin);
		mkdirSync(home);
		writeFileSync(join(bin, "pi"), "#!/bin/sh\necho 1.10.0\n");
		writeFileSync(
			join(bin, "container"),
			`#!/bin/sh\necho "$*" >> "${calls}"\nif [ "$1 $2" = "image inspect" ]; then exit "\${IMAGE_RC:-0}"; fi\nexit 0\n`,
		);
		chmodSync(join(bin, "pi"), 0o755);
		chmodSync(join(bin, "container"), 0o755);
	});
	afterAll(() => rmSync(tmp, { recursive: true, force: true }));

	const run = (args: string[], cwd: string, extra: Record<string, string> = {}) => {
		rmSync(calls, { force: true });
		const r = Bun.spawnSync([LAUNCHER, ...args], {
			cwd,
			env: { HOME: home, USER: "testuser", PATH: `${bin}:${process.env.PATH ?? ""}`, ...extra },
		});
		const seen = existsSync(calls) ? readFileSync(calls, "utf8").split("\n") : [];
		return { code: r.exitCode, stderr: r.stderr.toString(), ranContainer: seen.some((l) => l.startsWith("run ")) };
	};

	for (const rw of [[], ["--rw"]]) {
		const label = rw.length > 0 ? " with --rw" : "";
		const refused = (r: ReturnType<typeof run>, message: string) => {
			expect(r.code).toBe(1);
			expect(r.stderr.startsWith("pi-container:")).toBe(true);
			expect(r.stderr).toContain(message);
			expect(r.ranContainer).toBe(false);
		};

		test(`refuses /${label}`, () => {
			refused(run(rw, "/"), "refusing to mount");
		});
		test(`refuses $HOME${label}`, () => {
			refused(run(rw, home), "refusing to mount");
		});
		test(`refuses the parent of $HOME${label}`, () => {
			refused(run(rw, tmp), "refusing to mount");
		});
		test(`refuses a symlink to $HOME${label}`, () => {
			const link = join(tmp, `link${rw.length}`);
			symlinkSync(home, link);
			refused(run(rw, link, { PWD: link }), "refusing to mount");
		});
		test(`refuses a path containing a colon${label}`, () => {
			const dir = join(tmp, `a:b${rw.length}`);
			mkdirSync(dir);
			refused(run(rw, dir), "':'");
		});
		test(`refuses when the image is missing${label}`, () => {
			const dir = join(tmp, `proj${rw.length}`);
			mkdirSync(dir);
			refused(run(rw, dir, { IMAGE_RC: "1" }), "pi-container --build");
		});
		test(`refuses an unexpected USER${label}`, () => {
			const fresh = join(tmp, `userhome${rw.length}`);
			const dir = join(fresh, "proj");
			mkdirSync(dir, { recursive: true });
			refused(run(rw, dir, { USER: "a b", HOME: fresh }), "unexpected $USER");
			expect(existsSync(join(fresh, ".local", "share", "claude-logs", "pi-container"))).toBe(false);
		});
		test(`refuses the session log directory, what holds it and what lies inside it${label}`, () => {
			const logs = join(home, ".local", "share", "claude-logs");
			mkdirSync(join(logs, "pi-container", "inner"), { recursive: true });
			for (const cwd of [logs, join(logs, "pi-container"), join(logs, "pi-container", "inner"), join(home, ".local", "share"), join(home, ".local")]) {
				refused(run(rw, cwd), "session log directory");
			}
		});
		test(`refuses a directory that will hold the log directory before it exists${label}`, () => {
			const fresh = join(tmp, `fresh${rw.length}`);
			const share = join(fresh, ".local", "share");
			mkdirSync(share, { recursive: true });
			refused(run(rw, share, { HOME: fresh }), "session log directory");
			expect(existsSync(join(share, "claude-logs"))).toBe(true);
		});
		test(`does not print the workspace path in a refusal${label}`, () => {
			const dir = join(tmp, `secret-name${rw.length}:x`);
			mkdirSync(dir);
			const r = run(rw, dir);
			expect(r.code).toBe(1);
			expect(r.stderr).not.toContain("secret-name");
		});
	}
});
