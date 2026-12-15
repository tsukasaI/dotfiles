// Shared for the same reason as pi-tui-fake.ts: only the first mock.module() factory counts.
export const spawned: { command: string; cwd: string; env: NodeJS.ProcessEnv }[] = [];

export const piCodingAgentFake = {
	keyHint: () => "ctrl+o to expand",
	createBashToolDefinition: (_cwd: string, options: any) => ({
		name: "bash",
		promptSnippet: "built-in snippet",
		promptGuidelines: ["built-in guideline"],
		async execute(_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
			spawned.push(options.spawnHook({ command: params.command, cwd: ctx.cwd, env: { ...process.env } }));
			return { content: [{ type: "text", text: "ran" }] };
		},
	}),
};
