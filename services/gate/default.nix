# Container module for gate.bresilla.com: Servworks Gate + embedded Kanidm + Bun Gate UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.gate;
  siteUi = import ../ui { inherit pkgs; };
  gateWeb = import ../apps/gate/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  gatePkg = config.services.gate.package;
  secrets = "/var/lib/gate-secrets";
  mldsaKey = "${secrets}/token-mldsa65";
  bootstrapJson = pkgs.writeText "gate-bootstrap.json" (builtins.toJSON {
    gateUrl = "http://127.0.0.1:8443";
    inherit (cfg) domain displayName admin;
    secretsDir = secrets;
    oidcOutDir = "/var/lib/oidc-out";
    gateBin = "${gatePkg}/bin/gate";
    gateConfig = "/etc/gate/server.toml";
    sites = cfg.sites;
  });
  theme = pkgs.runCommand "id-theme" { nativeBuildInputs = [ pkgs.jq ]; } ''
    mkdir -p $out
    cat ${siteUi}/tokens.css ${siteUi}/surfaces.css ${siteUi}/id-header.css ${./override.css} > $out/override.css
    logo=$(sed '1{/^<?xml/d}' ${siteUi}/logo.svg \
      | sed -E 's/fill="#[0-9a-fA-F]+"/fill="currentColor"/g' | jq -Rs .)
    substitute ${./hue.js} adapter.js \
      --replace-fail @VERSION@ ${builtins.substring 0 12 (builtins.hashString "sha256" "${siteUi}:${builtins.hashFile "sha256" ./override.css}")} \
      --replace-fail @LOGO@ "$logo"
    cat ${gatePkg}/share/gate/ui/style.js ${siteUi}/theme.js adapter.js > $out/style.js
    cp ${siteUi}/logo.svg $out/logo.svg
  '';
