import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import styleGuards, { checkSlop, slopPayload } from "../extensions/style-guards.ts";

// The repo script, not the installed store copy: CI has no /run/current-system.
const REPO_SLOP_GUARD = ["bun", "--config=/dev/null", join(import.meta.dir, "../../claude-code/hooks/slop-guard.ts")];

describe("slop", () => {
	test("payload: prose only; edits[] folded into one old/new pair", () => {
		expect(slopPayload("write", { content: "x" }, "/w/a.ts")).toBeUndefined();
		expect(slopPayload("write", { content: "x" }, "/w/A.MD")).toMatchObject({ tool_name: "Write", tool_input: { content: "x" } });
		const p: any = slopPayload("edit", { edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }] }, "/w/a.md");
		expect(p.tool_input).toEqual({ file_path: "/w/a.md", old_string: "a\nc", new_string: "b\nd" });
		expect(slopPayload("edit", { oldText: "a", newText: "b" }, "/w/a.md")).toMatchObject({ tool_name: "Edit" });
		expect(slopPayload("edit", { edits: [] }, "/w/a.md")).toBeUndefined();
	});
	test("real slop-guard: a new em dash is blocked, an existing one is not", async () => {
		const added = slopPayload("edit", { edits: [{ oldText: "a b", newText: "a — b" }] }, "/tmp/x.md")!;
		expect((await checkSlop(added, undefined, REPO_SLOP_GUARD))?.reason).toContain("em dash");
		const kept = slopPayload("edit", { edits: [{ oldText: "a — b", newText: "a — c" }] }, "/tmp/x.md")!;
		expect(await checkSlop(kept, undefined, REPO_SLOP_GUARD)).toBeUndefined();
	});
	test("garbage or no output fails open", async () => {
		expect(await checkSlop({}, async () => ({ code: 1, stdout: "boom" }))).toBeUndefined();
	});
});

describe("extension", () => {
	test("marks the process so git/agent-guard checks pi's commits", () => {
		delete process.env.PI_AGENT;
		styleGuards({ on: () => {} } as any);
		expect(process.env.PI_AGENT).toBe("1");
	});
	test("fails open when the check throws", async () => {
		let h: Function | undefined;
		styleGuards({ on: (_e: string, fn: Function) => (h = fn) } as any, async () => {
			throw new Error("boom");
		});
		expect(await h!({ toolName: "write", input: { path: "a.md", content: "x" } }, { cwd: "/w" })).toBeUndefined();
	});
});
