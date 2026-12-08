import { afterEach, expect, test } from "bun:test";
import { piAgentDir } from "../lib/agent-dir.ts";

const prev = process.env.PI_CODING_AGENT_DIR;
afterEach(() => {
	if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = prev;
});

test("PI_CODING_AGENT_DIR wins; unset or empty falls back to ~/.pi/agent", () => {
	process.env.PI_CODING_AGENT_DIR = "/x/agent";
	expect(piAgentDir("/h")).toBe("/x/agent");
	process.env.PI_CODING_AGENT_DIR = "";
	expect(piAgentDir("/h")).toBe("/h/.pi/agent");
	delete process.env.PI_CODING_AGENT_DIR;
	expect(piAgentDir("/h")).toBe("/h/.pi/agent");
});
