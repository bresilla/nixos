{ config, lib, pkgs, warp, ... }:
let
  warpPkg = warp.packages.${pkgs.stdenv.hostPlatform.system}.warp;
  tunnelDomain = "bresilla.app";
  certDir = config.security.acme.certs.${tunnelDomain}.directory;
  edgeToken = "/var/lib/tunnet-secrets/edge-token";
  dbUrl = "sqlite:///var/lib/warp/warp.db?mode=rwc";
  envFile = "/run/warp/server.env";
  oidcEnv = "/var/lib/warp-oidc/proxy.env";
  hardened = {
    User = "warp";
    Group = "warp";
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
    MemoryDenyWriteExecute = true;
    SystemCallArchitectures = "native";
    SystemCallFilter = [ "@system-service" "~@privileged" ];
    LimitCORE = 0;
    UMask = "0077";
  };
in {
  imports = [ ../../services/warp ];

  users.groups.warp = { };
  users.users.warp = { isSystemUser = true; group = "warp"; home = "/var/lib/warp"; };
  environment.systemPackages = [ warpPkg pkgs.sqlite ];

  systemd.services.warp-env = {
    description = "Prepare warp runtime secrets";
    before = [ "warp.service" "warp-ui.service" ];
    requiredBy = [ "warp.service" "warp-ui.service" ];
    path = [ pkgs.coreutils pkgs.gnugrep pkgs.gnused pkgs.openssl ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      Group = "warp";
      RuntimeDirectory = "warp";
      RuntimeDirectoryMode = "0750";
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      NoNewPrivileges = true;
      ReadWritePaths = [ "/var/lib/tunnet-secrets" "/var/lib/warp" "/run/warp" ];
      UMask = "0077";
    };
    script = ''
      install -d -m 0750 -o warp -g warp /var/lib/warp
      install -d -m 0700 -o root -g root /var/lib/tunnet-secrets
      tmp=/run/warp/server.env.tmp
      : > "$tmp"
      if [ -r /var/lib/tunnet-secrets/server.env ] && [ ! -L /var/lib/tunnet-secrets/server.env ]; then
        grep -Ev '^(#|[[:space:]]*$|DATABASE_URL=|PG[A-Z0-9_]*=)' /var/lib/tunnet-secrets/server.env >> "$tmp" || true
        sed -n 's/^TUNNET_/WARP_/p' /var/lib/tunnet-secrets/server.env >> "$tmp" || true
      fi
      secrets=/var/lib/tunnet-secrets/warp.env
      old_secrets=/var/lib/warp/secrets.env
      [ ! -L "$secrets" ]
      if [ ! -s "$secrets" ] && [ -f "$old_secrets" ] && [ ! -L "$old_secrets" ]; then
        install -m 0600 -o root -g root "$old_secrets" "$secrets"
        rm -f "$old_secrets"
      fi
      [ -f "$secrets" ] || install -m 0600 -o root -g root /dev/null "$secrets"
      for key in WARP_SERVICE_SECRET WARP_AUDIT_HMAC_KEY WARP_CA_ENCRYPTION_KEY; do
        if ! grep -q "^$key=" "$tmp" && ! grep -q "^$key=" "$secrets"; then
          printf '%s=%s\n' "$key" "$(openssl rand -hex 32)" >> "$secrets"
        fi
        if ! grep -q "^$key=" "$tmp"; then
          grep "^$key=" "$secrets" >> "$tmp" || true
        fi
      done
      chown root:warp "$tmp"
      chmod 0640 "$tmp"
      mv -f "$tmp" ${envFile}
    '';
  };

  systemd.services.warp-oidc-env = {
    description = "Prepare gate oauth2-proxy secrets";
    before = [ "oauth2-proxy.service" ];
    requiredBy = [ "oauth2-proxy.service" ];
    path = [ pkgs.coreutils pkgs.openssl ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      UMask = "0077";
    };
    script = ''
      install -d -m 0700 /var/lib/warp-oidc
      [ -s /var/lib/warp-oidc/cookie-secret ] || openssl rand -hex 16 > /var/lib/warp-oidc/cookie-secret
      client=$(tr -d '\r\n' < /var/lib/tunnet-secrets/kanidm)
      cookie=$(tr -d '\r\n' < /var/lib/warp-oidc/cookie-secret)
      printf 'OAUTH2_PROXY_CLIENT_SECRET=%s\nOAUTH2_PROXY_COOKIE_SECRET=%s\n' "$client" "$cookie" > ${oidcEnv}.tmp
      chmod 0600 ${oidcEnv}.tmp
      mv -f ${oidcEnv}.tmp ${oidcEnv}
    '';
  };

  systemd.services.warp-migrate = {
    description = "Warp SQLite database migrations";
    wantedBy = [ "multi-user.target" ];
    environment.DATABASE_URL = dbUrl;
    serviceConfig = hardened // {
      Type = "oneshot";
      RemainAfterExit = true;
      StateDirectory = "warp";
      StateDirectoryMode = "0750";
      ExecStart = "${warpPkg}/bin/warp admin db migrate";
    };
  };

  systemd.services.warp = {
    description = "Warp control plane";
    after = [ "network-online.target" "warp-migrate.service" "warp-env.service" ];
    wants = [ "network-online.target" ];
    requires = [ "warp-migrate.service" "warp-env.service" ];
    wantedBy = [ "multi-user.target" ];
    environment = {
      DATABASE_URL = dbUrl;
      WARP_BIND = "127.0.0.1:8080";
      WARP_INTERNAL_BIND = "127.0.0.1:9090";
      WARP_ADMIN_BIND = "127.0.0.1:9091";
      WARP_POLICY_KEY_PATH = "/var/lib/warp/policy.key";
      WARP_JSON_LOGS = "true";
    };
    serviceConfig = hardened // {
      StateDirectory = "warp";
      StateDirectoryMode = "0750";
      EnvironmentFile = [ envFile ];
      ExecStart = "${warpPkg}/bin/warp serve";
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
      reloadServices = [ "warp-edge.service" ];
    };
  };

  systemd.services.warp-edge = {
    description = "Warp public edge";
    wantedBy = [ "multi-user.target" ];
    wants = [ "acme-${tunnelDomain}.service" "warp.service" ];
    after = [ "acme-${tunnelDomain}.service" "warp.service" ];
    unitConfig.ConditionPathExists = edgeToken;
    environment = {
      CONTROL_PLANE_URL = "http://127.0.0.1:8080";
      WARP_EDGE_HTTPS_BIND = "127.0.0.1:8443";
      WARP_EDGE_METRICS_BIND = "127.0.0.1:9092";
      WARP_EDGE_STATE_DIR = "/var/lib/warp-edge";
      WARP_JSON_LOGS = "true";
    };
    serviceConfig = {
      DynamicUser = true;
      StateDirectory = "warp-edge";
      StateDirectoryMode = "0700";
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectControlGroups = true;
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      CapabilityBoundingSet = [ "" ];
      RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
      LockPersonality = true;
      MemoryDenyWriteExecute = true;
      SystemCallArchitectures = "native";
      SystemCallFilter = [ "@system-service" "~@privileged" ];
      LimitCORE = 0;
      UMask = "0077";
      LoadCredential = [ "token:${edgeToken}" "cert:${certDir}/fullchain.pem" "key:${certDir}/key.pem" ];
      Restart = "on-failure";
      RestartSec = 5;
    };
    script = ''
      WARP_EDGE_TOKEN=$(< "$CREDENTIALS_DIRECTORY/token")
      export WARP_EDGE_TOKEN
      exec ${warpPkg}/bin/warp edge run --cert "$CREDENTIALS_DIRECTORY/cert" --key "$CREDENTIALS_DIRECTORY/key"
    '';
  };

  systemd.services.oauth2-proxy = {
    after = [ "network-online.target" "warp-oidc-env.service" ];
    wants = [ "network-online.target" ];
    requires = [ "warp-oidc-env.service" ];
    startLimitIntervalSec = 0;
    serviceConfig.RestartSec = 10;
  };
  services.oauth2-proxy = {
    enable = true;
    provider = "oidc";
    clientID = "warp";
    keyFile = oidcEnv;
    oidcIssuerUrl = "https://gate.bresilla.com/oauth2/openid/warp";
    redirectURL = "https://warp.bresilla.com/oauth2/callback";
    httpAddress = "http://127.0.0.1:4180";
    upstream = [ "http://127.0.0.1:8097" ];
    email.domains = [ "*" ];
    reverseProxy = true;
    trustedProxyIP = [ "127.0.0.1" ];
    scope = "openid email profile";
    cookie = { name = "_warp_login"; secure = true; expire = "12h0m0s"; refresh = "15m0s"; };
    approvalPrompt = "auto";
    passBasicAuth = false;
    extraConfig = {
      skip-provider-button = true;
      whitelist-domain = "gate.bresilla.com";
      code-challenge-method = "S256";
      cookie-samesite = "lax";
      oidc-groups-claim = "warp_role";
      set-xauthrequest = true;
      insecure-oidc-allow-unverified-email = true;
    };
  };

  bresilla.services.warp = {
    enable = true;
    inherit warpPkg;
    domain = "warp.bresilla.com";
    edgeDomain = tunnelDomain;
    databaseUrl = dbUrl;
    stateDir = "/var/lib/warp";
    environmentFile = envFile;
    listen = "127.0.0.1:8097";
    user = "warp";
    group = "warp";
  };

  systemd.services.warp-ui = {
    after = [ "warp-env.service" ];
    requires = [ "warp-env.service" "warp-migrate.service" ];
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
  services.caddy.virtualHosts."warp.bresilla.com".extraConfig = ''
    ${import ../../services/headers.nix}
    request_header -X-Forwarded-User
    request_header -X-Forwarded-Preferred-Username
    request_header -X-Forwarded-Groups
    request_header -X-Forwarded-Email
    handle /v1/* {
      reverse_proxy 127.0.0.1:8080
    }
    handle /api/v1/auth/* {
      reverse_proxy 127.0.0.1:8080
    }
    handle /oauth2/* {
      reverse_proxy 127.0.0.1:4180
    }
    @health {
      method GET HEAD
      path /health
    }
    handle @health {
      reverse_proxy 127.0.0.1:8097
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
        reverse_proxy 127.0.0.1:8097
      }
    }
  '';
}
