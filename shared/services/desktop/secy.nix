{ config, lib, pkgs, termworks, ... }:

let
  secy = termworks.secy.packages.${pkgs.stdenv.hostPlatform.system}.default;
in
{
  options.bresilla.services.secy.enable =
    lib.mkEnableOption "the Secy virtual FIDO2 authenticator in the primary user's desktop session";

  config = lib.mkIf config.bresilla.services.secy.enable {
    boot.kernelModules = [ "uhid" ];
    services.udev.packages = [ secy ];
    security.polkit.enable = true;

    systemd.services."user@".serviceConfig.LimitMEMLOCK = "8M:64M";
    systemd.user.targets.graphical-session.wants = [ "secy.service" ];
    systemd.user.services.secy = {
      overrideStrategy = "asDropin";
      unitConfig.ConditionUser = config.bresilla.user.name;
      serviceConfig.ExecStart = [ "" "${secy}/bin/secy serve -uv polkit -uv-strict -consent pam" ];
    };
  };
}
