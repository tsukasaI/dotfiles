import { homedir } from "node:os";
import { join } from "node:path";

// pi's own rule: PI_CODING_AGENT_DIR moves the agent dir, and an empty value
// counts as unset. pi-factory applies the same rule in bash
// (${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}).
export function piAgentDir(home = homedir()): string {
	return process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
}
