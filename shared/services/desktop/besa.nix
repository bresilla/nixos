{ config, lib, pkgs, termworks, ... }:

let
  besa = termworks.besa.packages.${pkgs.stdenv.hostPlatform.system}.default;
in
{
  options.bresilla.services.besa.enable =
    lib.mkEnableOption "the Besa virtual FIDO2 authenticator in the primary user's desktop session";

  config = lib.mkIf config.bresilla.services.besa.enable {
    boot.kernelModules = [ "uhid" ];
    services.udev.packages = [ besa ];
    security.polkit.enable = true;

    systemd.services."user@".serviceConfig.LimitMEMLOCK = "8M:64M";
    systemd.user.targets.graphical-session.wants = [ "besa.service" ];
    systemd.user.services.besa = {
      overrideStrategy = "asDropin";
      unitConfig.ConditionUser = config.bresilla.user.name;
      conflicts = [ "secy.service" ];
      after = [ "secy.service" ];
      preStart = builtins.readFile ./besa-migrate.sh;
      serviceConfig.ExecStart = [ "" "${besa}/bin/besa serve -uv polkit -uv-strict -consent pam -secrets=false" ];
    };
  };
}
