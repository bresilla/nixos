{ attic, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server2.cache;
  uid = 3001;
  hostAddress = "10.231.1.1";
  address = "10.231.1.2";
  netbird = config.bresilla.server.overlay.address;
  inherit (import ../../shared/ci-builder/hive.nix) innernet;
in {
  options.bresilla.server2.cache.enable = lib.mkEnableOption "cache.bresilla.com (services2 Bun+Attic)";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "cache" ];
    bresilla.server.keep.cache = [
      "/var/lib/nixos-containers/cache/var/lib/atticd.env"
      "/var/lib/nixos-containers/cache/var/lib/cache-ui.env"
    ];
    bresilla.server.keepTo.cache = "${mnt}/cache/config";
    bresilla.server.shares."cache" = "cache";
    bresilla.server.shares."cache/data/storage" = "cache-chunks";
    systemd.services."container@cache".unitConfig.RequiresMountsFor = [ "${mnt}/cache" "${mnt}/cache/data/storage" ];

    bresilla.server.tunnel.ingress = {
      "cache.bresilla.com" = "http://${address}:8080";
    };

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
      serviceConfig.ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:8080";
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
      serviceConfig.ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:8080";
    };

    networking.nat = { enable = true; internalInterfaces = [ "ve-cache" ]; };
    bresilla.server.containerNet.cache = { host = hostAddress; local = address; };

    containers.cache = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/attic" = { hostPath = "${mnt}/cache/data"; isReadOnly = false; };
      config = {
        imports = [ attic.nixosModules.atticd ./. ];
        bresilla.services2.cache = {
          url = "https://cache.bresilla.com";
          proxy = hostAddress;
          inherit uid;
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/cache";
            client = "cache";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "cache_role";
          };
        };
      };
    };
  };
}
