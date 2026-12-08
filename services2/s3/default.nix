{ config, lib, pkgs, pkgsUnstable ? pkgs, ... }:
let
  cfg = config.bresilla.services2.s3;
  siteUi = import ../ui { inherit pkgs; };
  storageWeb = import ../apps/storage/package.nix {
    inherit pkgs pkgsUnstable siteUi;
    libDir = ../lib;
  };
  rootEnv = "/var/lib/s3/root.env";
  rcDir = "/var/lib/rustfs/rc";
in {
  options.bresilla.services2.s3 = {
    domain = lib.mkOption { type = lib.types.str; };
    consoleAlias = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    proxy = lib.mkOption { type = lib.types.str; };
    uid = lib.mkOption { type = lib.types.int; };
    package = lib.mkOption { type = lib.types.package; };
    login = {
      issuer = lib.mkOption { type = lib.types.str; };
      client = lib.mkOption { type = lib.types.str; };
      envFile = lib.mkOption { type = lib.types.str; description = "oauth2-proxy client and cookie secrets."; };
      policyClaim = lib.mkOption { type = lib.types.str; default = "s3_policy"; };
    };
  };

  config = {
    users.users.rustfs = { isSystemUser = true; uid = cfg.uid; group = "rustfs"; };
    users.groups.rustfs.gid = cfg.uid;

    systemd.services.s3-root = {
      description = "RustFS's root key";
      before = [ "rustfs.service" "storage-ui-rc-alias.service" ];
      requiredBy = [ "rustfs.service" "storage-ui-rc-alias.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.openssl pkgs.coreutils ];
      script = ''
        install -d -m 0700 /var/lib/s3
        [ -s ${rootEnv} ] && exit 0
        (umask 077; printf 'RUSTFS_ACCESS_KEY=root\nRUSTFS_SECRET_KEY=%s\n' "$(openssl rand -hex 24)" > ${rootEnv})
      '';
    };

    systemd.services.rustfs = {
      description = "RustFS object storage";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      unitConfig.RequiresMountsFor = [ "/srv/s3" ];
      environment = {
        RUSTFS_VOLUMES = "/srv/s3";
        RUSTFS_ADDRESS = "127.0.0.1:9000";
        RUSTFS_CONSOLE_ENABLE = "false";
        RUSTFS_BROWSER_REDIRECT_URL = "https://${cfg.domain}";
        RUSTFS_OBS_LOG_DIRECTORY = "/var/lib/rustfs/logs";
      };
      serviceConfig = {
        Type = "notify";
        NotifyAccess = "main";
        User = "rustfs";
        Group = "rustfs";
        StateDirectory = "rustfs";
        EnvironmentFile = [ rootEnv ];
        ExecStartPre = "${pkgs.coreutils}/bin/mkdir -p /srv/s3";
        ExecStart = lib.getExe cfg.package;
        LimitNOFILE = 1048576;
        Restart = "always";
        RestartSec = "10s";
        TimeoutStartSec = "60s";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ReadWritePaths = [ "/srv/s3" ];
        ProtectHome = true;
        ProtectClock = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictRealtime = true;
        UMask = "0077";
      };
    };

    systemd.services.storage-ui-rc-alias = {
      description = "Provision loopback rc alias config for storage-web";
      after = [ "s3-root.service" ];
      requires = [ "s3-root.service" ];
      before = [ "storage-ui.service" ];
      requiredBy = [ "storage-ui.service" ];
      path = [ pkgs.jq pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        EnvironmentFile = [ rootEnv ];
        UMask = "0077";
      };
      script = ''
        install -d -m 0755 -o rustfs -g rustfs /var/lib/rustfs
        install -d -m 0700 -o rustfs -g rustfs ${rcDir}
        ak=$(printf '%s' "$RUSTFS_ACCESS_KEY" | jq -Rs .)
        sk=$(printf '%s' "$RUSTFS_SECRET_KEY" | jq -Rs .)
        pub=$(printf '%s' "https://${cfg.domain}" | jq -Rs .)
        cat > ${rcDir}/config.toml.tmp <<EOF
        schema_version = 1

        [defaults]
        output = "human"
        color = "never"
        progress = false

        [[aliases]]
        name = "storage"
        endpoint = "http://127.0.0.1:9000"
        access_key = $ak
        secret_key = $sk
        anonymous = false
        region = "us-east-1"
        signature = "v4"
        bucket_lookup = "path"
        insecure = false

        [[aliases]]
        name = "public"
        endpoint = $pub
        access_key = $ak
        secret_key = $sk
        anonymous = false
        region = "us-east-1"
        signature = "v4"
        bucket_lookup = "path"
        insecure = false
        EOF
        chown rustfs:rustfs ${rcDir}/config.toml.tmp
        chmod 0600 ${rcDir}/config.toml.tmp
        mv -f ${rcDir}/config.toml.tmp ${rcDir}/config.toml
      '';
    };

    systemd.services.storage-ui = {
      description = "${cfg.domain} web UI";
      after = [ "rustfs.service" "storage-ui-rc-alias.service" ];
      wants = [ "rustfs.service" ];
      wantedBy = [ "multi-user.target" ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8094";
        STORAGE_ORIGIN = "https://${cfg.domain}";
        RC_ALIAS = "storage";
        RC_PUBLIC_ALIAS = "public";
        RC_CONFIG_DIR = rcDir;
        HOME = "/tmp";
      };
      serviceConfig = {
        ExecStart = "${storageWeb}/bin/bresilla-storage-web";
        Restart = "on-failure";
        User = "rustfs";
        Group = "rustfs";
        StateDirectory = "rustfs";
        ReadWritePaths = [ rcDir ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        CapabilityBoundingSet = [ "" ];
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LockPersonality = true;
      };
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
      upstream = [ "http://127.0.0.1:8094" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_s3_login"; secure = true; expire = "24h0m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        oidc-groups-claim = cfg.login.policyClaim;
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };

    services.caddy = {
      enable = true;
      globalConfig = ''
        servers {
          trusted_proxies static ${cfg.proxy}/32
        }
      '';
      virtualHosts."http://:80".extraConfig = ''
        ${import ../../services/headers.nix}
        ${lib.optionalString (cfg.consoleAlias != null) ''
        @oldConsole {
          host ${cfg.consoleAlias}
          method GET HEAD
          path / /-* /rustfs/console /rustfs/console/*
          not header Authorization *
          not query X-Amz-Signature=*
          not query Signature=*
        }
        redir @oldConsole https://${cfg.domain}{uri} 302
        ''}
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:4180
        }
        handle /healthz {
          reverse_proxy 127.0.0.1:8094
        }
        handle /rustfs/console* {
          redir * / 302
        }
        @ui {
          path / /-* /favicon.svg
          not header Authorization *
          not query X-Amz-Signature=*
          not query Signature=*
        }
        handle @ui {
          route {
            request_header -X-Forwarded-User
            request_header -X-Forwarded-Preferred-Username
            request_header -X-Forwarded-Groups
            request_header -X-Forwarded-Email
            forward_auth 127.0.0.1:4180 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
                redir * /oauth2/start?rd={uri}
              }
            }
            reverse_proxy 127.0.0.1:8094
          }
        }
        handle {
          reverse_proxy 127.0.0.1:9000
        }
      '';
    };

    system.stateVersion = "26.05";
    networking.firewall.enable = false;
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
  };
}
