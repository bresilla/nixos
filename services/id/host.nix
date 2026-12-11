# Host module for gate.bresilla.com (Servworks Gate identity provider & PQ JWS hub).
{ config, gate, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.id;
  idBase = config.bresilla.server.idBase;
  address = "10.231.3.2";
  domain = "gate.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  oidcContainers = [ "id" "gitea" "cache" "ci" "s3" "status" "search" ];
  activeOidc = lib.filter (c: lib.elem c config.bresilla.server.containers) oidcContainers;
  sites = [
    { id = "id"; name = "gate"; landing = "https://${domain}"; callbacks = [ "https://${domain}/_/auth/callback" ]; group = "id"; container = "id"; }
    { id = "warp"; name = "warp"; landing = "https://warp.bresilla.com"; callbacks = [ "https://warp.bresilla.com/oauth2/callback" ]; group = "warp"; container = null; }
    { id = "git"; name = "git"; landing = "https://git.bresilla.com"; callbacks = [ "https://git.bresilla.com/oauth2/callback" ]; group = "git"; container = "gitea"; }
    { id = "cache"; name = "cache"; landing = "https://cache.bresilla.com"; callbacks = [ "https://cache.bresilla.com/oauth2/callback" ]; group = "cache"; container = "cache"; }
    { id = "build"; name = "build"; landing = "https://build.bresilla.com"; callbacks = [ "https://build.bresilla.com/oauth2/callback" ]; group = "build"; container = "ci"; }
    {
      id = "s3";
      name = "storage";
      landing = "https://storage.bresilla.com";
      callbacks = [ "https://storage.bresilla.com/oauth2/callback" ];
      group = "s3";
      container = "s3";
      claimMaps.s3_policy = { s3_users = [ "readwrite" ]; s3_admins = [ "consoleAdmin" ]; };
    }
    { id = "status"; name = "status"; landing = "https://status.bresilla.com"; callbacks = [ "https://status.bresilla.com/oauth2/callback" ]; group = "status"; container = "status"; }
    { id = "search"; name = "search"; landing = "https://search.bresilla.com"; callbacks = [ "https://search.bresilla.com/oauth2/callback" ]; group = "search"; container = "search"; }
  ];
  root = c: "/var/lib/oidc-secrets/containers/${c}";
in {
  options.bresilla.server.id.enable = lib.mkEnableOption "the login, gate.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "id" ];
    bresilla.server.keep.logins = [
      "/var/lib/oidc-secrets"
      "/var/lib/nixos-containers/id/var/lib/gate-secrets"
    ];
    bresilla.server.keepTo.logins = "${mnt}/id/config";
    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-id" ]; };
    bresilla.server.containerNet.id = { host = "10.231.3.1"; local = address; };

    systemd.services.oidc-secrets = {
      description = "Prepare OIDC secret directories for gate.bresilla.com and its sites";
      before = map (c: "container@${c}.service") oidcContainers;
      requiredBy = map (c: "container@${c}.service") oidcContainers;
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.coreutils ];
      script = ''
        d=/var/lib/oidc-secrets
        install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "$d" "$d/containers"
        for c in ${lib.concatStringsSep " " oidcContainers}; do
          install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "${root "$c"}"
        done
      '';
    };

    bresilla.server.shares."id" = "id";
    systemd.services.id-backup = {
      description = "Copy gate.bresilla.com backups to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/id" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.coreutils pkgs.findutils pkgs.sqlite pkgs.util-linux ];
      script = ''
        src=/var/lib/nixos-containers/id/var/lib/gate/backups
        dst=${mnt}/id/data/gate
        install -d -m 0700 "$dst"
        for f in "$src"/*; do
          [ -f "$f" ] && [ ! -L "$f" ] || continue
          [ -e "$dst/$(basename "$f")" ] || cp -P --preserve=timestamps "$f" "$dst/"
        done
        db=/var/lib/nixos-containers/id/var/lib/gate/gate.db
        if [ -f "$db" ] && [ ! -L "$db" ]; then
          u=$(stat -c %u "$db")
          g=$(stat -c %g "$db")
          tmp=$(mktemp)
          chown "$u:$g" "$tmp"
          setpriv --reuid="$u" --regid="$g" --clear-groups --no-new-privs \
            sqlite3 "$db" ".backup '$tmp'"
          install -m 0600 "$tmp" "$dst/gate.db"
          rm -f "$tmp"
        fi
        find "$dst" -maxdepth 1 -type f -name '*.json*' -mtime +3 -delete
      '';
    };
    systemd.timers.id-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:20 UTC"; Persistent = true; };
    };

    environment.systemPackages = [
      (pkgs.writeShellScriptBin "id-enroll" ''
        exec ${pkgs.nixos-container}/bin/nixos-container run id -- id-enroll "$@"
      '')
    ];

    containers = (lib.genAttrs activeOidc (c: {
      bindMounts."/var/lib/oidc" = { hostPath = root c; isReadOnly = true; };
      config.networking.hosts.${address} = [ domain ];
    })) // {
      id = {
        autoStart = true;
        extraFlags = [ "--private-users-ownership=auto" ];
        privateNetwork = true;
        bindMounts."/var/lib/oidc" = { hostPath = root "id"; isReadOnly = true; };
        bindMounts."/var/lib/oidc-out" = { hostPath = "/var/lib/oidc-secrets"; isReadOnly = false; };
        config = { lib, ... }: {
          imports = [ gate.nixosModules.gate ./. ];
          bresilla.services.id = {
            inherit domain sites;
            proxy = "10.231.3.1";
            admin = { name = "bresilla"; displayName = "Trim Bresilla"; mail = "trim.bresilla@gmail.com"; };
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
  };
}
