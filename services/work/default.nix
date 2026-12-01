# work.bresilla.com inside its container: the page and its API on loopback, the login
# proxy in front of the pages, and Caddy on :443 with a certificate from bresilla's CA.
# /api skips the login proxy; the page answers it only with a token made on its settings page.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.work;
  siteUi = import ../ui { inherit pkgs; };
  # Markdown and code colours for the files and notes the page shows.
  python = pkgs.python3.withPackages (p: [ p.markdown p.pygments p.pyyaml ]);
  state = "/var/lib/work";
in
{
  options.bresilla.services.work = {
    domain = lib.mkOption { type = lib.types.str; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "Holds the login proxy's client and cookie secrets."; };
    };
    seed = {
      templates = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; description = "A folder of templates to start with."; };
      skills = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; description = "A git repository of skills to start with."; };
    };
    vault = {
      remote = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; description = "Optional git remote URL to sync the work vault with."; };
    };
    ca = lib.mkOption {
      default = null;
      description = "The CA Caddy gets the certificate from over ACME; without it, a self-signed one.";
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
    users.users.work = { isSystemUser = true; uid = 953; group = "work"; home = state; };
    users.groups.work.gid = 953;
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    # Templates and skills a site starts with. Each name is imported once and never again, so
    # what is changed or deleted on the page stays changed; a repository that cannot be reached
    # is tried again at the next start.
    systemd.services.work-seed = {
      description = "Templates and skills for ${cfg.domain} to start with";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      before = [ "work.service" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.git pkgs.coreutils ];
      environment = {
        PYTHONPATH = "${siteUi}";
        WORK_DATABASE = "${state}/work.db";
        WORK_VAULT = "${state}/vault";
        WORK_SECRETS = "${state}/secrets.json";
        HOME = state;
      } // lib.optionalAttrs (cfg.vault.remote != null) { WORK_VAULT_REMOTE = cfg.vault.remote; };
      serviceConfig = {
        Type = "oneshot";
        User = "work";
        Group = "work";
        StateDirectory = "work";
        StateDirectoryMode = "0700";
        PrivateTmp = true;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        TimeoutStartSec = "3min";
      };
      script = ''
        args=()
        ${lib.optionalString (cfg.seed.templates != null) ''args+=(template ${cfg.seed.templates})''}
        ${lib.optionalString (cfg.seed.skills != null) ''
          rm -rf /tmp/skills
          if git clone --quiet --depth 1 ${cfg.seed.skills} /tmp/skills; then args+=(skill /tmp/skills); fi
        ''}
        exec ${python}/bin/python3 ${./work.py} seed "''${args[@]}"
      '';
    };

    systemd.services.work = {
      description = cfg.domain;
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.git ];
      environment = {
        PYTHONPATH = "${siteUi}";
        WORK_LISTEN = "127.0.0.1:8098";
        WORK_DOMAIN = cfg.domain;
        WORK_DATABASE = "${state}/work.db";
        WORK_VAULT = "${state}/vault";
        WORK_SECRETS = "${state}/secrets.json";
      } // lib.optionalAttrs (cfg.vault.remote != null) { WORK_VAULT_REMOTE = cfg.vault.remote; };
      serviceConfig = {
        ExecStart = "${python}/bin/python3 ${./work.py}";
        Restart = "on-failure";
        User = "work";
        Group = "work";
        StateDirectory = "work";
        StateDirectoryMode = "0700";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        RestrictNamespaces = true;
        LockPersonality = true;
      };
    };

    systemd.services.caddy.serviceConfig = {
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectSystem = lib.mkForce "strict";
      ProtectHome = true;
      CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
      LockPersonality = true;
    };
    services.caddy = {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${if cfg.ca == null then "tls internal" else ''
        # A one-day certificate from bresilla's CA; it checks this very port (TLS-ALPN).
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
          reverse_proxy 127.0.0.1:4180
        }
        handle /api/* {
          reverse_proxy 127.0.0.1:8098
        }
        handle {
          route {
            forward_auth 127.0.0.1:4180 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username
              @out status 401
              handle_response @out {
                redir * /oauth2/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:8098
          }
        }
      '';
    };

    systemd.services.oauth2-proxy = {
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 10;
    };
    services.oauth2-proxy = {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "https://${cfg.domain}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8098" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_work_login"; secure = true; expire = "720h0m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };
  };
}
