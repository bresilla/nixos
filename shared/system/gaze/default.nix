# gaze: face authentication. The gazed daemon owns the camera; pam_gaze asks it for
# a match before the fingerprint and the password, which both keep working.
# Enroll with `gaze enroll`.
{ config, lib, pkgs, bresilla, ... }:
let
  cfg = config.bresilla.security.gaze;
  gaze = bresilla.gaze;
  pam = config.security.pam;
  configFile = pkgs.runCommand "gaze-config.toml" { } ''
    sed \
      -e 's|^level = .*|level = "${cfg.level}"|' \
      ${lib.optionalString (cfg.ir != null) ''
        -e 's|^# ir = .*|ir = "${cfg.ir}"|' \
        -e 's|^# emitter_enabled = .*|emitter_enabled = ${lib.boolToString cfg.emitter}|' \
      ''} \
      ${gaze}/share/gaze/config.toml > $out
  '';
  rule = service:
    let
      auth = pam.services.${service}.rules.auth;
      before = lib.filter (o: o != null) [ (auth.unix.order or null) (auth.fprintd.order or null) ];
    in {
      order = (if before == [ ] then 10000 else lib.foldl' lib.min 100000 before) - 10;
      control = "sufficient";
      modulePath = "${gaze}/lib/security/pam_gaze.so";
    };
in
{
  options.bresilla.security.gaze = {
    enable = lib.mkEnableOption "Gaze face authentication";
    services = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "sudo" "polkit-1" ];
      description = "PAM services that try the face first.";
    };
    level = lib.mkOption {
      type = lib.types.enum [ "low" "medium" "high" "maximum" ];
      default = "medium";
      description = "Gaze security preset.";
    };
    ir = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "/dev/video2";
      description = "The infrared camera's video node.";
    };
    emitter = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Drive the IR emitter during authentication.";
    };
  };

  config = lib.mkIf cfg.enable {
    environment.systemPackages = [ gaze ];
    services.dbus.packages = [ gaze ];
    security.polkit.enable = true;
    environment.etc."gaze/config.toml".source = configFile;

    security.pam.services = lib.genAttrs cfg.services (s: { rules.auth.gaze = rule s; });

    systemd.services.gazed = {
      description = "Daemon for Gaze";
      after = [ "dbus.service" ];
      requires = [ "dbus.service" ];
      wantedBy = [ "multi-user.target" ];
      startLimitIntervalSec = 60;
      startLimitBurst = 5;
      environment.XDG_CACHE_HOME = "/var/cache/gaze";
      serviceConfig = {
        ExecStart = "${gaze}/bin/gazed";
        Restart = "on-failure";
        RestartSec = 5;
        RestartPreventExitStatus = 78;
        StateDirectory = "gaze";
        StateDirectoryMode = "0700";
        CacheDirectory = "gaze";
        UMask = "0077";
        LimitCORE = 0;
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        InaccessiblePaths = [ "/home" "/root" ];
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        ProtectKernelLogs = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        SystemCallArchitectures = "native";
        RestrictAddressFamilies = [ "AF_UNIX" "AF_NETLINK" "AF_INET" "AF_INET6" ];
        SystemCallFilter = "@system-service";
        SystemCallErrorNumber = "EPERM";
        CapabilityBoundingSet = [ "CAP_DAC_READ_SEARCH" "CAP_DAC_OVERRIDE" ];
        SupplementaryGroups = [ "video" ]
          ++ lib.optional config.security.tpm2.enable config.security.tpm2.tssGroup;
      };
    };
  };
}
