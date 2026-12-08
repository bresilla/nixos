{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  muros ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "build";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = pkgs.lib.optionalAttrs (muros != null) {
    MUROS_BIN = "${muros}/bin/muros";
  };
}
