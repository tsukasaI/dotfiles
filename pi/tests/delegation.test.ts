import { afterEach, describe, expect, mock, test } from "bun:test";

// pi-ai is supplied by pi at runtime and is not installed in this repo; the
// schema builders only need to return something registerTool can hold.
const schema = (kind: string) => (...args: any[]) => ({ kind, args });
mock.module("@earendil-works/pi-ai", () => ({
	Type: { Object: schema("object"), Array: schema("array"), String: schema("string"), Optional: schema("optional") },
}));

const sub = await import("../extensions/subagent.ts");
const adv = await import("../extensions/advisor.ts");

const assistant = (text: string, cost: number, extra: object = {}) =>
	JSON.stringify({
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, totalTokens: 115, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } }, ...extra },
	});

function fakeSpawner(lines: string[], result: { code: number | null; stderr?: string; aborted?: boolean } = { code: 0 }) {
	const calls: { args: string[]; cwd: string }[] = [];
	const spawner: any = async (args: string[], opts: any) => {
		calls.push({ args, cwd: opts.cwd });
		for (const l of lines) opts.onLine(l);
		return { stderr: "", aborted: false, ...result };
	};
	return { spawner, calls };
}

function registered(factory: (pi: any) => void) {
	const tools: any[] = [];
	factory({ registerTool: (t: any) => tools.push(t) });
	return tools;
}

afterEach(() => {
	delete process.env.PI_SUBAGENT;
});

