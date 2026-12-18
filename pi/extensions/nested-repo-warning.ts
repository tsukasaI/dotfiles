import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nestedRepos } from "./shguard.ts";
import { SUBAGENT_ENV } from "./usage-log.ts";

export default function nestedRepoWarning(pi: ExtensionAPI, find: (cwd: string) => Promise<string[]> = nestedRepos) {
	if (process.env[SUBAGENT_ENV] === "1") return;
	let seen = new Set<string>();
	let lastError: string | undefined;

	async function check(ctx: ExtensionContext): Promise<void> {
		if (!ctx.hasUI) return;
		let found: string[];
		try {
			found = await find(ctx.cwd);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			if (message !== lastError) {
				lastError = message;
				ctx.ui.notify(`nested-repo-warning: could not check: ${message}`, "warning");
			}
			return;
		}
		lastError = undefined;
		const fresh = found.filter((p) => !seen.has(p));
		seen = new Set(found);
		if (fresh.length === 0) return;
		ctx.ui.notify(
			`Nested git repositories in this repository's index: ${fresh.map((p) => JSON.stringify(p)).join(", ")}. ` +
				"git run by hand here (git status, git diff) can run commands set in their config. " +
				"If you did not add them, inspect <path>/.git before running git here.",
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
