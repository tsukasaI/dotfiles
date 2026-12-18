import { describe, expect, test } from "bun:test";
import { REDACTIONS, TOO_DEEP, redactSecrets, redactTranscript } from "./redact";

const a = (n: number) => "a".repeat(n);
// Fixtures are assembled from fragments so the repo's own secret scanner does
// not flag these fake credentials as literals.
const BEGIN = (kind = "") => `-----BEGIN ${kind}${"PRIVATE"} KEY-----`;
const END = (kind = "") => `-----END ${kind}${"PRIVATE"} KEY-----`;
const PGP_BEGIN = `-----BEGIN PGP ${"PRIVATE"} KEY BLOCK-----`;
const PGP_END = `-----END PGP ${"PRIVATE"} KEY BLOCK-----`;
const SAMPLES: Record<string, { token: string; stays?: string }> = {
  "[REDACTED:private-key]": {
    token: `${BEGIN("RSA ")}\nMIIEpAIBAAKCAQEA\nabc\n${END("RSA ")}`,
  },
  "[REDACTED:anthropic-key]": { token: `sk-ant-${a(24)}` },
  "[REDACTED:api-key]": { token: `sk-${a(24)}` },
  "[REDACTED:github-token]": { token: `ghp_${a(36)}` },
  "[REDACTED:slack-token]": { token: `${"xoxb"}-1234567890-abcdef` },
  "[REDACTED:aws-key-id]": { token: `${"AKIA"}ABCDEFGHIJKLMNOP` },
  "[REDACTED:google-key]": { token: `AIza${a(35)}` },
  "[REDACTED:jwt]": { token: `eyJ${a(12)}.eyJ${a(12)}.${a(12)}` },
  "Bearer [REDACTED:token]": { token: `Bearer ${a(30)}` },
  "[REDACTED:stripe-key]": { token: `sk_live_${a(20)}` },
  "[REDACTED:npm-token]": { token: `npm_${a(36)}` },
  "[REDACTED:gitlab-token]": { token: `glpat-${a(24)}` },
  "[REDACTED:huggingface-token]": { token: `hf_${a(34)}` },
  "[REDACTED:google-oauth-secret]": { token: `GOCSPX-${a(24)}` },
  "[REDACTED:google-access-token]": { token: `ya29.${a(24)}` },
  "[REDACTED:digitalocean-token]": { token: `dop_v1_${a(64)}` },
  "[REDACTED:sendgrid-key]": { token: `SG.${a(22)}.${a(22)}` },
  "[REDACTED:pgp-private-key]": {
    token: `${PGP_BEGIN}\nlQOYBGabc\nxyz\n${PGP_END}`,
  },
  "[REDACTED:basic-auth]": {
    token: `Authorization: Basic ${a(24)}`,
    stays: "Authorization: Basic ",
  },
  "[REDACTED:aws-secret-key]": {
    token: `aws_secret_access_key=${a(40)}`,
    stays: "aws_secret_access_key=",
  },
  "[REDACTED:url-creds]": {
    token: "https://user:hunter2@example.com/x",
    stays: "https://",
  },
};

function secretOf(label: string): string {
  switch (label) {
    case "[REDACTED:aws-secret-key]":
      return a(40);
    case "[REDACTED:url-creds]":
      return "hunter2";
    case "[REDACTED:private-key]":
      return "MIIEpAIBAAKCAQEA";
    case "[REDACTED:pgp-private-key]":
      return "lQOYBGabc";
    case "[REDACTED:basic-auth]":
      return a(24);
    default:
      return SAMPLES[label]!.token;
  }
}

const PREFIXES: Array<[string, string]> = [
  ["start of text", ""],
  ["space", "x "],
  ["newline", "x\n"],
  ["tab", "x\t"],
  ["double quote", 'x"'],
  ["equals", "x="],
  ["carriage return", "x\r"],
  ["colon", "x: "],
];

const labelsOf = () =>
  REDACTIONS.map(([, repl]) => repl.replace(/^\$1/, "").replace(/@$/, ""));

describe("redaction samples", () => {
  test("every REDACTIONS label has a sample (and vice versa, modulo shared labels)", () => {
    const labels = new Set(labelsOf());
    for (const l of labels) {
      expect(Object.keys(SAMPLES)).toContain(l);
    }
    for (const l of Object.keys(SAMPLES)) expect(labels.has(l)).toBe(true);
  });
});

