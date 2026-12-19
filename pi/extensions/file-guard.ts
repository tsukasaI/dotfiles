import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { piAgentDir } from "../lib/agent-dir.ts";

const PI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PI_DIR, "..");
export const CLAUDE_SETTINGS = join(REPO, "claude-code", "settings.json");
// The store copy, not the repo script: the repo is editable, the store changes only on darwin-rebuild switch.
export const CONFIG_EDIT_HOOK = "/run/current-system/sw/bin/block-config-edit";

const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
const WRITE_TOOLS = new Set(["write", "edit"]);
// Claude Code covers these with its own protected-path check, which pi lacks, so settings.json has no rule to reuse.
// hooks/: Claude Code runs ~/.claude/hooks/herdr-agent-state.sh outside its sandbox.
const EXTRA_EDIT_BLOCK = ["**/.claude/settings.json", "**/.claude/settings.local.json", "**/.claude/hooks/**"];
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

// Not path.resolve alone: pi's file tools also expand ~ and strip a leading @ before touching the path.
export function resolveToolPath(p: string, cwd: string, home = homedir()): string {
	let s = p.replace(UNICODE_SPACES, " ");
	if (s.startsWith("@")) s = s.slice(1);
	if (s === "~") s = home;
	else if (s.startsWith("~/")) s = join(home, s.slice(2));
	else if (s.startsWith("file://")) s = fileURLToPath(s);
	return resolve(cwd, s);
}

// Not realpath on the whole path: it fails for a file write is about to create.
/** Undefined for a dangling symlink, which writing through would create. */
export function canonicalPath(abs: string): string | undefined {
	let probe = abs;
	let tail = "";
	while (!existsSync(probe)) {
		try {
			if (lstatSync(probe).isSymbolicLink()) return undefined;
		} catch {
			// Not rethrown: a path that does not exist at all is the normal case here.
		}
		const parent = dirname(probe);
		if (parent === probe) break;
		tail = tail ? join(basename(probe), tail) : basename(probe);
		probe = parent;
	}
	// native: node's own realpathSync keeps the caller's spelling, native returns the one on disk.
	const real = realpathSync.native(probe);
	return tail ? join(real, tail) : real;
}

