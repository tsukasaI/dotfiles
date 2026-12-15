# Rendered per run: base comes from prepush's template (no second copy of its lists), so $base is that render.
$cs[0].sandbox as $claude
| def clean: map(select(. != "" and . != "/hooks" and . != "/config")) | unique;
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
      | map(select(. != "~/.cache" and ($dropDot != "1" or . != ".")))
      | clean
    ),
    denyWrite: ($base.filesystem.denyWrite + $claude.filesystem.denyWrite + [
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
