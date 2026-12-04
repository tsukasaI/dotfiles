import { execFile } from "node:child_process";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolveToolPath } from "./file-guard.ts";

const SLOP_GUARD = resolve(dirname(fileURLToPath(import.meta.url)), "../../claude-code/hooks/slop-guard.ts");
const PROSE = new Set([".md", ".mdx", ".txt"]);

type Block = { block: true; reason: string } | undefined;
export type Exec = (cmd: string, args: string[], opts: { cwd?: string; input?: string }) => Promise<{ code: number; stdout: string }>;

const exec: Exec = (cmd, args, { cwd, input }) =>
	new Promise((done) => {
		const child = execFile(cmd, args, { cwd, timeout: 10_000 }, (error, stdout) =>
			done({ code: error ? ((error as any).code ?? 1) : 0, stdout: String(stdout ?? "") }),
		);
		child.stdin?.end(input ?? "");
	});

export function slopPayload(toolName: string, input: any, abs: string): object | undefined {
	if (!PROSE.has(extname(abs).toLowerCase())) return undefined;
	if (toolName === "write") {
		if (typeof input?.content !== "string") return undefined;
		return { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: abs, content: input.content } };
	}
	const edits: any[] = Array.isArray(input?.edits) ? input.edits : [input];
	const pairs = edits.filter((e) => typeof e?.oldText === "string" && typeof e?.newText === "string");
	if (pairs.length === 0) return undefined;
	return {
		hook_event_name: "PreToolUse",
		tool_name: "Edit",
		tool_input: { file_path: abs, old_string: pairs.map((e) => e.oldText).join("\n"), new_string: pairs.map((e) => e.newText).join("\n") },
	};
}

export async function checkSlop(payload: object, run: Exec = exec): Promise<Block> {
	const { stdout } = await run("bun", ["--config=/dev/null", SLOP_GUARD], { input: JSON.stringify(payload) });
	try {
		const out = JSON.parse(stdout)?.hookSpecificOutput;
		if (out?.permissionDecision === "deny") return { block: true, reason: `slop-guard: ${out.permissionDecisionReason}` };
	} catch {
		// Not fail-closed, matching slop-guard itself: it enforces style, not safety.
	}
	return undefined;
}

export default function styleGuards(pi: ExtensionAPI, run: Exec = exec) {
	process.env.PI_AGENT = "1";
	pi.on("tool_call", async (event, ctx) => {
		try {
			const input = event.input as any;
			if ((event.toolName === "write" || event.toolName === "edit") && typeof input?.path === "string") {
				if (process.env.SLOP_GUARD_DISABLE === "1") return undefined;
				const payload = slopPayload(event.toolName, input, resolveToolPath(input.path, ctx.cwd));
				return payload ? await checkSlop(payload, run) : undefined;
			}
		} catch {
			// Not rethrown: pi blocks the tool when a tool_call handler throws.
		}
		return undefined;
	});
}
