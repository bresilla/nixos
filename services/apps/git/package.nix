{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  radicle ? null,
  gitea ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "git";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv =
    {
      GIT_BIN = "${pkgs.git}/bin/git";
      SSH_KEYSCAN_BIN = "${pkgs.openssh}/bin/ssh-keyscan";
    }
    // pkgs.lib.optionalAttrs (radicle != null) {
      RAD_BIN = "${radicle}/bin/rad";
    }
    // pkgs.lib.optionalAttrs (gitea != null) {
      GITEA_BIN = "${gitea}/bin/gitea";
    };
}
