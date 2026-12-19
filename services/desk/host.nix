# Host module for desk.bresilla.com (Servworks Desk project tracker & Halo UI).
{ config, lib, pkgs, desk, halo, servworks, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.desk;
  uid = 3003;
  hostAddress = "10.231.7.1";
  address = "10.231.7.2";
  domain = "desk.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  deskPin = servworks.desk.packages.${pkgs.stdenv.hostPlatform.system}.default;
  haloPin = servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
in {
  options.bresilla.server.desk.enable = lib.mkEnableOption "desk.bresilla.com";

  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "desk" ];
    bresilla.server.keep.desk = [ "/var/lib/nixos-containers/desk/var/lib/desk-secrets" ];
    bresilla.server.keepTo.desk = "${mnt}/desk/config";
    bresilla.server.shares."desk" = "desk";

    systemd.services.desk-backup = {
      description = "Copy desk.bresilla.com database and attachments to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/desk" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.sqlite pkgs.coreutils pkgs.util-linux pkgs.rsync ];
      script = ''
        root=/var/lib/nixos-containers/desk/var/lib/desk
        db="$root/desk.db"
        [ -f "$db" ] && [ ! -L "$db" ] || exit 0
        dst=${mnt}/desk/data
        install -d -m 0700 "$dst"
        u=$(stat -c %u "$db")
        g=$(stat -c %g "$db")
        tmp=$(mktemp)
        chown "$u:$g" "$tmp"
        setpriv --reuid="$u" --regid="$g" --clear-groups --no-new-privs \
          sqlite3 "$db" ".backup '$tmp'"
        install -m 0600 "$tmp" "$dst/desk.db"
        rm -f "$tmp"
        if [ -d "$root/attachments" ]; then
          rsync -a --delete "$root/attachments/" "$dst/attachments/"
        fi
      '';
    };
    systemd.timers.desk-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:50 UTC"; Persistent = true; };
    };

    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-desk" ]; };
    bresilla.server.containerNet.desk = { host = hostAddress; local = address; };

    containers.desk = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ desk.nixosModules.desk halo.nixosModules.halo ./. ];
        services.desk.package = lib.mkIf (deskPin != null && !(lib.hasPrefix "desk-0.15." deskPin.name)) deskPin;
        services.halo.package = lib.mkIf (haloPin != null) haloPin;
        networking.hosts = {
          "10.231.0.2" = [ "veco.bresilla.com" "git.bresilla.com" ];
          "10.231.1.2" = [ "bank.bresilla.com" "cache.bresilla.com" ];
          "10.231.2.2" = [ "cast.bresilla.com" ];
          "10.231.4.2" = [ "silo.bresilla.com" ];
        };
        bresilla.services.desk = {
          inherit domain uid;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/desk";
            client = "desk";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "desk_role";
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
