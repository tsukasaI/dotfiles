{ coreutils, git, jq, writeShellApplication }:
writeShellApplication {
  name = "git-sandbox-paths";
  runtimeInputs = [ coreutils git jq ];
  text = builtins.readFile ./git-sandbox-paths.sh;
}
