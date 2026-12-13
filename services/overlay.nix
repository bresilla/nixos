# The sites reached only over the overlay share its port 443: a socket on hive's overlay
# address hands each connection to a local TLS-SNI router, which forwards it by hostname
# without decrypting it so each container keeps its own cert.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.server.overlay;
  router = "127.0.0.1:4443";
  backendName = site: "bk_" + builtins.replaceStrings [ "." "-" ] [ "_" "_" ] site;
  haproxyCfg = pkgs.writeText "overlay-sni.cfg" ''
    global
      maxconn 4096

    defaults
      mode tcp
      timeout connect 10s
      timeout client 1h
      timeout server 1h

    frontend overlay_tls
      bind ${router}
      tcp-request inspect-delay 5s
      tcp-request content accept if { req_ssl_hello_type 1 }
      tcp-request content reject
    ${lib.concatMapStringsSep "\n" (site:
      "  use_backend ${backendName site} if { req_ssl_sni -i ${site} }"
    ) (builtins.attrNames cfg.sites)}

    ${lib.concatStringsSep "\n" (lib.mapAttrsToList (site: target: ''
      backend ${backendName site}
        server target ${target}
    '') cfg.sites)}
  '';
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
      serviceConfig = {
        ExecStart = "${pkgs.haproxy}/bin/haproxy -db -f ${haproxyCfg}";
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
        MemoryDenyWriteExecute = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
      };
    };
  };
}
