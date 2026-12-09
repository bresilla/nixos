{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  work ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "work";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = pkgs.lib.optionalAttrs (work != null) {
    WORK_BIN = "${work}/bin/work";
  };
}
