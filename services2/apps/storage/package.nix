{
  pkgs,
  pkgsUnstable ? pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "storage";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = {
    MC_BIN = "${pkgs.minio-client}/bin/mc";
  } // pkgs.lib.optionalAttrs (pkgsUnstable ? rustfs-cli) {
    RC_BIN = "${pkgsUnstable.rustfs-cli}/bin/rc";
  };
}
