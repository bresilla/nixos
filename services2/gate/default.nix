{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services2.gate;
  siteUi = import ../ui { inherit pkgs; };
  gateWeb = import ../apps/gate/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
in {
  options.bresilla.services2.gate = {
    enable = lib.mkEnableOption "gate.bresilla.com (services2 Bun+warp)";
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
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LockPersonality = true;
      };
    };
  };
}
