{ config, lib, pkgs, silo, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.s3;
  uid = 3002;
  hostAddress = "10.231.4.1";
  address = "10.231.4.2";
  domain = "storage.bresilla.com";
  alias = "s3.bresilla.com";
  netbird = config.bresilla.server.overlay.address;
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.s3.enable = lib.mkEnableOption "storage.bresilla.com";

  config = lib.mkIf cfg.enable {

    bresilla.server.containers = [ "s3" ];
    bresilla.server.keep.s3 = [ "/var/lib/nixos-containers/s3/var/lib/silo-secrets" ];
    bresilla.server.keepTo.s3 = "${mnt}/s3/config";
    bresilla.server.shares."s3" = "s3";
    systemd.services."container@s3".unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];

    systemd.services.s3-backup = {
      description = "Copy storage.bresilla.com's silo database to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.util-linux ];
      script = ''
        db=/var/lib/nixos-containers/s3/var/lib/silo/silo.db
        [ -f "$db" ] && [ ! -L "$db" ] || exit 0
        dst=${mnt}/s3/config/silo.db
        install -d -m 0700 "$(dirname "$dst")"
        u=$(stat -c %u "$db")
        g=$(stat -c %g "$db")
        tmp=$(mktemp)
        chown "$u:$g" "$tmp"
        setpriv --reuid="$u" --regid="$g" --clear-groups --no-new-privs \
          sqlite3 "$db" ".backup '$tmp'"
        install -m 0600 "$tmp" "$dst"
        rm -f "$tmp"
      '';
    };
    systemd.timers.s3-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:30 UTC"; Persistent = true; };
    };

    bresilla.server.overlay.sites = {
      ${domain} = "${address}:443";
      ${alias} = "${address}:443";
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
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:80";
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-s3" ]; };
    bresilla.server.containerNet.s3 = { host = hostAddress; local = address; };

    containers.s3 = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/s3" = { hostPath = "${mnt}/s3/data"; isReadOnly = false; };
      config = {
        imports = [ silo.nixosModules.silo ./. ];
        bresilla.services.s3 = {
          inherit domain uid;
          consoleAlias = alias;
          proxy = hostAddress;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/s3";
            client = "s3";
            envFile = "/var/lib/oidc/proxy.env";
            policyClaim = "s3_policy";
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
