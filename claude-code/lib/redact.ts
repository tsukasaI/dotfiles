// Regex, not gitleaks: spawning it at SessionEnd would add latency to every
// session close. Prefix-identifiable formats only: entropy heuristics would
// mangle ordinary code discussion in the transcript.

// Token start. Plain `\b` fails after a JSON escape: in `\nghp_...` the `n`
// and `g` are both word characters. So a preceding JSON escape (\n \r \t \b \f)
// also counts. Parsed strings don't need that branch; it stays for lines that
// fail to parse and direct redactSecrets() calls, and can over-redact a literal backslash-n.
const B = String.raw`(?:(?<![A-Za-z0-9_])|(?<=\\[nrtbf]))`;

export const REDACTIONS: Array<[RegExp, string]> = [
  [
    // Spans real and escaped newlines. Applied per string and per malformed
    // line, never across records, so a lazy match cannot splice records
    // together. {0,16384} bounds the work per start position (an RSA-8192 PEM
    // body is ~13KB escaped); a fail-open bound, re-measure if key sizes grow.
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED:private-key]",
  ],
  [new RegExp(`${B}sk-ant-[A-Za-z0-9_-]{20,}`, "g"), "[REDACTED:anthropic-key]"],
  [new RegExp(`${B}sk-[A-Za-z0-9_-]{20,}`, "g"), "[REDACTED:api-key]"],
  [new RegExp(`${B}gh[pousr]_[A-Za-z0-9]{20,}`, "g"), "[REDACTED:github-token]"],
  [new RegExp(`${B}github_pat_[A-Za-z0-9_]{20,}`, "g"), "[REDACTED:github-token]"],
  [new RegExp(`${B}xox[baprs]-[A-Za-z0-9-]{10,}`, "g"), "[REDACTED:slack-token]"],
  [new RegExp(`${B}(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\\b`, "g"), "[REDACTED:aws-key-id]"],
  [new RegExp(`${B}AIza[0-9A-Za-z_-]{35}`, "g"), "[REDACTED:google-key]"],
  [
    // Anchored at the start of a [A-Za-z0-9_-] run, with a lookahead for the other
    // two segments: a scan from every `eyJ` inside a long run is quadratic. $1 is
    // the text before the first `eyJ` that follows a `-`, a JSON escape letter or
    // the run start, which the rule leaves in place.
    new RegExp(
      `(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b)` +
        `((?:(?<=\\\\)[nrtbf])?(?:[A-Za-z0-9_-]*?-)??)` +
        `eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b`,
      "g",
    ),
    "$1[REDACTED:jwt]",
  ],
  [new RegExp(`${B}Bearer\\s+[A-Za-z0-9._~+/=-]{20,}`, "g"), "Bearer [REDACTED:token]"],
  [new RegExp(`${B}[rs]k_(?:live|test)_[A-Za-z0-9]{16,}`, "g"), "[REDACTED:stripe-key]"],
  [new RegExp(`${B}npm_[A-Za-z0-9]{36}\\b`, "g"), "[REDACTED:npm-token]"],
  [new RegExp(`${B}glpat-[A-Za-z0-9_-]{20,}`, "g"), "[REDACTED:gitlab-token]"],
  [new RegExp(`${B}hf_[A-Za-z0-9]{30,}`, "g"), "[REDACTED:huggingface-token]"],
  [new RegExp(`${B}GOCSPX-[A-Za-z0-9_-]{20,}`, "g"), "[REDACTED:google-oauth-secret]"],
  [new RegExp(`${B}ya29\\.[A-Za-z0-9_-]{20,}`, "g"), "[REDACTED:google-access-token]"],
  [new RegExp(`${B}dop_v1_[a-f0-9]{64}\\b`, "g"), "[REDACTED:digitalocean-token]"],
  [new RegExp(`${B}SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}`, "g"), "[REDACTED:sendgrid-key]"],
  [
    // Separate from the PEM rule above: the armor line ends "KEY BLOCK-----",
    // which `PRIVATE KEY-----` cannot match. Same bounded span and per-string
    // application as that rule.
    /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]{0,16384}?-----END PGP PRIVATE KEY BLOCK-----/g,
    "[REDACTED:pgp-private-key]",
  ],
  [
    new RegExp(`${B}(Authorization:\\s*Basic\\s+)[A-Za-z0-9+/]{8,}={0,2}`, "gi"),
    "$1[REDACTED:basic-auth]",
  ],
  [
    // The secret key has no prefix of its own, so only the assignment form is
    // recognizable. Quote/backslash runs are allowed around the separator
    // because JSON text is escaped (`\"aws_secret_access_key\": \"...`).
    new RegExp(
      `${B}(aws_secret_access_key["'\\\\\\s]*[=:]["'\\\\\\s]*)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])`,
      "gi",
    ),
    "$1[REDACTED:aws-secret-key]",
  ],
  [
    // user:password@ in a URL. `"` and `\` are excluded so a match can't span
    // a JSON string boundary; a `/` before the `@` (path, port-then-path)
    // means it isn't userinfo.
    // The last scheme character, not a scan of the whole scheme: a scan from each start
    // in a long run of scheme characters is quadratic. $1 keeps the scheme as written.
    new RegExp(`([a-z0-9+.-]:\\/\\/)[^\\s/:@"\\\\]+:[^\\s/@"\\\\]+@`, "gi"),
    "$1[REDACTED:url-creds]@",
  ],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, label] of REDACTIONS) out = out.replace(re, label);
  return out;
}

// What a record becomes when it had a hit but is too deep for JSON.stringify
// (a RangeError near depth 50000 in bun): its content is dropped, not stored raw.
export const TOO_DEEP = JSON.stringify({ type: "redacted", reason: "too-deep" });

// An explicit stack, not recursion, so depth never reaches the native stack
// limit. Objects are built with a null prototype: a parsed "__proto__" key
// stays an own property instead of hitting the Object.prototype setter.
// Children are pushed in reverse so they are assigned in source order.
function redactValue(root: unknown, hit: { changed: boolean }): unknown {
  let result: unknown;
  const stack: Array<[unknown, (v: unknown) => void]> = [[root, (v) => (result = v)]];
  while (stack.length > 0) {
    const [v, set] = stack.pop()!;
    if (typeof v === "string") {
      const r = redactSecrets(v);
      if (r !== v) hit.changed = true;
      set(r);
    } else if (Array.isArray(v)) {
      const out: unknown[] = new Array(v.length);
      set(out);
      for (let i = v.length - 1; i >= 0; i--) stack.push([v[i], (x) => (out[i] = x)]);
    } else if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = Object.create(null);
      set(out);
      const entries = Object.entries(v);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, x] = entries[i]!;
        const rk = redactSecrets(k);
        if (rk !== k) hit.changed = true;
        stack.push([x, (y) => (out[rk] = y)]);
      }
    } else {
      set(v);
    }
  }
  return result;
}

// Not redactSecrets() on the raw JSONL: each record's strings are redacted
// after parsing, so a token after a newline or tab is seen as written, not
// behind a `\n` / `\t` escape. Records with no hit stay byte-for-byte; ones
// that fail to parse fall back to raw-line redaction.
export function redactTranscript(jsonl: string): string {
  return jsonl
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return redactSecrets(line);
      }
      const hit = { changed: false };
      const redacted = redactValue(parsed, hit);
      if (!hit.changed) return line;
      try {
        return JSON.stringify(redacted);
      } catch {
        return TOO_DEEP;
      }
    })
    .join("\n");
}
