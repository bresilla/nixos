# Container module for silo.bresilla.com: silo + Bun storage UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.silo;
  siteUi = import ../ui { inherit pkgs; };
  storageWeb = import ../apps/silo/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  secretsDir = "/var/lib/silo-secrets";
  hs512File = "${secretsDir}/token-hs512";
  kekFile = "${secretsDir}/s3-kek";
  uiTokenFile = "/var/lib/silo/ui-token";
  siloPkg = config.services.silo.package;
in {
  options.bresilla.services.silo = {
    domain = lib.mkOption { type = lib.types.str; };
    uid = lib.mkOption { type = lib.types.int; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "OIDC client and cookie secrets."; };
      policyClaim = lib.mkOption { type = lib.types.str; default = "silo_policy"; };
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
    users.users.silo.uid = cfg.uid;
    users.groups.silo.gid = cfg.uid;
    users.users.silo-ui = { isSystemUser = true; group = "silo-ui"; };
    users.groups.silo-ui = { };

    services.silo = {
      enable = true;
      user = "silo";
      group = "silo";
      logFormat = "json";
      lifecycleInterval = "1h";
      jwksUrl = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
      revocationWebhookSecretFile = "/var/lib/revocation/secret";
      credentials = {
        token-hs512 = hs512File;
        s3-kek = kekFile;
      };
      settings = {
        listen = "127.0.0.1:9000";
        control-listen = "127.0.0.1:9001";
        region = "us-east-1";
        database.url = "sqlite:///var/lib/silo/silo.db?mode=rwc";
        storage = {
          type = "fs";
          path = "/srv/s3";
        };
        auth = {
          token = {
            hs512-secret-file = "/run/credentials/silo.service/token-hs512";
            audience = "silo";
          };
          proxy = {
            trusted-proxies = [ "127.0.0.1" "::1" ];
            header = "X-Forwarded-Preferred-Username";
            groups-header = "X-Forwarded-Groups";
            admin-group = "consoleAdmin";
          };
          s3 = {
            kek-file = "/run/credentials/silo.service/s3-kek";
          };
        };
      };
    };

    systemd.services.silo-secrets = {
      description = "Generate silo signing key and S3 KEK";
      before = [ "silo.service" "silo-ui-token.service" ];
      requiredBy = [ "silo.service" "silo-ui-token.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
      path = [ pkgs.coreutils siloPkg ];
      script = ''
        install -d -m 0700 -o root -g root ${secretsDir}
        install -d -m 0750 -o silo -g silo /var/lib/silo
        [ -s ${hs512File} ] || silo admin token keygen --alg hs512 --out ${hs512File}
        [ -s ${kekFile} ] || silo admin kek keygen --out ${kekFile}
      '';
    };

    systemd.services.silo-ui-token = {
      description = "Provision silo admin token for storage-ui";
      after = [ "silo-secrets.service" ];
      requires = [ "silo-secrets.service" ];
      before = [ "silo.service" "silo-ui.service" ];
      requiredBy = [ "silo-ui.service" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = "silo";
        Group = "silo";
        StateDirectory = "silo";
        StateDirectoryMode = "0750";
        LoadCredential = [
          "token-hs512:${hs512File}"
          "s3-kek:${kekFile}"
          "revocation-webhook-secret:/var/lib/revocation/secret"
        ];
        UMask = "0077";
      };
      path = [ pkgs.coreutils siloPkg ];
      script = ''
        silo admin -f ${config.services.silo.configFile} db migrate
        [ -s ${uiTokenFile} ] && exit 0
        silo admin -f ${config.services.silo.configFile} token create \
          --sub storage-ui --admin --ttl 3650d --name storage-ui > ${uiTokenFile}.tmp
        chmod 0600 ${uiTokenFile}.tmp
        mv -f ${uiTokenFile}.tmp ${uiTokenFile}
      '';
    };

    systemd.services.silo = {
      unitConfig.RequiresMountsFor = [ "/srv/s3" ];
      after = [ "silo-secrets.service" "silo-ui-token.service" ];
      requires = [ "silo-secrets.service" ];
    };

    systemd.services.silo-ui = {
      description = "${cfg.domain} web UI";
      after = [ "silo.service" "silo-ui-token.service" ];
      wants = [ "silo.service" ];
      wantedBy = [ "multi-user.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8094";
        STORAGE_ORIGIN = "https://${cfg.domain}";
        SILO_S3_URL = "http://127.0.0.1:9000";
        SILO_CONTROL_URL = "http://127.0.0.1:9001";
        SILO_TOKEN_FILE = "/run/credentials/silo-ui.service/silo-token";
        SILO_IDP_ENDPOINT = cfg.login.issuer;
        HOME = "/tmp";
        NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_ENV_FILE = "/run/credentials/silo-ui.service/oidc";
        OIDC_COOKIE_NAME = "_silo_login";
        OIDC_GROUPS_CLAIM = cfg.login.policyClaim;
      };
      serviceConfig = {
        ExecStart = "${storageWeb}/bin/bresilla-storage-web";
        LoadCredential = [ "silo-token:${uiTokenFile}" "oidc:${cfg.login.envFile}" ];
        Restart = "on-failure";
        User = "silo-ui";
        Group = "silo-ui";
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
        UMask = "0077";
      };
    };

    services.caddy = let
      tlsBlock = (import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca;
      authBlock = ''
        forward_auth 127.0.0.1:8094 {
          uri /oauth2/auth
          copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
          @out status 401
          handle_response @out {
            redir * /oauth2/start?rd={uri}
          }
        }
      '';
      routes = ''
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8094
        }
        @health {
          method GET HEAD
          path /healthz
        }
        handle @health {
          reverse_proxy 127.0.0.1:8094
        }
        handle /readyz {
          reverse_proxy 127.0.0.1:9001
        }
        handle /api/v1/auth/cli-login {
          route {
            ${authBlock}
            reverse_proxy 127.0.0.1:9001
          }
        }
        handle /api/v1/* {
          reverse_proxy 127.0.0.1:9001
        }
        @ui {
          path / /-* /favicon.svg
          not header Authorization *
          not query X-Amz-Signature=*
          not query Signature=*
        }
        handle @ui {
          route {
            ${authBlock}
            reverse_proxy 127.0.0.1:8094
          }
        }
        handle {
          header Content-Security-Policy "sandbox; default-src 'none'"
          header X-Content-Type-Options "nosniff"
          reverse_proxy 127.0.0.1:9000
        }
      '';
    in {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts = {
        "${cfg.domain}:443".extraConfig = ''
          ${tlsBlock}
          ${routes}
        '';
      };
    };

    system.stateVersion = "26.05";
    networking.firewall.enable = false;
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };
  };
}
