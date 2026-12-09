# The pstack skills listed in ./pstack-skills.txt, copied from the pinned
# `pstack` flake input (docs/pstack-adoption.md). Installed at
# /etc/pstack-skills; setup.sh links each one into claude-code/skills/ and
# pi/settings.json reads the directory.
{ lib, runCommand, src }:
let
  lines = lib.splitString "\n" (builtins.readFile ./pstack-skills.txt);
  names = lib.filter (l: l != "" && !lib.hasPrefix "#" l) lines;
  # Checked at eval time, so flake-check in CI catches a renamed or dropped
  # skill, not only a local build.
  check = n:
    if builtins.match "[a-z0-9]+(-[a-z0-9]+)*" n == null then
      throw "pstack-skills.txt: bad skill name '${n}'"
    else if !builtins.pathExists "${src}/pstack/skills/${n}/SKILL.md" then
      throw "pstack-skills.txt: ${n} has no SKILL.md at the pinned rev"
    else n;
  checked =
    if names == [ ] then throw "pstack-skills.txt lists no skills"
    else if lib.unique names != names then throw "pstack-skills.txt has a duplicate name"
    else map check names;
in
runCommand "pstack-skills" { } ''
  mkdir -p "$out"
  ${lib.concatMapStrings (n: ''
    cp -R ${src}/pstack/skills/${n} "$out/${n}"
  '') checked}
  # Upstream's own test suites are not needed to run the skills, and
  # `bun test claude-code/skills` (lefthook skill-test) must not pick them up
  # through the links (statechart's need Java). The copies keep the store's
  # read-only modes, so make them writable before deleting.
  chmod -R u+w "$out"
  find "$out" -type f \( -name '*.test.*' -o -name '*_test.*' -o -name '*.spec.*' -o -name '*_spec.*' \) -delete
''
