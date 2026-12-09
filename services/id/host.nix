{ config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.id;
  idBase = config.bresilla.server.idBase;
  address = "10.231.3.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  oidcContainers = [ "id" "gitea" "cache" "ci" "s3" "vault" "status" "search" "work" ];
  activeOidc = lib.filter (c: lib.elem c config.bresilla.server.containers) oidcContainers;
  sites = {
    id = { name = "id"; landing = "https://id.bresilla.com"; callback = "https://id.bresilla.com/_/auth/callback"; group = "id"; };
    gate = { name = "gate"; landing = "https://gate.bresilla.com"; callback = [ "https://gate.bresilla.com/oauth2/callback" "https://gate.bresilla.com/api/auth/sso/callback/kanidm" ]; group = "gate"; };
    git = { name = "git"; landing = "https://git.bresilla.com"; callback = "https://git.bresilla.com/oauth2/callback"; group = "git"; };
    gitea = { name = "gitea"; landing = "https://git.bresilla.com"; callback = "https://git.bresilla.com/user/oauth2/id/callback"; group = "git"; };
    cache = { name = "cache"; landing = "https://cache.bresilla.com"; callback = "https://cache.bresilla.com/oauth2/callback"; group = "cache"; };
    build = { name = "build"; landing = "https://build.bresilla.com"; callback = "https://build.bresilla.com/oauth2/callback"; group = "build"; };
    s3 = { name = "storage"; landing = "https://storage.bresilla.com"; callback = [ "https://storage.bresilla.com/oauth2/callback" "https://storage.bresilla.com/rustfs/admin/v3/oidc/callback/default" ]; group = "s3"; };
    vault = { name = "vault"; landing = "https://vault.bresilla.com"; callback = "https://vault.bresilla.com/oauth2/callback"; group = "vault"; };
    net = { name = "net"; landing = "https://net.bresilla.com"; callback = "https://net.bresilla.com/oauth2/callback"; group = "net"; };
    status = { name = "status"; landing = "https://status.bresilla.com"; callback = "https://status.bresilla.com/oauth2/callback"; group = "status"; };
    search = { name = "search"; landing = "https://search.bresilla.com"; callback = "https://search.bresilla.com/oauth2/callback"; group = "search"; };
    work = { name = "work"; landing = "https://work.bresilla.com"; callback = "https://work.bresilla.com/oauth2/callback"; group = "work"; };
  };
  root = c: "/var/lib/oidc-secrets/containers/${c}";
in {
  options.bresilla.server.id.enable = lib.mkEnableOption "the login, id.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "id" ];
    bresilla.server.keep.logins = [ "/var/lib/oidc-secrets" ];
    bresilla.server.keepTo.logins = "${mnt}/id/config";
    bresilla.server.overlay.sites."id.bresilla.com" = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-id" ]; };
    bresilla.server.containerNet.id = { host = "10.231.3.1"; local = address; };

    systemd.services.oidc-secrets = {
      description = "Login secrets for id.bresilla.com and its sites";
      before = map (c: "container@${c}.service") [ "id" "gitea" "cache" "ci" "s3" "vault" "status" "search" "work" ];
      requiredBy = map (c: "container@${c}.service") [ "id" "gitea" "cache" "ci" "s3" "vault" "status" "search" "work" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.openssl pkgs.coreutils ];
      script = ''
        d=/var/lib/oidc-secrets
        install -d -m 0700 -o root -g root "$d" "$d/containers"
        for s in ${lib.concatStringsSep " " (builtins.attrNames sites)} id-cookie git-cookie gitea-cookie vault-cookie cache-cookie build-cookie net-cookie s3-cookie status-cookie search-cookie work-cookie; do
          [ -s "$d/$s" ] || (umask 077; openssl rand -hex 16 > "$d/$s")
        done
        for c in ${lib.concatStringsSep " " oidcContainers}; do
          install -d -m 0750 -o root -g ${toString idBase} "${root "$c"}"
        done
        for s in ${lib.concatStringsSep " " (builtins.attrNames sites)}; do
          install -m 0640 -o root -g ${toString idBase} "$d/$s" "${root "id"}/$s"
        done
        install -m 0640 -o root -g ${toString idBase} "$d/gitea" "${root "gitea"}/gitea"
        (umask 077; printf 'RUSTFS_IDENTITY_OPENID_CLIENT_SECRET=%s\n' "$(< "$d/s3")" > "${root "s3"}/s3.env")
        chown root:${toString idBase} "${root "s3"}/s3.env"
        chmod 0640 "${root "s3"}/s3.env"
        for pair in id:id gitea:git vault:vault cache:cache ci:build s3:s3 status:status search:search work:work; do
          c=''${pair%%:*} s=''${pair#*:}
          (umask 077; printf 'OAUTH2_PROXY_CLIENT_SECRET=%s\nOAUTH2_PROXY_COOKIE_SECRET=%s\n' \
            "$(< "$d/$s")" "$(< "$d/$s-cookie")" > "${root "$c"}/proxy.env")
          chown root:${toString idBase} "${root "$c"}/proxy.env"
          chmod 0640 "${root "$c"}/proxy.env"
        done
      '';
    };

    bresilla.server.shares."id" = "id";
    systemd.services.id-backup = {
      description = "Copy id.bresilla.com backups to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/id" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.coreutils pkgs.findutils ];
      script = ''
        src=/var/lib/nixos-containers/id/var/lib/kanidm/backups
        dst=${mnt}/id/data/kanidm
        install -d -m 0700 "$dst"
        for f in "$src"/*; do
          [ -f "$f" ] && [ ! -L "$f" ] || continue
          [ -e "$dst/$(basename "$f")" ] || cp -P --preserve=timestamps "$f" "$dst/"
        done
        find "$dst" -maxdepth 1 -type f -mtime +3 -delete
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
      config.networking.hosts.${address} = [ "id.bresilla.com" ];
    })) // {
      id = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/var/lib/oidc" = { hostPath = root "id"; isReadOnly = true; };
      config = { lib, ... }: {
        imports = [ ./. ];
        bresilla.services.id = {
          domain = "id.bresilla.com";
          proxy = "10.231.3.1";
          admin = { name = "bresilla"; displayName = "Trim Bresilla"; mail = "trim.bresilla@gmail.com"; };
          ca = lib.mkIf caReady {
            name = "cert.bresilla.com";
            address = "10.231.6.2";
            directory = "https://cert.bresilla.com:8443/acme/acme/directory";
            root = pki + "/bresilla-root.crt";
          };
        };
        services.kanidm.provision = {
          groups = lib.listToAttrs (lib.concatMap (g: [
            { name = "${g}_users"; value.members = [ "bresilla" ]; }
            { name = "${g}_admins"; value.members = [ "bresilla" ]; }
          ]) (lib.unique (map (s: s.group) (builtins.attrValues sites))));
          systems.oauth2 = lib.mapAttrs (client: s: {
            displayName = s.name;
            originUrl = s.callback;
            originLanding = s.landing;
            basicSecretFile = "/var/lib/kanidm-secrets/${client}";
            preferShortUsername = true;
            scopeMaps."${s.group}_users" = [ "openid" "email" "profile" ];
            claimMaps = {
              "${s.group}_role".valuesByGroup =
                { "${s.group}_admins" = [ "admin" ]; }
                // lib.optionalAttrs (client == "vault") { vault_users = [ "vault_users" ]; };
            } // lib.optionalAttrs (client == "s3") {
              s3_policy.valuesByGroup = { s3_users = [ "readwrite" ]; s3_admins = [ "consoleAdmin" ]; };
            };
          } // lib.optionalAttrs (client == "gitea") {
            allowInsecureClientDisablePkce = true;
            enableLegacyCrypto = true;
          }) sites;
        };
      };
    };
    };
  };
}
