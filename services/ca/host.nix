# cert.bresilla.com: bresilla's own certificate authority (step-ca), for the
# services reached only inside. It has no public name: machines find
# it through shared/system/hosts.nix, on hive's overlay address, port 8443.
# It exists once shared/system/pki holds the root and intermediate certificates,
# which make-root.sh creates with the YubiKeys; its secrets come with them.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.server.ca;
  domain = "cert.bresilla.com";
  hostAddress = "10.231.6.1";
  address = "10.231.6.2";
  port = 8443;
  overlay = { inherit (config.bresilla.server.overlay) address interface; };
  pki = ../../shared/system/pki;
  ready = builtins.pathExists (pki + "/bresilla-root.crt")
    && builtins.pathExists (pki + "/bresilla-intermediate.crt");
in {
  options.bresilla.server.ca.enable = lib.mkEnableOption "the certificate authority, cert.bresilla.com";
  config = lib.mkIf (ready && cfg.enable) {
    bresilla.server.containers = [ "ca" ];
    networking.firewall.interfaces.${overlay.interface}.allowedTCPPorts = [ port ];
    systemd.sockets.ca-overlay = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${overlay.address}:${toString port}" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.ca-overlay = {
      requires = [ "container@ca.service" ];
      after = [ "container@ca.service" ];
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:${toString port}";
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-ca" ]; };
    bresilla.server.containerNet.ca = { host = hostAddress; local = address; };

    containers.ca = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        bresilla.services.ca = {
          inherit domain port;
          allow = [
            "gate.bresilla.com"
            "veco.bresilla.com"
            "bank.bresilla.com"
            "cache.bresilla.com"
            "cast.bresilla.com"
            "silo.bresilla.com"
            "warp.bresilla.com"
            "search.bresilla.com"
            "status.bresilla.com"
          ];
          # Before signing for a service, it checks the service's own port.
          hosts."gate.bresilla.com" = "10.231.3.2";
          hosts."veco.bresilla.com" = "10.231.0.2";
          hosts."bank.bresilla.com" = "10.231.1.2";
          hosts."cache.bresilla.com" = "10.231.1.2";
          hosts."cast.bresilla.com" = "10.231.2.2";
          hosts."silo.bresilla.com" = "10.231.4.2";
          hosts."warp.bresilla.com" = "10.231.5.2";
          hosts."search.bresilla.com" = "10.231.10.2";
          hosts."status.bresilla.com" = "10.231.8.2";
          root = pki + "/bresilla-root.crt";
          intermediate = pki + "/bresilla-intermediate.crt";
        };
      };
    };
  };
}
