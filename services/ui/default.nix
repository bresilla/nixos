{ pkgs }:
let
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./src
      ./site_ui.py
      ./tsconfig.json
    ];
  };
in pkgs.runCommand "bresilla-site-ui" { nativeBuildInputs = [ pkgs.bun ]; } ''
  export HOME="$TMPDIR"
  bun ${src}/src/build.ts --out "$out" --logo ${../../configs/assets/bresilla.svg}
''
