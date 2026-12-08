{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "status";
  appDir = ./.;
  inherit libDir siteUi;
  cliName = "hive-status";
  cliEntrypoint = "src/cli.ts";
  cliEnvVar = "HIVE_STATUS_BIN";
}
