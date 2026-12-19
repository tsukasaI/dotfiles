import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOOK = join(import.meta.dir, "..", "claude-code/hooks/block-config-edit.sh");

type Outcome = { code: number | null; stderr: string };

function runRaw(stdin: string, env: Record<string, string> = {}): Outcome {
  const r = spawnSync("bash", [HOOK], { input: stdin, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, stderr: r.stderr };
}

function run(tool: "Edit" | "Write", filePath: unknown, env: Record<string, string> = {}): Outcome {
  return runRaw(JSON.stringify({ tool_name: tool, tool_input: { file_path: filePath } }), env);
}

function expectBlocked(out: Outcome, tag: string): void {
  expect(out.code).toBe(2);
  expect(out.stderr).toContain(`[BLOCKED: ${tag}]`);
}

describe("fail closed on unusable input", () => {
  test.each([
    ["empty stdin", ""],
    ["non-JSON", "not json"],
  ])("%s", (_name, stdin) => {
    expectBlocked(runRaw(stdin), "INTERNAL_ERROR");
  });
});

describe("file_path type", () => {
  test.each([
    ["tool_input without file_path", JSON.stringify({ tool_name: "Edit", tool_input: {} }), 0],
    ["file_path null", JSON.stringify({ tool_name: "Edit", tool_input: { file_path: null } }), 0],
    ["file_path empty string", JSON.stringify({ tool_name: "Edit", tool_input: { file_path: "" } }), 0],
  ])("%s is allowed", (_name, stdin, code) => {
    expect(runRaw(stdin).code).toBe(code);
  });

  test("a non-string file_path is blocked", () => {
    expectBlocked(run("Edit", 123), "INTERNAL_ERROR");
  });
});

describe("path form", () => {
  test.each([
    ["relative", "src/a.ts"],
    ["dot-relative", "./a.ts"],
    ["double slash", "/x//a.ts"],
    ["dot segment", "/x/./a.ts"],
    ["dotdot segment", "/x/../a.ts"],
    ["trailing dotdot", "/x/proj/.."],
  ])("%s", (_name, path) => {
    expectBlocked(run("Edit", path), "PATH_FORM");
  });
});

const ASCII_LOOKALIKES = [
  0x00df, 0x017f, 0x037e, 0x1e9e, 0x1fef, 0x212a, 0xfb00, 0xfb01, 0xfb02, 0xfb03, 0xfb04, 0xfb05, 0xfb06,
];

test("the lookalike list is every character whose Unicode case folding is ASCII", () => {
  const found: number[] = [];
  for (let cp = 0x80; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    // Not a lookalike: toUpperCase maps U+0131 to I, but Unicode case folding and APFS keep it apart from i.
    if (cp === 0x0131) continue;
    // Not toUpperCase first: it leaves U+1E9E as it is.
    const folded = String.fromCodePoint(cp).normalize("NFD").toLowerCase().toUpperCase().toLowerCase();
    if ([...folded].every((c) => c < "\u0080")) found.push(cp);
  }
  expect(found).toEqual(ASCII_LOOKALIKES);
});

describe.each(["C", "en_US.UTF-8"])("characters APFS treats as ASCII, LC_ALL=%s", (locale) => {
  const env = { LC_ALL: locale };

  test.each(ASCII_LOOKALIKES)("code point %d", (cp) => {
    const c = String.fromCodePoint(cp);
    expectBlocked(run("Edit", `/x/proj/a${c}b.ts`, env), "PATH_FORM");
    expectBlocked(run("Write", `/x/a${c}b/a.ts`, env), "PATH_FORM");
  });

  test.each(["/x/proj/disk/tasks.ts", "/x/proj/DISK/TASKS.ts", "/x/proj/メモ.md", "/x/proj/café.md", "/x/proj/cafe\u0301.md"])(
    "%s stays editable",
    (path) => {
      expect(run("Edit", path, env).code).toBe(0);
    },
  );
});

describe("matching is case-insensitive", () => {
  test.each([
    ["/x/proj/.GITLEAKS.TOML", "SECRET_SCAN_PROTECTION"],
    ["/x/CLAUDE-CODE/LIB/x.ts", "GUARDRAIL_PROTECTION"],
    ["/x/proj/PACKAGE-LOCK.JSON", "LOCKFILE_PROTECTION"],
  ])("%s", (path, tag) => {
    expectBlocked(run("Edit", path), tag);
  });
});

describe("guardrail files", () => {
  test.each([
    "/anyprefix/claude-code/hooks/save-transcript.ts",
    "/x/claude-code/lib/a.ts",
    "/x/claude-code/statusline.ts",
    "/x/proj/lefthook.yml",
    "/x/proj/.lefthook-local.yml",
    "/x/proj/.githooks/pre-push",
    "/x/dotfiles/pi/settings.json",
    "/x/dotfiles/.claude/worktrees/wt/pi/settings.json",
    "/x/dotfiles/.claude/worktrees/wt/pi/extensions/file-guard.ts",
    "/x/dotfiles/.claude/worktrees/wt/pi/pi-container",
    "/x/dotfiles/pi/pi-container",
    "/x/dotfiles/.claude/worktrees/wt/claude-code/lib/a.ts",
  ])("%s", (path) => {
    expectBlocked(run("Edit", path), "GUARDRAIL_PROTECTION");
  });

  test("other pi files in a worktree stay editable", () => {
    expect(run("Edit", "/x/dotfiles/.claude/worktrees/wt/pi/extensions/format.ts").code).toBe(0);
  });
});

describe("settings files are left to permission rules", () => {
  test.each(["/x/claude-code/settings.json", "/x/proj/.claude/settings.json", "/x/proj/.claude/settings.local.json"])(
    "%s",
    (path) => {
      expect(run("Edit", path).code).toBe(0);
    },
  );
});

describe("guards copied into the store are editable in the repo", () => {
  test.each([
    "/x/claude-code/hooks/block-config-edit.sh",
    "/x/claude-code/hooks/slop-guard.ts",
    "/x/claude-code/shguard/config.toml",
    "/x/dotfiles/git/agent-guard",
  ])("%s", (path) => {
    expect(run("Edit", path).code).toBe(0);
  });
});

describe("secret-scan config", () => {
  test.each(["/x/proj/.gitleaks.toml", "/x/proj/.gitleaksignore", "/x/claude-code/gitleaks/a.toml"])("%s", (path) => {
    expectBlocked(run("Write", path), "SECRET_SCAN_PROTECTION");
  });
});

describe("lockfiles", () => {
  test.each([
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "Cargo.lock",
    "go.sum",
    "go.work.sum",
    "lazy-lock.json",
    "flake.lock",
    "uv.lock",
    "unlisted-tool.lock",
    ".terraform.lock.hcl",
    "Package.resolved",
    "gradle.lockfile",
  ])("%s", (name) => {
    expectBlocked(run("Edit", `/x/proj/sub/${name}`), "LOCKFILE_PROTECTION");
  });

  test.each([
    "/x/proj/src/lock.ts",
    "/x/proj/src/db.lock.ts",
    "/x/proj/block",
    "/x/proj/flake.nix",
    "/x/proj/gradle.lockfile.md",
    "/x/proj/my.lock/a.ts",
  ])("%s stays editable", (path) => {
    expect(run("Edit", path).code).toBe(0);
  });
});

describe("symlinks", () => {
  let root = "";

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "block-config-edit-"));
    mkdirSync(join(root, "real/claude-code/lib"), { recursive: true });
    mkdirSync(join(root, "real/src"), { recursive: true });
    symlinkSync(join(root, "real/claude-code/lib"), join(root, "link"));
    symlinkSync(join(root, "real/src"), join(root, "safe-link"));
    symlinkSync(join(root, "nowhere"), join(root, "dangling"));
    mkdirSync(join(root, "real/\u017frc2"));
    symlinkSync(join(root, "real/\u017frc2"), join(root, "lookalike-link"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("a new file under a symlink to a protected dir is blocked by its resolved target", () => {
    expectBlocked(run("Write", join(root, "link/new.ts")), "GUARDRAIL_PROTECTION");
  });

  test("a new file under a symlink to an unprotected dir is allowed", () => {
    expect(run("Write", join(root, "safe-link/a.ts")).code).toBe(0);
  });

  test("a symlink target spelled with a character APFS treats as ASCII is blocked", () => {
    expectBlocked(run("Write", join(root, "lookalike-link/a.ts")), "PATH_FORM");
  });

  test("a dangling symlink is blocked", () => {
    expectBlocked(run("Write", join(root, "dangling")), "SYMLINK");
  });
});

describe("ordinary files", () => {
  test.each(["Edit", "Write"] as const)("%s allows ordinary project files", (tool) => {
    for (const path of ["/x/proj/src/a.ts", "/x/proj/.eslintrc.json", "/x/proj/README.md"]) {
      expect(run(tool, path).code).toBe(0);
    }
  });
});
