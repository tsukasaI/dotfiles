// One malformed line or wrongly typed field must skip that value, never lose
// the session: everything read from the transcript is treated as `unknown`.

export interface SessionMeta {
  model: string;
  version: string;
  gitBranch: string;
  startedAt: string;
  endedAt: string;
  inputTokens: number;
  outputTokens: number;
  numUser: number;
  numAssistant: number;
  dayCounts: Map<string, number>;
}

export interface ValidHookInput {
  sessionId: string;
  transcriptPath: string;
  cwd: string;
  hookEventName: string;
  reason?: string;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// Local day, not UTC: a late-night session belongs to the day the user lived.
// Returns "" for an unparseable timestamp; callers must skip it.
export function localDay(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Only finite numbers are summed; a string such as "700" would otherwise
// concatenate ("700" + 2 -> "7002") instead of add.
export function sumTokens(usage: unknown): { input: number; output: number } {
  if (!isPlainObject(usage)) return { input: 0, output: 0 };
  return {
    input:
      asCount(usage.input_tokens) +
      asCount(usage.cache_creation_input_tokens) +
      asCount(usage.cache_read_input_tokens),
    output: asCount(usage.output_tokens),
  };
}

// A user line carrying only tool results is the tool's reply, not a prompt.
export function isToolResultOnly(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((b) => isPlainObject(b) && b.type === "tool_result")
  );
}

export function parseTranscript(lines: string[]): SessionMeta {
  const meta: SessionMeta = {
    model: "",
    version: "",
    gitBranch: "",
    startedAt: "",
    endedAt: "",
    inputTokens: 0,
    outputTokens: 0,
    numUser: 0,
    numAssistant: 0,
    dayCounts: new Map(),
  };
  const seenIds = new Set<string>();

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    const entry = parsed;

    // An unparseable timestamp is dropped entirely, so it can neither become
    // started_at/ended_at nor a day bucket.
    const rawTs = asString(entry.timestamp);
    const day = rawTs ? localDay(rawTs) : "";
    const ts = day ? rawTs : "";
    if (!meta.startedAt && ts) meta.startedAt = ts;
    if (ts) meta.endedAt = ts;

    const message = isPlainObject(entry.message) ? entry.message : undefined;

    let counted = false;

    switch (entry.type) {
      case "user":
        if (!isToolResultOnly(message?.content)) {
          meta.numUser++;
          counted = true;
        }
        meta.version ||= asString(entry.version);
        meta.gitBranch ||= asString(entry.gitBranch);
        break;

      case "assistant": {
        meta.model ||= asString(message?.model);
        // One JSONL line per content block, each repeating the message's id and usage.
        const id = asString(message?.id) || asString(entry.requestId);
        if (id && seenIds.has(id)) break;
        if (id) seenIds.add(id);
        meta.numAssistant++;
        counted = true;
        if (message?.usage !== undefined) {
          const tokens = sumTokens(message.usage);
          meta.inputTokens += tokens.input;
          meta.outputTokens += tokens.output;
        }
        break;
      }
    }

    if (counted && day) meta.dayCounts.set(day, (meta.dayCounts.get(day) ?? 0) + 1);
  }

  return meta;
}

export function validateHookInput(
  input: unknown,
): { ok: true; value: ValidHookInput } | { ok: false; error: string } {
  if (!isPlainObject(input)) return { ok: false, error: "hook input is not an object" };
  for (const key of ["session_id", "transcript_path", "cwd"] as const) {
    if (typeof input[key] !== "string" || input[key] === "") {
      return { ok: false, error: `hook input field ${key} is missing or not a string` };
    }
  }
  return {
    ok: true,
    value: {
      sessionId: input.session_id as string,
      transcriptPath: input.transcript_path as string,
      cwd: input.cwd as string,
      hookEventName: asString(input.hook_event_name),
      reason: typeof input.reason === "string" ? input.reason : undefined,
    },
  };
}
