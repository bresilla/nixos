{ bresilla, config, pkgs, ... }:
let
  app = bresilla.tunnet-dashboard;
  site = import ../../services/ui { inherit pkgs; };
  origin = "https://gate.bresilla.com";
  tunnelDomain = "bresilla.app";
  certDir = config.security.acme.certs.${tunnelDomain}.directory;
  edgeToken = "/var/lib/tunnet-secrets/edge-token";
  database = {
    PGHOST = "/run/postgresql";
    DATABASE_URL = "postgres:///tunnet";
  };
  service = {
    User = "tunnet";
    Group = "tunnet";
    NoNewPrivileges = true;
    PrivateTmp = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    UMask = "0077";
  };
  backend = {
    wantedBy = [ "multi-user.target" ];
    requires = [ "tunnet-migrate.service" ];
    after = [ "tunnet-migrate.service" ];
  };
in {
  users.groups.tunnet = { };
  users.users.tunnet = { isSystemUser = true; group = "tunnet"; };
  services.postgresql = {
    enable = true;
    package = pkgs.postgresql_18;
    ensureDatabases = [ "tunnet" ];
    ensureUsers = [ { name = "tunnet"; ensureDBOwnership = true; } ];
  };

  systemd.services.tunnet-migrate = {
    requires = [ "postgresql.target" ];
    after = [ "postgresql.target" ];
    environment = database;
    serviceConfig = service // {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${app}/bin/tunnet-migrate";
    };
  };
  systemd.services.tunnet-control = backend // {
    environment = database // {
      DATABASE_URL = "postgresql:///tunnet?host=/run/postgresql";
      TUNNET_BIND = "127.0.0.1:8080";
      TUNNET_INTERNAL_BIND = "127.0.0.1:9090";
      TUNNET_ADMIN_BIND = "127.0.0.1:9091";
      DASHBOARD_URL = origin;
    };
    serviceConfig = service // {
      EnvironmentFile = "/var/lib/tunnet-secrets/server.env";
      ExecStart = "${app}/bin/tunnet-control";
      Restart = "on-failure";
      RestartSec = 5;
    };
  };
  systemd.services.tunnet-management = backend // {
    wants = [ "tunnet-control.service" ];
    environment = database // {
      DASHBOARD_URL = origin;
      MANAGEMENT_URL = origin;
      CONTROL_PLANE_URL = "http://127.0.0.1:8080";
      KANIDM_ISSUER = "https://id.bresilla.com/oauth2/openid/gate";
      NODE_ENV = "production";
      HOST = "127.0.0.1";
      PORT = "3000";
    };
    serviceConfig = service // {
      EnvironmentFile = "/var/lib/tunnet-secrets/server.env";
      LoadCredential = "kanidm:/var/lib/tunnet-secrets/kanidm";
      ExecStart = "${app}/bin/tunnet-management";
      Restart = "on-failure";
      RestartSec = 5;
    };
  };
  systemd.services.tunnet-dashboard = {
    wantedBy = [ "multi-user.target" ];
    wants = [ "tunnet-management.service" ];
    after = [ "tunnet-management.service" ];
    environment = {
      NODE_ENV = "production";
      NITRO_HOST = "127.0.0.1";
      NITRO_PORT = "5173";
      DASHBOARD_URL = origin;
      MANAGEMENT_URL = origin;
    };
    serviceConfig = (removeAttrs service [ "User" "Group" ]) // {
      DynamicUser = true;
      ExecStart = "${app}/bin/tunnet-dashboard";
      Restart = "on-failure";
      RestartSec = 5;
    };
  };

  security.acme = {
    acceptTerms = true;
    certs.${tunnelDomain} = {
      domain = "*.${tunnelDomain}";
      dnsProvider = "cloudflare";
      credentialFiles.CF_DNS_API_TOKEN_FILE = "/var/lib/tunnet-secrets/cloudflare-dns-token";
      reloadServices = [ "tunnet-edge.service" ];
    };
  };

  systemd.services.tunnet-edge = {
    wantedBy = [ "multi-user.target" ];
    wants = [ "acme-${tunnelDomain}.service" "tunnet-control.service" ];
    after = [ "acme-${tunnelDomain}.service" "tunnet-control.service" ];
    unitConfig.ConditionPathExists = edgeToken;
    environment = {
      CONTROL_PLANE_URL = "http://127.0.0.1:8080";
      TUNNET_EDGE_HTTPS_BIND = "127.0.0.1:8443";
      TUNNET_EDGE_METRICS_BIND = "127.0.0.1:9092";
      TUNNET_EDGE_STATE_DIR = "/var/lib/tunnet-edge";
    };
    serviceConfig = {
      DynamicUser = true;
      StateDirectory = "tunnet-edge";
      StateDirectoryMode = "0700";
      LimitCORE = 0;
      UMask = "0077";
      LoadCredential = [ "token:${edgeToken}" "cert:${certDir}/fullchain.pem" "key:${certDir}/key.pem" ];
      Restart = "on-failure";
      RestartSec = 5;
    };
    script = ''
      TUNNET_EDGE_TOKEN=$(< "$CREDENTIALS_DIRECTORY/token")
      export TUNNET_EDGE_TOKEN
      exec ${app}/bin/tunnet-edge run --cert "$CREDENTIALS_DIRECTORY/cert" --key "$CREDENTIALS_DIRECTORY/key"
    '';
  };

  networking.firewall.allowedTCPPorts = [ 80 443 ];
  services.caddy.enable = true;
  services.caddy.virtualHosts."*.${tunnelDomain}" = {
    useACMEHost = tunnelDomain;
    extraConfig = ''
      reverse_proxy https://127.0.0.1:8443 {
        header_up Host {http.request.host}
        transport http {
          tls_server_name {http.request.host}
        }
      }
    '';
  };
  services.caddy.virtualHosts."gate.bresilla.com".extraConfig = ''
    handle_path /_site/* {
      root * ${site}
      file_server
    }
    @agents path /v1/enroll /v1/enroll/status /v1/register /v1/poll /v1/ws /v1/tunnels /v1/tunnels/*
    handle @agents {
      reverse_proxy 127.0.0.1:8080
    }
    @api path /api/* /.well-known/* /auth/*
    handle @api {
      reverse_proxy 127.0.0.1:3000
    }
    handle {
      reverse_proxy 127.0.0.1:5173
    }
  '';
}
