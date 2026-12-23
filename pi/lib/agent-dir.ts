import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// pi's own rule: PI_CODING_AGENT_DIR moves the agent dir, an empty value
// counts as unset, a leading ~ or ~/ expands to home (not ~user), a file://
// URL becomes its path, and the rest resolves against the cwd. shguard.ts pins the result in pi's own env, so every child inherits it.
export function piAgentDir(home = homedir(), cwd?: string): string {
	const v = process.env.PI_CODING_AGENT_DIR;
	if (!v) return join(home, ".pi", "agent");
	if (v === "~") return home;
	if (v.startsWith("~/")) return join(home, v.slice(2));
	if (v.startsWith("file://")) return resolve(fileURLToPath(v));
	return isAbsolute(v) ? resolve(v) : resolve(cwd ?? process.cwd(), v);
}
