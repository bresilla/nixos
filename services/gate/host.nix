# Host module for gate.bresilla.com (Servworks Gate identity provider & PQ JWS hub).
{ config, gate, halo, servworks, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.gate;
  idBase = config.bresilla.server.idBase;
  address = "10.231.3.2";
  domain = "gate.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  oidcContainers = [ "gate" "veco" "bank" "cast" "silo" "warp" "desk" "info" ];
  activeOidc = lib.filter (c: lib.elem c config.bresilla.server.containers) oidcContainers;
  revocationTargets = [
    { name = "veco"; domain = "veco.bresilla.com"; address = "10.231.0.2"; }
    { name = "bank"; domain = "bank.bresilla.com"; address = "10.231.1.2"; }
    { name = "cast"; domain = "cast.bresilla.com"; address = "10.231.2.2"; }
    { name = "silo"; domain = "silo.bresilla.com"; address = "10.231.4.2"; }
    { name = "warp"; domain = "warp.bresilla.com"; address = "10.231.5.2"; }
    { name = "desk"; domain = "desk.bresilla.com"; address = "10.231.7.2"; }
  ];
  activeRevocation = lib.filter (t: lib.elem t.name config.bresilla.server.containers) revocationTargets;
  revocationNames = map (t: t.name) activeRevocation;
  sites = [
    { id = "gate"; name = "gate"; landing = "https://${domain}"; callbacks = [ "https://${domain}/_/auth/callback" ]; group = "gate"; container = "gate"; }
    { id = "warp"; name = "warp"; landing = "https://warp.bresilla.com"; callbacks = [ "https://warp.bresilla.com/oauth2/callback" ]; group = "warp"; container = "warp"; }
    { id = "veco"; name = "veco"; landing = "https://veco.bresilla.com"; callbacks = [ "https://veco.bresilla.com/oauth2/callback" ]; group = "veco"; container = "veco"; }
    { id = "bank"; name = "bank"; landing = "https://bank.bresilla.com"; callbacks = [ "https://bank.bresilla.com/oauth2/callback" ]; group = "bank"; container = "bank"; }
    { id = "cast"; name = "cast"; landing = "https://cast.bresilla.com"; callbacks = [ "https://cast.bresilla.com/oauth2/callback" ]; group = "cast"; container = "cast"; }
    {
      id = "silo";
      name = "silo";
      landing = "https://silo.bresilla.com";
      callbacks = [ "https://silo.bresilla.com/oauth2/callback" ];
      group = "silo";
      container = "silo";
      claimMaps.silo_policy = { silo_users = [ "readwrite" ]; silo_admins = [ "consoleAdmin" "silo_admin" ]; };
    }
    { id = "desk"; name = "desk"; landing = "https://desk.bresilla.com"; callbacks = [ "https://desk.bresilla.com/oauth2/callback" ]; group = "desk"; container = "desk"; }
    { id = "info"; name = "info"; landing = "https://info.bresilla.com"; callbacks = [ "https://info.bresilla.com/oauth2/callback" ]; group = "info"; container = "info"; }
  ];
  root = c: "/var/lib/oidc-secrets/containers/${c}";
in {
  options.bresilla.server.gate.enable = lib.mkEnableOption "the login, gate.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "gate" ];
    bresilla.server.keep.logins = [
      "/var/lib/oidc-secrets"
      "/var/lib/revocation-secrets"
      "/var/lib/nixos-containers/gate/var/lib/gate-secrets"
    ];
    bresilla.server.keepTo.logins = "${mnt}/gate/config";
    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-gate" ]; };
    bresilla.server.containerNet.gate = { host = "10.231.3.1"; local = address; };

    systemd.services.oidc-secrets = {
      description = "Prepare OIDC secret directories for gate.bresilla.com and its sites";
      before = map (c: "container@${c}.service") activeOidc;
      requiredBy = map (c: "container@${c}.service") activeOidc;
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.coreutils ];
      script = ''
        d=/var/lib/oidc-secrets
        install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "$d" "$d/containers"
        for c in ${lib.concatStringsSep " " activeOidc}; do
          install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "${root "$c"}"
        done
      '';
    };

    systemd.services.revocation-secrets = {
      description = "Generate per-service HMAC secrets for Gate revocation webhooks";
      before = [ "container@gate.service" ] ++ map (c: "container@${c}.service") revocationNames;
      requiredBy = [ "container@gate.service" ] ++ map (c: "container@${c}.service") revocationNames;
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
      path = [ pkgs.coreutils pkgs.openssl ];
      script = ''
        d=/var/lib/revocation-secrets
        install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "$d"
        for c in ${lib.concatStringsSep " " revocationNames}; do
          install -d -m 0750 -o ${toString idBase} -g ${toString idBase} "$d/$c"
          f="$d/$c/secret"
          if [ ! -s "$f" ]; then
            openssl rand -hex 32 > "$f"
          fi
          chown ${toString idBase}:${toString idBase} "$f"
          chmod 0600 "$f"
        done
      '';
    };

    bresilla.server.shares."gate" = "gate";
    systemd.services.gate-backup = {
      description = "Copy gate.bresilla.com backups to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/gate" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.coreutils pkgs.findutils pkgs.sqlite pkgs.util-linux ];
      script = ''
        src=/var/lib/nixos-containers/gate/var/lib/gate/backups
        dst=${mnt}/gate/data/gate
        install -d -m 0700 "$dst"
        for f in "$src"/*; do
          [ -f "$f" ] && [ ! -L "$f" ] || continue
          [ -e "$dst/$(basename "$f")" ] || cp -P --preserve=timestamps "$f" "$dst/"
        done
        db=/var/lib/nixos-containers/gate/var/lib/gate/gate.db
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
    systemd.timers.gate-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:20 UTC"; Persistent = true; };
    };

    environment.systemPackages = [
      (pkgs.writeShellScriptBin "gate-enroll" ''
        exec ${pkgs.nixos-container}/bin/nixos-container run gate -- gate-enroll "$@"
      '')
    ];

    containers = (lib.genAttrs activeOidc (c: {
      bindMounts = {
        "/var/lib/oidc" = { hostPath = root c; isReadOnly = true; };
      } // lib.optionalAttrs (lib.elem c revocationNames) {
        "/var/lib/revocation" = { hostPath = "/var/lib/revocation-secrets/${c}"; isReadOnly = true; };
      };
      config.networking.hosts.${address} = [ domain ];
    })) // {
      gate = {
        autoStart = true;
        extraFlags = [ "--private-users-ownership=auto" ];
        privateNetwork = true;
        bindMounts."/var/lib/oidc" = { hostPath = root "gate"; isReadOnly = true; };
        bindMounts."/var/lib/oidc-out" = { hostPath = "/var/lib/oidc-secrets"; isReadOnly = false; };
        bindMounts."/var/lib/revocation-secrets" = { hostPath = "/var/lib/revocation-secrets"; isReadOnly = true; };
        config = { lib, ... }: {
          imports = [ gate.nixosModules.gate halo.nixosModules.halo ./. ];
          services.gate.package = lib.mkIf (servworks.gate.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
            servworks.gate.packages.${pkgs.stdenv.hostPlatform.system}.default;
          services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
            servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
          networking.hosts = builtins.listToAttrs (map (t: {
            name = t.address;
            value = [ t.domain ];
          }) activeRevocation);
          services.gate.revocationWebhooks = map (t: {
            url = "https://${t.domain}/api/v1/internal/revocations";
            secretFile = "/var/lib/revocation-secrets/${t.name}/secret";
          }) activeRevocation;
          bresilla.services.gate = {
            inherit domain sites;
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
