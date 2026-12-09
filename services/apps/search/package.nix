{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "search";
  appDir = ./.;
  inherit libDir siteUi;
  cliName = "hive-search";
  cliEntrypoint = "src/cli.ts";
  cliEnvVar = "HIVE_SEARCH_BIN";
}
