{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  radicle ? null,
  gitea ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
  base = mkBunWebApp {
    name = "git";
    appDir = ./.;
    inherit libDir siteUi;
    extraEnv =
      {
        GIT_BIN = "${pkgs.git}/bin/git";
        GIT_HTTP_BACKEND_BIN = "${pkgs.git}/libexec/git-core/git-http-backend";
        SSH_KEYSCAN_BIN = "${pkgs.openssh}/bin/ssh-keyscan";
      }
      // pkgs.lib.optionalAttrs (radicle != null) {
        RAD_BIN = "${radicle}/bin/rad";
      }
      // pkgs.lib.optionalAttrs (gitea != null) {
        GITEA_BIN = "${gitea}/bin/gitea";
      };
  };
in
pkgs.runCommand "bresilla-git-web" {
  nativeBuildInputs = [ pkgs.bun pkgs.makeWrapper ];
} ''
  export HOME="$TMPDIR"
  mkdir -p "$out/bin" "$out/lib" "$out/share/hooks"
  cp -a ${base}/* "$out/"
  chmod -R u+w "$out"

  bun build ${./src/ssh-serve.ts} --target=bun --outfile="$out/lib/ssh-serve.js"
  bun build ${./src/hooks/pre-receive.ts} --target=bun --outfile="$out/lib/pre-receive.js"
  bun build ${./src/hooks/post-receive.ts} --target=bun --outfile="$out/lib/post-receive.js"

  makeWrapper ${pkgs.bun}/bin/bun "$out/bin/bresilla-git-ssh-serve" \
    --add-flags "$out/lib/ssh-serve.js" \
    --set-default GIT_BIN "${pkgs.git}/bin/git" \
    --set-default GIT_HOOKS_DIR "$out/share/hooks"

  makeWrapper ${pkgs.bun}/bin/bun "$out/share/hooks/pre-receive" \
    --add-flags "$out/lib/pre-receive.js" \
    --set-default GIT_BIN "${pkgs.git}/bin/git"

  makeWrapper ${pkgs.bun}/bin/bun "$out/share/hooks/post-receive" \
    --add-flags "$out/lib/post-receive.js" \
    --set-default GIT_BIN "${pkgs.git}/bin/git"
''