describe("redactTranscript: token after each boundary character", () => {
  for (const [label, sample] of Object.entries(SAMPLES)) {
    for (const [name, prefix] of PREFIXES) {
      test(`${label} after ${name}`, () => {
        const text = `${prefix}${sample.token} tail`;
        const line = JSON.stringify({ type: "user", content: text });
        const out = redactTranscript(line);
        expect(out).toContain(label.replace("Bearer [REDACTED:token]", "[REDACTED:token]"));
        expect(out).not.toContain(secretOf(label));
        expect(() => JSON.parse(out)).not.toThrow();
        if (sample.stays) expect(out).toContain(sample.stays);
      });
    }
  }

  test("github_pat_ rule", () => {
    for (const [, prefix] of PREFIXES) {
      const tok = `github_pat_${a(30)}`;
      const out = redactTranscript(JSON.stringify({ c: `${prefix}${tok}` }));
      expect(out).toContain("[REDACTED:github-token]");
      expect(out).not.toContain(tok);
    }
  });

  test("the issue #68 reproduction", () => {
    const out = redactTranscript(JSON.stringify("line\nghp_" + a(36)));
    expect(out).toBe('"line\\n[REDACTED:github-token]"');
  });
});

describe("redactSecrets on JSON-escaped text (malformed-line fallback)", () => {
  for (const [label, sample] of Object.entries(SAMPLES)) {
    for (const esc of ["\\n", "\\t", "\\r"]) {
      test(`${label} after ${esc}`, () => {
        // JSON.stringify writes the control character as the two-character escape.
        const json = JSON.stringify(`x${esc === "\\n" ? "\n" : esc === "\\t" ? "\t" : "\r"}${sample.token}`);
        expect(redactSecrets(json)).not.toContain(secretOf(label));
      });
    }
  }
});

describe("redactTranscript structure", () => {
  test("records without a secret are kept byte-for-byte", () => {
    const line = '{"type":"user",  "n":1.0,"t":"caf\\u00e9"}';
    expect(redactTranscript(`${line}\n`)).toBe(`${line}\n`);
  });

  test("blank lines and trailing newline are preserved", () => {
    const t = `{"a":1}\n\n{"b":"ghp_${a(36)}"}\n`;
    const out = redactTranscript(t);
    expect(out.split("\n").length).toBe(4);
    expect(out.endsWith("\n")).toBe(true);
    expect(out).not.toContain("ghp_");
  });

  test("malformed line falls back to raw redaction", () => {
    const out = redactTranscript(`{not json "\\nghp_${a(36)}`);
    expect(out).toContain("[REDACTED:github-token]");
    expect(out).not.toContain(a(36));
  });

  test("redacts nested values, array items and object keys", () => {
    const tok = `ghp_${a(36)}`;
    const out = redactTranscript(
      JSON.stringify({ m: { c: [{ t: `a\n${tok}` }] }, [`k\n${tok}`]: 1 }),
    );
    expect(out).not.toContain(tok);
    expect(JSON.parse(out).m.c[0].t).toBe("a\n[REDACTED:github-token]");
  });

  test("a rewritten record keeps key order and a __proto__ key", () => {
    const line = `{"z":1,"__proto__":{"a":1},"m":[2,3],"t":"ghp_${a(36)}"}`;
    const out = redactTranscript(line);
    expect(out).toBe('{"z":1,"__proto__":{"a":1},"m":[2,3],"t":"[REDACTED:github-token]"}');
  });

  test("private key spanning real newlines in one string is one redaction", () => {
    const pem = `${BEGIN()}\nAAAA\n${END()}`;
    const out = redactTranscript(JSON.stringify({ c: `before\n${pem}\nafter` }));
    expect(JSON.parse(out).c).toBe("before\n[REDACTED:private-key]\nafter");
  });

  test("an unterminated BEGIN in one record does not swallow later records", () => {
    const t = [
      JSON.stringify({ c: `${BEGIN()}\nnever closed` }),
      JSON.stringify({ c: "unrelated record" }),
      JSON.stringify({ c: END() }),
    ].join("\n");
    const out = redactTranscript(t);
    expect(out).toContain("unrelated record");
    expect(out).not.toContain("[REDACTED:private-key]");
  });

  test("a PGP block is not mistaken for a PEM key and spans real newlines", () => {
    const out = redactTranscript(JSON.stringify({ c: `x\n${PGP_BEGIN}\nlQOYBGabc\n${PGP_END}\ny` }));
    expect(JSON.parse(out).c).toBe("x\n[REDACTED:pgp-private-key]\ny");
  });

  test("Basic header is case-insensitive and keeps the header name", () => {
    const out = redactTranscript(JSON.stringify({ c: `curl -H "authorization: basic ${a(24)}=="` }));
    expect(JSON.parse(out).c).toBe('curl -H "authorization: basic [REDACTED:basic-auth]"');
  });

  test("ordinary text is untouched", () => {
    const s = JSON.stringify({ c: "see task-list and risk-averse, sk-short, ghp_short, hf_short, SG.a.b, Authorization: Basic x" });
    expect(redactTranscript(s)).toBe(s);
  });

  test("a word character before the token still blocks the match", () => {
    const s = JSON.stringify({ c: `xghp_${a(36)}` });
    expect(redactTranscript(s)).toBe(s);
  });
});