in
{
  options.bresilla.services.gate = {
    domain = lib.mkOption { type = lib.types.str; };
    displayName = lib.mkOption { type = lib.types.str; default = "bresilla"; };
    proxy = lib.mkOption { type = lib.types.str; };
    admin = {
      name = lib.mkOption { type = lib.types.str; };
      displayName = lib.mkOption { type = lib.types.str; };
      mail = lib.mkOption { type = lib.types.str; };
    };
    login = {
      client = lib.mkOption { type = lib.types.str; default = "gate"; };
      envFile = lib.mkOption { type = lib.types.str; default = "/var/lib/oidc/proxy.env"; };
    };
    sites = lib.mkOption {
      default = [ ];
      type = lib.types.listOf (lib.types.submodule {
        options = {
          id = lib.mkOption { type = lib.types.str; };
          name = lib.mkOption { type = lib.types.str; };
          landing = lib.mkOption { type = lib.types.str; };
          callbacks = lib.mkOption { type = lib.types.listOf lib.types.str; };
          group = lib.mkOption { type = lib.types.str; };
          container = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
          claimMaps = lib.mkOption { type = lib.types.attrsOf (lib.types.attrsOf (lib.types.listOf lib.types.str)); default = { }; };
        };
      });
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

    users.users.gate-ui = { isSystemUser = true; group = "gate-ui"; };
    users.groups.gate-ui = { };

    services.gate = {
      enable = true;
      listen = "127.0.0.1:8443";
      domain = cfg.domain;
      origin = "https://${cfg.domain}";
      issuer = "https://${cfg.domain}/";
      audience = "gate";
      mldsa65SecretFile = mldsaKey;
      kanidm = {
        enable = true;
        internalBind = "127.0.0.1:18443";
        enableUi = true;
        threads = 4;
        onlineBackup = {
          enable = true;
          path = "/var/lib/gate/backups";
          schedule = "00 03 * * *";
          versions = 3;
        };
      };
      forwardAuth = {
        loginUrl = "/ui/login";
        adminGroup = "gate_admins";
      };
      settings = {
        allowed-hosts = [ cfg.domain "127.0.0.1" "localhost" ];
      };
    };

    # Expose generated server.toml at a stable path for gate-bootstrap.
    environment.etc."gate/server.toml".source =
      builtins.head (builtins.match ".* -f ([^ ]+)" config.systemd.services.gate.serviceConfig.ExecStart);

    systemd.services.gate-secrets = {
      description = "Generate Gate ML-DSA-65 signing key";
      before = [ "gate.service" ];
      requiredBy = [ "gate.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; UMask = "0077"; };
      path = [ pkgs.coreutils gatePkg ];
      script = ''
        install -d -m 0700 -o root -g root ${secrets}
        [ -s ${mldsaKey} ] || gate admin token keygen --alg mldsa65 --out ${mldsaKey}
      '';
    };

    systemd.services.gate = {
      after = [ "gate-secrets.service" ];
      requires = [ "gate-secrets.service" ];
    };

    systemd.services.gate-bootstrap = {
      description = "Bootstrap Gate users, groups, OAuth2 clients, and exported secrets";
      wantedBy = [ "multi-user.target" ];
      after = [ "gate.service" ];
      requires = [ "gate.service" ];
      before = [ "gate-ui.service" "oauth2-proxy.service" ];
      environment.GATE_BOOTSTRAP_CONFIG = "${bootstrapJson}";
      path = [ pkgs.bun gatePkg pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        UMask = "0027";
      };
      script = ''
        exec ${pkgs.bun}/bin/bun ${./gate-bootstrap.ts}
      '';
    };

    environment.systemPackages = [
      (pkgs.writeShellScriptBin "gate-enroll" ''
        set -euo pipefail
        name=''${1:?usage: gate-enroll <name>}
        exec ${pkgs.bun}/bin/bun -e '
          import { readFileSync } from "node:fs";
          const name = process.argv[1]!;
          const pw = readFileSync("${secrets}/idm_admin", "utf8").trim();
          const base = "http://127.0.0.1:8443";
          const step = async (body: unknown, sid?: string) => {
            const h: Record<string, string> = { "content-type": "application/json" };
            if (sid) h["x-kanidm-auth-session-id"] = sid;
            const r = await fetch(base + "/v1/auth", { method: "POST", headers: h, body: JSON.stringify(body) });
            if (!r.ok) throw new Error("auth failed " + r.status);
            const j = await r.json() as any;
            return { sid: r.headers.get("x-kanidm-auth-session-id") || j.sessionid || sid, state: j.state };
          };
          const s1 = await step({ step: { init2: { username: "idm_admin", issue: "token", privileged: true } } });
          await step({ step: { begin: "password" } }, s1.sid);
          const s3 = await step({ step: { cred: { password: pw } } }, s1.sid);
          const tok = s3.state?.success;
          if (!tok) throw new Error("login failed");
          const r = await fetch(base + "/v1/person/" + encodeURIComponent(name) + "/_credential/_update_intent/86400", {
            headers: { authorization: "Bearer " + tok },
          });
          if (!r.ok) throw new Error("intent failed " + r.status + " " + await r.text());
          const j = await r.json() as { token?: string };
          console.log("https://${cfg.domain}/ui/reset?token=" + j.token);
        ' "$name"
      '')
    ];

    systemd.services.gate-ui = {
      description = "${cfg.domain} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "gate.service" "gate-bootstrap.service" ];
      wants = [ "gate.service" ];
      requires = [ "gate-bootstrap.service" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:4181";
        KANIDM_URL = "https://127.0.0.1:18443";
        KANIDM_PUBLIC_ORIGIN = "https://${cfg.domain}";
        KANIDM_NAME = "idm_admin";
        KANIDM_PASSWORD_FILE = "/run/credentials/gate-ui.service/idm_admin";
        KANIDM_SYSADMIN_NAME = "admin";
        KANIDM_SYSADMIN_PASSWORD_FILE = "/run/credentials/gate-ui.service/admin";
        KANIDM_ACCEPT_INVALID_CERTS = "true";
      };
      serviceConfig = {
        ExecStart = "${gateWeb}/bin/bresilla-id-web";
        Restart = "on-failure";
        RestartSec = 3;
        User = "gate-ui";
        Group = "gate-ui";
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
      after = [ "gate.service" "gate-bootstrap.service" "caddy.service" "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      requires = [ "gate-bootstrap.service" ];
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
      cookie = { name = "_gate_login"; secure = true; expire = "12h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        proxy-prefix = "/_/auth";
        skip-provider-button = true;
        whitelist-domain = cfg.domain;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = "gate_role";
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
        @gate path /oauth2 /oauth2/* /.well-known/* /v1/* /scim/* /ui /ui/* /pkg/* /status /api/v1/* /readyz /metrics /manifest.webmanifest /robots.txt
        handle @gate {
          reverse_proxy 127.0.0.1:8443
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
