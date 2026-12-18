import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ExtensionAPI, createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { canonicalize } from "../../claude-code/mod/hooks/shell-canon.ts";
import { piAgentDir } from "../lib/agent-dir.ts";
import { CLAUDE_SETTINGS } from "./file-guard.ts";

export type Verdict = { allow: true } | { allow: false; reason: string };

export function hookPayload(command: string, cwd: string, sandboxed: boolean): string {
	return JSON.stringify({ tool_name: "Bash", tool_input: { command, dangerouslyDisableSandbox: !sandboxed }, hook_event_name: "PreToolUse", cwd });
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
export async function checkCommand(command: string, cwd: string, run: Runner, askRules: AskRule[] | Error, sandboxed = false): Promise<Verdict> {
	const blocked = askBlock(command, askRules);
	if (blocked) return blocked;
	const { stdout, error } = await run(hookPayload(command, cwd, sandboxed), cwd);
	if (!stdout.trim()) return { allow: false, reason: `shguard did not run: ${error?.message ?? "no output"}` };
	return parseVerdict(stdout);
}

export type Exclusion = { text: string; prefix: boolean };

// An entry this cannot read is dropped, not an error: a command no entry matches runs sandboxed.
export function loadExcluded(settingsPath = CLAUDE_SETTINGS): Exclusion[] {
	const list = JSON.parse(readFileSync(settingsPath, "utf8"))?.sandbox?.excludedCommands;
	if (!Array.isArray(list)) throw new Error("sandbox.excludedCommands is not a list");
	return list
		.filter((e): e is string => typeof e === "string")
		.map((e) => ({ text: e.replace(/:\*$/, "").trim(), prefix: e.endsWith(":*") }))
		.filter((e) => e.text !== "" && !e.text.includes("*"));
}

function isSingleCommand(command: string): boolean {
	let quote = "";
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote === "'") {
			if (c === "'") quote = "";
		} else if (c === "\\") i++;
		else if (c === "`" || (c === "$" && command[i + 1] === "(")) return false;
		else if (quote === '"') {
			if (c === '"') quote = "";
		} else if (c === "'" || c === '"') quote = c;
		else if (/[;|()\n\r]/.test(c) || (c === "&" && command[i - 1] !== ">")) return false;
	}
	return quote === "";
}

/** Routing only, not a permission: a command routed outside the sandbox still needs shguard's strict verdict. */
export function runsUnsandboxed(command: string, excluded: Exclusion[]): boolean {
	const cmd = command.trim();
	return isSingleCommand(cmd) && excluded.some((e) => cmd === e.text || (e.prefix && cmd.startsWith(`${e.text} `)));
}

export const BASH_SANDBOX = "/run/current-system/sw/bin/pi-bash-sandbox";

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out = Object.fromEntries(
		Object.entries(env).filter(([k]) => !k.startsWith("ANTHROPIC_") && k !== "PI_PACKAGE_DIR" && k !== "PI_SELF_UPDATE_COMMAND"),
	);
	// Not the raw value: pi-bash-sandbox uses it as is, so a ~ or relative spelling would leave the real agent dir unprotected.
	if (process.env.PI_CODING_AGENT_DIR) out.PI_CODING_AGENT_DIR = piAgentDir();
	return out;
}

const git = async (cwd: string, args: string[]) =>
	(await promisify(execFile)("git", args, { cwd, timeout: 10_000, maxBuffer: 128 * 1024 * 1024 })).stdout;

/**
 * Nested repositories in cwd's index. git and gh run git inside them under their own config, which sandboxed code can write.
 * Real submodules count too: sandboxed code can also create a git dir under .git/modules.
 */
export async function nestedRepos(cwd: string): Promise<string[]> {
	let root: string;
	try {
		root = (await git(cwd, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
	} catch (e) {
		// A timeout says nothing about the repository; any other failure means git has none to enter here.
		if ((e as { killed?: boolean }).killed) throw e;
		return [];
	}
	return (await git(root, ["ls-files", "-s", "-z"]))
		.split("\0")
		.filter((e) => e.startsWith("160000 "))
		.map((e) => e.slice(e.indexOf("\t") + 1))
		.filter((p) => existsSync(join(root, p, ".git")));
}

/** The wrapper file is absent: the only probe failure that lets bash run without the sandbox. */
export class WrapperMissing extends Error {}

export type Probe = (cwd: string) => Promise<Error | undefined>;

export function probeSandbox(cwd: string, bin = BASH_SANDBOX, timeoutMs = 15_000): Promise<Error | undefined> {
	// lstat, not stat: a dangling symlink is a broken wrapper, not a missing one. Not spawn's ENOENT: a missing cwd or interpreter gives that too.
	try {
		lstatSync(bin);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return Promise.resolve(new WrapperMissing(`spawn ${bin} ENOENT`));
		return Promise.resolve(asError(e));
	}
	return new Promise((resolve) => {
		const env = { ...childEnv(process.env), PI_BASH_CMD: "true" };
		const child = spawn(bin, [], { cwd, env, stdio: ["ignore", "ignore", "pipe"], detached: true });
		// Not spawn's timeout option: it signals only the wrapper, and srt would keep stderr open, so close never comes.
		const timer = setTimeout(() => {
			resolve(new Error(`no answer in ${timeoutMs} ms`));
			try {
				if (child.pid) process.kill(-child.pid, "SIGKILL");
			} catch {}
		}, timeoutMs);
		let stderr = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (s: string) => (stderr += s));
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve(e);
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			if (code === 0) return resolve(undefined);
			const detail = stderr.trim().slice(-300);
			resolve(new Error(`${signal ? `killed by ${signal}` : `exit ${code}`}${detail ? `: ${detail}` : ""}`));
		});
	});
}

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

