# Rendered per run: $TMPDIR and a worktree's git common dir differ per invocation.
def under($dir; $names): if $dir == "" then [] else $names | map($dir + "/" + .) end;
# git outside the sandbox follows these to a config that can name a command to run (core.fsmonitor, core.sshCommand),
# so denying .git/config alone is not enough.
def pointers: ["commondir", "gitdir", "config.worktree"];
def worktreePointers: pointers | map("worktrees/*/" + .);
def commonDenies($c): under($c; ["hooks", "config"] + pointers + ["branches", "remotes"] + worktreePointers);
def gitPointers:
  $git.dotGits
  + under($git.gitDir; pointers)
  + ([$git.common] + $git.denyCommons | map(commonDenies(.)) | add)
  + ($git.worktrees | map(under(.; pointers)) | add // [])
  + ($git.denyGitDirs | map(under(.; pointers)) | add // [])
  + ($git.modules | map(commonDenies(.)) | add // [])
  # Not branches/remotes here: the glob would match refs/remotes and break fetch in submodules.
  + (["~/**/.git/modules/**", "~/**/.git/worktrees/*/modules/**"] | map(under(.; pointers + ["config", "hooks"])) | add)
  + under("~/**/.git"; pointers + ["branches", "remotes"] + worktreePointers);
{
  # Loopback bind only: workerd/miniflare test runtimes listen on 127.0.0.1.
  network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: true },
  filesystem: {
    denyRead: [
      "~/.ssh", "~/.aws", "~/.gnupg", "~/.kube", "~/.docker/config.json",
      "~/.config/gh", "~/.config/gcloud", "~/.netrc", "~/.npmrc", "~/.pypirc",
      "~/.pgpass", "~/.claude", "~/.claude.json", "~/.pi/agent/auth.json",
      "~/Library/Application Support/turso",
      "~/.local/share/claude-logs", "~/.local/state/shguard", "~/.local/state/deck",
      "~/.local/share/deck",
      "~/.pi/agent/sessions", "~/.zsh_history", "~/.bash_history",
      "~/.local/state/prepush-sandbox", "~/.local/state/pi-bash-sandbox"
    ],
    # Not the whole pnpm store: wrapped code could then poison packages that
    # other repos and unwrapped runs install. A frozen install that is already
    # up to date only takes these locks (paths from the kernel's deny log).
    allowWrite: [
      ".", $tmp, "~/.cache"
    ] + (if $git.trusted and $git.common != "" then [$git.common] else [] end) + [
      "/private/tmp/pnpm-dir-locks-\($uid)",
      "/private/tmp/pnpm-store-operation-locks-\($uid)",
      # Not a * for the version: the glob form was still denied in a test run.
      "~/Library/pnpm/package-manager-store/v11/tmp/engine-locks",
      "~/Library/Preferences/.wrangler/logs",
      # cargo's lock and cache-tracking files; ~/.cargo/registry stays read-only.
      "~/.cargo/.package-cache", "~/.cargo/.package-cache-mutate", "~/.cargo/.global-cache"
    ],
    # The files that decide what the next push runs, so wrapped code cannot
    # unwrap or skip it (same set as settings.json's sandbox denyWrite).
    denyWrite: [
      "~/**/lefthook.*", "~/**/lefthook-local.*", "~/**/.lefthook*",
      "~/**/.gitleaks.toml", "~/**/.gitleaksignore",
      "~/**/.git/hooks", "~/**/.githooks", "~/**/.git/config", "~/.cache/zsh",
      "~/.local/state/prepush-sandbox", "~/.local/state/pi-bash-sandbox",
      # pi loads code from both caches outside the sandbox. Keep the second even
      # if that stops: srt also pins the parents of a denied path.
      "~/.cache/pi", $tmp + "/node-compile-cache"
    ] + gitPointers
  }
}
