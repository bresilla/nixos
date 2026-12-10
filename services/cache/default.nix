{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.cache;
  siteUi = import ../ui { inherit pkgs; };
  cacheWeb = import ../apps/cache/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
  };
  dir = "/var/lib/atticd";
  storage = "/srv/attic/storage";
  gcOnce = let
    cmd = builtins.replaceStrings [ "--mode ${config.services.bankd.mode}" ]
      [ "--mode garbage-collector-once" ] config.systemd.services.bankd.serviceConfig.ExecStart;
  in assert lib.assertMsg (lib.hasInfix "garbage-collector-once" cmd)
    "bank-gc: could not derive garbage-collection command from bankd ExecStart"; cmd;
  bankadm = let
    cmd = builtins.replaceStrings [ "/bin/bank serve " "--mode ${config.services.bankd.mode}" ]
      [ "/bin/bank admin " "" ] config.systemd.services.bankd.serviceConfig.ExecStart;
  in assert lib.assertMsg (lib.hasInfix "/bin/bank admin -f " cmd)
    "cache-ui: could not derive bank admin command from bankd ExecStart"; cmd;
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
  options.bresilla.services.cache = {
    url = lib.mkOption { type = lib.types.str; };
    proxy = lib.mkOption { type = lib.types.str; };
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
    services.bankd = {
      enable = true;
      environmentFile = "/var/lib/bankd.env";
      settings = {
        listen = "127.0.0.1:8081";
        database.url = "sqlite://${dir}/server.db?mode=rwc";
        storage = { type = "local"; path = storage; };
        chunking = {
          nar-size-threshold = 8388608;
          min-size = 262144;
          avg-size = 1048576;
          max-size = 4194304;
        };
      };
    };

    users.users.bankd = { isSystemUser = true; inherit (cfg) uid; group = "bankd"; home = dir; };
    users.groups.bankd.gid = cfg.uid;

    systemd.services.bankd-env = {
      description = "Migrate atticd.env to bankd.env";
      wantedBy = [ "multi-user.target" ];
      before = [ "bankd.service" "bank-gc.service" "cache-ui.service" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
      };
      script = ''
        if [ ! -s /var/lib/bankd.env ] && [ -s /var/lib/atticd.env ]; then
          ${pkgs.coreutils}/bin/install -m 0600 -o root -g root /dev/null /var/lib/bankd.env.tmp
          ${pkgs.gnused}/bin/sed 's/^ATTIC_SERVER_/BANK_SERVER_/' /var/lib/atticd.env > /var/lib/bankd.env.tmp
          ${pkgs.coreutils}/bin/chown bankd:bankd /var/lib/bankd.env.tmp
          ${pkgs.coreutils}/bin/chmod 0400 /var/lib/bankd.env.tmp
          ${pkgs.coreutils}/bin/mv -f /var/lib/bankd.env.tmp /var/lib/bankd.env
        fi
      '';
    };

    systemd.services.bankd = {
      after = [ "bankd-env.service" ];
      requires = [ "bankd-env.service" ];
      serviceConfig = {
        DynamicUser = lib.mkForce false;
        ReadWritePaths = [ dir storage ];
        ExecStartPre = [
          "+${pkgs.coreutils}/bin/install -d -o bankd -g bankd -m 0750 ${dir}"
          "${pkgs.coreutils}/bin/mkdir -p ${storage}"
        ];
      };
      unitConfig.RequiresMountsFor = [ storage ];
    };

    systemd.services.bank-backup = {
      serviceConfig = sandbox // {
        Type = "oneshot";
        User = "bankd";
        Group = "bankd";
        ReadWritePaths = [ dir "/srv/attic/backups" ];
      };
      path = [ pkgs.sqlite pkgs.findutils pkgs.coreutils ];
      script = ''
        out=/srv/attic/backups/$(date +%F)
        install -d -m 0700 "$out"
        sqlite3 ${dir}/server.db ".backup '$out/server.db'"
        sqlite3 ${dir}/ui.db ".backup '$out/ui.db'"
        cp -f ${dir}/pins.json "$out/"
        find /srv/attic/backups -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.bank-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "03:30"; Persistent = true; };
    };

    systemd.services.bank-gc = {
      after = [ "bankd.service" "bankd-env.service" "network-online.target" ];
      requires = [ "bankd-env.service" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      startAt = "daily";
      unitConfig.RequiresMountsFor = [ storage ];
      environment.RUST_LOG = "info";
      path = [ pkgs.sqlite pkgs.jq ];
      serviceConfig = sandbox // {
        Type = "oneshot";
        User = "bankd";
        Group = "bankd";
        EnvironmentFile = "/var/lib/bankd.env";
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

    systemd.services.cache-ui = {
      description = "${cfg.url} web UI";
      wantedBy = [ "multi-user.target" ];
      after = [ "bankd.service" "bankd-env.service" ];
      requires = [ "bankd-env.service" ];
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
      };
      serviceConfig = {
        ExecStart = "${cacheWeb}/bin/bresilla-cache-web";
        EnvironmentFile = [ "-/var/lib/cache-ui.env" "/var/lib/bankd.env" ];
        User = "bankd";
        Group = "bankd";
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
        forward_auth 127.0.0.1:4180 {
          uri /oauth2/auth
          copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
          handle_response {
          }
        }
      '';
      atticCompat = ''
        @atticPreamble header X-Attic-Nar-Info-Preamble-Size *
        request_header @atticPreamble X-Bank-Nar-Info-Preamble-Size {http.request.header.X-Attic-Nar-Info-Preamble-Size}
        @atticNarInfo header X-Attic-Nar-Info *
        request_header @atticNarInfo X-Bank-Nar-Info {http.request.header.X-Attic-Nar-Info}
      '';
      routes = ''
        ${import ../headers.nix}
        ${strip}
        ${atticCompat}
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
          reverse_proxy 127.0.0.1:4180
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
        @tunnel header Host ${domain}
        handle @tunnel {
          reverse_proxy 127.0.0.1:8081 {
            header_up X-Forwarded-Proto https
          }
        }
        handle {
          reverse_proxy 127.0.0.1:8081
        }
      '';
    in {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${domain}:443".extraConfig = ''
        ${if cfg.ca == null then "tls internal" else ''
        tls {
          issuer acme {
            dir ${cfg.ca.directory}
            trusted_roots ${cfg.ca.root}
            disable_http_challenge
          }
        }''}
        ${routes}
      '';
      virtualHosts."http://:8080".extraConfig = routes;
      virtualHosts."http://:8083".extraConfig = ''
        ${atticCompat}
        handle /-/* {
          respond 404
        }
        handle /oauth2/* {
          respond 404
        }
        handle {
          reverse_proxy 127.0.0.1:8081
        }
      '';
    };

    systemd.services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      after = [ "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 10;
    };

    services.oauth2-proxy = lib.mkIf (cfg.login != null) {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "${cfg.url}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8082" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_cache_login"; secure = true; expire = "24h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = cfg.login.adminClaim;
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };

    system.stateVersion = "26.05";
    networking.firewall.enable = false;
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };
  };
}
