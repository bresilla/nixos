{ bank, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.cache;
  uid = 3001;
  hostAddress = "10.231.1.1";
  address = "10.231.1.2";
  netbird = config.bresilla.server.overlay.address;
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  inherit (import ../../shared/ci-builder/hive.nix) innernet;
in {
  options.bresilla.server.cache.enable = lib.mkEnableOption "cache.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "cache" ];
    bresilla.server.keep.cache = [
      "/var/lib/nixos-containers/cache/var/lib/bankd.env"
      "/var/lib/nixos-containers/cache/var/lib/atticd.env"
      "/var/lib/nixos-containers/cache/var/lib/cache-ui.env"
    ];
    bresilla.server.keepTo.cache = "${mnt}/cache/config";
    bresilla.server.shares."cache" = "cache";
    bresilla.server.shares."cache/data/storage" = "cache-chunks";
    systemd.services."container@cache".unitConfig.RequiresMountsFor = [ "${mnt}/cache" "${mnt}/cache/data/storage" ];

    bresilla.server.overlay.sites."cache.bresilla.com" = "${address}:443";

    networking.firewall.extraInputRules = ''
      iifname "${innernet.interface}" ip saddr ${innernet.builders} ip daddr ${innernet.address} tcp dport 8080 accept
    '';
    systemd.sockets.cache-innernet = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${innernet.address}:8080" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.cache-innernet = {
      requires = [ "container@cache.service" ];
      after = [ "container@cache.service" ];
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:8083";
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

    networking.firewall.interfaces.netbird0.allowedTCPPorts = [ 8080 ];
    systemd.sockets.cache-netbird = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${netbird}:8080" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.cache-netbird = {
      requires = [ "container@cache.service" ];
      after = [ "container@cache.service" ];
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:8083";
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-cache" ]; };
    bresilla.server.containerNet.cache = { host = hostAddress; local = address; };

    containers.cache = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/attic" = { hostPath = "${mnt}/cache/data"; isReadOnly = false; };
      config = {
        imports = [ bank.nixosModules.bankd ./. ];
        bresilla.services.cache = {
          url = "https://cache.bresilla.com";
          proxy = hostAddress;
          inherit uid;
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/cache";
            client = "cache";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "cache_role";
          };
          ca = lib.mkIf caReady {
            name = "cert.bresilla.com";
            address = "10.231.6.2";
            directory = "https://cert.bresilla.com:8443/acme/acme/directory";
            root = pki + "/bresilla-root.crt";
          };
        };
      };
    };
  };
}
