# Container module for warp.bresilla.com: Servworks Warp control plane + Bun web UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.warp;
  siteUi = import ../ui { inherit pkgs; };
  warpWeb = import ../apps/warp/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  warpPkg = config.services.warp.package;
  secretsDir = "/var/lib/warp-secrets";
  envFile = "${secretsDir}/server.env";
  dbUrl = "sqlite:///var/lib/warp/warp.db?mode=rwc";
in {
  options.bresilla.services.warp = {
    domain = lib.mkOption { type = lib.types.str; default = "warp.bresilla.com"; };
    edgeDomain = lib.mkOption { type = lib.types.str; default = "bresilla.app"; };
    proxy = lib.mkOption { type = lib.types.str; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "oauth2-proxy client and cookie secrets."; };
      adminClaim = lib.mkOption { type = lib.types.str; default = "warp_role"; };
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
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    services.warp = {
      enable = true;
      autoMigrate = true;
      databaseUrl = dbUrl;
      environmentFile = envFile;
      bind = "127.0.0.1:8080";
      internalBind = "127.0.0.1:9090";
      adminBind = "127.0.0.1:9091";
      settings.auth.proxy = {
        trusted-proxies = [ "127.0.0.1" "::1" ];
        header = "X-Forwarded-Preferred-Username";
        groups-header = "X-Forwarded-Groups";
        admin-group = "admin";
      };
    };

    systemd.services.warp-secrets = {
      description = "Generate Warp control-plane runtime secrets";
      before = [ "warp.service" "warp-ui.service" ];
      requiredBy = [ "warp.service" "warp-ui.service" ];
      path = [ pkgs.coreutils pkgs.gnugrep pkgs.openssl ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
      script = ''
        install -d -m 0750 -o root -g warp ${secretsDir}
        [ -f ${envFile} ] || install -m 0640 -o root -g warp /dev/null ${envFile}
        for key in WARP_SERVICE_SECRET WARP_AUDIT_HMAC_KEY WARP_CA_ENCRYPTION_KEY; do
          if ! grep -q "^$key=" ${envFile}; then
            printf '%s=%s\n' "$key" "$(openssl rand -hex 32)" >> ${envFile}
          fi
        done
        chown root:warp ${envFile}
        chmod 0640 ${envFile}
      '';
    };

    systemd.services.warp = {
      after = [ "warp-secrets.service" ];
      requires = [ "warp-secrets.service" ];
    };

    systemd.services.warp-ui = {
      description = "${cfg.domain} web UI";
      after = [ "warp-migrate.service" "warp-secrets.service" ];
      requires = [ "warp-migrate.service" "warp-secrets.service" ];
      wants = [ "warp.service" ];
      wantedBy = [ "multi-user.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8097";
        WARP_BIN = "${warpPkg}/bin/warp";
        DATABASE_URL = dbUrl;
        CONTROL_PLANE_URL = "https://${cfg.domain}";
        WARP_EDGE_DOMAIN = cfg.edgeDomain;
        HOME = "/tmp";
      };
      serviceConfig = {
        ExecStart = "${warpWeb}/bin/bresilla-warp-web";
        EnvironmentFile = [ envFile ];
        Restart = "on-failure";
        User = "warp";
        Group = "warp";
        ReadWritePaths = [ "/var/lib/warp" ];
        LimitCORE = 0;
        UMask = "0077";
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
      };
    };

    systemd.services.oauth2-proxy = {
      after = [ "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 10;
    };
    services.oauth2-proxy = {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "https://${cfg.domain}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8097" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_warp_login"; secure = true; expire = "12h0m0s"; refresh = "15m0s"; };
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

    services.caddy = {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${if cfg.ca == null then "tls internal" else ''
        tls {
          issuer acme {
            dir ${cfg.ca.directory}
            trusted_roots ${cfg.ca.root}
            disable_http_challenge
          }
        }''}
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        handle /v1/* {
          reverse_proxy 127.0.0.1:8080
        }
        handle /api/v1/auth/* {
          reverse_proxy 127.0.0.1:8080
        }
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:4180
        }
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:8097
        }
        handle {
          route {
            forward_auth 127.0.0.1:4180 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
                redir * /oauth2/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:8097
          }
        }
      '';
    };
  };
}
