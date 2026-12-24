{ cast, halo, servworks, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.cast;
  address = "10.231.2.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  tronNetbird = (lib.importJSON ../../devices/tron/device.json).netbird;
  benqNetbird = (lib.importJSON ../../devices/benq/device.json).netbird;
  lamaNetbird = (lib.importJSON ../../devices/lama/device.json).netbird;
in {
  options.bresilla.server.cast.enable = lib.mkEnableOption "cast.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "cast" ];
    bresilla.server.keep.cast = [
      "/var/lib/nixos-containers/cast/var/lib/ci/builder_ed25519"
      "/var/lib/nixos-containers/cast/var/lib/ci/builder_ed25519.pub"
      "/var/lib/nixos-containers/cast/var/lib/ci/secrets"
      "/var/lib/nixos-containers/cast/var/lib/cast-secrets"
    ];
    bresilla.server.keepTo.cast = "${mnt}/build/config";
    bresilla.server.overlay.sites."cast.bresilla.com" = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-cast" ]; };
    bresilla.server.containerNet.cast = { host = "10.231.2.1"; local = address; };

    bresilla.server.shares."build" = "build";
    systemd.services.cast-backup = {
      description = "Copy cast.bresilla.com's databases to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/build" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.findutils pkgs.util-linux ];
      script = ''
        root=/var/lib/nixos-containers/cast/var/lib
        dst=${mnt}/build/data/$(date -u +%F)
        install -d -m 0700 "$dst"
        for db in "$root"/cast/*.db; do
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
    systemd.timers.cast-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:40 UTC"; Persistent = true; };
    };

    containers.cast = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ cast.nixosModules.cast halo.nixosModules.halo ./. ];
        services.cast.package = lib.mkIf (servworks.cast.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.cast.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        networking.hosts = {
          "10.231.0.2" = [ "veco.bresilla.com" "git.bresilla.com" ];
          "10.231.1.2" = [ "bank.bresilla.com" "cache.bresilla.com" ];
          ${tronNetbird} = [ "tron.netbird" ];
          ${benqNetbird} = [ "benq.netbird" ];
          ${lamaNetbird} = [ "lama.netbird" ];
        };
        bresilla.services.cast = {
          domain = "cast.bresilla.com";
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/cast";
            client = "cast";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "cast_role";
          };
          cache = "http://10.231.1.2:8080";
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
