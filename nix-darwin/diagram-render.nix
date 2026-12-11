{ lib, stdenvNoCC, bun }:
stdenvNoCC.mkDerivation {
  pname = "diagram-render";
  version = "0";
  src = lib.fileset.toSource {
    root = ../claude-code/skills;
    fileset = lib.fileset.unions [
      ../claude-code/skills/visual-explain/render.ts
      ../claude-code/skills/visual-explain/layout.ts
      ../claude-code/skills/visual-explain/vendor/elk.bundled.js
      ../claude-code/skills/visual-explain/vendor/elk.bundled.d.ts
      ../claude-code/skills/visual-explain/template.html
    ];
  };
  nativeBuildInputs = [ bun ];
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
      --outfile diagram-render visual-explain/render.ts
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm755 -t $out/bin diagram-render
    runHook postInstall
  '';
  # Not stripped: strip drops the script bun appends to its own executable.
  dontStrip = true;
  meta.mainProgram = "diagram-render";
}
