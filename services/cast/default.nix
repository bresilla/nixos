{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.cast;
  castPackage = config.services.cast.package;
  cacheDefinitions = builtins.attrValues (builtins.fromJSON (builtins.readFile ../../shared/caches.json));
  responseHeaders = import ../headers.nix;
  siteUi = import ../ui { inherit pkgs; };
  buildWeb = import ../apps/cast/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  localCache = url: builtins.replaceStrings [ "https://bank.bresilla.com" "https://cache.bresilla.com" ] [ cfg.cache cfg.cache ] url;
in {
  options.bresilla.services.cast = {
    domain = lib.mkOption { type = lib.types.str; };
    cache = lib.mkOption { type = lib.types.str; };
    login = lib.mkOption {
      default = null;
      type = lib.types.nullOr (lib.types.submodule {
        options = {
          issuer = lib.mkOption { type = lib.types.str; };
          client = lib.mkOption { type = lib.types.str; };
          envFile = lib.mkOption { type = lib.types.str; };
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
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };
    nix.settings = {
      extra-substituters = map (cache: localCache cache.url) cacheDefinitions;
      extra-trusted-public-keys = map (cache: cache.key) cacheDefinitions;
    };
    environment.systemPackages = [ castPackage ];

    services.cast = {
      enable = true;
      credentials = {
        builder-key = "/var/lib/ci/builder_ed25519";
        bank-token = "/var/lib/ci/secrets/bank-token";
        pin-token = "/var/lib/ci/secrets/pin-token";
        token-secret = "/var/lib/cast-secrets/token-secret";
      };
      settings = {
        listen = "127.0.0.1:8090";
        api-endpoint = "https://${cfg.domain}/";
        allowed-hosts = [ cfg.domain "localhost" "127.0.0.1" ];
        eval = {
          workers = 4;
          max-memory-size = 3072;
          memory-limit = 12884901888;
          sandbox = true;
          procfs = "parent-read-only";
          timeout = "1h";
        };
        build = {
          max-concurrent = 8;
          max-silent-time = "1h";
          timeout = "3h";
          ssh-key-file = "/run/credentials/cast.service/builder-key";
          ssh-key-runtime-dir = "/run/cast";
        };
        publish = {
          bank-endpoint = cfg.cache;
          direct-endpoint = cfg.cache;
          pin-endpoint = cfg.cache;
          default-cache = "packages";
          bank-token-file = "/run/credentials/cast.service/bank-token";
          pin-token-file = "/run/credentials/cast.service/pin-token";
        };
        auth.proxy = {
          header = "X-Forwarded-Preferred-Username";
          groups-header = "X-Forwarded-Groups";
          trusted-proxies = [ "127.0.0.1" "::1" ];
          admin-group = "admin";
        };
        token.hs256-secret-file = "/run/credentials/cast.service/token-secret";
      };
    };
    systemd.services.cast = {
      after = [ "builder-key.service" ];
      requires = [ "builder-key.service" ];
    };

    systemd.tmpfiles.rules = [
      "d /var/lib/cast 0750 cast cast -"
      "d /var/lib/cast-ui 0700 cast cast -"
      "d /var/lib/cast-secrets 0700 root root -"
      "d /var/lib/ci 0750 root cast -"
      "d /var/lib/ci/secrets 0700 cast cast -"
    ];
    systemd.services.cast-ui-permissions = {
      after = [ "builder-key.service" ];
      requires = [ "builder-key.service" ];
      serviceConfig.Type = "oneshot";
      serviceConfig.RemainAfterExit = true;
      script = ''
        test ! -L /var/lib/ci
        test ! -L /var/lib/ci/secrets
        install -d -m 0700 -o root -g root /var/lib/cast-secrets
        install -d -m 0750 -o root -g cast /var/lib/ci
        install -d -m 0700 -o cast -g cast /var/lib/ci/secrets
        for name in bank-token pin-token saved; do
          path=/var/lib/ci/secrets/$name
          test ! -L "$path"
          if test -f "$path"; then
            chown cast:cast "$path"
            chmod 0600 "$path"
          fi
        done
      '';
    };

    systemd.services.cast-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      wants = [ "cast.service" ];
      after = [ "cast.service" "cast-ui-permissions.service" ];
      requires = [ "cast-ui-permissions.service" ];
      path = with pkgs; [ nix openssh ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8091";
        CI_API = "http://127.0.0.1:8090";
        CI_ORIGIN = "https://${cfg.domain}";
        CI_SECRETS = "/var/lib/ci/secrets";
        CI_SYSTEMS = "x86_64-linux aarch64-linux riscv64-linux";
        NIX_SSHOPTS = "-F /dev/null -oBatchMode=yes -oStrictHostKeyChecking=yes -oIdentitiesOnly=yes";
        HOME = "/tmp";
      };
      serviceConfig = {
        User = "cast";
        Group = "cast";
        ExecStart = "${buildWeb}/bin/bresilla-build-web";
        LoadCredential = [ "builder-key:/var/lib/ci/builder_ed25519" ];
        StateDirectory = "cast-ui";
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/cast-ui";
        ReadWritePaths = [ "/var/lib/cast-ui" "/var/lib/ci/secrets" ];
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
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
        NoNewPrivileges = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LockPersonality = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
        UMask = "0077";
        Restart = "on-failure";
        RestartSec = 3;
      };
    };

    systemd.paths.cast-credentials = {
      wantedBy = [ "multi-user.target" ];
      pathConfig.PathChanged = "/var/lib/ci/secrets/saved";
    };
    systemd.services.cast-credentials = {
      serviceConfig.Type = "oneshot";
      script = ''
        ${pkgs.systemd}/bin/systemctl restart cast.service
      '';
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
        ${responseHeaders}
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
          path /-/health
        }
        handle @health {
          rewrite * /health
          reverse_proxy 127.0.0.1:8091
        }
        handle {
          route {
            ${lib.optionalString (cfg.login != null) ''
              forward_auth 127.0.0.1:4180 {
                uri /oauth2/auth
                copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
                handle_response {
                }
              }
            ''}
            @backend path /api/* /auth/* /health /badge/*
            handle @backend {
              reverse_proxy 127.0.0.1:8090 {
                flush_interval -1
              }
            }
            handle {
              reverse_proxy 127.0.0.1:8091 {
                flush_interval -1
              }
            }
          }
        }
      '';
    };

    systemd.services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      after = [ "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 10;
    };
    services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "https://${cfg.domain}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8090" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_cast_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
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
  };
}
