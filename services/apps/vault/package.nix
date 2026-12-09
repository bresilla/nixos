{
  pkgs,
  siteUi,
  libDir ? ../../lib,
  besaPkg ? null,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "vault";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = if besaPkg != null then { BESA_BIN = "${besaPkg}/bin/besa"; } else { };
}