describe("subagent", () => {
	test("collector sums usage over turns, keeps the last text, ignores junk", () => {
		const c = new sub.EventCollector();
		c.feed("not json");
		c.feed(JSON.stringify({ type: "tool_execution_start", toolName: "read" }));
		c.feed(assistant("thinking about it", 0.01));
		c.feed(JSON.stringify({ type: "message_end", message: { role: "user" } }));
		c.feed(assistant("final report", 0.02));
		expect(c.turns).toBe(2);
		expect(c.lastText).toBe("final report");
		expect(c.lastTool).toBe("read");
		expect(c.usage.cost.total).toBeCloseTo(0.03, 6);
		expect(c.usage.cacheRead).toBe(200);
	});

	test("child args pin the agent's model, thinking, tools, and prompt", () => {
		const args = sub.childArgs(sub.AGENTS.scout, "find X");
		expect(args.slice(0, 4)).toEqual(["--mode", "json", "-p", "--no-session"]);
		expect(args).toContain("anthropic/claude-haiku-5-5");
		expect(sub.childArgs(sub.AGENTS.worker, "t")).toContain("anthropic/sonnet");
		expect(args[args.indexOf("--tools") + 1]).toBe("read,grep,find,ls,bash");
		expect(args.at(-1)).toBe("Task: find X");
		expect(sub.AGENTS.worker.tools).toContain("edit");
		expect(sub.AGENTS.research.tools).not.toContain("edit");
	});

	test("reviewer: Opus, read-only, prompt is code-reviewer.md without frontmatter", () => {
		const r = sub.AGENTS.reviewer;
		expect(r.model).toBe("opus");
		expect(r.tools).not.toContain("edit");
		expect(r.tools).not.toContain("write");
		expect(r.prompt).toContain("You are read-only");
		expect(r.prompt).toContain("senior security-focused code reviewer");
		expect(r.prompt).not.toContain("model: opus");
		expect(sub.agentBody("/nonexistent/agent.md")).toBeUndefined();
	});

	test("task validation", () => {
		expect(sub.checkTasks([])).toContain("1-4");
		expect(sub.checkTasks(Array(5).fill({ agent: "scout", task: "x" }))).toContain("1-4");
		expect(sub.checkTasks([{ agent: "planner", task: "x" }])).toContain("unknown agent");
		expect(sub.checkTasks([{ agent: "worker", task: "a" }, { agent: "worker", task: "b" }])).toContain("one worker");
		expect(sub.checkTasks([{ agent: "scout", task: "  " }])).toContain("non-empty");
		expect(sub.checkTasks([{ agent: "scout", task: "a" }, { agent: "worker", task: "b" }])).toBeUndefined();
	});

	test("runTask: success, nonzero exit, model error, and no output", async () => {
		const ok = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("found it", 0.001)]).spawner);
		expect(ok).toMatchObject({ ok: true, text: "found it", model: "claude-haiku-5-5", turns: 1 });
		const exit = await sub.runTask("scout", "t", "/repo", fakeSpawner([], { code: 1, stderr: "boom" }).spawner);
		expect(exit).toMatchObject({ ok: false, error: "exit 1: boom" });
		const err = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("", 0, { stopReason: "error", errorMessage: "overloaded" })]).spawner);
		expect(err).toMatchObject({ ok: false, error: "overloaded" });
		const aborted = await sub.runTask("scout", "t", "/repo", fakeSpawner([], { code: null, aborted: true }).spawner);
		expect(aborted.error).toBe("aborted");
		const timedOut = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("partial", 0)], { code: null, timedOut: true } as any).spawner);
		expect(timedOut).toMatchObject({ ok: false, error: `timed out after ${sub.TASK_TIMEOUT_MS / 60_000} min` });
	});

	test("runTask: reports the model that answered, not the alias", async () => {
		const r = await sub.runTask("research", "t", "/repo", fakeSpawner([assistant("found it", 0, { model: "claude-sonnet-5-6" })]).spawner);
		expect(r.model).toBe("claude-sonnet-5-6");
	});

	test("runTask: text from an earlier turn is not reported as the final report", async () => {
		const empty = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("let me look", 0), assistant("", 0)]).spawner);
		expect(empty).toMatchObject({ ok: false, text: "let me look", stopReason: "stop" });
		expect(empty.error).toContain("no final report");
		const refused = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("half", 0, { stopReason: "refusal" })]).spawner);
		expect(refused).toMatchObject({ ok: false, stopReason: "refusal" });
	});

	test("runTask: a report cut at the output limit is marked as truncated", async () => {
		const cut = await sub.runTask("scout", "t", "/repo", fakeSpawner([assistant("half a rep", 0, { stopReason: "length" })]).spawner);
		expect(cut.ok).toBe(true);
		expect(cut.text).toBe("half a rep\n[truncated: hit the max output tokens]");
	});

	test("tool: runs tasks in the session cwd, aggregates usage, reports per agent", async () => {
		const { spawner, calls } = fakeSpawner([assistant("report", 0.005)]);
		const [tool] = registered((pi) => sub.default(pi, spawner));
		expect(tool.name).toBe("subagent");
		const res = await tool.execute("id", { tasks: [{ agent: "scout", task: "a" }, { agent: "research", task: "b" }] }, undefined, undefined, { cwd: "/repo" });
		expect(calls.map((c) => c.cwd)).toEqual(["/repo", "/repo"]);
		expect(res.usage.cost.total).toBeCloseTo(0.01, 6);
		expect(res.isError).toBe(false);
		expect(res.content[0].text).toContain("## scout (claude-haiku-5-5) done");
		expect(res.content[0].text).toContain("## research (sonnet) done");
	});

	test("tool: invalid tasks throw before spawning anything", async () => {
		const { spawner, calls } = fakeSpawner([]);
		const [tool] = registered((pi) => sub.default(pi, spawner));
		await expect(tool.execute("id", { tasks: [{ agent: "worker", task: "a" }, { agent: "worker", task: "b" }] }, undefined, undefined, { cwd: "/r" })).rejects.toThrow("one worker");
		expect(calls).toEqual([]);
	});

	test("children register neither tool (no recursion)", () => {
		process.env.PI_SUBAGENT = "1";
		expect(registered((pi) => sub.default(pi))).toEqual([]);
		expect(registered((pi) => adv.default(pi))).toEqual([]);
	});
});

