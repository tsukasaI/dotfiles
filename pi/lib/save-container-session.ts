#!/usr/bin/env bun
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { defaultDbPath, saveSession } from "./save-session.ts";

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_SESSION_FILES = 100;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const MAX_DEPTH = 6;

export interface Limits {
	maxFileBytes: number;
	maxTotalBytes: number;
	maxSessionFiles: number;
	maxEntries: number;
	maxDepth: number;
}

const DEFAULT_LIMITS: Limits = { maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES, maxSessionFiles: MAX_SESSION_FILES, maxEntries: MAX_ENTRIES, maxDepth: MAX_DEPTH };

export function containerLogsRoot(home: string): string {
	return join(home, ".local", "share", "claude-logs", "pi-container");
}

export interface ImportResult {
	saved: number;
	problems: string[];
	removed: boolean;
}

export function importContainerSessions(
	runDir: string,
	workspace: string,
	home: string,
	dbPath: string = defaultDbPath(home),
	limits: Limits = DEFAULT_LIMITS,
): ImportResult {
	if (!isAbsolute(workspace)) throw new Error("the workspace must be an absolute path");
	const root = realpathSync(containerLogsRoot(home));
	const dir = realpathSync(runDir);
	if (dirname(dir) !== root) throw new Error(`not a run directory under ${root}: ${dir}`);

	const problems: string[] = [];
	const files: string[] = [];
	let entries = 0;
	let overflow = false;
	const pending: Array<[string, number]> = [[dir, 0]];
	while (pending.length > 0 && !overflow) {
		const [current, depth] = pending.pop()!;
		for (const name of readdirSync(current).sort()) {
			if (++entries > limits.maxEntries) {
				problems.push(`more than ${limits.maxEntries} entries`);
				overflow = true;
				break;
			}
			const path = join(current, name);
			const st = lstatSync(path);
			if (st.isDirectory()) {
				if (depth + 1 > limits.maxDepth) problems.push(`${printable(relative(dir, path))}: deeper than ${limits.maxDepth} levels`);
				else pending.push([path, depth + 1]);
			} else if (st.isFile() && name.endsWith(".jsonl")) {
				files.push(path);
			}
		}
	}
	files.sort();

	const id = basename(dir);
	let saved = 0;
	let total = 0;
	files.forEach((path, n) => {
		const rel = printable(relative(dir, path));
		if (n >= limits.maxSessionFiles) {
			if (n === limits.maxSessionFiles) problems.push(`more than ${limits.maxSessionFiles} session files; the rest were skipped`);
			return;
		}
		try {
			const r = readSessionFile(path, limits.maxFileBytes, limits.maxTotalBytes - total);
			if (r.over === "file") problems.push(`${rel}: over ${limits.maxFileBytes} bytes`);
			else if (r.over === "total") problems.push(`${rel}: would exceed ${limits.maxTotalBytes} bytes in total`);
			else {
				total += r.size;
				if (!saveSession(dbPath, r.text, "container", home, { sessionId: `container:${id}:${n}`, projectDir: workspace })) problems.push(`${rel}: not a pi session`);
				else saved++;
			}
		} catch (err) {
			problems.push(`${rel}: could not be saved (${err instanceof Error ? err.name : "error"})`);
		}
	});

	if (problems.length > 0) return { saved, problems, removed: false };
	rmSync(dir, { recursive: true, force: true });
	return { saved, problems, removed: true };
}

// File names come from the container and reach the terminal: an escape sequence in one must not.
function printable(s: string): string {
	return s.replace(/[^\x20-\x7e]/g, "?");
}

// O_NOFOLLOW guards only the last path component, and nothing here is atomic with the walk: the importer
// assumes no concurrent writer, which pi-container ensures by running it only after the container is gone.
function readSessionFile(path: string, maxBytes: number, remaining: number): { over: "file" | "total" } | { over?: undefined; text: string; size: number } {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) throw new Error("not a regular file");
		if (st.size > maxBytes) return { over: "file" };
		if (st.size > remaining) return { over: "total" };
		return { text: readFileSync(fd, "utf8"), size: st.size };
	} finally {
		closeSync(fd);
	}
}

if (import.meta.main) {
	try {
		const [runDir, workspace] = process.argv.slice(2);
		const home = process.env.HOME;
		if (!runDir || !workspace || !home) throw new Error("usage: save-container-session.ts <run-dir> <workspace>");
		const r = importContainerSessions(runDir, workspace, home);
		if (r.problems.length > 0) {
			console.error(`[save-container-session] ${r.saved} saved; kept ${printable(runDir)}:`);
			for (const p of r.problems) console.error(`  ${printable(p)}`);
			process.exit(1);
		}
	} catch (err) {
		console.error(`[save-container-session] failed: ${printable(err instanceof Error ? err.message : String(err))}`);
		process.exit(1);
	}
}
