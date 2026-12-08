{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "vault";
  appDir = ./.;
  inherit libDir siteUi;
}
