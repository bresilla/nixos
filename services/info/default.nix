{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.info;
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

    services.halo = {
      enable = true;
      app = "info";
      listen = "127.0.0.1:8093";
      publicOrigin = "https://${cfg.domain}";
      user = "status";
      group = "status";
      readOnlyPaths = [ "/var/lib/status" ];
      readWritePaths = [ "/var/lib/dump" ];
      oidcEnvFile = cfg.login.envFile;
      environment = {
        HALO_STATUS_DATA_DIR = "/var/lib/status";
        HALO_DUMP_DIR = "/var/lib/dump";
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_COOKIE_NAME = "_info_login";
        OIDC_GROUPS_CLAIM = "info_role";
      };
    };

    services.caddy = {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${(import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca}
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8093
        }
        @health {
          method GET HEAD
          path /healthz /readyz
        }
        handle @health {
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
