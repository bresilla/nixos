{ config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server2.id;
  address = "10.231.3.2";
  sites = {
    id = { name = "id"; landing = "https://id.bresilla.com"; callback = "https://id.bresilla.com/_/auth/callback"; group = "id"; };
    gate = { name = "gate"; landing = "https://gate.bresilla.com"; callback = [ "https://gate.bresilla.com/oauth2/callback" "https://gate.bresilla.com/api/auth/sso/callback/kanidm" ]; group = "gate"; };
    gitea = { name = "git"; landing = "https://git.bresilla.com"; callback = "https://git.bresilla.com/user/oauth2/id/callback"; group = "git"; };
    cache = { name = "cache"; landing = "https://cache.bresilla.com"; callback = "https://cache.bresilla.com/oauth2/callback"; group = "cache"; };
    build = { name = "build"; landing = "https://build.bresilla.com"; callback = "https://build.bresilla.com/oauth2/callback"; group = "build"; };
    s3 = { name = "storage"; landing = "https://storage.bresilla.com"; callback = [ "https://storage.bresilla.com/oauth2/callback" "https://storage.bresilla.com/rustfs/admin/v3/oidc/callback/default" ]; group = "s3"; };
    vault = { name = "vault"; landing = "https://vault.bresilla.com"; callback = "https://vault.bresilla.com/oauth2/callback"; group = "vault"; };
    net = { name = "net"; landing = "https://net.bresilla.com"; callback = "https://net.bresilla.com/oauth2/callback"; group = "net"; };
    status = { name = "status"; landing = "https://status.bresilla.com"; callback = "https://status.bresilla.com/oauth2/callback"; group = "status"; };
    search = { name = "search"; landing = "https://search.bresilla.com"; callback = "https://search.bresilla.com/oauth2/callback"; group = "search"; };
    work = { name = "work"; landing = "https://work.bresilla.com"; callback = "https://work.bresilla.com/oauth2/callback"; group = "work"; };
  };
  root = c: "/var/lib/nixos-containers/${c}/var/lib/oidc";
in {
  options.bresilla.server2.id.enable = lib.mkEnableOption "the login, id.bresilla.com (services2)";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "id" ];
    bresilla.server.keep.logins = [ "/var/lib/oidc-secrets" ];
    bresilla.server.keepTo.logins = "${mnt}/id/config";
    bresilla.server.tunnel.ingress."id.bresilla.com" = "http://${address}:80";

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
        install -d -m 0700 "$d"
        for s in ${lib.concatStringsSep " " (builtins.attrNames sites)} id-cookie vault-cookie cache-cookie build-cookie net-cookie s3-cookie status-cookie search-cookie work-cookie; do
          [ -s "$d/$s" ] || (umask 077; openssl rand -hex 16 > "$d/$s")
        done
        for s in ${lib.concatStringsSep " " (builtins.attrNames sites)}; do install -D -m 0600 "$d/$s" "${root "id"}/$s"; done
        install -D -m 0600 "$d/gitea" "${root "gitea"}/gitea"
        install -d -m 0700 "${root "s3"}"
        (umask 077; printf 'RUSTFS_IDENTITY_OPENID_CLIENT_SECRET=%s\n' "$(< "$d/s3")" > "${root "s3"}/s3.env")
        for pair in id:id vault:vault cache:cache ci:build s3:s3 status:status search:search work:work; do
          c=''${pair%%:*} s=''${pair#*:}
          install -d -m 0700 "/var/lib/nixos-containers/$c/var/lib/oidc"
          (umask 077; printf 'OAUTH2_PROXY_CLIENT_SECRET=%s\nOAUTH2_PROXY_COOKIE_SECRET=%s\n' \
            "$(< "$d/$s")" "$(< "$d/$s-cookie")" > "/var/lib/nixos-containers/$c/var/lib/oidc/proxy.env")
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
          [ -f "$f" ] || continue
          [ -e "$dst/$(basename "$f")" ] || cp --preserve=timestamps "$f" "$dst/"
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

    containers.id = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = { lib, ... }: {
        imports = [ ./. ];
        bresilla.services2.id = {
          domain = "id.bresilla.com";
          proxy = "10.231.3.1";
          admin = { name = "bresilla"; displayName = "Trim Bresilla"; mail = "trim.bresilla@gmail.com"; };
        };
        services.kanidm.provision = {
          groups = lib.listToAttrs (lib.concatMap (s: [
            { name = "${s.group}_users"; value.members = [ "bresilla" ]; }
            { name = "${s.group}_admins"; value.members = [ "bresilla" ]; }
          ]) (builtins.attrValues sites));
          systems.oauth2 = lib.mapAttrs (client: s: {
            displayName = s.name;
            originUrl = s.callback;
            originLanding = s.landing;
            basicSecretFile = "/var/lib/kanidm-secrets/${client}";
            preferShortUsername = true;
            scopeMaps = {
              "${s.group}_users" = [ "openid" "email" "profile" ];
            } // lib.optionalAttrs (client == "id") {
              idm_all_persons = [ "openid" "email" "profile" ];
            };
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
}
