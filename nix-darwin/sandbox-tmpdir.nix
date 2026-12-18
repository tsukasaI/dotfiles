{ coreutils, writeShellApplication }:
writeShellApplication {
  name = "sandbox-tmpdir";
  runtimeInputs = [ coreutils ];
  text = builtins.readFile ./sandbox-tmpdir.sh;
}
