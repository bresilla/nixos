{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.id;
  siteUi = import ../ui { inherit pkgs; };
  idWeb = import ../apps/id/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  tls = "/var/lib/kanidm-tls";
  secrets = "/var/lib/kanidm-secrets";
  theme = pkgs.runCommand "id-theme" { nativeBuildInputs = [ pkgs.jq ]; } ''
    mkdir -p $out
    cat ${siteUi}/tokens.css ${siteUi}/surfaces.css ${siteUi}/id-header.css ${./override.css} > $out/override.css
    logo=$(sed '1{/^<?xml/d}' ${siteUi}/logo.svg \
      | sed -E 's/fill="#[0-9a-fA-F]+"/fill="currentColor"/g' | jq -Rs .)
    substitute ${./hue.js} adapter.js \
      --replace-fail @VERSION@ ${builtins.substring 0 12 (builtins.hashString "sha256" "${siteUi}:${builtins.hashFile "sha256" ./override.css}")} \
      --replace-fail @LOGO@ "$logo"
    cat ${config.services.kanidm.package}/ui/hpkg/style.js ${siteUi}/theme.js adapter.js > $out/style.js
    cp ${siteUi}/logo.svg $out/logo.svg
  '';
in
{
  options.bresilla.services.id = {
    domain = lib.mkOption { type = lib.types.str; };
    displayName = lib.mkOption { type = lib.types.str; default = "bresilla"; };
    proxy = lib.mkOption { type = lib.types.str; };
    admin = {
      name = lib.mkOption { type = lib.types.str; };
      displayName = lib.mkOption { type = lib.types.str; };
      mail = lib.mkOption { type = lib.types.str; };
    };
    login = {
      client = lib.mkOption { type = lib.types.str; default = "id"; };
      envFile = lib.mkOption { type = lib.types.str; default = "/var/lib/oidc/proxy.env"; };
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
    networking.hosts = lib.mkMerge [
      { "127.0.0.1" = [ cfg.domain ]; }
      (lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; })
    ];

    users.users.id-ui = { isSystemUser = true; group = "id-ui"; };
    users.groups.id-ui = { };

    systemd.services.kanidm-tls = {
      description = "Kanidm internal certificate and secrets";
      before = [ "kanidm.service" "id-ui.service" ];
      requiredBy = [ "kanidm.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      script = ''
        [ ! -L ${secrets} ]
        install -d -m 0700 -o kanidm -g kanidm ${secrets}
        for a in admin idm_admin; do
          [ ! -L ${secrets}/$a ]
          [ -s ${secrets}/$a ] || (umask 077; ${pkgs.openssl}/bin/openssl rand -hex 24 > ${secrets}/$a)
          chown kanidm:kanidm ${secrets}/$a
          chmod 0600 ${secrets}/$a
        done
        for f in /var/lib/oidc/*; do
          [ -f "$f" ] && [ ! -L "$f" ] || continue
          case "$(basename "$f")" in *.env) continue ;; esac
          [ ! -L "${secrets}/$(basename "$f")" ]
          install -m 0600 -o kanidm -g kanidm "$f" "${secrets}/$(basename "$f")"
        done
        [ -s ${tls}/key.pem ] && exit 0
        mkdir -p ${tls}
        ${pkgs.openssl}/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
          -subj "/CN=${cfg.domain}" -addext "subjectAltName=DNS:${cfg.domain},IP:127.0.0.1" \
          -keyout ${tls}/key.pem -out ${tls}/chain.pem
        chown -R kanidm:kanidm ${tls}
        chmod 0600 ${tls}/key.pem
      '';
    };

    services.kanidm = {
      package = pkgs.kanidmWithSecretProvisioning_1_12;
      server.enable = true;
      server.settings = {
        inherit (cfg) domain;
        origin = "https://${cfg.domain}";
        bindaddress = "127.0.0.1:8443";
        tls_chain = "${tls}/chain.pem";
        tls_key = "${tls}/key.pem";
        http_client_address_info.x-forward-for = [ "127.0.0.1" ];
        online_backup = { path = "/var/lib/kanidm/backups"; schedule = "00 03 * * *"; versions = 3; };
      };
      provision = {
        enable = true;
        instanceUrl = "https://127.0.0.1:8443";
        acceptInvalidCerts = true;
        adminPasswordFile = "${secrets}/admin";
        idmAdminPasswordFile = "${secrets}/idm_admin";
        persons.${cfg.admin.name} = {
          inherit (cfg.admin) displayName;
          mailAddresses = [ cfg.admin.mail ];
        };
      };
    };

    environment.systemPackages = [
      (pkgs.writeShellScriptBin "id-enroll" ''
        set -euo pipefail
        umask 077
        name=''${1:?usage: id-enroll <name>}
        HOME=$(mktemp -d)
        trap 'rm -rf "$HOME"' EXIT
        export HOME KANIDM_URL=https://127.0.0.1:8443 KANIDM_ACCEPT_INVALID_CERTS=true KANIDM_NAME=idm_admin
        KANIDM_PASSWORD=$(< ${secrets}/idm_admin) ${config.services.kanidm.package}/bin/kanidm login >/dev/null 2>&1
        ${config.services.kanidm.package}/bin/kanidm person credential create-reset-token --ttl 86400 "$name" 2>&1 \
          | grep -v "WARN" | sed "s|https://127.0.0.1:8443|https://${cfg.domain}|"
      '')
    ];

    systemd.services.kanidm-domain = {
      description = "Kanidm display name";
      after = [ "kanidm.service" ];
      requires = [ "kanidm.service" ];
      wantedBy = [ "multi-user.target" ];
      serviceConfig = { Type = "oneshot"; RuntimeDirectory = "kanidm-domain"; };
      environment = {
        HOME = "/run/kanidm-domain";
        KANIDM_URL = "https://127.0.0.1:8443";
        KANIDM_ACCEPT_INVALID_CERTS = "true";
        KANIDM_NAME = "admin";
      };
      script = ''
        KANIDM_PASSWORD=$(< ${secrets}/admin) ${config.services.kanidm.package}/bin/kanidm login
        ${config.services.kanidm.package}/bin/kanidm system domain set-displayname ${lib.escapeShellArg cfg.displayName}
      '';
    };

    systemd.services.kanidm-policy = {
      description = "Kanidm passkey minimum credential policy";
      after = [ "kanidm.service" ];
      requires = [ "kanidm.service" ];
      wantedBy = [ "multi-user.target" ];
      serviceConfig = { Type = "oneshot"; RuntimeDirectory = "kanidm-policy"; };
      environment = {
        HOME = "/run/kanidm-policy";
        KANIDM_URL = "https://127.0.0.1:8443";
        KANIDM_ACCEPT_INVALID_CERTS = "true";
        KANIDM_NAME = "idm_admin";
      };
      script = let kanidm = "${config.services.kanidm.package}/bin/kanidm"; in ''
        KANIDM_PASSWORD=$(< ${secrets}/idm_admin) ${kanidm} login
        ${kanidm} group account-policy enable idm_all_persons || true
        ${kanidm} group account-policy credential-type-minimum idm_all_persons passkey
      '';
    };

    systemd.services.id-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "kanidm.service" "kanidm-tls.service" ];
      wants = [ "kanidm.service" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:4181";
        KANIDM_URL = "https://127.0.0.1:8443";
        KANIDM_PUBLIC_ORIGIN = "https://${cfg.domain}";
        KANIDM_NAME = "idm_admin";
        KANIDM_PASSWORD_FILE = "/run/credentials/id-ui.service/idm_admin";
        KANIDM_SYSADMIN_NAME = "admin";
        KANIDM_SYSADMIN_PASSWORD_FILE = "/run/credentials/id-ui.service/admin";
        KANIDM_ACCEPT_INVALID_CERTS = "true";
      };
      serviceConfig = {
        ExecStart = "${idWeb}/bin/bresilla-id-web";
        Restart = "on-failure";
        RestartSec = 3;
        User = "id-ui";
        Group = "id-ui";
        LoadCredential = [
          "idm_admin:${secrets}/idm_admin"
          "admin:${secrets}/admin"
        ];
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

    systemd.services.oauth2-proxy = {
      after = [ "kanidm.service" "caddy.service" "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 5;
    };

    services.oauth2-proxy = {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = "https://${cfg.domain}/oauth2/openid/${cfg.login.client}";
      redirectURL = "https://${cfg.domain}/_/auth/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:4181" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_id_login"; secure = true; expire = "12h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        proxy-prefix = "/_/auth";
        skip-provider-button = true;
        whitelist-domain = cfg.domain;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = "id_role";
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };

    services.caddy = {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = let
        file = path: name: ''
          handle ${path} {
            header Cache-Control no-cache
            header -ETag
            header -Last-Modified
            rewrite * /${name}
            root * ${theme}
            file_server
          }
        '';
      in ''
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
        ${file "/pkg/override.css" "override.css"}
        ${file "/pkg/style.js" "style.js"}
        ${file "/pkg/img/logo-square.svg" "logo.svg"}
        handle /_/auth/* {
          reverse_proxy 127.0.0.1:4180
        }
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:4181
        }
        @kanidm path /oauth2 /oauth2/* /.well-known/* /v1/* /scim/* /ui /ui/* /pkg/* /status /manifest.webmanifest /robots.txt
        handle @kanidm {
          reverse_proxy https://127.0.0.1:8443 {
            transport http {
              tls_insecure_skip_verify
              tls_server_name ${cfg.domain}
            }
          }
        }
        handle {
          route {
            forward_auth 127.0.0.1:4180 {
              uri /_/auth/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
                redir * /_/auth/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:4181
          }
        }
      '';
    };
  };
}
