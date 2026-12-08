{ config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server2.ci;
  address = "10.231.2.2";
in {
  options.bresilla.server2.ci.enable = lib.mkEnableOption "build.bresilla.com (services2 Bun+Muros)";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "ci" ];
    bresilla.server.keep.ci = [
      "/var/lib/nixos-containers/ci/var/lib/ci/secrets"
      "/var/lib/nixos-containers/ci/var/lib/murosd-secrets"
    ];
    bresilla.server.keepTo.ci = "${mnt}/build/config";
    bresilla.server.tunnel.ingress."build.bresilla.com" = "http://${address}:80";

    networking.nat = { enable = true; internalInterfaces = [ "ve-ci" ]; };
    bresilla.server.containerNet.ci = { host = "10.231.2.1"; local = address; };

    bresilla.server.shares."build" = "build";
    systemd.services.build-backup = {
      description = "Copy build.bresilla.com's databases to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/build" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.findutils ];
      script = ''
        root=/var/lib/nixos-containers/ci/var/lib
        dst=${mnt}/build/data/$(date -u +%F)
        install -d -m 0700 "$dst"
        for db in "$root"/murosd/*.db "$root"/muros-ui/*.db; do
          [ -f "$db" ] || continue
          sqlite3 "$db" ".backup '$dst/$(basename "$(dirname "$db")")-$(basename "$db")'"
        done
        find ${mnt}/build/data -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.build-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:40 UTC"; Persistent = true; };
    };

    containers.ci = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        bresilla.services2.ci = {
          domain = "build.bresilla.com";
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/build";
            client = "build";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "build_role";
          };
          cache = "http://10.231.1.2:8080";
          proxy = "10.231.2.1";
        };
      };
    };
  };
}