export function globToRegex(glob: string, home = homedir()): RegExp {
	let g = glob;
	let anchored = true;
	if (g.startsWith("~/")) g = join(home, g.slice(2));
	else if (!g.startsWith("/")) anchored = false;
	g = comparable(g);
	if (g.startsWith("**/")) {
		g = g.slice(3);
		anchored = false;
	}
	// `dir/**` also covers `dir` itself, so ls/grep/find on it are denied too.
	const subtree = g.endsWith("/**");
	if (subtree) g = g.slice(0, -3);
	let re = "";
	for (let i = 0; i < g.length; i++) {
		const c = g[i];
		if (c === "*" && g[i + 1] === "*") {
			re += ".*";
			i++;
			if (g[i + 1] === "/") i++;
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`${anchored ? "^" : "(?:^|/)"}${re}${subtree ? "(?:/.*)?" : ""}$`, "i");
}

function ruleGlobs(lists: unknown[], tool: string): string[] {
	const pattern = new RegExp(`^${tool}\\((.+)\\)$`);
	return lists
		.flatMap((list) => (Array.isArray(list) ? list : []))
		.flatMap((r: unknown) => {
			const m = typeof r === "string" ? pattern.exec(r) : null;
			return m ? [m[1]] : [];
		});
}

// A symlink in the agent dir's path gives its files a second name, the resolved one checkWrite also tests.
export function agentDirSpellings(home = homedir()): string[] {
	const literal = piAgentDir(home);
	let real: string | undefined;
	try {
		real = canonicalPath(literal);
	} catch {
		real = undefined;
	}
	return real === undefined || real === literal ? [literal] : [literal, real];
}

// pi's agent dir follows PI_CODING_AGENT_DIR, so the auth.json read rule and the agent dir edit rule do too.
export function loadReadDeny(settingsPath = CLAUDE_SETTINGS, home = homedir()): RegExp[] {
	const deny = JSON.parse(readFileSync(settingsPath, "utf8"))?.permissions?.deny;
	if (!Array.isArray(deny)) throw new Error("permissions.deny is not a list");
	const globs = ruleGlobs([deny], "Read");
	if (globs.length === 0) throw new Error("no Read(...) rules in permissions.deny");
	return [...globs, ...agentDirSpellings(home).map((d) => join(d, "auth.json"))].map((g) => globToRegex(g, home));
}

// ask blocks too: pi cannot prompt, the same reason shguard.ts treats ask as block.
// The whole agent dir, not auth.json alone: pi also takes commands and endpoints from its settings.json, models.json, mcp.json, trust.json and extensions/.
export function loadEditBlock(settingsPath = CLAUDE_SETTINGS, home = homedir()): RegExp[] {
	const perms = JSON.parse(readFileSync(settingsPath, "utf8"))?.permissions;
	const globs = ruleGlobs([perms?.deny, perms?.ask], "Edit");
	return [...globs, ...EXTRA_EDIT_BLOCK, ...agentDirSpellings(home).map((d) => join(d, "**"))].map((g) => globToRegex(g, home));
}

// Not toLowerCase alone, nor the regex i flag: APFS also folds U+017F to s, U+212A to k and U+FB01 to fi.
// Not without the first toLowerCase: U+1E9E would end as U+00DF, while U+00DF itself ends as ss.
const fold = (s: string) => s.toLowerCase().toUpperCase().toLowerCase();

// macOS opens /Users/x under this prefix too, and realpath keeps it. Folded first, so a variant spelling of the prefix is stripped as well.
const comparable = (path: string) => fold(path).replace(/^(?:\/system\/volumes\/data)+(?=\/|$)/, "") || "/";

// Blocked outright: an inode path has no name to match, and no ordinary tool call uses any of these.
const isOpaquePath = (path: string) => /^\/\.(?:vol|nofollow|resolve)(?:\/|$)/.test(comparable(path));
const opaqueVerdict = (abs: string): Verdict => ({ block: true, reason: `file-guard: "${abs}" hides which file it names; use its ordinary path` });

export function matchesAny(path: string, rules: RegExp[]): boolean {
	for (let p = comparable(path); ; p = dirname(p)) {
		if (rules.some((r) => r.test(p))) return true;
		if (dirname(p) === p) return false;
	}
}

// The agent dir by its PI_CODING_AGENT_DIR location as well as by the usual .pi/agent shape.
export function isPiGuardFile(path: string, piDir = PI_DIR, agentDir: string | string[] = agentDirSpellings()): boolean {
	const lower = comparable(path);
	const ownFiles = ["extensions/file-guard.ts", "extensions/shguard.ts", "extensions/style-guards.ts", "settings.json", "pi-container", "dockerfile.pi"];
	const own = ownFiles.map((f) => comparable(join(piDir, f)));
	if (own.includes(lower)) return true;
	// A session worktree's copy reaches the live repo on merge and pull.
	const worktrees = comparable(join(dirname(piDir), ".claude", "worktrees")) + "/";
	if (lower.startsWith(worktrees) && ownFiles.some((f) => lower.endsWith(`/pi/${f}`))) return true;
	for (const dir of typeof agentDir === "string" ? [agentDir] : agentDir) {
		const agent = comparable(dir);
		if (lower === join(agent, "settings.json") || lower === join(agent, "extensions") || lower.startsWith(join(agent, "extensions") + "/")) return true;
	}
	return /\/\.pi\/(agent\/)?(settings\.json$|extensions(\/|$))/.test(lower);
}

export type HookRunner = (filePath: string) => Promise<{ code: number | null; stderr: string }>;

export const hookRunner =
	(cmd: string, args: string[] = []): HookRunner =>
	(filePath) =>
		new Promise((done) => {
			const child = execFile(cmd, args, { timeout: 10_000 }, (error, _stdout, stderr) => {
				const code = error ? (typeof (error as any).code === "number" ? (error as any).code : null) : 0;
				done({ code, stderr: String(stderr ?? "") });
			});
			child.stdin?.end(JSON.stringify({ tool_input: { file_path: filePath } }));
		});

const runConfigEditHook = hookRunner(CONFIG_EDIT_HOOK);

export type Verdict = { block: true; reason: string } | undefined;

export async function checkWrite(abs: string, run: HookRunner = runConfigEditHook, piDir = PI_DIR, editRules: RegExp[] | Error = []): Promise<Verdict> {
	if (isOpaquePath(abs)) return opaqueVerdict(abs);
	const real = canonicalPath(abs);
	if (real === undefined) return { block: true, reason: `file-guard: "${abs}" is a dangling symlink` };
	if (isOpaquePath(real)) return opaqueVerdict(abs);
	if (isPiGuardFile(abs, piDir) || isPiGuardFile(real, piDir))
		return { block: true, reason: `file-guard: "${abs}" defines pi's guardrails; ask the user to change it by hand` };
	if (editRules instanceof Error) return { block: true, reason: `file-guard: edit rule list unavailable (${editRules.message})` };
	if (matchesAny(abs, editRules) || matchesAny(real, editRules))
		return { block: true, reason: `file-guard: "${abs}" is protected in Claude Code (an Edit ask/deny rule, a settings file or a .claude/hooks file) and pi has no prompt for it; ask the user to change it by hand` };
	const { code, stderr } = await run(abs);
	if (code === 0) return undefined;
	return { block: true, reason: stderr.trim() || `file-guard: block-config-edit.sh exited ${code ?? "abnormally"}` };
}

export function checkRead(abs: string, rules: RegExp[] | Error): Verdict {
	if (rules instanceof Error) return { block: true, reason: `file-guard: read deny list unavailable (${rules.message})` };
	let real: string | undefined;
	try {
		real = canonicalPath(abs);
	} catch {
		real = undefined;
	}
	if (isOpaquePath(abs) || (real !== undefined && isOpaquePath(real))) return opaqueVerdict(abs);
	if (matchesAny(abs, rules) || (real !== undefined && matchesAny(real, rules)))
		return { block: true, reason: `file-guard: "${abs}" matches a Read deny rule in claude-code/settings.json` };
	return undefined;
}

export default function fileGuard(pi: ExtensionAPI, run: HookRunner = runConfigEditHook, settingsPath = CLAUDE_SETTINGS) {
	let rules: RegExp[] | Error;
	let editRules: RegExp[] | Error;
	try {
		rules = loadReadDeny(settingsPath);
	} catch (e) {
		rules = e instanceof Error ? e : new Error(String(e));
	}
	try {
		editRules = loadEditBlock(settingsPath);
	} catch (e) {
		editRules = e instanceof Error ? e : new Error(String(e));
	}

	pi.on("tool_call", async (event, ctx) => {
		const isRead = READ_TOOLS.has(event.toolName);
		if (!isRead && !WRITE_TOOLS.has(event.toolName)) return undefined;
		const raw = (event.input as { path?: unknown }).path;
		if (raw !== undefined && typeof raw !== "string") return { block: true, reason: "file-guard: path is not a string" };
		// grep/find/ls default to the cwd; read/write/edit require a path.
		if (raw === undefined && !isRead) return { block: true, reason: "file-guard: missing path" };
		const abs = resolveToolPath(raw ?? ".", ctx.cwd);
		return isRead ? checkRead(abs, rules) : checkWrite(abs, run, PI_DIR, editRules);
	});
}
