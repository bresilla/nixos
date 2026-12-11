{ config, lib, pkgs, silo, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.silo;
  uid = 3002;
  hostAddress = "10.231.4.1";
  address = "10.231.4.2";
  domain = "silo.bresilla.com";
  netbird = config.bresilla.server.overlay.address;
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.silo.enable = lib.mkEnableOption "silo.bresilla.com";

  config = lib.mkIf cfg.enable {

    bresilla.server.containers = [ "silo" ];
    bresilla.server.keep.silo = [ "/var/lib/nixos-containers/silo/var/lib/silo-secrets" ];
    bresilla.server.keepTo.silo = "${mnt}/s3/config";
    bresilla.server.shares."s3" = "s3";
    systemd.services."container@silo".unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];

    systemd.services.silo-backup = {
      description = "Copy silo.bresilla.com's silo database to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/s3" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.util-linux ];
      script = ''
        db=/var/lib/nixos-containers/silo/var/lib/silo/silo.db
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
    systemd.timers.silo-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:30 UTC"; Persistent = true; };
    };

    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.firewall.interfaces.netbird0.allowedTCPPorts = [ 9000 ];
    systemd.sockets.silo-netbird = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${netbird}:9000" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.silo-netbird = {
      requires = [ "container@silo.service" ];
      after = [ "container@silo.service" ];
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-silo" ]; };
    bresilla.server.containerNet.silo = { host = hostAddress; local = address; };

    containers.silo = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/s3" = { hostPath = "${mnt}/s3/data"; isReadOnly = false; };
      config = {
        imports = [ silo.nixosModules.silo ./. ];
        bresilla.services.silo = {
          inherit domain uid;
          proxy = hostAddress;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/silo";
            client = "silo";
            envFile = "/var/lib/oidc/proxy.env";
            policyClaim = "silo_policy";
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
