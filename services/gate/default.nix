{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.gate;
  siteUi = import ../ui { inherit pkgs; };
  gateWeb = import ../apps/gate/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
in {
  options.bresilla.services.gate = {
    enable = lib.mkEnableOption "gate.bresilla.com";
    domain = lib.mkOption { type = lib.types.str; default = "gate.bresilla.com"; };
    edgeDomain = lib.mkOption { type = lib.types.str; default = "bresilla.app"; };
    warpPkg = lib.mkOption { type = lib.types.package; description = "Pinned warp CLI package."; };
    databaseUrl = lib.mkOption { type = lib.types.str; default = "sqlite:///var/lib/warp/warp.db?mode=rwc"; };
    stateDir = lib.mkOption { type = lib.types.str; default = "/var/lib/warp"; };
    environmentFile = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    listen = lib.mkOption { type = lib.types.str; default = "127.0.0.1:8097"; };
    user = lib.mkOption { type = lib.types.str; default = "warp"; };
    group = lib.mkOption { type = lib.types.str; default = "warp"; };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.gate-ui = {
      description = "${cfg.domain} web UI";
      after = [ "warp-migrate.service" ];
      wants = [ "warp.service" ];
      wantedBy = [ "multi-user.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = cfg.listen;
        WARP_BIN = "${cfg.warpPkg}/bin/warp";
        DATABASE_URL = cfg.databaseUrl;
        CONTROL_PLANE_URL = "https://${cfg.domain}";
        WARP_EDGE_DOMAIN = cfg.edgeDomain;
        HOME = "/tmp";
      };
      serviceConfig = {
        ExecStart = "${gateWeb}/bin/bresilla-gate-web";
        EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        Restart = "on-failure";
        User = cfg.user;
        Group = cfg.group;
        ReadWritePaths = [ cfg.stateDir ];
        LimitCORE = 0;
        UMask = "0077";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectProc = "invisible";
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LockPersonality = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
      };
    };
  };
}
