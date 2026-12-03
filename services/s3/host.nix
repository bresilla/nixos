{ config, lib, pkgs, pkgsUnstable, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.s3;
  # rustfs inside; 524288 + 3002 = 527290 owns the buckets on nest.
  uid = 3002;
  idBase = config.bresilla.server.idBase;
  hostAddress = "10.231.4.1";
  address = "10.231.4.2";
  domain = "storage.bresilla.com";
  alias = "s3.bresilla.com";
  netbird = config.bresilla.server.overlay.address;
in {
  options.bresilla.server.s3.enable = lib.mkEnableOption "object storage on ${domain}";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "s3" ];
    bresilla.server.keep.s3 = [ "/var/lib/nixos-containers/s3/var/lib/s3/root.env" ];
    bresilla.server.keepTo.s3 = "${mnt}/s3/config";
    # Buckets live on nest; the root key and RustFS's logs stay in the container.
    bresilla.server.shares."s3" = "s3";
    # Never start on an empty mount point, or buckets would land on hive.
    systemd.services."container@s3".unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];

    bresilla.server.tunnel.ingress = {
      "${domain}" = "http://${address}:80";
      "${alias}" = "http://${address}:80";
    };

    # S3 clients on NetBird skip Cloudflare's 100 MB cap on a single upload.
    networking.firewall.interfaces.netbird0.allowedTCPPorts = [ 9000 ];
    systemd.sockets.s3-netbird = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${netbird}:9000" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.s3-netbird = {
      requires = [ "container@s3.service" ];
      after = [ "container@s3.service" ];
      serviceConfig.ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:80";
    };

    # Outbound only (id.bresilla.com's keys); nothing outside hive can open a connection to it.
    networking.nat = { enable = true; internalInterfaces = [ "ve-s3" ]; };
    # Hive sets this link from outside, so the container needs no network control.
    bresilla.server.containerNet.s3 = { host = hostAddress; local = address; };

    containers.s3 = {
      autoStart = true;
      # Maps the container's own files on the fly instead of rewriting their owners.
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/s3" = { hostPath = "${mnt}/s3/data"; isReadOnly = false; };
      config = {
        imports = [ ./. ];
        bresilla.services.s3 = {
          inherit domain uid;
          consoleAlias = alias;
          proxy = hostAddress;
          # RustFS is not in nixos-26.05; unstable's comes prebuilt from cache.nixos.org.
          package = pkgsUnstable.rustfs;
          console = pkgsUnstable.rustfs.console;
          # Sign in with id.bresilla.com; hive puts the secret here.
          login = {
            name = "id.bresilla.com";
            discovery = "https://id.bresilla.com/oauth2/openid/s3/.well-known/openid-configuration";
            client = "s3";
            envFile = "/var/lib/oidc/s3.env";
            policyClaim = "s3_policy";
          };
        };
      };
    };
  };
}
