{
  pkgs,
  siteUi,
  libDir ? ../../lib,
}:
let
  mkBunWebApp = import (libDir + "/package.nix") { inherit pkgs; };
in
mkBunWebApp {
  name = "cache";
  appDir = ./.;
  inherit libDir siteUi;
  cliName = "cache-pin";
  cliEntrypoint = "src/cli.ts";
  cliEnvVar = "CACHE_PIN_BIN";
}
