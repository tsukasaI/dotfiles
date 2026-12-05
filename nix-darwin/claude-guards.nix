{ lib, bash, bun, coreutils, diffutils, git, gnugrep, gnused, jq, perl, shguard, symlinkJoin, writeShellApplication, repoDir }:
let
  files = [
    "claude-code/hooks/block-config-edit.sh"
    "claude-code/hooks/slop-guard.ts"
    "claude-code/hooks/slop-phrases.conf"
    "claude-code/hooks/agent-browser-guard.ts"
    "claude-code/shguard/config.toml"
    "git/agent-guard"
  ];
  # A store copy, not the repo path: Claude can edit the repo, and the copy
  # changes only when the user runs darwin-rebuild switch.
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions (map (f: ../. + "/${f}") files);
  };
in
symlinkJoin {
  name = "claude-guards";
  paths = [
    (writeShellApplication {
      name = "block-config-edit";
      runtimeInputs = [ coreutils jq ];
      text = ''exec ${bash}/bin/bash ${src}/claude-code/hooks/block-config-edit.sh'';
    })
    (writeShellApplication {
      name = "slop-guard";
      text = ''exec ${bun}/bin/bun --config=/dev/null ${src}/claude-code/hooks/slop-guard.ts'';
    })
    (writeShellApplication {
      name = "agent-browser-guard";
      # Not exec: the guard fails closed only if a crash exits 2, which the
      # settings hook used to get from `|| exit 2`.
      text = ''${bun}/bin/bun --config=/dev/null ${src}/claude-code/hooks/agent-browser-guard.ts || exit 2'';
    })
    (writeShellApplication {
      name = "agent-guard";
      runtimeInputs = [ git gnugrep gnused perl ];
      text = ''exec ${bash}/bin/sh ${src}/git/agent-guard "$@"'';
    })
    (writeShellApplication {
      name = "shguard-hook";
      # Not a wrapped `shguard`: tests/shguard-parity-check.sh and the
      # hooks-guardrails procedure check a candidate config via SHGUARD_CONFIG.
      text = ''SHGUARD_CONFIG=${src}/claude-code/shguard/config.toml exec ${shguard}/bin/shguard'';
    })
    (writeShellApplication {
      name = "guard-diff";
      runtimeInputs = [ diffutils ];
      text = ''
        status=0
        ${lib.concatMapStrings (f: ''
          diff -u --label "active/${f}" --label "repo/${f}" ${src}/${f} ${repoDir}/${f} || status=1
        '') files}
        exit "$status"
      '';
    })
  ];
}
