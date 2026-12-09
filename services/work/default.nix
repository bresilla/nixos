{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.work;
  siteUi = import ../ui { inherit pkgs; };
  workWeb = import ../apps/work/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    work = cfg.workPkg;
  };
  python = pkgs.python3.withPackages (p: [ p.markdown p.pygments p.pyyaml ]);
  state = "/var/lib/work";
in
{
  options.bresilla.services.work = {
    domain = lib.mkOption { type = lib.types.str; };
    workPkg = lib.mkOption { type = lib.types.package; description = "Pinned work CLI package."; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; };
    };
    seed = {
      templates = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
      skills = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    };
    vault = {
      remote = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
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
    users.users.work = { isSystemUser = true; uid = 953; group = "work"; home = state; };
    users.groups.work.gid = 953;
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    systemd.services.work-seed = {
      description = "Templates and skills for ${cfg.domain} to start with";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      before = [ "work.service" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.git pkgs.coreutils ];
      environment = {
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
      description = "${cfg.domain} API backend";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.git ];
      environment = {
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

    systemd.services.work-ui-token = {
      description = "Provision local loopback API token for work-web";
      after = [ "work.service" ];
      before = [ "work-ui.service" ];
      requiredBy = [ "work-ui.service" ];
      path = [ pkgs.openssl pkgs.jq pkgs.coreutils pkgs.gnused pkgs.gawk ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = "work";
        Group = "work";
        StateDirectory = "work";
        StateDirectoryMode = "0700";
        UMask = "0077";
      };
      script = ''
        envf=${state}/web-ui.env
        secf=${state}/secrets.json
        if [ ! -s "$envf" ]; then
          raw="work_$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
          printf 'WORK_TOKEN=%s\n' "$raw" > "$envf"
        fi
        raw=$(sed -n 's/^WORK_TOKEN=//p' "$envf")
        digest=$(printf '%s' "$raw" | sha256sum | awk '{print $1}')
        [ -s "$secf" ] || printf '{"settings":{},"next_token_id":1,"tokens":[]}\n' > "$secf"
        if ! jq -e --arg h "$digest" '.tokens[]? | select(.hash == $h)' "$secf" > /dev/null; then
          now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
          jq --arg h "$digest" --arg now "$now" '
            .next_token_id = ((.next_token_id // 1) + 1) |
            .tokens = ((.tokens // []) + [{
              id: ((.next_token_id // 2) - 1),
              name: "work-web-local",
              hash: $h,
              created: $now,
              used: "",
              scope: "full",
              expires: "",
              machine: "work-web"
            }])
          ' "$secf" > "$secf.tmp" && mv "$secf.tmp" "$secf"
        fi
      '';
    };

    systemd.services.work-ui = {
      description = "${cfg.domain} web UI";
      after = [ "work.service" "work-ui-token.service" ];
      wants = [ "work.service" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.curl pkgs.git ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8099";
        WORK_DOMAIN = cfg.domain;
        WORK_ORIGIN = "https://${cfg.domain}";
        WORK_SERVER = "http://127.0.0.1:8098";
        WORK_SECRETS = "${state}/secrets.json";
        HOME = "/tmp";
        XDG_DATA_HOME = "/tmp";
        XDG_CONFIG_HOME = "/tmp";
      };
      serviceConfig = {
        EnvironmentFile = "${state}/web-ui.env";
        ExecStart = "${workWeb}/bin/bresilla-work-web";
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
        handle /api/* {
          reverse_proxy 127.0.0.1:8098
        }
        handle {
          route {
            forward_auth 127.0.0.1:4180 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
                redir * /oauth2/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:8099
          }
        }
      '';
    };

    systemd.services.oauth2-proxy = {
      after = [ "network-online.target" "resolvconf.service" ];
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
      upstream = [ "http://127.0.0.1:8099" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_work_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = "work_role";
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };
  };
}
