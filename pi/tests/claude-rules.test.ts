import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import claudeRules, { buildSection, findRulesDir, loadGlobalRules, loadRules, parseRule } from "../extensions/claude-rules.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tree(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "claude-rules-"));
	dirs.push(root);
	for (const [rel, content] of Object.entries(files)) {
		mkdirSync(join(root, rel, ".."), { recursive: true });
		writeFileSync(join(root, rel), content);
	}
	return root;
}

describe("parseRule", () => {
	test("block list with quotes and a comment line", () => {
		const r = parseRule('---\n# why\npaths:\n  - "pi/**"\n  - \'*.ts\'\n---\n# Body\n');
		expect(r).toEqual({ paths: ["pi/**", "*.ts"], body: "# Body" });
	});
	test("inline list and single string", () => {
		expect(parseRule('---\npaths: ["a/**", b]\n---\nx').paths).toEqual(["a/**", "b"]);
		expect(parseRule("---\npaths: src/**\n---\nx").paths).toEqual(["src/**"]);
	});
	test("other keys after the list are not taken as paths", () => {
		expect(parseRule("---\npaths:\n  - a\ndescription: d\n---\nx").paths).toEqual(["a"]);
	});
	test("no frontmatter or no paths means always on", () => {
		expect(parseRule("plain rule")).toEqual({ paths: [], body: "plain rule" });
		expect(parseRule("---\ntitle: t\n---\nbody").paths).toEqual([]);
	});
});

describe("findRulesDir", () => {
	test("finds the nearest rules dir from a subdirectory, within the repo", () => {
		const root = tree({ ".git/HEAD": "", ".claude/rules/a.md": "x", "src/deep/f.ts": "" });
		expect(findRulesDir(join(root, "src", "deep"), "/nonexistent-home")).toBe(join(root, ".claude", "rules"));
	});
	test("stops at the repository root", () => {
		const outer = tree({ ".claude/rules/a.md": "x", "repo/.git/HEAD": "" });
		expect(findRulesDir(join(outer, "repo"), "/nonexistent-home")).toBeUndefined();
	});
	test("never returns the global ~/.claude/rules", () => {
		const home = tree({ ".claude/rules/global.md": "x", "work/f": "" });
		expect(findRulesDir(join(home, "work"), home)).toBeUndefined();
		expect(findRulesDir(home, home)).toBeUndefined();
	});
});

describe("buildSection", () => {
	test("inlines always-on rules and lists path-scoped ones", () => {
		const root = tree({
			".claude/rules/always.md": "Always do X.",
			".claude/rules/sub/pi.md": '---\npaths:\n  - "pi/**"\n---\nPi rule body',
		});
		const s = buildSection(loadRules(join(root, ".claude", "rules")));
		expect(s).toContain("## .claude/rules/always.md\n\nAlways do X.");
		expect(s).toContain("- .claude/rules/sub/pi.md: pi/**");
		expect(s).not.toContain("Pi rule body");
	});
	test("an oversized always-on rule is listed instead of inlined", () => {
		const s = buildSection([{ file: ".claude/rules/big.md", paths: [], body: "x".repeat(20_000) }]);
		expect(s).not.toContain("xxxx");
		expect(s).toContain("- .claude/rules/big.md: always");
	});
	test("no rules, no section", () => {
		expect(buildSection([])).toBe("");
	});
});

describe("global rules", () => {
	test("labelled with ~ paths; missing dirs skipped", () => {
		const g = tree({ "security.md": "Fail closed.", "lang/go.md": '---\npaths: ["**/*.go"]\n---\nGo' });
		expect(loadGlobalRules(g).map((r) => r.file)).toEqual(["~/.claude/rules/lang/go.md", "~/.claude/rules/security.md"]);
		expect(loadGlobalRules(join(g, "missing"))).toEqual([]);
	});
	test("symlinked rule files are loaded", () => {
		const src = tree({ "real.md": "Linked rule." });
		const g = tree({});
		symlinkSync(join(src, "real.md"), join(g, "linked.md"));
		expect(loadGlobalRules(g).map((r) => r.body)).toEqual(["Linked rule."]);
	});
	test("claude-code/rules parses, and code-review.md is path-scoped", () => {
		const rules = loadGlobalRules(join(import.meta.dir, "../../claude-code/rules"));
		expect(rules.find((r) => r.file === "~/.claude/rules/code-review.md")?.paths).toContain("**/*.ts");
	});
});

describe("extension", () => {
	test("global and project rules both reach the prompt, global first", async () => {
		let handler: Function | undefined;
		const g = tree({ "g.md": "Global rule." });
		claudeRules({ on: (_ev: string, h: Function) => (handler = h) } as any, g);
		const proj = tree({ ".git/HEAD": "", ".claude/rules/r.md": "Project rule." });
		const res = await handler!({ systemPrompt: "BASE" }, { cwd: proj, hasUI: false });
		expect(res.systemPrompt.indexOf("Global rule.")).toBeLessThan(res.systemPrompt.indexOf("Project rule."));
	});

	test("rules are read once per session: an edit takes effect only after session_start", async () => {
		const handlers: Record<string, Function> = {};
		claudeRules({ on: (ev: string, h: Function) => (handlers[ev] = h) } as any, "/nonexistent-global-rules");
		const proj = tree({ ".git/HEAD": "", ".claude/rules/r.md": "Old rule." });
		const ctx = { cwd: proj, hasUI: false };
		expect((await handlers.before_agent_start({ systemPrompt: "BASE" }, ctx)).systemPrompt).toContain("Old rule.");
		writeFileSync(join(proj, ".claude", "rules", "r.md"), "New rule.");
		expect((await handlers.before_agent_start({ systemPrompt: "BASE" }, ctx)).systemPrompt).toContain("Old rule.");
		await handlers.session_start({}, ctx);
		expect((await handlers.before_agent_start({ systemPrompt: "BASE" }, ctx)).systemPrompt).toContain("New rule.");
	});

	test("appends the section to the system prompt; leaves it alone without rules", async () => {
		let handler: Function | undefined;
		claudeRules({ on: (_ev: string, h: Function) => (handler = h) } as any, "/nonexistent-global-rules");
		const withRules = tree({ ".git/HEAD": "", ".claude/rules/r.md": "Rule." });
		const res = await handler!({ systemPrompt: "BASE" }, { cwd: withRules, hasUI: false });
		expect(res.systemPrompt).toStartWith("BASE");
		expect(res.systemPrompt).toContain("Rule.");
		const without = tree({ ".git/HEAD": "" });
		expect(await handler!({ systemPrompt: "BASE" }, { cwd: without, hasUI: false })).toBeUndefined();
	});
});
