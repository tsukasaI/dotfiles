# Rendered per run: base comes from prepush's template (no second copy of its lists), so $base is that render.
$cs[0].sandbox as $claude
| def clean: map(select(. != "" and . != "/hooks" and . != "/config")) | unique;
def under($dir; $names): if $dir == "" then [] else $names | map($dir + "/" + .) end;
# git outside the sandbox follows these to a config that can name a command to run (core.fsmonitor, core.sshCommand),
# so denying .git/config alone is not enough.
def pointers: ["commondir", "gitdir", "config.worktree"];
def gitPointers:
  $dotGits
  + under($gitDir; pointers)
  + under($common; pointers + ["branches", "remotes"] + (pointers | map("worktrees/*/" + .)))
  + ($worktrees | map(under(.; pointers)) | add // [])
  + ($modules | map(under(.; pointers + ["config", "hooks", "branches", "remotes"])) | add // [])
  + under("~/**/.git"; pointers);
{
  network: {
    allowedDomains: $claude.network.allowedDomains,
    deniedDomains: [],
    allowUnixSockets: $claude.network.allowUnixSockets,
    allowLocalBinding: $claude.network.allowLocalBinding
  },
  filesystem: {
    denyRead: ($base.filesystem.denyRead + $claude.filesystem.denyRead + [
      "~/.gnupg/private-keys-v1.d", "~/.gnupg/openpgp-revocs.d",
      "~/.local/state/pi-bash-sandbox"
    ] | clean),
    allowRead: ($claude.filesystem.allowRead | clean),
    allowWrite: (
      $base.filesystem.allowWrite + $claude.filesystem.allowWrite
      | map(select(. != "~/.cache" and ($dropDot != "1" or . != ".") and ($trusted == "1" or . != $common)))
      | clean
    ),
    denyWrite: ($base.filesystem.denyWrite + $claude.filesystem.denyWrite + gitPointers + [
      $agent, $agentReal, "~/.pi/agent",
      "~/.zshenv", "~/.zprofile", "~/.zshrc",
      "~/.local/bin", $factoryReal,
      "~/.local/state/pi-bash-sandbox", "~/.cache/zsh",
      ($cwd + "/.pi"), ($cwd + "/.claude/settings.json"),
      ($cwd + "/.claude/settings.local.json"), ($cwd + "/.claude/hooks"),
      ($cwd + "/.claude/skills"),
      "~/**/.pi/extensions", "~/**/.pi/settings.json",
      "~/**/.claude/settings.json", "~/**/.claude/settings.local.json",
      "~/**/.claude/hooks", "~/**/.claude/skills"
    ] | clean)
  }
}
