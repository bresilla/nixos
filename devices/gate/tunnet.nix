{ bresilla, pkgs, ... }:
let
  app = bresilla.tunnet-dashboard;
  site = import ../../services/ui { inherit pkgs; };
  origin = "https://gate.bresilla.com";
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

  networking.firewall.allowedTCPPorts = [ 80 443 ];
  services.caddy.enable = true;
  services.caddy.virtualHosts."gate.bresilla.com".extraConfig = ''
    handle_path /_site/* {
      root * ${site}
      file_server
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
