{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.info;
  siteUi = import ../ui { inherit pkgs; };
  statusWeb = import ../apps/info/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
in
{
  options.bresilla.services.info = {
    domain = lib.mkOption { type = lib.types.str; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "Holds the login proxy's client and cookie secrets."; };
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
    time.timeZone = "Europe/Amsterdam";
    users.users.status = { isSystemUser = true; uid = 950; group = "status"; };
    users.groups.status.gid = 950;
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    systemd.services.status-ui = {
      description = cfg.domain;
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8093";
        STATUS_DATA = "/var/lib/status";
        STATUS_DUMP = "/var/lib/dump";
        STATUS_ORIGIN = "https://${cfg.domain}";
        NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_ENV_FILE = "/run/credentials/status-ui.service/oidc";
        OIDC_COOKIE_NAME = "_info_login";
        OIDC_GROUPS_CLAIM = "info_role";
      };
      serviceConfig = {
        ExecStart = "${statusWeb}/bin/bresilla-status-web";
        LoadCredential = [ "oidc:${cfg.login.envFile}" ];
        Restart = "on-failure";
        User = "status";
        Group = "status";
        ReadWritePaths = [ "/var/lib/dump" ];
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
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8093
        }
        handle {
          route {
            forward_auth 127.0.0.1:8093 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
                redir * /oauth2/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:8093
          }
        }
      '';
    };
  };
}
