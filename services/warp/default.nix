# Container module for warp.bresilla.com: Servworks Warp control plane + halo web UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.warp;
  warpPkg = config.services.warp.package;
  secretsDir = "/var/lib/warp-secrets";
  envFile = "${secretsDir}/server.env";
  serviceSecretFile = "${secretsDir}/service-secret";
  dbUrl = "sqlite:///var/lib/warp/warp.db?mode=rwc";
in {
  options.bresilla.services.warp = {
    domain = lib.mkOption { type = lib.types.str; default = "warp.bresilla.com"; };
    edgeDomain = lib.mkOption { type = lib.types.str; default = "bresilla.app"; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "OIDC client and cookie secrets."; };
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
      credentials.revocation-webhook-secret = "/var/lib/revocation/secret";
      settings.auth = {
        proxy = {
          trusted-proxies = [ "127.0.0.1" "::1" ];
          header = "X-Forwarded-Preferred-Username";
          groups-header = "X-Forwarded-Groups";
          admin-group = "admin";
        };
        token = {
          jwks-url = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
          issuer = "https://gate.bresilla.com/";
          audience = "warp";
          revocation-webhook-secret-file = "/run/credentials/warp.service/revocation-webhook-secret";
        };
      };
    };

    systemd.services.warp-secrets = {
      description = "Generate Warp control-plane runtime secrets";
      before = [ "warp.service" "halo.service" ];
      requiredBy = [ "warp.service" "halo.service" ];
      path = [ pkgs.coreutils pkgs.gnugrep pkgs.gnused pkgs.openssl ];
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
        sed -n 's/^WARP_SERVICE_SECRET=//p' ${envFile} | head -n1 > ${serviceSecretFile}.tmp
        chown root:warp ${serviceSecretFile}.tmp
        chmod 0640 ${serviceSecretFile}.tmp
        mv -f ${serviceSecretFile}.tmp ${serviceSecretFile}
      '';
    };

    systemd.services.warp = {
      after = [ "warp-secrets.service" ];
      requires = [ "warp-secrets.service" ];
      environment = {
        WARP_LOG_FORMAT = "json";
        DASHBOARD_URL = "https://${cfg.domain}";
      };
    };

    services.halo = {
      enable = true;
      app = "warp";
      listen = "127.0.0.1:8097";
      publicOrigin = "https://${cfg.domain}";
      user = "warp";
      group = "warp";
      readWritePaths = [ "/var/lib/warp" ];
      environmentFiles = [ envFile ];
      oidcEnvFile = cfg.login.envFile;
      warpServiceSecretFile = serviceSecretFile;
      environment = {
        WARP_CONTROL_URL = "http://127.0.0.1:8080";
        WARP_PUBLIC_CONTROL_URL = "https://${cfg.domain}";
        WARP_ADMIN_URL = "http://127.0.0.1:9091";
        WARP_INTERNAL_URL = "http://127.0.0.1:9090";
        WARP_BIN = "${warpPkg}/bin/warp";
        DATABASE_URL = dbUrl;
        WARP_SQLITE_PATH = "/var/lib/warp/warp.db";
        WARP_EDGE_DOMAIN = cfg.edgeDomain;
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_COOKIE_NAME = "_warp_login";
        OIDC_GROUPS_CLAIM = cfg.login.adminClaim;
        OIDC_SESSION_TTL_SEC = "43200";
      };
    };

    systemd.services.halo = {
      after = [ "warp-migrate.service" "warp-secrets.service" ];
      requires = [ "warp-migrate.service" "warp-secrets.service" ];
      wants = [ "warp.service" ];
    };

    services.caddy = let
      authBlock = ''
        forward_auth 127.0.0.1:8097 {
          uri /oauth2/auth
          copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
          @out status 401
          handle_response @out {
            redir * /oauth2/start?rd={uri}
          }
        }
      '';
    in {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${(import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca}
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        handle /v1/* {
          reverse_proxy 127.0.0.1:8080
        }
        handle /api/v1/auth/cli-login {
          route {
            ${authBlock}
            reverse_proxy 127.0.0.1:8080
          }
        }
        handle /api/v1/* {
          reverse_proxy 127.0.0.1:8080
        }
        handle /healthz {
          reverse_proxy 127.0.0.1:8080
        }
        handle /readyz {
          reverse_proxy 127.0.0.1:8080
        }
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8097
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
            ${authBlock}
            reverse_proxy 127.0.0.1:8097
          }
        }
      '';
    };
  };
}