describe("redactSecrets: time on long runs", () => {
  const MB = 1024 * 1024;
  for (const unit of ["a.", "eyJ-", "-eyJaaaaaaaaaa"]) {
    test(`1 MB of ${unit} is redacted in under a second`, () => {
      const text = unit.repeat(Math.ceil(MB / unit.length));
      const start = performance.now();
      redactSecrets(text);
      expect(performance.now() - start).toBeLessThan(1000);
    });
  }
});

describe("redactSecrets: url-creds and jwt after a non-word character", () => {
  const jwt = `eyJ${a(12)}.eyJ${a(12)}.${a(12)}`;
  test("a scheme after a dash, a dot or a plus", () => {
    for (const lead of ["-", ".", "x.", "x-", "+"]) {
      expect(redactSecrets(`see ${lead}https://user:hunter2@example.com/x tail`)).toBe(
        `see ${lead}https://[REDACTED:url-creds]@example.com/x tail`,
      );
    }
  });
  test("a token after a dash keeps the text before it", () => {
    expect(redactSecrets(`token-${jwt} tail`)).toBe("token-[REDACTED:jwt] tail");
    expect(redactSecrets(`-${jwt}`)).toBe("-[REDACTED:jwt]");
  });
  test("a token after a JSON escape, escaped and real", () => {
    expect(redactSecrets(`x\\n${jwt} tail`)).toBe("x\\n[REDACTED:jwt] tail");
    expect(JSON.parse(redactTranscript(JSON.stringify(`x\n${jwt} tail`)))).toBe("x\n[REDACTED:jwt] tail");
  });
});

describe("redactTranscript: pathological nesting", () => {
  // The spaces make re-serialising differ from the raw line, so the two paths are distinguishable.
  const nested = (depth: number, inner: string) =>
    `{"type": "assistant", "input": ` + "[".repeat(depth) + inner + "]".repeat(depth) + "}";
  // Escapes the raw-line path missed (#111): ESC, a newline after Bearer, a tab.
  const tricky = () =>
    JSON.stringify([`\x1bsk-ant-${a(30)}`, `Bearer\n${a(30)}`, `\tsk-ant-${a(31)}`]);

  test("a deep record is redacted structurally, escapes included", () => {
    const line = nested(10000, tricky());
    const out = redactTranscript(line);
    expect(out).not.toBe(redactSecrets(line));
    expect(() => JSON.parse(out)).not.toThrow();
    expect(out).toContain("[REDACTED:anthropic-key]");
    expect(out).toContain("[REDACTED:token]");
    expect(out).not.toContain("sk-ant-");
    expect(out).not.toContain(a(30));
  });

  test("a record too deep to re-serialise is replaced, never stored raw", () => {
    let out = "";
    expect(() => {
      out = redactTranscript(nested(50000, tricky()));
    }).not.toThrow();
    expect(out).toBe(TOO_DEEP);
  });

  test("a deep record with no hit is kept byte-for-byte", () => {
    const line = nested(50000, JSON.stringify("nothing secret"));
    expect(redactTranscript(line) === line).toBe(true);
  });

  test("nesting at the old depth limit is re-serialised structurally", () => {
    const out = redactTranscript(nested(1500, JSON.stringify(`sk-ant-${a(30)}`)));
    expect(() => JSON.parse(out)).not.toThrow();
    expect(out).toContain("[REDACTED:anthropic-key]");
    expect(out).not.toContain("sk-ant-");
  });
});
