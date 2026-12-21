{ pkgs, servworks, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;
  tools = [ "bank" "cast" "desk" "gate" "silo" "veco" "warp" ];
in
{
  # Standalone Servworks CLIs; null where the cache has no build (riscv64).
  environment.systemPackages = builtins.filter (p: p != null) (
    map (name: servworks.${name}.packages.${system}.default) tools
  );
}
