# Host module for warp.bresilla.com (Servworks Warp control plane & web UI).
{ config, lib, pkgs, warp, halo, servworks, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.warp;
  hostAddress = "10.231.5.1";
  address = "10.231.5.2";
  domain = "warp.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.warp.enable = lib.mkEnableOption "warp.bresilla.com";

  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "warp" ];
    bresilla.server.keep.warp = [ "/var/lib/nixos-containers/warp/var/lib/warp-secrets" ];
    bresilla.server.keepTo.warp = "${mnt}/warp/config";
    bresilla.server.shares."warp" = "warp";

    systemd.services.warp-backup = {
      description = "Copy warp.bresilla.com database to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/warp" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.util-linux ];
      script = ''
        db=/var/lib/nixos-containers/warp/var/lib/warp/warp.db
        [ -f "$db" ] && [ ! -L "$db" ] || exit 0
        dst=${mnt}/warp/data
        install -d -m 0700 "$dst"
        u=$(stat -c %u "$db")
        g=$(stat -c %g "$db")
        tmp=$(mktemp)
        chown "$u:$g" "$tmp"
        setpriv --reuid="$u" --regid="$g" --clear-groups --no-new-privs \
          sqlite3 "$db" ".backup '$tmp'"
        install -m 0600 "$tmp" "$dst/warp.db"
        rm -f "$tmp"
      '';
    };
    systemd.timers.warp-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:55 UTC"; Persistent = true; };
    };

    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-warp" ]; };
    bresilla.server.containerNet.warp = { host = hostAddress; local = address; };

    containers.warp = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ warp.nixosModules.warp halo.nixosModules.halo ./. ];
        services.warp.package = lib.mkIf (servworks.warp.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.warp.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        bresilla.services.warp = {
          inherit domain;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/warp";
            client = "warp";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "warp_role";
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
