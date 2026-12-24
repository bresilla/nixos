# Container module for desk.bresilla.com: Servworks Desk server + Halo web UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.desk;
  secretsDir = "/var/lib/desk-secrets";
  hs512File = "${secretsDir}/token-hs512";
  gitWebhookSecretFile = "${secretsDir}/git-webhook-secret";
  gitSshKeyFile = "${secretsDir}/git_ed25519";
  vecoTokenFile = "${secretsDir}/veco-token";
  s3AccessKeyFile = "${secretsDir}/s3-access-key";
  s3SecretKeyFile = "${secretsDir}/s3-secret-key";
  deskPkg = config.services.desk.package;
in {
  options.bresilla.services.desk = {
    domain = lib.mkOption { type = lib.types.str; };
    uid = lib.mkOption { type = lib.types.int; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "OIDC client and cookie secrets."; };
      adminClaim = lib.mkOption { type = lib.types.str; default = "desk_role"; };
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
    users.users.desk.uid = cfg.uid;
    users.groups.desk.gid = cfg.uid;

    services.desk = {
      enable = true;
      user = "desk";
      group = "desk";
      logFormat = "json";
      jwksUrl = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
      revocationWebhookSecretFile = "/var/lib/revocation/secret";
      credentials = {
        token-hs512 = hs512File;
        git-webhook-secret = gitWebhookSecretFile;
        git-ssh-key = gitSshKeyFile;
        veco-token = vecoTokenFile;
        s3-access-key = s3AccessKeyFile;
        s3-secret-key = s3SecretKeyFile;
      };
      settings = {
        listen = "127.0.0.1:8070";
        public-url = "https://${cfg.domain}";
        allowed-hosts = [ cfg.domain "127.0.0.1" "localhost" ];
        database.url = "sqlite:///var/lib/desk/desk.db?mode=rwc";
        storage = {
          local-dir = "/var/lib/desk/attachments";
          max-attachment-bytes = 52428800;
          s3 = {
            endpoint = "https://silo.bresilla.com";
            bucket = "desk-artifacts";
            prefix = "artifacts";
            access-key-file = "/run/credentials/desk.service/s3-access-key";
            secret-key-file = "/run/credentials/desk.service/s3-secret-key";
          };
        };
        webhooks = {
          git-secret-file = "/run/credentials/desk.service/git-webhook-secret";
        };
        auth = {
          token = {
            hs512-secret-file = "/run/credentials/desk.service/token-hs512";
            issuer = "https://gate.bresilla.com/";
            audience = "desk";
          };
          proxy = {
            trusted-proxies = [ "127.0.0.1" "::1" ];
            header = "X-Forwarded-Preferred-Username";
            groups-header = "X-Forwarded-Groups";
            admin-group = "admin";
          };
        };
        integrations = {
          git = {
            ssh-key-file = "/run/credentials/desk.service/git-ssh-key";
            ssh-user = "git";
          };
          veco = {
            url = "https://veco.bresilla.com";
            token-file = "/run/credentials/desk.service/veco-token";
            ssh-key-file = "/run/credentials/desk.service/git-ssh-key";
            ssh-user = "git";
          };
          cast.url = "https://cast.bresilla.com";
          bank.url = "https://bank.bresilla.com";
        };
      };
    };

    systemd.services.desk-secrets = {
      description = "Generate desk signing and webhook keys";
      before = [ "desk.service" ];
      requiredBy = [ "desk.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
      path = [ pkgs.coreutils pkgs.openssh deskPkg ];
      script = ''
        install -d -m 0700 -o root -g root ${secretsDir}
        install -d -m 0750 -o desk -g desk /var/lib/desk
        [ -s ${hs512File} ] || desk admin token keygen --alg hs512 --out ${hs512File}
        [ -s ${gitWebhookSecretFile} ] || desk admin token keygen --alg hs512 --out ${gitWebhookSecretFile}
        [ -s ${gitSshKeyFile} ] || ssh-keygen -q -t ed25519 -N "" -C "desk@${cfg.domain}" -f ${gitSshKeyFile}
        [ -f ${vecoTokenFile} ] || install -m 0600 -o root -g root /dev/null ${vecoTokenFile}
        [ -f ${s3AccessKeyFile} ] || install -m 0600 -o root -g root /dev/null ${s3AccessKeyFile}
        [ -f ${s3SecretKeyFile} ] || install -m 0600 -o root -g root /dev/null ${s3SecretKeyFile}
      '';
    };

    systemd.services.desk = {
      after = [ "desk-secrets.service" ];
      requires = [ "desk-secrets.service" ];
    };

    services.halo = {
      enable = true;
      app = "desk";
      listen = "127.0.0.1:8095";
      publicOrigin = "https://${cfg.domain}";
      oidcEnvFile = cfg.login.envFile;
      environment = {
        DESK_URL = "http://127.0.0.1:8070";
        DESK_HOST = cfg.domain;
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_COOKIE_NAME = "_desk_login";
        OIDC_GROUPS_CLAIM = cfg.login.adminClaim;
      };
    };

    systemd.services.halo = {
      after = [ "desk.service" ];
      wants = [ "desk.service" ];
    };

    services.caddy = let
      tlsBlock = (import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca;
      authBlock = ''
        forward_auth 127.0.0.1:8095 {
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
          reverse_proxy 127.0.0.1:8095
        }
        @health {
          method GET HEAD
          path /healthz
        }
        handle @health {
          reverse_proxy 127.0.0.1:8095
        }
        @deskDirect path /readyz /metrics /.well-known/*
        handle @deskDirect {
          reverse_proxy 127.0.0.1:8070
        }
        handle /api/v1/auth/cli-login {
          route {
            ${authBlock}
            reverse_proxy 127.0.0.1:8070
          }
        }
        handle /api/v1/* {
          reverse_proxy 127.0.0.1:8070
        }
        @intake path /intake/* /bff/v1/desk/intake/*
        handle @intake {
          reverse_proxy 127.0.0.1:8095
        }
        handle {
          route {
            ${authBlock}
            reverse_proxy 127.0.0.1:8095
          }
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
