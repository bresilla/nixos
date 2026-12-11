{ cast, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.ci;
  address = "10.231.2.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  tronNetbird = (lib.importJSON ../../devices/tron/device.json).netbird;
  lamaNetbird = (lib.importJSON ../../devices/lama/device.json).netbird;
in {
  options.bresilla.server.ci.enable = lib.mkEnableOption "cast.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "ci" ];
    bresilla.server.keep.ci = [
      "/var/lib/nixos-containers/ci/var/lib/ci/secrets"
      "/var/lib/nixos-containers/ci/var/lib/cast-forge-secrets"
      "/var/lib/nixos-containers/ci/var/lib/cast-secrets"
      "/var/lib/nixos-containers/ci/var/lib/muros-forge-secrets"
      "/var/lib/nixos-containers/ci/var/lib/murosd-secrets"
    ];
    bresilla.server.keepTo.ci = "${mnt}/build/config";
    bresilla.server.overlay.sites."cast.bresilla.com" = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-ci" ]; };
    bresilla.server.containerNet.ci = { host = "10.231.2.1"; local = address; };

    bresilla.server.shares."build" = "build";
    systemd.services.build-backup = {
      description = "Copy cast.bresilla.com's databases to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/build" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.findutils pkgs.util-linux ];
      script = ''
        root=/var/lib/nixos-containers/ci/var/lib
        dst=${mnt}/build/data/$(date -u +%F)
        install -d -m 0700 "$dst"
        for db in "$root"/cast/*.db "$root"/cast-ui/*.db; do
          [ -f "$db" ] && [ ! -L "$db" ] || continue
          out="$dst/$(basename "$(dirname "$db")")-$(basename "$db")"
          u=$(stat -c %u "$db")
          g=$(stat -c %g "$db")
          tmp=$(mktemp)
          chown "$u:$g" "$tmp"
          setpriv --reuid="$u" --regid="$g" --clear-groups --no-new-privs \
            sqlite3 "$db" ".backup '$tmp'"
          install -m 0600 "$tmp" "$out"
          rm -f "$tmp"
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
        imports = [ cast.nixosModules.cast cast.nixosModules.cast-forge ./. ];
        networking.hosts = {
          "10.231.0.2" = [ "git.bresilla.com" ];
          "10.231.1.2" = [ "bank.bresilla.com" "cache.bresilla.com" ];
          ${tronNetbird} = [ "tron.netbird" ];
          ${lamaNetbird} = [ "lama.netbird" ];
        };
        bresilla.services.ci = {
          domain = "cast.bresilla.com";
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/build";
            client = "build";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "build_role";
          };
          cache = "http://10.231.1.2:8080";
          proxy = "10.231.2.1";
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
