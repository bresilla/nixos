{
  config,
  pkgs,
  termworks,
  paneworks,
  lib,
  ...
}:
let
  user = config.bresilla.user.name;
in
{
  # evaa (embedding the morf library) is pinned on bank.bresilla.com.
  programs.eva = {
    inherit user;
    lulePackage = termworks.lule.packages.${pkgs.stdenv.hostPlatform.system}.default;
    wallpaperLogo = "${config.users.users.${user}.home}/.bresilla/logo.svg";
  };
  # Nothing where evaa has no cached build (riscv64).
  environment.systemPackages = lib.optional
    (paneworks.evaa.packages.${pkgs.stdenv.hostPlatform.system}.evaa != null) config.programs.eva.package;
}