describe("advisor", () => {
	const params = { goal: "G", background: "B", problem: "P", attempts: " ", question: "Q?" };

	test("brief keeps section order and drops empty optional sections", () => {
		expect(adv.formatBrief(params)).toBe("## Goal\nG\n\n## Background\nB\n\n## Problem to solve\nP\n\n## Question\nQ?");
	});

	test("newestFable compares versions as numbers and skips other providers, dated and unrelated IDs", () => {
		const m = (id: string, provider = "anthropic") => ({ id, provider });
		const pick = (...models: { id: string; provider: string }[]) => adv.newestFable(models)?.id;
		expect(pick(m("claude-fable-5"), m("claude-fable-5-10"), m("claude-fable-5-9"))).toBe("claude-fable-5-10");
		expect(pick(m("claude-fable-5-2"), m("claude-fable-6"))).toBe("claude-fable-6");
		expect(pick(m("claude-fable-5-2"), m("claude-fable-6", "other"), m("claude-fable-5-20270101"), m("claude-opus-9"))).toBe("claude-fable-5-2");
		expect(pick(m("claude-opus-5-6"))).toBeUndefined();
	});

	test("cost estimate uses the catalog rates and the output cap", () => {
		const est = adv.estimateCost("x".repeat(3000), { input: 10, output: 50 });
		expect(est.outputCap).toBeCloseTo((adv.MAX_OUTPUT_TOKENS * 50) / 1e6, 6);
		expect(est.input).toBeGreaterThan((1000 * 10) / 1e6);
	});

	function ctxWith(opts: { hasUI: boolean; confirm?: boolean; reply?: any }) {
		const seen: any = {};
		return {
			seen,
			ctx: {
				hasUI: opts.hasUI,
				ui: { confirm: async (title: string, msg: string) => ((seen.confirm = { title, msg }), opts.confirm ?? false) },
				modelRegistry: {
					getAll: () => ["claude-fable-5-1", "claude-fable-5-2", "claude-opus-5-6"].map((id) => ({ provider: "anthropic", id, cost: { input: 10, output: 50 } })),
					streamSimple: (model: any, context: any, options: any) => {
						seen.call = { model, context, options };
						return { result: async () => opts.reply };
					},
				},
			},
		};
	}

	test("refuses without a UI and when the user declines; never calls the model", async () => {
		const [tool] = registered((pi) => adv.default(pi));
		const noUi = ctxWith({ hasUI: false });
		await expect(tool.execute("id", params, undefined, undefined, noUi.ctx)).rejects.toThrow("confirmation");
		const declined = ctxWith({ hasUI: true, confirm: false });
		await expect(tool.execute("id", params, undefined, undefined, declined.ctx)).rejects.toThrow("declined");
		expect(declined.seen.confirm.msg).toContain("## Problem to solve");
		expect(noUi.seen.call).toBeUndefined();
		expect(declined.seen.call).toBeUndefined();
	});

	test("the confirmation shows the whole brief, however long", async () => {
		const [tool] = registered((pi) => adv.default(pi));
		const long = { ...params, background: `${"b".repeat(5000)}END` };
		const { ctx, seen } = ctxWith({ hasUI: true, confirm: false });
		await expect(tool.execute("id", long, undefined, undefined, ctx)).rejects.toThrow("declined");
		expect(seen.confirm.msg).toEndWith(adv.formatBrief(long));
	});

	test("approved: sends only the brief to Fable and returns its advice with usage", async () => {
		const usage = { input: 500, output: 800, cacheRead: 0, cacheWrite: 0, totalTokens: 1300, cost: { total: 0.045 } };
		const { ctx, seen } = ctxWith({ hasUI: true, confirm: true, reply: { stopReason: "stop", content: [{ type: "text", text: "Do A." }], usage } });
		const [tool] = registered((pi) => adv.default(pi));
		const res = await tool.execute("id", params, undefined, undefined, ctx);
		expect(seen.confirm.title).toBe("Consult claude-fable-5-2?");
		expect(seen.call.model.id).toBe("claude-fable-5-2");
		expect(seen.call.context.messages).toHaveLength(1);
		expect(seen.call.context.messages[0].content).toBe(adv.formatBrief(params));
		expect(seen.call.options.maxTokens).toBe(adv.MAX_OUTPUT_TOKENS);
		expect(res.content[0].text).toContain("Do A.");
		expect(res.usage).toBe(usage);
	});

	test("advice cut at maxTokens is returned with a truncation marker", async () => {
		const { ctx } = ctxWith({ hasUI: true, confirm: true, reply: { stopReason: "length", content: [{ type: "text", text: "Do A, then" }] } });
		const [tool] = registered((pi) => adv.default(pi));
		const res = await tool.execute("id", params, undefined, undefined, ctx);
		expect(res.content[0].text).toEndWith(`Do A, then\n\n[truncated: the advisor hit maxTokens ${adv.MAX_OUTPUT_TOKENS}]`);
	});

	test("partial text from an unfinished reply is not returned as advice", async () => {
		const { ctx } = ctxWith({ hasUI: true, confirm: true, reply: { stopReason: "refusal", content: [{ type: "text", text: "Do A, th" }] } });
		const [tool] = registered((pi) => adv.default(pi));
		await expect(tool.execute("id", params, undefined, undefined, ctx)).rejects.toThrow("refusal");
	});

	test("an error reply is a failed tool call", async () => {
		const { ctx } = ctxWith({ hasUI: true, confirm: true, reply: { stopReason: "error", errorMessage: "overloaded", content: [] } });
		const [tool] = registered((pi) => adv.default(pi));
		await expect(tool.execute("id", params, undefined, undefined, ctx)).rejects.toThrow("overloaded");
	});
});
