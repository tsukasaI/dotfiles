# Rendered per run: base comes from prepush's template (no second copy of its lists), so $base is that render.
$cs[0] as $claude
| def clean: map(select(. != "")) | unique;
def rules($name; $tool):
  ($claude.permissions[$name]) as $list
  | if ($list | type) != "array" then error("pi-bash-sandbox: permissions.\($name) is missing from settings.json") else
      [ $list[] | select(type == "string")
        | capture("^" + $tool + "\\((?<body>.*)\\)$")?
        | .body | sub("/\\*\\*$"; "")
        | if startswith("~/") or startswith("**/") then . else error("pi-bash-sandbox: cannot use \($tool) rule in permissions.\($name): \(.)") end ]
    end;
rules("deny"; "Read") as $readRules
| if ($readRules | length) == 0 then error("pi-bash-sandbox: permissions.deny has no Read rule") else . end
| $claude.sandbox as $sandbox
| {
  network: {
    allowedDomains: $sandbox.network.allowedDomains,
    deniedDomains: [],
    allowUnixSockets: ($sandbox.network.allowUnixSockets | map(select(test("^(/private)?/tmp/claude-[^/]+$") | not))),
    allowLocalBinding: $sandbox.network.allowLocalBinding
  },
  filesystem: {
    denyRead: ($base.filesystem.denyRead + $sandbox.filesystem.denyRead + $readRules + [
      "~/.gnupg/private-keys-v1.d", "~/.gnupg/openpgp-revocs.d",
      "~/**/.wrangler",
      ($agent + "/auth.json"), ($agent + "/sessions"),
      ($agentReal + "/auth.json"), ($agentReal + "/sessions")
    ] | clean),
    allowRead: ($sandbox.filesystem.allowRead | clean),
    allowWrite: (
      $base.filesystem.allowWrite + $sandbox.filesystem.allowWrite
      | map(select(. != "~/.cache" and ($dropDot != "1" or . != ".") and (startswith("/private/tmp/claude-") | not)))
      # Not on trusted alone: that only says the repository's record points back
      # here, not that the directory is a .git. No glob characters: srt would
      # read the path as a pattern.
      | . + [$ownTmp] + (if $git.trusted and ($git.common | test("/\\.git(/|$)") and (test("[*?\\[\\]]") | not)) then [$git.common] else [] end)
      | clean
    ),
    denyWrite: ($base.filesystem.denyWrite + $sandbox.filesystem.denyWrite
      + rules("deny"; "Edit") + rules("ask"; "Edit") + [
      $agent, $agentReal, "~/.pi/agent",
      "~/.zshenv", "~/.zprofile", "~/.zshrc",
      "~/.local/bin",
      "~/.cache/zsh",
      ($cwd + "/.pi"), ($cwd + "/.claude/settings.json"),
      ($cwd + "/.claude/settings.local.json"), ($cwd + "/.claude/hooks"),
      ($cwd + "/.claude/skills"),
      "~/**/.pi/extensions", "~/**/.pi/settings.json",
      "~/**/.claude/settings.json", "~/**/.claude/settings.local.json",
      "~/**/.claude/hooks", "~/**/.claude/skills"
    ] | clean)
  }
}
