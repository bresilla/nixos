# Container module for gate.bresilla.com: Servworks Gate + embedded Kanidm + halo web UI.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.gate;
  gatePkg = config.services.gate.package;
  secrets = "/var/lib/gate-secrets";
  mldsaKey = "${secrets}/token-mldsa65";
  logoSvg = ../../configs/assets/bresilla.svg;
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
    cat ${./theme/tokens.css} ${./theme/surfaces.css} ${./theme/id-header.css} ${./override.css} > $out/override.css
    logo=$(sed '1{/^<?xml/d}' ${logoSvg} \
      | sed -E 's/fill="#[0-9a-fA-F]+"/fill="currentColor"/g' | jq -Rs .)
    substitute ${./hue.js} adapter.js \
      --replace-fail @VERSION@ ${builtins.substring 0 12 (builtins.hashString "sha256" "${builtins.hashFile "sha256" ./theme/theme.js}:${builtins.hashFile "sha256" ./override.css}")} \
      --replace-fail @LOGO@ "$logo"
    cat ${gatePkg}/share/gate/ui/style.js ${./theme/theme.js} adapter.js > $out/style.js
    cp ${logoSvg} $out/logo.svg
  '';
in
{
  options.bresilla.services.gate = {
    domain = lib.mkOption { type = lib.types.str; };
    displayName = lib.mkOption { type = lib.types.str; default = "bresilla"; };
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

    services.gate = {
      enable = true;
      listen = "127.0.0.1:8443";
      domain = cfg.domain;
      origin = "https://${cfg.domain}";
      issuer = "https://${cfg.domain}/";
      audience = "gate";
      logFormat = "json";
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
      before = [ "halo.service" ];
      environment.GATE_BOOTSTRAP_CONFIG = "${bootstrapJson}";
      path = [ pkgs.bash pkgs.curl pkgs.jq pkgs.openssl gatePkg pkgs.coreutils pkgs.gnused pkgs.gawk ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        LoadCredential = [ "token-mldsa65:${mldsaKey}" ];
        UMask = "0027";
      };
      script = ''
        exec ${pkgs.bash}/bin/bash ${./gate-bootstrap.sh}
      '';
    };

    environment.systemPackages = [
      (pkgs.writeShellScriptBin "gate-enroll" ''
        set -euo pipefail
        name=''${1:?usage: gate-enroll <name>}
        pw=$(tr -d '\r\n' < ${secrets}/idm_admin)
        base="http://127.0.0.1:8443"
        hdr=$(mktemp)
        body=$(mktemp)
        trap 'rm -f "$hdr" "$body"' EXIT
        ${pkgs.curl}/bin/curl -fsS -D "$hdr" -o "$body" -X POST \
          -H 'content-type: application/json' \
          -d '{"step":{"init2":{"username":"idm_admin","issue":"token","privileged":true}}}' \
          "$base/v1/auth"
        sid=$(${pkgs.gawk}/bin/awk -F': ' 'tolower($1)=="x-kanidm-auth-session-id"{gsub(/\r/,"",$2); print $2; exit}' "$hdr")
        [ -n "$sid" ] || sid=$(${pkgs.jq}/bin/jq -r '.sessionid // empty' "$body")
        ${pkgs.curl}/bin/curl -fsS -o /dev/null -X POST \
          -H 'content-type: application/json' -H "x-kanidm-auth-session-id: $sid" \
          -d '{"step":{"begin":"password"}}' "$base/v1/auth"
        cred=$(${pkgs.jq}/bin/jq -cn --arg p "$pw" '{step:{cred:{password:$p}}}')
        tok=$(${pkgs.curl}/bin/curl -fsS -X POST \
          -H 'content-type: application/json' -H "x-kanidm-auth-session-id: $sid" \
          -d "$cred" "$base/v1/auth" | ${pkgs.jq}/bin/jq -r '.state.success // empty')
        [ -n "$tok" ] || { echo "login failed" >&2; exit 1; }
        enc=$(${pkgs.jq}/bin/jq -rn --arg v "$name" '$v | @uri')
        intent=$(${pkgs.curl}/bin/curl -fsS -H "authorization: Bearer $tok" \
          "$base/v1/person/$enc/_credential/_update_intent/86400" | ${pkgs.jq}/bin/jq -r '.token // empty')
        [ -n "$intent" ] || { echo "intent failed" >&2; exit 1; }
        echo "https://${cfg.domain}/ui/reset?token=$intent"
      '')
    ];

    services.halo = {
      enable = true;
      app = "gate";
      listen = "127.0.0.1:4181";
      publicOrigin = "https://${cfg.domain}";
      oidcEnvFile = cfg.login.envFile;
      tokenFile = "${secrets}/gate-token";
      kanidmTokenFile = "${secrets}/kanidm-token";
      environment = {
        GATE_URL = "http://127.0.0.1:8443";
        KANIDM_URL = "https://127.0.0.1:18443";
        KANIDM_INSECURE_TLS = "true";
        OIDC_ISSUER = "https://${cfg.domain}/oauth2/openid/${cfg.login.client}";
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/_/auth/callback";
        OIDC_PREFIX = "/_/auth";
        OIDC_COOKIE_NAME = "_gate_login";
        OIDC_GROUPS_CLAIM = "gate_role";
        OIDC_SESSION_TTL_SEC = "43200";
      };
    };

    systemd.services.halo = {
      after = [ "gate.service" "gate-bootstrap.service" ];
      wants = [ "gate.service" ];
      requires = [ "gate-bootstrap.service" ];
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
        ${(import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca}
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        ${file "/pkg/override.css" "override.css"}
        ${file "/pkg/style.js" "style.js"}
        ${file "/pkg/img/logo-square.svg" "logo.svg"}
        handle /_/auth/* {
          reverse_proxy 127.0.0.1:4181
        }
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:4181
        }
        @gate path /oauth2 /oauth2/* /.well-known/* /v1/* /scim/* /ui /ui/* /portal /portal/* /pkg/* /status /api/v1/* /healthz /readyz /metrics /manifest.webmanifest /robots.txt
        handle @gate {
          reverse_proxy 127.0.0.1:8443
        }
        handle {
          route {
            forward_auth 127.0.0.1:4181 {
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
