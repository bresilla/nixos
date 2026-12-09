# Container module for git.bresilla.com: Gitea protocol backend + Bun web UI.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.gitea;
  gitea = config.services.gitea;
  siteUi = import ../ui { inherit pkgs; };
  gitWeb = import ../apps/git/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    gitea = gitea.package;
    radicle = if cfg.radicle.enable then cfg.radicle.package else null;
  };
  giteaCli = "${gitea.package}/bin/gitea --config ${gitea.customDir}/conf/app.ini";
  uiBot = "/var/lib/git-ui-bot";
  uiBotUser = "git-ui";
in {
  imports = [ ./radicle ./mirror ];

  options.bresilla.services.gitea = {
    domain = lib.mkOption { type = lib.types.str; };
    appName = lib.mkOption { type = lib.types.str; };
    uid = lib.mkOption { type = lib.types.int; };
    proxy = lib.mkOption { type = lib.types.str; };
    login = lib.mkOption {
      default = null;
      type = lib.types.nullOr (lib.types.submodule {
        options = {
          name = lib.mkOption { type = lib.types.str; };
          discovery = lib.mkOption { type = lib.types.str; };
          issuer = lib.mkOption { type = lib.types.str; };
          client = lib.mkOption { type = lib.types.str; };
          giteaClient = lib.mkOption { type = lib.types.str; default = "gitea"; };
          secretFile = lib.mkOption { type = lib.types.str; };
          proxyEnvFile = lib.mkOption { type = lib.types.str; default = "/var/lib/oidc/proxy.env"; };
          adminClaim = lib.mkOption { type = lib.types.str; };
        };
      });
    };
    ca = lib.mkOption {
      default = null;
      type = lib.types.nullOr (lib.types.submodule {
        options.directory = lib.mkOption { type = lib.types.str; };
        options.root = lib.mkOption { type = lib.types.path; };
        options.name = lib.mkOption { type = lib.types.str; };
        options.address = lib.mkOption { type = lib.types.str; };
      });
    };
  };

  config = {
    system.stateVersion = "26.05";
    networking.firewall.enable = false;
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };
    users.users.gitea.uid = cfg.uid;
    users.groups.gitea.gid = cfg.uid;
    users.users.git-ui = { isSystemUser = true; group = "git-ui"; };
    users.groups.git-ui = { };
    systemd.services.gitea.serviceConfig.ReadWritePaths = [ "/srv/gitea" ];

    services.gitea = {
      enable = true;
      inherit (cfg) appName;
      database.type = "sqlite3";
      repositoryRoot = "/srv/gitea/repositories";
      lfs = { enable = true; contentDir = "/srv/gitea/lfs"; };
      settings = {
        mirror.ENABLED = false;
        server = {
          ROOT_URL = "https://${cfg.domain}/";
          HTTP_ADDR = "127.0.0.1";
          HTTP_PORT = 3000;
          START_SSH_SERVER = true;
          SSH_DOMAIN = cfg.domain;
          SSH_PORT = 22;
          SSH_LISTEN_PORT = 2222;
        };
        service = if cfg.login == null then { DISABLE_REGISTRATION = true; } else {
          DISABLE_REGISTRATION = false;
          ALLOW_ONLY_EXTERNAL_REGISTRATION = true;
          ENABLE_PASSWORD_SIGNIN_FORM = false;
          ENABLE_PASSKEY_AUTHENTICATION = false;
          ENABLE_BASIC_AUTHENTICATION = false;
        };
        openid = lib.mkIf (cfg.login != null) { ENABLE_OPENID_SIGNIN = false; ENABLE_OPENID_SIGNUP = false; };
        oauth2_client = lib.mkIf (cfg.login != null) {
          ENABLE_AUTO_REGISTRATION = true;
          USERNAME = "preferred_username";
          ACCOUNT_LINKING = "auto";
          UPDATE_AVATAR = false;
        };
        ui = { DEFAULT_THEME = "gitea-auto"; THEMES = "gitea-auto"; };
        "service.explore".DISABLE_USERS_PAGE = true;
        api.ENABLE_SWAGGER = false;
        attachment.PATH = "/srv/gitea/attachments";
        session.COOKIE_SECURE = true;
      };
    };

    systemd.services.gitea-login = lib.mkIf (cfg.login != null) {
      description = "Sign-in through ${cfg.login.name}";
      after = [ "gitea.service" "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      requires = [ "gitea.service" ];
      wantedBy = [ "multi-user.target" ];
      environment.GITEA_WORK_DIR = gitea.stateDir;
      serviceConfig = {
        Type = "oneshot";
        Restart = "on-failure";
        RestartSec = 15;
        User = "gitea";
        LoadCredential = [ "secret:${cfg.login.secretFile}" ];
      };
      script = let
        cli = "${gitea.package}/bin/gitea admin auth --config ${gitea.customDir}/conf/app.ini";
      in ''
        args=(--name ${cfg.login.name} --provider openidConnect --key ${cfg.login.giteaClient}
          --secret "$(< "$CREDENTIALS_DIRECTORY/secret")" --auto-discover-url ${cfg.login.discovery}
          --scopes openid --scopes email --scopes profile
          --group-claim-name ${cfg.login.adminClaim} --admin-group admin --skip-local-2fa)
        id=$(${cli} list | ${pkgs.gawk}/bin/awk -v n=${cfg.login.name} '$2 == n { print $1 }')
        if [ -n "$id" ]; then ${cli} update-oauth --id "$id" "''${args[@]}"
        else ${cli} add-oauth "''${args[@]}"; fi
      '';
    };

    # Admin API bot account used by bresilla-git-web for Sudo loopback calls.
    systemd.services.git-ui-bot = {
      description = "Gitea API token for git web UI";
      after = [ "gitea.service" ];
      requires = [ "gitea.service" ];
      wantedBy = [ "multi-user.target" ];
      environment.GITEA_WORK_DIR = gitea.stateDir;
      path = [ pkgs.gawk pkgs.gnugrep pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = gitea.user;
        Group = gitea.group;
        StateDirectory = "git-ui-bot";
        StateDirectoryMode = "0700";
        ReadWritePaths = [ gitea.stateDir (dirOf gitea.database.path) ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        PrivateNetwork = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" ];
        LockPersonality = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        UMask = "0077";
      };
      script = ''
        token=${uiBot}/token
        [ -s "$token" ] && exit 0
        if ! ${giteaCli} admin user list | awk 'NR > 1 { print tolower($2) }' | grep -qxF ${uiBotUser}; then
          ${giteaCli} admin user create --username ${uiBotUser} --random-password --admin \
            --email ${uiBotUser}@noreply.${cfg.domain} --must-change-password=false >/dev/null
        fi
        ${giteaCli} admin user generate-access-token --username ${uiBotUser} --raw \
          --token-name "git-ui-$(date +%s)" --scopes all > "$token.new"
        mv "$token.new" "$token"
      '';
    };

    systemd.services.git-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "gitea.service" "git-ui-bot.service" ];
      wants = [ "gitea.service" "git-ui-bot.service" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8096";
        GITEA_DB = gitea.database.path;
        GIT_REPOS_DIR = gitea.repositoryRoot;
        GITEA_API = "http://127.0.0.1:3000";
        GITEA_TOKEN_FILE = "/run/credentials/git-ui.service/token";
        GITEA_CONFIG = "${gitea.customDir}/conf/app.ini";
        GITEA_WORK_DIR = gitea.stateDir;
        GITEA_BACKUPS_DIR = "/srv/gitea/backups";
        GIT_DOMAIN = cfg.domain;
        GIT_ORIGIN = "https://${cfg.domain}";
        GIT_SSH_DOMAIN = cfg.domain;
        MIRROR_CONFIG = "/var/lib/git-mirror-config";
        MIRROR_STATE = "/var/lib/git-mirror";
        RADICLE_SYNC_STATE = "/var/lib/radicle-sync";
        RADICLE_ALIAS = if cfg.radicle.enable then cfg.radicle.alias else "bresilla";
      } // lib.optionalAttrs cfg.mirror.enable {
        MIRROR_KNOWN_HOSTS = cfg.mirror.knownHostsFile;
      } // lib.optionalAttrs (cfg.radicle.enable && cfg.radicle.bridge.ci != null) {
        GIT_CI_URL = cfg.radicle.bridge.ci;
      };
      serviceConfig = {
        ExecStart = "${gitWeb}/bin/bresilla-git-web";
        Restart = "on-failure";
        RestartSec = 3;
        User = "git-ui";
        Group = "git-ui";
        LoadCredential = [ "token:${uiBot}/token" ];
        SupplementaryGroups =
          [ gitea.group ]
          ++ lib.optional cfg.mirror.enable "git-mirror"
          ++ lib.optional cfg.radicle.enable "radicle";
        ReadOnlyPaths = [
          gitea.stateDir
          (dirOf gitea.database.path)
          "/srv/gitea/repositories"
        ];
        ReadWritePaths =
          lib.optional cfg.mirror.enable "/var/lib/git-mirror-config"
          ++ lib.optional cfg.radicle.enable "/var/lib/radicle-sync";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectProc = "invisible";
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LockPersonality = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
        UMask = "0002";
      };
    };

    systemd.services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      after = [ "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 5;
    };

    services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.proxyEnvFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "https://${cfg.domain}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8096" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_git_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = cfg.login.adminClaim;
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };

    services.caddy = let
      routes = ''
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        ${lib.optionalString (cfg.login != null) ''
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:4180
        }
        ''}
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:8096
        }
        @giteaDirect path /api/v1 /api/v1/* /api/packages/* /api/actions/* /user/oauth2/* /login/oauth/* /attachments/* /avatars/* /repo-avatars/* *.git *.git/* */info/refs */git-upload-pack */git-receive-pack */info/lfs/*
        handle @giteaDirect {
          reverse_proxy 127.0.0.1:3000 {
            header_up X-Forwarded-Proto https
          }
        }
        ${lib.optionalString cfg.mirror.enable ''
        handle_path /-/mirror/* {
          root * /var/lib/git-mirror/public
          header Cache-Control "no-cache"
          try_files {path} /none.json
          file_server
        }
        ''}
        ${lib.optionalString cfg.radicle.enable ''
        handle_path /-/radicle/@/* {
          root * /var/lib/radicle-sync/users
          header Cache-Control "no-cache"
          try_files {path} /none.json
          file_server
        }
        @radicleJson path_regexp ^/-/radicle/.+\.json$
        handle @radicleJson {
          uri strip_prefix /-/radicle
          root * /var/lib/radicle-sync/public
          header Cache-Control "no-cache"
          try_files {path} /none.json
          file_server
        }
        ''}
        handle {
          route {
            ${lib.optionalString (cfg.login != null) ''
            forward_auth 127.0.0.1:4180 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
              }
            }
            ''}
            reverse_proxy 127.0.0.1:8096
          }
        }
      '';
    in {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."http://:80".extraConfig = routes;
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${if cfg.ca == null then "tls internal" else ''
        tls {
          issuer acme {
            dir ${cfg.ca.directory}
            trusted_roots ${cfg.ca.root}
            disable_http_challenge
          }
        }''}
        ${routes}
      '';
    };

    systemd.services.gitea-backup = {
      serviceConfig = {
        Type = "oneshot";
        User = gitea.user;
        Group = gitea.group;
        ReadWritePaths = [ "/srv/gitea/backups" (dirOf gitea.database.path) ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectProc = "invisible";
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" ];
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
        UMask = "0027";
      };
      path = [ pkgs.sqlite pkgs.findutils pkgs.coreutils ];
      script = ''
        dir=/srv/gitea/backups/$(date +%F)
        mkdir -p "$dir"
        sqlite3 ${gitea.database.path} ".backup '$dir/gitea.db'"
        find /srv/gitea/backups -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.gitea-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:00"; Persistent = true; };
    };
  };
}
