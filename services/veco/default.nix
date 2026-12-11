# Container module for veco.bresilla.com: veco engine + Radicle node + Bun web UI.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.veco;
  reposDir = "/srv/gitea/repositories";
  vecoStateDir = "/var/lib/veco";
  vecoSocket = "${vecoStateDir}/veco.sock";
  siteUi = import ../ui { inherit pkgs; };
  gitWeb = import ../apps/veco/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    radicle = if cfg.radicle.enable then cfg.radicle.package else null;
  };
  radicleSeeds = map (s: lib.last (lib.splitString "@" s))
    (config.services.radicle.settings.node.connect or [ ]);
in {
  imports = [ ./radicle ];

  options.bresilla.services.veco = {
    domain = lib.mkOption { type = lib.types.str; };
    appName = lib.mkOption { type = lib.types.str; };
    uid = lib.mkOption { type = lib.types.int; };
    proxy = lib.mkOption { type = lib.types.str; };
    mirror = {
      enable = lib.mkEnableOption "mirroring repositories to and from remote git hosts";
      agentSocket = lib.mkOption {
        type = lib.types.str;
        default = "/run/git-mirror-agent/agent.sock";
      };
      uid = lib.mkOption {
        type = lib.types.int;
        default = 3010;
      };
    };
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

    users.users.git.uid = cfg.uid;
    users.groups.git.gid = cfg.uid;
    users.groups.git-mirror = lib.mkIf cfg.mirror.enable { gid = cfg.mirror.uid; };
    users.groups.git-mirror-agent = lib.mkIf cfg.mirror.enable { gid = cfg.mirror.uid + 1; };
    environment.systemPackages = [ config.services.veco.package ];

    services.veco = {
      enable = true;
      user = "git";
      group = "git";
      sshUser = "git";
      domain = cfg.domain;
      reposDir = reposDir;
      stateDir = vecoStateDir;
      httpAddr = "127.0.0.1:3000";
      unixSocket = vecoSocket;
      sshAddr = "0.0.0.0:2222";
      defaultBranch = "main";
      privateByDefault = false;
      pushToCreate = true;
      auth = {
        externalLogin = cfg.login != null;
        adminGroup = "veco_admin";
        trustedUnixSocket = true;
      } // lib.optionalAttrs (cfg.login != null) {
        kanidmUrl = "https://${builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2}";
      };
      radicle = {
        enable = cfg.radicle.enable;
        home = "/var/lib/radicle";
        defaultSeeds = radicleSeeds;
      };
      mirror = {
        enable = cfg.mirror.enable;
        intervalSecs = 300;
        sshAuthSock = if cfg.mirror.enable then cfg.mirror.agentSocket else null;
        githubPort443 = true;
        allowPrivatePush = false;
      };
      ci = {
        castUrl = if cfg.radicle.enable && cfg.radicle.bridge.ci != null then cfg.radicle.bridge.ci else "https://cast.bresilla.com";
        bankUrl = "https://bank.bresilla.com";
      };
    };

    systemd.services.veco-migrate = {
      description = "One-time migration from legacy bare git .forge state into veco";
      wantedBy = [ "multi-user.target" ];
      before = [ "veco.service" ];
      path = [ pkgs.bun pkgs.gitMinimal pkgs.coreutils config.services.veco.package ];
      environment = let
        vecoConfig = config.systemd.services.veco.environment.VECO_SERVER_CONFIG
          or config.systemd.services.veco.environment.VECO_CONFIG;
      in {
        VECO_SERVER_CONFIG = vecoConfig;
        VECO_CONFIG = vecoConfig;
        VECO_REPOS_DIR = reposDir;
        VECO_STATE_DIR = vecoStateDir;
        GIT_SSH_DIR = "/var/lib/git-ssh";
        MIRROR_CONFIG = "/var/lib/git-mirror-config";
        GIT_DOMAIN = cfg.domain;
        VECO_BIN = "${config.services.veco.package}/bin/veco";
        GIT_BIN = "${pkgs.gitMinimal}/bin/git";
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = "git";
        Group = "git";
        SupplementaryGroups = lib.optional cfg.mirror.enable "git-mirror";
        ReadWritePaths = [ vecoStateDir reposDir ];
        ReadOnlyPaths = [ "-/var/lib/git-ssh" "-/var/lib/git-mirror-config" ];
        ExecStartPre = "+${pkgs.writeShellScript "veco-migrate-hostkey" ''
          set -euo pipefail
          ${pkgs.coreutils}/bin/install -d -m 0750 -o git -g git ${vecoStateDir}
          if [ ! -f ${vecoStateDir}/.migrated-from-forge ] && [ -s /var/lib/git-ssh/ssh_host_ed25519_key ]; then
            ${pkgs.coreutils}/bin/install -m 0600 -o git -g git /var/lib/git-ssh/ssh_host_ed25519_key ${vecoStateDir}/ssh_host_ed25519_key
          fi
        ''}";
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        UMask = "0027";
      };
      script = ''
        exec ${pkgs.bun}/bin/bun ${./veco-migrate.ts}
      '';
    };

    systemd.services.veco = {
      after = [ "veco-migrate.service" ];
      requires = [ "veco-migrate.service" ];
      path = [ pkgs.bash config.services.veco.package ] ++ lib.optional cfg.radicle.enable cfg.radicle.package;
      environment.VECO_HOOK_BIN = "/run/current-system/sw/bin/veco";
      serviceConfig = {
        ExecStartPre = "${pkgs.writeShellScript "veco-clean-legacy-hooks" ''
          set -euo pipefail
          ${pkgs.findutils}/bin/find ${reposDir} -type d -name '*.git' | while IFS= read -r repo; do
            rm -rf "$repo/hooks/update" "$repo/hooks/proc-receive" \
              "$repo/hooks/pre-receive.d" "$repo/hooks/update.d" \
              "$repo/hooks/post-receive.d" "$repo/hooks/proc-receive.d"
          done
        ''}";
        SupplementaryGroups =
          lib.optional cfg.mirror.enable "git-mirror-agent"
          ++ lib.optional cfg.radicle.enable "radicle";
        ReadOnlyPaths = lib.optional cfg.mirror.enable "/run/git-mirror-agent";
      };
    };

    systemd.services.veco-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" "veco.service" ];
      wants = [ "network-online.target" "veco.service" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8096";
        VECO_SOCKET = vecoSocket;
        VECO_STATE_DIR = vecoStateDir;
        GIT_DOMAIN = cfg.domain;
        GIT_ORIGIN = "https://${cfg.domain}";
        GIT_SSH_DOMAIN = cfg.domain;
        GIT_CI_URL = if cfg.radicle.enable && cfg.radicle.bridge.ci != null then cfg.radicle.bridge.ci else "https://cast.bresilla.com";
        RADICLE_ALIAS = if cfg.radicle.enable then cfg.radicle.alias else "bresilla";
      };
      serviceConfig = {
        ExecStart = "${gitWeb}/bin/bresilla-git-web";
        Restart = "on-failure";
        RestartSec = 3;
        User = "git";
        Group = "git";
        ReadWritePaths = [ vecoStateDir ];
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
        UMask = "0027";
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
      cookie = { name = "_veco_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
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
        @vecoApi path /api/v1/* /metrics
        handle @vecoApi {
          reverse_proxy 127.0.0.1:3000
        }
        @gitHttp path */info/refs */git-upload-pack */git-receive-pack *.git/HEAD *.git/objects/*
        handle @gitHttp {
          reverse_proxy 127.0.0.1:3000
        }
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
