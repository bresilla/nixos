{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "build";
  appDir = ./.;
  inherit libDir siteUi;
}
