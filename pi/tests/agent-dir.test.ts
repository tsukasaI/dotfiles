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

test("a leading ~ or ~/ expands to home, ~user does not", () => {
	process.env.PI_CODING_AGENT_DIR = "~";
	expect(piAgentDir("/h", "/w")).toBe("/h");
	process.env.PI_CODING_AGENT_DIR = "~/x";
	expect(piAgentDir("/h", "/w")).toBe("/h/x");
	process.env.PI_CODING_AGENT_DIR = "~foo";
	expect(piAgentDir("/h", "/w")).toBe("/w/~foo");
});

test("a file:// URL becomes its path", () => {
	process.env.PI_CODING_AGENT_DIR = "file:///x/my%20agent/";
	expect(piAgentDir("/h", "/w")).toBe("/x/my agent");
});

test("a relative path resolves against the cwd", () => {
	process.env.PI_CODING_AGENT_DIR = "a/b";
	expect(piAgentDir("/h", "/w")).toBe("/w/a/b");
	process.env.PI_CODING_AGENT_DIR = "../a";
	expect(piAgentDir("/h", "/w/sub")).toBe("/w/a");
});
