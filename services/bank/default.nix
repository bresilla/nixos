{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.bank;
  siteUi = import ../ui { inherit pkgs; };
  cacheWeb = import ../apps/bank/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  dir = "/var/lib/atticd";
  storage = "/srv/bank/storage";
  gcOnce = let
    cmd = builtins.replaceStrings [ "--mode ${config.services.bank.mode}" ]
      [ "--mode garbage-collector-once" ] config.systemd.services.bank.serviceConfig.ExecStart;
  in assert lib.assertMsg (lib.hasInfix "garbage-collector-once" cmd)
    "bank-gc: could not derive garbage-collection command from bank ExecStart"; cmd;
  bankadm = let
    cmd = builtins.replaceStrings [ "/bin/bank serve " "--mode ${config.services.bank.mode}" ]
      [ "/bin/bank admin " "" ] config.systemd.services.bank.serviceConfig.ExecStart;
  in assert lib.assertMsg (lib.hasInfix "/bin/bank admin -f " cmd)
    "cache-ui: could not derive bank admin command from bank ExecStart"; cmd;
  sandbox = {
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
    RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
    LockPersonality = true;
    MemoryDenyWriteExecute = true;
    CapabilityBoundingSet = "";
    AmbientCapabilities = "";
    SystemCallArchitectures = "native";
    SystemCallFilter = [ "@system-service" "~@privileged" ];
    UMask = "0077";
  };
in {
  options.bresilla.services.bank = {
    url = lib.mkOption { type = lib.types.str; };
    alias = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    uid = lib.mkOption { type = lib.types.int; };
    login = lib.mkOption {
      default = null;
      type = lib.types.nullOr (lib.types.submodule {
        options = {
          issuer = lib.mkOption { type = lib.types.str; };
          client = lib.mkOption { type = lib.types.str; };
          envFile = lib.mkOption { type = lib.types.str; };
          adminClaim = lib.mkOption { type = lib.types.str; };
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
    services.bank = {
      enable = true;
      logFormat = "json";
      environmentFile = "/var/lib/bank.env";
      credentials.revocation-webhook-secret = "/var/lib/revocation/secret";
      settings = {
        listen = "127.0.0.1:8081";
        database.url = "sqlite://${dir}/server.db?mode=rwc";
        storage = { type = "local"; path = storage; };
        auth.token = {
          jwks-url = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
          revocation-webhook-secret-file = "/run/credentials/bank.service/revocation-webhook-secret";
        };
        chunking = {
          nar-size-threshold = 8388608;
          min-size = 262144;
          avg-size = 1048576;
          max-size = 4194304;
        };
      };
    };

    users.users.bank = { isSystemUser = true; inherit (cfg) uid; group = "bank"; home = dir; };
    users.groups.bank.gid = cfg.uid;

    systemd.services.bank = {
      serviceConfig = {
        DynamicUser = lib.mkForce false;
        ReadWritePaths = [ dir storage ];
        ExecStartPre = [
          "+${pkgs.coreutils}/bin/install -d -o bank -g bank -m 0750 ${dir}"
          "${pkgs.coreutils}/bin/mkdir -p ${storage}"
        ];
      };
      unitConfig.RequiresMountsFor = [ storage ];
    };

    systemd.services.bank-backup = {
      serviceConfig = sandbox // {
        Type = "oneshot";
        User = "bank";
        Group = "bank";
        ReadWritePaths = [ dir "/srv/bank/backups" ];
      };
      path = [ pkgs.sqlite pkgs.findutils pkgs.coreutils ];
      script = ''
        out=/srv/bank/backups/$(date +%F)
        install -d -m 0700 "$out"
        sqlite3 ${dir}/server.db ".backup '$out/server.db'"
        sqlite3 ${dir}/ui.db ".backup '$out/ui.db'"
        cp -f ${dir}/pins.json "$out/"
        find /srv/bank/backups -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.bank-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:30"; Persistent = true; };
    };

    systemd.services.bank-gc = {
      after = [ "bank.service" "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      startAt = "daily";
      unitConfig.RequiresMountsFor = [ storage ];
      environment.RUST_LOG = "info";
      path = [ pkgs.sqlite pkgs.jq ];
      serviceConfig = sandbox // {
        Type = "oneshot";
        User = "bank";
        Group = "bank";
        EnvironmentFile = "/var/lib/bank.env";
        LoadCredential = [ "revocation-webhook-secret:/var/lib/revocation/secret" ];
        ReadWritePaths = [ dir storage ];
      };
      script = ''
        if jq -e 'type == "object" and length > 0' ${dir}/pins.json > /dev/null 2>&1; then
          sqlite3 -cmd ".timeout 30000" ${dir}/server.db <<SQL
        CREATE TEMP TABLE pinned AS
          SELECT c.value AS cache, p.value ->> 'storePath' AS path
          FROM json_each('["bresilla","packages"]') c, json_each(readfile('${dir}/pins.json')) p;
        CREATE TEMP TABLE kept AS
          WITH RECURSIVE k(cache_id, path) AS (
            SELECT o.cache_id, o.store_path FROM object o JOIN cache c ON c.id = o.cache_id
              JOIN pinned q ON q.path = o.store_path AND q.cache = c.name
            UNION
            SELECT k.cache_id, d.store_path FROM k
              JOIN object p ON p.cache_id = k.cache_id AND p.store_path = k.path
              JOIN object d ON d.cache_id = k.cache_id
                AND p."references" LIKE '%' || substr(d.store_path, 12) || '%')
          SELECT * FROM k;
        INSERT INTO kept
          SELECT DISTINCT o.cache_id, o.store_path FROM kept k
            JOIN object o ON o.cache_id = k.cache_id
              AND substr(o.store_path, 45) LIKE substr(k.path, 45) || '-%';
        CREATE TEMP TABLE doomed AS
          SELECT o.id, o.store_path FROM object o JOIN cache c ON c.id = o.cache_id
          WHERE c.name IN ('bresilla', 'packages')
            AND EXISTS (SELECT 1 FROM kept WHERE cache_id = o.cache_id)
            AND NOT EXISTS (SELECT 1 FROM kept WHERE cache_id = o.cache_id AND path = o.store_path)
            AND julianday(replace(substr(o.created_at, 1, 19), 'T', ' ')) < julianday('now', '-1 day');
        SELECT 'unpinned, deleting: ' || substr(store_path, 12) FROM doomed;
        DELETE FROM object WHERE id IN (SELECT id FROM doomed);
        SQL
        else
          echo "no pins; skipping the unpinned cleanup"
        fi

        for pass in $(seq 1 200); do
          ${gcOnce}
          left=$(sqlite3 -cmd ".timeout 30000" ${dir}/server.db "SELECT COUNT(*) FROM chunk WHERE state = 'D'")
          echo "pass $pass: $left deleted chunks left"
          [ "$left" -eq 0 ] && break
        done
      '';
    };

    systemd.services.bank-ui = {
      description = "${cfg.url} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "bank.service" ];
      unitConfig.RequiresMountsFor = [ storage ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8082";
        CACHE_DB = "${dir}/server.db";
        CACHE_UI_DB = "${dir}/ui.db";
        CACHE_PINS_FILE = "${dir}/pins.json";
        CACHE_URL = cfg.url;
        CACHE_ORIGIN = cfg.url;
        CACHE_API = "http://127.0.0.1:8081";
        CACHE_ATTICADM = bankadm;
        CACHE_GC = gcOnce;
        HOME = "/tmp";
        NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
      } // lib.optionalAttrs (cfg.login != null) {
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "${cfg.url}/oauth2/callback";
        OIDC_ENV_FILE = "/run/credentials/bank-ui.service/oidc";
        OIDC_COOKIE_NAME = "_bank_login";
        OIDC_GROUPS_CLAIM = cfg.login.adminClaim;
      };
      serviceConfig = {
        ExecStart = "${cacheWeb}/bin/bresilla-cache-web";
        LoadCredential = [ "revocation-webhook-secret:/var/lib/revocation/secret" ]
          ++ lib.optional (cfg.login != null) "oidc:${cfg.login.envFile}";
        EnvironmentFile = [ "-/var/lib/cache-ui.env" "/var/lib/bank.env" ];
        User = "bank";
        Group = "bank";
        Restart = "on-failure";
        ReadWritePaths = [ dir storage ];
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

    systemd.services.caddy.serviceConfig = sandbox // {
      ProtectSystem = lib.mkForce "strict";
      CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
      AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
    };

    services.caddy = let
      domain = lib.removePrefix "https://" (lib.removeSuffix "/" cfg.url);
      strip = ''
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
      '';
      who = lib.optionalString (cfg.login != null) ''
        forward_auth 127.0.0.1:8082 {
          uri /oauth2/auth
          copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
          handle_response {
          }
        }
      '';
      routes = ''
        ${import ../headers.nix}
        ${strip}
        @pinsApi path /-/pins /-/pins/*
        handle @pinsApi {
          reverse_proxy 127.0.0.1:8082
        }
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:8082
        }
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8082
        }
        @page {
          path / /-/*
          not path /-/pins /-/pins/*
        }
        handle @page {
          route {
            ${who}
            reverse_proxy 127.0.0.1:8082
          }
        }
        @https host ${domain}${lib.optionalString (cfg.alias != null) " ${cfg.alias}"}
        handle @https {
          reverse_proxy 127.0.0.1:8081 {
            header_up X-Forwarded-Proto https
          }
        }
        handle {
          reverse_proxy 127.0.0.1:8081
        }
      '';
      tlsBlock = (import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca;
    in {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts = {
        "${domain}:443".extraConfig = ''
          ${tlsBlock}
          ${routes}
        '';
        "http://:8080".extraConfig = routes;
      } // lib.optionalAttrs (cfg.alias != null) {
        "${cfg.alias}:443".extraConfig = ''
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
