{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  cast ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "build";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = pkgs.lib.optionalAttrs (cast != null) {
    CAST_BIN = "${cast}/bin/cast";
  };
}
