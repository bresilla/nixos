{ config, lib, pkgs, silo, halo, servworks, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.silo;
  uid = 3002;
  hostAddress = "10.231.4.1";
  address = "10.231.4.2";
  domain = "silo.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.silo.enable = lib.mkEnableOption "silo.bresilla.com";

  config = lib.mkIf cfg.enable {

    bresilla.server.containers = [ "silo" ];
    bresilla.server.keep.silo = [ "/var/lib/nixos-containers/silo/var/lib/silo-secrets" ];
    bresilla.server.keepTo.silo = "${mnt}/silo/config";
    bresilla.server.shares."silo" = "silo";
    systemd.services."container@silo".unitConfig.RequiresMountsFor = [ "${mnt}/silo" ];

    systemd.services.silo-backup = {
      description = "Copy silo.bresilla.com's silo database to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/silo" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.util-linux ];
      script = ''
        db=/var/lib/nixos-containers/silo/var/lib/silo/silo.db
        [ -f "$db" ] && [ ! -L "$db" ] || exit 0
        dst=${mnt}/silo/config/silo.db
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-silo" ]; };
    bresilla.server.containerNet.silo = { host = hostAddress; local = address; };

    containers.silo = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/s3" = { hostPath = "${mnt}/silo/data"; isReadOnly = false; };
      config = {
        imports = [ silo.nixosModules.silo halo.nixosModules.halo ./. ];
        services.silo.package = lib.mkIf (servworks.silo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.silo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        bresilla.services.silo = {
          inherit domain uid;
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
