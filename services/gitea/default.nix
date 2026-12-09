# Container module for git.bresilla.com: pure bare git + Radicle + Bun web UI + OpenSSH.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.gitea;
  reposDir = "/srv/gitea/repositories";
  sshDir = "/var/lib/git-ssh";
  siteUi = import ../ui { inherit pkgs; };
  gitWeb = import ../apps/git/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    radicle = if cfg.radicle.enable then cfg.radicle.package else null;
  };
  sshServeWrapper = pkgs.writeShellScript "bresilla-git-ssh-serve-env" ''
    export GIT_REPOS_DIR=${lib.escapeShellArg reposDir}
    export GIT_STATE_DIR=${lib.escapeShellArg "${reposDir}/.forge"}
    export GIT_HOOKS_DIR=${lib.escapeShellArg "${gitWeb}/share/hooks"}
    ${lib.optionalString cfg.mirror.enable ''export MIRROR_CONFIG=/var/lib/git-mirror-config''}
    exec ${gitWeb}/bin/bresilla-git-ssh-serve "$@"
  '';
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
          issuer = lib.mkOption { type = lib.types.str; };
          client = lib.mkOption { type = lib.types.str; };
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

    users.users.git = {
      uid = cfg.uid;
      group = "git";
      isSystemUser = true;
      home = sshDir;
      shell = pkgs.bashInteractive;
    };
    users.users.gitea = {
      isSystemUser = true;
      group = "git";
      home = sshDir;
      shell = pkgs.bashInteractive;
    };
    users.groups.git.gid = cfg.uid;

    systemd.tmpfiles.rules = [
      "d ${reposDir} 2775 git git -"
      "d ${reposDir}/.forge 2775 git git -"
      "d ${sshDir} 0750 git git -"
      "f ${sshDir}/authorized_keys 0640 git git -"
    ];

    services.openssh = {
      enable = true;
      ports = [ 2222 ];
      hostKeys = [
        { path = "${sshDir}/ssh_host_ed25519_key"; type = "ed25519"; }
      ];
      settings = {
        PermitRootLogin = "no";
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        AllowUsers = [ "git" "gitea" ];
        StrictModes = false;
        AuthorizedKeysFile = "${sshDir}/authorized_keys";
        AllowTcpForwarding = false;
        X11Forwarding = false;
        PermitTTY = false;
      };
    };

    systemd.services.git-migrate-gitea = {
      description = "One-time migration from legacy gitea.db into bare git .forge state";
      wantedBy = [ "multi-user.target" ];
      before = [ "git-ui.service" ]
        ++ lib.optional cfg.mirror.enable "git-mirror.service"
        ++ lib.optional cfg.radicle.enable "radicle-sync.service";
      path = [ pkgs.bun pkgs.gitMinimal pkgs.coreutils pkgs.findutils ];
      environment = {
        MIRROR_CONFIG = "/var/lib/git-mirror-config";
        RADICLE_SYNC_STATE = "/var/lib/radicle-sync";
        GIT_AUTHORIZED_KEYS = "${sshDir}/authorized_keys";
        GIT_SSH_SERVE_BIN = "${sshServeWrapper}";
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = "git";
        Group = "git";
        SupplementaryGroups =
          lib.optional cfg.mirror.enable "git-mirror"
          ++ lib.optional cfg.radicle.enable "radicle";
        ReadWritePaths = [ reposDir sshDir ];
        ReadOnlyPaths = [ "-/var/lib/gitea" "-/srv/gitea/backups" ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        UMask = "0002";
      };
      script = ''
        marker=${reposDir}/.forge/.gitea-migrated
        [ -f "$marker" ] && exit 0
        db=""
        if [ -r /var/lib/gitea/data/gitea.db ]; then
          db=/var/lib/gitea/data/gitea.db
        else
          db=$(find /srv/gitea/backups -maxdepth 2 -name gitea.db 2>/dev/null | sort -r | head -n 1 || true)
        fi
        if [ -n "$db" ] && [ -r "$db" ]; then
          bun ${./migrate-gitea-db.ts} "$db" ${reposDir}
          date -u +%FT%TZ > "$marker"
        fi
      '';
    };

    systemd.services.git-ui = {
      description = "${cfg.domain} web UI and smart HTTP git";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" "git-migrate-gitea.service" ];
      wants = [ "network-online.target" "git-migrate-gitea.service" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8096";
        GIT_REPOS_DIR = reposDir;
        GIT_STATE_DIR = "${reposDir}/.forge";
        GIT_HOOKS_DIR = "${gitWeb}/share/hooks";
        GIT_AUTHORIZED_KEYS = "${sshDir}/authorized_keys";
        GIT_SSH_SERVE_BIN = "${sshServeWrapper}";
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
        User = "git";
        Group = "git";
        SupplementaryGroups =
          lib.optional cfg.mirror.enable "git-mirror"
          ++ lib.optional cfg.radicle.enable "radicle";
        ReadWritePaths =
          [ reposDir sshDir ]
          ++ lib.optional cfg.mirror.enable "/var/lib/git-mirror-config"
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
        @gitHttp path */info/refs */git-upload-pack */git-receive-pack *.git/HEAD *.git/objects/*
        handle @gitHttp {
          reverse_proxy 127.0.0.1:8096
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
      globalConfig = ''
        auto_https disable_redirects
        servers {
          trusted_proxies static ${cfg.proxy}/32
        }
      '';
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
  };
}
