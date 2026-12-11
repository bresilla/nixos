{ bank, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.bank;
  uid = 3001;
  hostAddress = "10.231.1.1";
  address = "10.231.1.2";
  netbird = config.bresilla.server.overlay.address;
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.bank.enable = lib.mkEnableOption "bank.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "bank" ];
    bresilla.server.keep.bank = [
      "/var/lib/nixos-containers/bank/var/lib/bank.env"
      "/var/lib/nixos-containers/bank/var/lib/atticd.env"
      "/var/lib/nixos-containers/bank/var/lib/cache-ui.env"
    ];
    bresilla.server.keepTo.bank = "${mnt}/cache/config";
    bresilla.server.shares."cache" = "cache";
    bresilla.server.shares."cache/data/storage" = "cache-chunks";
    systemd.services."container@bank".unitConfig.RequiresMountsFor = [ "${mnt}/cache" "${mnt}/cache/data/storage" ];

    bresilla.server.overlay.sites."bank.bresilla.com" = "${address}:443";
    bresilla.server.overlay.sites."cache.bresilla.com" = "${address}:443";

    networking.firewall.interfaces.netbird0.allowedTCPPorts = [ 8080 ];
    systemd.sockets.bank-netbird = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${netbird}:8080" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.bank-netbird = {
      requires = [ "container@bank.service" ];
      after = [ "container@bank.service" ];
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-bank" ]; };
    bresilla.server.containerNet.bank = { host = hostAddress; local = address; };

    containers.bank = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/attic" = { hostPath = "${mnt}/cache/data"; isReadOnly = false; };
      config = {
        imports = [ bank.nixosModules.bank ./. ];
        bresilla.services.bank = {
          url = "https://bank.bresilla.com";
          alias = "cache.bresilla.com";
          proxy = hostAddress;
          inherit uid;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/bank";
            client = "bank";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "bank_role";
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
