{ config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.cache;
  # atticd inside; 524288 + 3001 = 527289 owns the chunk files on nest.
  uid = 3001;
  idBase = config.bresilla.server.idBase;
  hostAddress = "10.231.1.1";
  address = "10.231.1.2";
  netbird = config.bresilla.server.overlay.address;
  inherit (import ../../shared/ci-builder/hive.nix) innernet;
in {
  options.bresilla.server.cache.enable = lib.mkEnableOption "the binary cache, cache.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "cache" ];
    bresilla.server.keep.cache = [ "/var/lib/nixos-containers/cache/var/lib/atticd.env" "/var/lib/nixos-containers/cache/var/lib/cache-ui.env" ];
    bresilla.server.keepTo.cache = "${mnt}/cache/config";
    # Chunks live on nest; databases, pins and secrets stay in the container on hive's mirror.
    bresilla.server.shares."cache" = "cache";
    # The chunks are their own share, which btrbk leaves out; mounted inside the cache's
    # data/, so the container's /srv/attic carries it along.
    bresilla.server.shares."cache/data/storage" = "cache-chunks";
    # Never start on an empty mount point, or chunks would land on hive.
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

    # Machines push over NetBird: `attic` logins, and tron's builds.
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

    # Outbound only (pins on GitHub); nothing outside hive can open a connection to it.
    networking.nat = { enable = true; internalInterfaces = [ "ve-cache" ]; };
    # Hive sets this link from outside, so the container needs no network control.
    bresilla.server.containerNet.cache = { host = hostAddress; local = address; };

    containers.cache = {
      autoStart = true;
      # Maps the container's own files on the fly instead of rewriting their owners.
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/attic" = { hostPath = "${mnt}/cache/data"; isReadOnly = false; };
      config = {
        imports = [ ./. ];
        bresilla.services.cache = {
          url = "https://cache.bresilla.com"; proxy = hostAddress; inherit uid;
          # Sign in with id.bresilla.com; hive puts the login secrets here.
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
