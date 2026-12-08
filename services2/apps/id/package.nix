{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
  kanidmPkg =
    if pkgs ? kanidmWithSecretProvisioning_1_12 then pkgs.kanidmWithSecretProvisioning_1_12
    else if pkgs ? kanidm_1_12 then pkgs.kanidm_1_12
    else pkgs.kanidm;
in
mkBunWebApp {
  name = "id";
  appDir = ./.;
  inherit libDir siteUi;
  extraEnv = {
    KANIDM_BIN = "${kanidmPkg}/bin/kanidm";
  };
}
