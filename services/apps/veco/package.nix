{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "git";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = {
    GIT_BIN = "${pkgs.git}/bin/git";
    SSH_KEYSCAN_BIN = "${pkgs.openssh}/bin/ssh-keyscan";
  };
}
