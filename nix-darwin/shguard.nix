# Delete this file once shguard's flake has `packages.default` (tsukasaI/shguard#1114).
# No checkPhase: the differential tests need bash, brush and shfmt, and the
# release job runs `cargo test` before it publishes.
{ lib, rustPlatform, src }:
rustPlatform.buildRustPackage {
  pname = "shguard";
  version = (builtins.fromTOML (builtins.readFile "${src}/Cargo.toml")).workspace.package.version;
  inherit src;
  cargoLock.lockFile = "${src}/Cargo.lock";
  cargoBuildFlags = [ "-p" "shguard" ];
  doCheck = false;
  meta = {
    description = "PreToolUse hook gating shell commands through a Creusot-verified kernel";
    license = with lib.licenses; [ mit asl20 ];
    mainProgram = "shguard";
  };
}
