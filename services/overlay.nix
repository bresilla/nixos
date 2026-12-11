# The sites reached only over the overlay share its port 443: a socket on hive's overlay
# address hands each connection to a local TLS-SNI router, which forwards it by hostname
# without decrypting it so each container keeps its own cert.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.server.overlay;
  router = "127.0.0.1:4443";
in {
  options.bresilla.server.overlay = {
    address = lib.mkOption { type = lib.types.str; description = "The server's own overlay address."; };
    interface = lib.mkOption { type = lib.types.str; default = "netbird0"; };
    sites = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      description = "Each site's name and the container address:port its TLS goes to.";
    };
  };
  config = lib.mkIf (cfg.sites != { }) {
    networking.firewall.interfaces.${cfg.interface}.allowedTCPPorts = [ 443 ];
    systemd.sockets.overlay-https = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${cfg.address}:443" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.overlay-https = {
      requires = [ "overlay-sni.service" ];
      after = [ "overlay-sni.service" ];
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${router}";
        DynamicUser = true;
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictNamespaces = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        CapabilityBoundingSet = "";
      };
    };
    systemd.services.overlay-sni = {
      description = "TLS-SNI passthrough router for overlay sites";
      wantedBy = [ "multi-user.target" ];
      environment = {
        OVERLAY_LISTEN = router;
        OVERLAY_ROUTES = builtins.toJSON cfg.sites;
      };
      serviceConfig = {
        ExecStart = "${pkgs.bun}/bin/bun ${./overlay-sni.ts}";
        Restart = "always";
        RestartSec = 1;
        DynamicUser = true;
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
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
        LockPersonality = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
      };
    };
  };
}
