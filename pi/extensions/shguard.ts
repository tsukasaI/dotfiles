import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { canonicalize } from "../../claude-code/mod/hooks/shell-canon.ts";
import { CLAUDE_SETTINGS } from "./file-guard.ts";

export type Verdict = { allow: true } | { allow: false; reason: string };

export function hookPayload(command: string, cwd: string): string {
	return JSON.stringify({ tool_name: "Bash", tool_input: { command, dangerouslyDisableSandbox: true }, hook_event_name: "PreToolUse", cwd });
}

/** Interprets shguard's hook output; anything but a well-formed allow is a block (Ask included: pi cannot answer one). */
export function parseVerdict(stdout: string): Verdict {
	let d: any;
	try {
		d = JSON.parse(stdout);
	} catch {
		return { allow: false, reason: "shguard returned unparseable output" };
	}
	const out = d?.hookSpecificOutput;
	const decision = out?.permissionDecision;
	if (decision === "allow") return { allow: true };
	const reason = typeof out?.permissionDecisionReason === "string" ? out.permissionDecisionReason : "";
	return { allow: false, reason: `shguard: ${typeof decision === "string" ? decision : "no decision"}${reason ? ` (${reason})` : ""}` };
}

export type Runner = (stdin: string, projectDir: string) => Promise<{ stdout: string; error?: Error }>;

// Not plain `shguard`: shguard-hook pins SHGUARD_CONFIG to the store copy of config.toml.
export const SHGUARD_HOOK = "/run/current-system/sw/bin/shguard-hook";

// Hook mode: the payload goes in on stdin and the answer comes back on
// stdout with exit 0; exit 2 means it could not write one. stdout is parsed
// either way, and empty stdout blocks.
export const runShguard: Runner = (stdin, projectDir) =>
	new Promise((resolve) => {
		const env = { ...process.env, CLAUDE_PROJECT_DIR: projectDir };
		const child = spawn(SHGUARD_HOOK, [], { stdio: ["pipe", "pipe", "ignore"], timeout: 10_000, env });
		let stdout = "";
		let error: Error | undefined;
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (s: string) => (stdout += s));
		child.on("error", (e) => (error = e));
		child.on("close", (code, signal) => {
			if (!error && code !== 0) error = new Error(signal ? `killed by ${signal}` : `exit ${code}`);
			resolve({ stdout, error });
		});
		child.stdin.on("error", (e) => (error ??= e));
		child.stdin.end(stdin);
	});

export type AskRule = { prefix: string; words: string[] };

// Quotes and backslashes are dropped, the line is split on whitespace and shell operators, and each token is cut to its basename.
// A rule matches when its words appear as tokens in order, with anything between them: over-blocking is accepted.
function tokens(command: string): string[] {
	return command
		.replace(/['"\\]/g, "")
		.split(/[\s;&|<>()`]+/)
		.map((t) => t.slice(t.lastIndexOf("/") + 1))
		.filter((t) => t !== "");
}

export function matchesAsk(command: string, rule: AskRule): boolean {
	const toks = tokens(command);
	let i = 0;
	for (const w of rule.words) {
		const at = toks.indexOf(w, i);
		if (at < 0) return false;
		i = at + 1;
	}
	return true;
}

// ask blocks too: pi cannot prompt, the same reason file-guard.ts's loadEditBlock blocks ask rules.
// Anything this cannot read as a prefix throws, which blocks every bash call.
export function loadBashAsk(settingsPath = CLAUDE_SETTINGS): AskRule[] {
	const ask = JSON.parse(readFileSync(settingsPath, "utf8"))?.permissions?.ask;
	if (!Array.isArray(ask)) throw new Error("permissions.ask is not a list");
	const rules: AskRule[] = [];
	for (const entry of ask) {
		if (typeof entry !== "string") continue;
		if (entry === "Bash") throw new Error("permissions.ask has a bare Bash rule");
		const m = /^Bash\((.*)\)$/.exec(entry);
		if (!m) continue;
		const body = m[1].replace(/(?::\*|\s\*)$/, "").trim();
		if (body === "" || body.includes("*")) throw new Error(`cannot read the permissions.ask rule ${entry}`);
		rules.push({ prefix: body, words: body.split(/\s+/) });
	}
	return rules;
}

function askBlock(command: string, rules: AskRule[] | Error): Verdict | undefined {
	if (rules instanceof Error) {
		return { allow: false, reason: `shguard.ts: could not load permissions.ask from claude-code/settings.json (${rules.message}); every bash call is blocked` };
	}
	const hit = rules.find((r) => matchesAsk(command, r));
	if (!hit) return undefined;
	return {
		allow: false,
		reason: `shguard.ts: matches a permissions.ask rule in claude-code/settings.json (${hit.prefix}); pi cannot prompt, ask the user to run it`,
	};
}

// Not two directories: pi starts every bash call in the session's cwd, so a
// `cd` never carries over and the cwd is always the project.
export async function checkCommand(command: string, cwd: string, run: Runner, askRules: AskRule[] | Error): Promise<Verdict> {
	const blocked = askBlock(command, askRules);
	if (blocked) return blocked;
	const { stdout, error } = await run(hookPayload(command, cwd), cwd);
	if (!stdout.trim()) return { allow: false, reason: `shguard did not run: ${error?.message ?? "no output"}` };
	return parseVerdict(stdout);
}

export default function shguard(pi: ExtensionAPI, run: Runner = runShguard, settingsPath = CLAUDE_SETTINGS) {
	let askRules: AskRule[] | Error;
	try {
		askRules = loadBashAsk(settingsPath);
	} catch (e) {
		askRules = e instanceof Error ? e : new Error(String(e));
	}

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const command = (event.input as { command?: unknown }).command;
		if (typeof command !== "string") return { block: true, reason: "shguard: bash call without a command string" };
		const home = process.env.HOME;
		const canon = canonicalize(command, home ? { HOME: home } : {});
		const verdict = await checkCommand(canon, ctx.cwd, run, askRules);
		if (!verdict.allow) return { block: true, reason: verdict.reason };
		(event.input as { command: string }).command = canon;
		return undefined;
	});
}
