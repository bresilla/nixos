{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.ci;
  release = builtins.fromJSON (builtins.readFile ./muros-release.json);
  pinned = system: name: path: {
    type = "derivation";
    inherit name;
    outPath = builtins.appendContext path { ${path} = { path = true; }; };
    outputName = "out";
    outputs = [ "out" ];
    meta.platforms = [ system ];
  };
  murosPackage = pinned release.system "muros-${release.version}" release.path;
  murosModule = import ./murosd.nix {
    packages.${release.system} = {
      muros = murosPackage;
      muros-probe = pinned release.system "muros-worker-probe.nix" release.probe;
    };
  };
  forgeModule = import ./forge.nix { packages.${release.system}.muros = murosPackage; };
  stepPackages = builtins.mapAttrs (system: pinned system "muros-static-${system}") release.steps;
  cacheDefinitions = builtins.attrValues (builtins.fromJSON (builtins.readFile ../../shared/caches.json));
  responseHeaders = import ../headers.nix;
  siteUi = import ../ui { inherit pkgs; };
  buildWeb = import ../apps/build/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    muros = murosPackage;
  };
  localCache = url: builtins.replaceStrings [ "https://cache.bresilla.com" ] [ cfg.cache ] url;
  forgeSecrets = {
    integration = "/var/lib/muros-forge-secrets/forge-integration";
    gitea-hook = "/var/lib/muros-forge-secrets/forge-gitea-hook";
    gitea-token = "/var/lib/muros-forge-secrets/forge-gitea-token";
  };
in {
  imports = [ murosModule forgeModule ];

  options.bresilla.services.ci = {
    domain = lib.mkOption { type = lib.types.str; };
    cache = lib.mkOption { type = lib.types.str; };
    proxy = lib.mkOption { type = lib.types.str; };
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
    environment.systemPackages = [ murosPackage ];

    services.murosd = {
      enable = true;
      package = murosPackage;
      inherit stepPackages;
      credentials = {
        builder-key = "/var/lib/ci/builder_ed25519";
        attic-token = "/var/lib/ci/secrets/attic-token";
        pin-token = "/var/lib/ci/secrets/pin-token";
        token-secret = "/var/lib/murosd-secrets/token-secret";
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
          ssh-key-file = "/run/credentials/murosd.service/builder-key";
          ssh-key-runtime-dir = "/run/murosd";
        };
        publish = {
          attic-endpoint = cfg.cache;
          direct-endpoint = cfg.cache;
          default-cache = "packages";
          attic-token-file = "/run/credentials/murosd.service/attic-token";
          pin-token-file = "/run/credentials/murosd.service/pin-token";
        };
        auth.proxy = {
          header = "X-Forwarded-Preferred-Username";
          groups-header = "X-Forwarded-Groups";
          trusted-proxies = [ "127.0.0.1" "::1" ];
          admin-group = "admin";
        };
        token.hs256-secret-file = "/run/credentials/murosd.service/token-secret";
      };
    };
    systemd.services.murosd = {
      after = [ "builder-key.service" ];
      requires = [ "builder-key.service" ];
    };

    services.muros-forge = {
      enable = true;
      package = murosPackage;
      credentials = forgeSecrets;
      settings = {
        listen = "127.0.0.1:8092";
        murosd = "http://127.0.0.1:8090/";
        public-url = "https://${cfg.domain}/";
        token-file = "/run/credentials/muros-forge.service/integration";
        forges.gitea = {
          kind = "gitea";
          origin = "https://git.bresilla.com/";
          api-endpoint = "https://git.bresilla.com/api/v1/";
          webhook-secret-file = "/run/credentials/muros-forge.service/gitea-hook";
          token-file = "/run/credentials/muros-forge.service/gitea-token";
          status-context = "muros";
          job-statuses = true;
        };
      };
    };
    systemd.services.muros-forge = {
      after = [ "murosd.service" "muros-ui-permissions.service" ];
      requires = [ "muros-ui-permissions.service" ];
      unitConfig.ConditionPathExists = builtins.attrValues forgeSecrets;
    };

    systemd.tmpfiles.rules = [
      "d /var/lib/muros-ui 0700 murosd murosd -"
      "d /var/lib/murosd-secrets 0700 root root -"
      "d /var/lib/muros-forge-secrets 0700 root root -"
    ];
    systemd.services.muros-ui-permissions = {
      after = [ "builder-key.service" ];
      requires = [ "builder-key.service" ];
      before = [ "muros-forge.service" ];
      serviceConfig.Type = "oneshot";
      serviceConfig.RemainAfterExit = true;
      script = ''
        test ! -L /var/lib/ci
        test ! -L /var/lib/ci/secrets
        install -d -m 0700 -o root -g root /var/lib/muros-forge-secrets /var/lib/murosd-secrets
        install -d -m 0750 -o root -g murosd /var/lib/ci
        install -d -m 0700 -o murosd -g murosd /var/lib/ci/secrets
        for f in forge-integration forge-gitea-hook forge-gitea-token; do
          src=/var/lib/ci/secrets/$f
          dst=/var/lib/muros-forge-secrets/$f
          if [ ! -s "$dst" ] && [ -f "$src" ] && [ ! -L "$src" ]; then
            install -m 0600 -o root -g root "$src" "$dst"
            rm -f "$src"
          fi
        done
        for name in attic-token pin-token saved; do
          path=/var/lib/ci/secrets/$name
          test ! -L "$path"
          if test -f "$path"; then
            chown murosd:murosd "$path"
            chmod 0600 "$path"
          fi
        done
      '';
    };

    systemd.services.muros-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      wants = [ "murosd.service" ];
      after = [ "murosd.service" "muros-ui-permissions.service" ];
      requires = [ "muros-ui-permissions.service" ];
      path = with pkgs; [ nix openssh ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8091";
        CI_API = "http://127.0.0.1:8090";
        CI_ORIGIN = "https://${cfg.domain}";
        CI_SECRETS = "/var/lib/ci/secrets";
        CI_SYSTEMS = "x86_64-linux aarch64-linux riscv64-linux";
        LEGACY_BUILD_DB = "/var/lib/muros-ui/frontend.db";
        NIX_SSHOPTS = "-F /dev/null -oBatchMode=yes -oStrictHostKeyChecking=yes -oIdentitiesOnly=yes";
        HOME = "/tmp";
      };
      serviceConfig = {
        User = "murosd";
        Group = "murosd";
        ExecStart = "${buildWeb}/bin/bresilla-build-web";
        LoadCredential = [ "builder-key:/var/lib/ci/builder_ed25519" ];
        StateDirectory = "muros-ui";
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/muros-ui";
        ReadWritePaths = [ "/var/lib/muros-ui" "/var/lib/ci/secrets" ];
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

    systemd.paths.muros-credentials = {
      wantedBy = [ "multi-user.target" ];
      pathConfig.PathChanged = "/var/lib/ci/secrets/saved";
    };
    systemd.services.muros-credentials = {
      serviceConfig.Type = "oneshot";
      script = ''
        ${pkgs.systemd}/bin/systemctl restart murosd.service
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
        @hooks path /hooks/gitea /api/v1/hooks/gitea
        handle @hooks {
          reverse_proxy 127.0.0.1:8092
        }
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
      cookie = { name = "_build_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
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
