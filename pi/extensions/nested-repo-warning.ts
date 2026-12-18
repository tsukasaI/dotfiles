import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nestedRepos } from "./shguard.ts";
import { SUBAGENT_ENV } from "./usage-log.ts";

export type Nested = { path: string; id: string };

const MAX_SHOWN = 10;
const MAX_PATH = 200;

const git = async (cwd: string, args: string[], env: Record<string, string> = {}) =>
	(await promisify(execFile)("git", args, { cwd, env: { ...process.env, ...env }, timeout: 10_000, maxBuffer: 128 * 1024 * 1024 })).stdout;

const real = (p: string) => {
	try {
		return realpathSync(p);
	} catch {
		return undefined;
	}
};

/**
 * Nested repositories listed in the index of every worktree of cwd's repository: sandboxed code in a linked worktree can
 * write the shared git dir, so a gitlink can appear in the main checkout's index or another worktree's.
 * git only ever runs in this worktree's root. The records of the other worktrees come from files the sandbox can write,
 * and a repository they name could carry a config that makes even ls-files run a command, so their indexes are read
 * through GIT_INDEX_FILE and their roots are only checked for a .git, never entered.
 */
export async function nestedReposInAllWorktrees(cwd: string): Promise<Nested[]> {
	let root: string;
	try {
		root = (await git(cwd, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
	} catch (e) {
		if ((e as { killed?: boolean }).killed) throw e;
		return [];
	}
	const paths = new Set((await nestedRepos(cwd)).map((p) => join(root, p)));

	const common = (await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(/\n$/, "");
	const others: { root: string; index: string }[] = [];
	const first = (await git(root, ["worktree", "list", "--porcelain", "-z"])).split("\0\0")[0].split("\0");
	const main = first.find((f) => f.startsWith("worktree "));
	if (main && !first.includes("bare")) others.push({ root: main.slice("worktree ".length), index: join(common, "index") });
	const admin = join(common, "worktrees");
	let ids: string[] = [];
	try {
		ids = readdirSync(admin);
	} catch {}
	for (const id of ids) {
		try {
			const gitdir = readFileSync(join(admin, id, "gitdir"), "utf8").trim();
			others.push({ root: dirname(resolve(join(admin, id), gitdir)), index: join(admin, id, "index") });
		} catch {}
	}

	const self = real(root);
	for (const o of others) {
		const top = real(o.root);
		if (!top || top === self || !existsSync(o.index)) continue;
		const out = await git(root, ["ls-files", "-s", "-z"], { GIT_INDEX_FILE: o.index });
		for (const e of out.split("\0")) {
			if (e.startsWith("160000 ")) paths.add(join(top, e.slice(e.indexOf("\t") + 1)));
		}
	}

	const found: Nested[] = [];
	for (const path of paths) {
		try {
			const st = lstatSync(join(path, ".git"));
			found.push({ path, id: `${st.dev}:${st.ino}` });
		} catch {}
	}
	return found;
}

const escapeInvisible = (s: string) =>
	s.replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const show = (path: string) => {
	const chars = [...path];
	return escapeInvisible(JSON.stringify(chars.length > MAX_PATH ? `${chars.slice(0, MAX_PATH).join("")}…` : path));
};

export default function nestedRepoWarning(pi: ExtensionAPI, find: (cwd: string) => Promise<Nested[]> = nestedReposInAllWorktrees) {
	if (process.env[SUBAGENT_ENV] === "1") return;
	let seen = new Set<string>();
	let lastError: string | undefined;

	async function check(ctx: ExtensionContext): Promise<void> {
		if (!ctx.hasUI) return;
		let found: Nested[];
		try {
			found = await find(ctx.cwd);
		} catch (err) {
			const message = escapeInvisible(err instanceof Error ? err.message : String(err));
			if (message !== lastError) {
				lastError = message;
				ctx.ui.notify(`nested-repo-warning: could not check: ${message}`, "warning");
			}
			return;
		}
		lastError = undefined;
		const key = (n: Nested) => `${n.path}\0${n.id}`;
		const fresh = found.filter((n) => !seen.has(key(n)));
		seen = new Set(found.map(key));
		if (fresh.length === 0) return;
		const shown = fresh.slice(0, MAX_SHOWN).map((n) => show(n.path));
		const more = fresh.length > MAX_SHOWN ? `, and ${fresh.length - MAX_SHOWN} more` : "";
		ctx.ui.notify(
			"Nested git repositories are listed in this repository's index. " +
				"git run by hand here (git status, git diff) can run commands set in their config. " +
				"If you did not add them, do not cd into them (the shell prompt runs git there), " +
				"and first read <path>/.git/config from here with cat -v (if .git is a file, the config of the directory it names). " +
				`Paths: ${shown.join(", ")}${more}`,
			"warning",
		);
	}

	pi.on("session_start", async (_event, ctx) => {
		seen = new Set();
		lastError = undefined;
		await check(ctx);
	});
	pi.on("before_agent_start", async (_event, ctx) => {
		await check(ctx);
	});
	pi.on("agent_settled", async (_event, ctx) => {
		await check(ctx);
	});
}
