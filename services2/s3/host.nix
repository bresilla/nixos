{ config, lib, pkgs, pkgsUnstable, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server2.s3;
  uid = 3002;
  hostAddress = "10.231.4.1";
  address = "10.231.4.2";
  domain = "storage.bresilla.com";
  alias = "s3.bresilla.com";
  netbird = config.bresilla.server.overlay.address;
in {
  options.bresilla.server2.s3.enable = lib.mkEnableOption "storage.bresilla.com (services2 Bun+mc)";

  config = lib.mkIf cfg.enable {
    assertions = [{
      assertion = !config.bresilla.server.s3.enable;
      message = "Enable either bresilla.server.s3 or bresilla.server2.s3, not both.";
    }];

    bresilla.server.containers = [ "s3" ];
    bresilla.server.keep.s3 = [ "/var/lib/nixos-containers/s3/var/lib/s3/root.env" ];
    bresilla.server.keepTo.s3 = "${mnt}/s3/config";
    bresilla.server.shares."s3" = "s3";
    systemd.services."container@s3".unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];

    bresilla.server.tunnel.ingress = {
      "${domain}" = "http://${address}:80";
      "${alias}" = "http://${address}:80";
    };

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

    networking.nat = { enable = true; internalInterfaces = [ "ve-s3" ]; };
    bresilla.server.containerNet.s3 = { host = hostAddress; local = address; };

    containers.s3 = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/s3" = { hostPath = "${mnt}/s3/data"; isReadOnly = false; };
      config = {
        imports = [ ./. ];
        _module.args.pkgsUnstable = pkgsUnstable;
        bresilla.services2.s3 = {
          inherit domain uid;
          consoleAlias = alias;
          proxy = hostAddress;
          package = pkgsUnstable.rustfs;
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/s3";
            client = "s3";
            envFile = "/var/lib/oidc/proxy.env";
            policyClaim = "s3_policy";
          };
        };
      };
    };
  };
}
