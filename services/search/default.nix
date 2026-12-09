{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.search;
  siteUi = import ../ui { inherit pkgs; };
  searchWeb = import ../apps/search/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  state = "/var/lib/search";
  extra = [
    "duckduckgo" "bing" "yahoo" "bing_images" "bing news" "duckduckgo_definitions"
    "duckduckgo_weather" "deviantart" "sepiasearch" "imdb"
  ];
  settings = (pkgs.formats.toml { }).generate "searx.toml" {
    engines = map (name: { inherit name; disabled = false; }) extra;
    general = { instance_name = "search"; enable_metrics = false; };
    server = {
      bind_address = "127.0.0.1";
      port = 8095;
      base_url = "https://${cfg.domain}/";
      limiter = false;
      image_proxy = true;
      public_instance = false;
    };
    search = { autocomplete = "duckduckgo"; formats = [ "json" "html" ]; };
  };
  sandbox = {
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
    User = "search";
    Group = "search";
    StateDirectory = "search";
  };
in
{
  options.bresilla.services.search = {
    domain = lib.mkOption { type = lib.types.str; };
    searx = lib.mkOption { type = lib.types.package; };
    own = {
      gitea = lib.mkOption { type = lib.types.str; default = ""; };
      giteaHost = lib.mkOption { type = lib.types.str; default = "git.bresilla.com"; };
      work = lib.mkOption { type = lib.types.str; default = ""; };
      workAddress = lib.mkOption { type = lib.types.str; default = ""; };
    };
    ollama = lib.mkOption { type = lib.types.str; default = ""; };
    model = lib.mkOption { type = lib.types.str; default = "qwen3:8b"; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; };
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
    users.users.search = { isSystemUser = true; uid = 952; group = "search"; home = state; };
    users.groups.search.gid = 952;
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.hosts = lib.mkMerge [
      (lib.mkIf (cfg.own.workAddress != "") {
        ${cfg.own.workAddress} = [ (lib.removePrefix "https://" cfg.own.work) ];
      })
      (lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; })
    ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];

    systemd.services.search-secret = {
      description = "searx's signing key";
      before = [ "searx.service" "search-ui.service" ];
      requiredBy = [ "searx.service" "search-ui.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; } // sandbox;
      script = ''
        [ -s ${state}/secret ] || (umask 077; ${pkgs.openssl}/bin/openssl rand -hex 32 > ${state}/secret)
      '';
    };

    systemd.services.searx = {
      description = "searx for ${cfg.domain}";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      script = ''
        SEARXNG_SECRET=$(< ${state}/secret) exec ${lib.getExe cfg.searx} --config ${settings}
      '';
      serviceConfig = sandbox // {
        Restart = "on-failure";
        RestartSec = 5;
        MemoryDenyWriteExecute = true;
      };
    };

    systemd.services.search-ui = {
      description = cfg.domain;
      after = [ "searx.service" ];
      wantedBy = [ "multi-user.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8096";
        SEARCH_ENGINE = "127.0.0.1:8095";
        SEARCH_STATE_DIR = state;
        SEARCH_DOMAIN = cfg.domain;
        SEARCH_ORIGIN = "https://${cfg.domain}";
        SEARCH_SECRET = "${state}/secret";
        SEARCH_GITEA = cfg.own.gitea;
        SEARCH_GITEA_HOST = cfg.own.giteaHost;
        SEARCH_WORK = cfg.own.work;
        SEARCH_CA = "${../../shared/system/pki/bresilla-root.crt}";
        NODE_EXTRA_CA_CERTS = "${../../shared/system/pki/bresilla-root.crt}";
        SEARCH_OLLAMA = cfg.ollama;
        SEARCH_MODEL = cfg.model;
      };
      serviceConfig = sandbox // {
        ExecStart = "${searchWeb}/bin/bresilla-search-web";
        Restart = "on-failure";
        ProtectProc = "invisible";
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
        UMask = "0077";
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
            @proxied path /image_proxy /favicon_proxy
            reverse_proxy @proxied 127.0.0.1:8095
            reverse_proxy 127.0.0.1:8096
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
      upstream = [ "http://127.0.0.1:8096" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_search_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };
  };
}
