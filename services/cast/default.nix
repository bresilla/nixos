{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.cast;
  castPackage = config.services.cast.package;
  cacheDefinitions = builtins.attrValues (builtins.fromJSON (builtins.readFile ../../shared/caches.json));
  responseHeaders = import ../headers.nix;
  tomlFormat = pkgs.formats.toml { };
  castTokenConfig = tomlFormat.generate "cast-ui-token.toml" {
    database.url = config.services.cast.settings.database.url;
    token.hs256-secret-file = "/run/credentials/cast-ui-token.service/token-secret";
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
      logFormat = "json";
      credentials = {
        builder-key = "/var/lib/ci/builder_ed25519";
        bank-token = "/var/lib/ci/secrets/bank-token";
        pin-token = "/var/lib/ci/secrets/pin-token";
        token-secret = "/var/lib/cast-secrets/token-secret";
        revocation-webhook-secret = "/var/lib/revocation/secret";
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
        auth = {
          proxy = {
            header = "X-Forwarded-Preferred-Username";
            groups-header = "X-Forwarded-Groups";
            trusted-proxies = [ "127.0.0.1" "::1" ];
            admin-group = "admin";
          };
          token = {
            jwks-url = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
            audience = "cast";
            revocation-webhook-secret-file = "/run/credentials/cast.service/revocation-webhook-secret";
          };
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

    systemd.services.cast-ui-token = {
      description = "Provision long-lived Cast server-admin token for halo";
      wantedBy = [ "multi-user.target" ];
      after = [ "cast.service" "cast-ui-permissions.service" ];
      requires = [ "cast.service" "cast-ui-permissions.service" ];
      before = [ "halo.service" ];
      path = [ castPackage pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = "cast";
        Group = "cast";
        LoadCredential = [ "token-secret:/var/lib/cast-secrets/token-secret" ];
        ReadWritePaths = [ "/var/lib/cast" ];
        UMask = "0077";
      };
      script = ''
        if [ ! -s /var/lib/cast/ui-token ]; then
          tok=$(cast -f ${castTokenConfig} admin token create \
            --sub halo-ui --server-admin --ttl 3650d --name halo-ui --aud cast)
          tmp=/var/lib/cast/ui-token.tmp
          printf '%s\n' "$tok" > "$tmp"
          chmod 0600 "$tmp"
          mv -f "$tmp" /var/lib/cast/ui-token
        fi
      '';
    };

    services.halo = {
      enable = true;
      app = "cast";
      listen = "127.0.0.1:8091";
      user = "cast";
      group = "cast";
      publicOrigin = "https://${cfg.domain}";
      readWritePaths = [ "/var/lib/ci/secrets" ];
      oidcEnvFile = lib.mkIf (cfg.login != null) cfg.login.envFile;
      tokenFile = "/var/lib/cast/ui-token";
      environment = {
        CAST_URL = "http://127.0.0.1:8090";
        CAST_HOST = cfg.domain;
        CAST_SECRETS_DIR = "/var/lib/ci/secrets";
      } // lib.optionalAttrs (cfg.login != null) {
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_COOKIE_NAME = "_cast_login";
        OIDC_GROUPS_CLAIM = cfg.login.adminClaim;
      };
    };

    systemd.services.halo = {
      after = [ "cast.service" "cast-ui-token.service" ];
      wants = [ "cast.service" ];
      requires = [ "cast-ui-token.service" ];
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
        ${(import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca}
        ${responseHeaders}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        ${lib.optionalString (cfg.login != null) ''
          handle /oauth2/* {
            reverse_proxy 127.0.0.1:8091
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
        handle /api/v1/internal/revocations {
          reverse_proxy 127.0.0.1:8090
        }
        handle {
          route {
            ${lib.optionalString (cfg.login != null) ''
              forward_auth 127.0.0.1:8091 {
                uri /oauth2/auth
                copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
                handle_response {
                }
              }
            ''}
            @backend path /api/* /auth/* /health /healthz /readyz /badge/*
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
  };
}
