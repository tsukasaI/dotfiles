// Shared for the same reason as pi-tui-fake.ts: only the first mock.module() factory counts.
export const spawned: { command: string; cwd: string; env: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal }[] = [];

// mock.module() copies the functions below, so a test changes their behavior here, not by replacing them.
export const bashToolFake = { throws: false, ignoresSpawnHook: false };

export const piCodingAgentFake = {
	keyHint: () => "ctrl+o to expand",
	createBashToolDefinition: (_cwd: string, options: any) => {
		if (bashToolFake.throws) throw new Error("gone");
		return {
			name: "bash",
			promptSnippet: "built-in snippet",
			promptGuidelines: ["built-in guideline"],
			async execute(_id: string, params: any, signal: any, _onUpdate: any, ctx: any) {
				const plain = { command: params.command, cwd: ctx.cwd, env: { ...process.env } };
				const context = bashToolFake.ignoresSpawnHook ? plain : options.spawnHook(plain);
				spawned.push({ ...context, timeout: params.timeout, signal });
				return { content: [{ type: "text", text: "ran" }] };
			},
		};
	},
};