const SELF = realpathSync(fileURLToPath(import.meta.url));

function ownsBash(pi: ExtensionAPI): boolean {
	try {
		const bash = pi.getAllTools().find((t) => t.name === "bash");
		return bash !== undefined && realpathSync(bash.sourceInfo.path) === SELF;
	} catch {
		return false;
	}
}

export default function shguard(pi: ExtensionAPI, run: Runner = runShguard, settingsPath = CLAUDE_SETTINGS, probe: Probe = probeSandbox) {
	let askRules: AskRule[] | Error;
	try {
		askRules = loadBashAsk(settingsPath);
	} catch (e) {
		askRules = asError(e);
	}
	let excluded: Exclusion[] = [];
	let excludedError: Error | undefined;
	try {
		excluded = loadExcluded(settingsPath);
	} catch (e) {
		excludedError = asError(e);
	}

	let probed: Promise<Error | undefined> | undefined;
	const probeOnce = (cwd: string) => (probed ??= probe(cwd).catch(asError));

	pi.on("session_start", async (_event, ctx) => {
		probed = undefined;
		const failed = await probeOnce(ctx.cwd);
		if (!ctx.hasUI) return;
		if (failed instanceof WrapperMissing) {
			ctx.ui.notify("shguard: pi-bash-sandbox is not installed; bash runs without a sandbox, under shguard's strict rules", "warning");
		} else if (failed) {
			ctx.ui.notify(`shguard: pi-bash-sandbox failed (${failed.message}); every bash call is refused this session, fix it and restart pi`, "warning");
		}
		if (excludedError) ctx.ui.notify(`shguard: could not load sandbox.excludedCommands (${excludedError.message}); every bash command runs sandboxed`, "warning");
	});

	// The first extension to register a name wins, and a project's extensions load before this one.
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash" || ownsBash(pi)) return undefined;
		return { block: true, reason: "shguard: the bash tool is not shguard's (another extension registered it first, or pi's tool factory failed), so its commands go unchecked" };
	});

	const bashTool = (extraEnv: NodeJS.ProcessEnv) =>
		createBashToolDefinition(process.cwd(), { spawnHook: (c) => ({ ...c, env: { ...childEnv(c.env), ...extraEnv } }) });

	let builtin: ReturnType<typeof bashTool>;
	try {
		builtin = bashTool({});
	} catch {
		// Not rethrown: on /reload pi would drop this extension, tool_call handler included, and keep its own bash.
		return;
	}
	pi.registerTool({
		...builtin,
		// Not in a tool_call handler: one that runs later could change the command after the verdict.
		async execute(id, params, signal, onUpdate, ctx) {
			if (typeof params?.command !== "string") throw new Error("shguard: bash call without a command string");
			const home = process.env.HOME;
			const command = canonicalize(params.command, home ? { HOME: home } : {});
			const failed = await probeOnce(ctx.cwd);
			if (failed && !(failed instanceof WrapperMissing)) {
				throw new Error(
					`shguard.ts: pi-bash-sandbox failed (${failed.message}); bash is disabled this session. Do not work around it: tell the user to fix pi-bash-sandbox and restart pi`,
				);
			}
			const sandboxed = !failed && !runsUnsandboxed(command, excluded);
			const verdict = await checkCommand(command, ctx.cwd, run, askRules, sandboxed);
			if (!verdict.allow) throw new Error(failed ? `${verdict.reason} (bash sandbox not installed: strict rules)` : verdict.reason);
			if (!sandboxed) {
				// Anywhere on the line: without the wrapper, compound lines run here too.
				const nested = tokens(command).some((t) => t === "git" || t === "gh") ? await nestedRepos(ctx.cwd) : [];
				if (nested.length > 0) {
					throw new Error(`shguard.ts: git would run inside the nested repository ${JSON.stringify(nested[0])} outside the sandbox, under its config; ask the user to run this`);
				}
				return bashTool({}).execute(id, { ...params, command }, signal, onUpdate, ctx);
			}
			// Not the hook swapping in the wrapper: if pi stopped calling the hook, the command would run unsandboxed.
			return bashTool({ PI_BASH_CMD: command }).execute(id, { ...params, command: BASH_SANDBOX }, signal, onUpdate, ctx);
		},
	});
}
