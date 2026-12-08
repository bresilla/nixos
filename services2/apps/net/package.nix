{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "net";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = {
    NET_SERVER = "${pkgs.innernet}/bin/innernet-server";
    NET_BIN = "${pkgs.innernet}/bin/innernet";
    NET_WG = "${pkgs.wireguard-tools}/bin/wg";
  };
}
