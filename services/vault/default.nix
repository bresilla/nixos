{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.services.vault;
  siteUi = import ../ui { inherit pkgs; };
  vaultWeb = import ../apps/vault/package.nix {
    inherit pkgs siteUi;
    libDir = ../lib;
    besaPkg = cfg.besaPackage;
  };
  tls = "/var/lib/vault-tls";
  keyDir = "/var/lib/besa-key";
  dataDir = "/var/lib/besa";
  backupDir = "/var/backup/besa";
in
{
  options.bresilla.services.vault = {
    domain = lib.mkOption { type = lib.types.str; };
    besaPackage = lib.mkOption { type = lib.types.package; };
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
    users.users.vault = { isSystemUser = true; uid = 955; group = "vault"; home = dataDir; };
    users.groups.vault.gid = 955;
    networking.firewall.allowedTCPPorts = [ 443 ];
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    environment.systemPackages = [ cfg.besaPackage pkgs.age pkgs.git ];

    systemd.services.besa-init = {
      description = "Initialize Besa PQ age vaults";
      before = [ "vault-ui.service" ];
      requiredBy = [ "vault-ui.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ cfg.besaPackage pkgs.age pkgs.gnugrep pkgs.coreutils ];
      script = ''
        [ ! -L ${dataDir} ]
        [ ! -L ${backupDir} ]
        install -d -m 0700 -o root -g root ${keyDir}
        install -d -m 0700 -o vault -g vault ${dataDir} ${backupDir}
        id_file=${keyDir}/identity.txt
        old_id=${dataDir}/identity.txt
        if [ ! -s "$id_file" ] && [ -f "$old_id" ] && [ ! -L "$old_id" ]; then
          install -m 0600 -o root -g root "$old_id" "$id_file"
          rm -f "$old_id"
        fi
        if [ ! -s "$id_file" ]; then
          (umask 077; age-keygen -pq -o "$id_file" 2>/dev/null)
          chown root:root "$id_file"
          chmod 0600 "$id_file"
        fi
        pub=$(grep -oE 'age1[a-z0-9]+' "$id_file" | head -n1)
        if [ ! -s ${dataDir}/vault.pkv.password ]; then
          [ ! -L ${dataDir}/vault.pkv.password ]
          besa pw init --vault ${dataDir}/vault.pkv.password --unlock age --no-tpm --mlock=false --recipient "hive-vault=$pub"
          chown vault:vault ${dataDir}/vault.pkv.password
          [ -f ${dataDir}/vault.pkv.password.meta ] && [ ! -L ${dataDir}/vault.pkv.password.meta ] && chown vault:vault ${dataDir}/vault.pkv.password.meta || true
        fi
        if [ ! -s ${dataDir}/vault.pkv.passkey ]; then
          [ ! -L ${dataDir}/vault.pkv.passkey ]
          besa pk init --vault ${dataDir}/vault.pkv.passkey --unlock age --no-tpm --mlock=false --recipient "hive-vault=$pub"
          chown vault:vault ${dataDir}/vault.pkv.passkey
          [ -f ${dataDir}/vault.pkv.passkey.meta ] && [ ! -L ${dataDir}/vault.pkv.passkey.meta ] && chown vault:vault ${dataDir}/vault.pkv.passkey.meta || true
        fi
      '';
    };

    systemd.services.vault-ui = {
      description = cfg.domain;
      wantedBy = [ "multi-user.target" ];
      after = [ "besa-init.service" ];
      requires = [ "besa-init.service" ];
      path = [ cfg.besaPackage pkgs.git pkgs.openssh ];
      environment = {
        WEB_MODE = "live";
        WEB_LISTEN = "127.0.0.1:8095";
        VAULT_DOMAIN = cfg.domain;
        BESA_BIN = "${cfg.besaPackage}/bin/besa";
        BESA_PASSWORD_VAULT = "${dataDir}/vault.pkv.password";
        BESA_PASSKEY_VAULT = "${dataDir}/vault.pkv.passkey";
        BESA_AGE_IDENTITY = "/run/credentials/vault-ui.service/identity";
        BESA_BACKUP_DIR = backupDir;
        BESA_SYNC_DIR = dataDir;
        BESA_LOCAL = "1";
        BESA_NO_MLOCK = "1";
        HOME = dataDir;
      };
      serviceConfig = {
        ExecStart = "${vaultWeb}/bin/bresilla-vault-web";
        Restart = "on-failure";
        RestartSec = 3;
        User = "vault";
        Group = "vault";
        LoadCredential = [ "identity:${keyDir}/identity.txt" ];
        ReadWritePaths = [ dataDir backupDir ];
        LimitCORE = 0;
        UMask = "0077";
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
      };
    };

    systemd.services.vault-tls = lib.mkIf (cfg.ca == null) {
      description = "${cfg.domain} stand-in certificate";
      before = [ "caddy.service" ];
      requiredBy = [ "caddy.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      script = ''
        install -d -m 0750 -o root -g caddy ${tls}
        [ -s ${tls}/key.pem ] && exit 0
        ${pkgs.openssl}/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
          -subj "/CN=${cfg.domain}" -addext "subjectAltName=DNS:${cfg.domain}" \
          -keyout ${tls}/key.pem -out ${tls}/fullchain.pem
        chgrp caddy ${tls}/key.pem ${tls}/fullchain.pem
        chmod 0640 ${tls}/key.pem ${tls}/fullchain.pem
      '';
    };

    services.caddy = {
      enable = true;
      globalConfig = "auto_https disable_redirects";
      virtualHosts."${cfg.domain}:443".extraConfig = ''
        ${if cfg.ca == null then "tls ${tls}/fullchain.pem ${tls}/key.pem" else ''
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
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:8095
        }
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:4180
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
            reverse_proxy 127.0.0.1:8095
          }
        }
      '';
    };

    systemd.services.oauth2-proxy = {
      after = [ "network-online.target" "resolvconf.service" ];
      wants = [ "network-online.target" ];
      startLimitIntervalSec = 0;
      serviceConfig.RestartSec = 5;
    };

    services.oauth2-proxy = {
      enable = true;
      provider = "oidc";
      clientID = cfg.login.client;
      keyFile = cfg.login.envFile;
      oidcIssuerUrl = cfg.login.issuer;
      redirectURL = "https://${cfg.domain}/oauth2/callback";
      httpAddress = "http://127.0.0.1:4180";
      upstream = [ "http://127.0.0.1:8095" ];
      email.domains = [ "*" ];
      reverseProxy = true;
      trustedProxyIP = [ "127.0.0.1" ];
      scope = "openid email profile";
      cookie = { name = "_vault_login"; secure = true; expire = "12h0m0s"; refresh = "15m0s"; };
      approvalPrompt = "auto";
      passBasicAuth = false;
      extraConfig = {
        skip-provider-button = true;
        whitelist-domain = builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2;
        code-challenge-method = "S256";
        cookie-samesite = "lax";
        oidc-groups-claim = "vault_role";
        set-xauthrequest = true;
        insecure-oidc-allow-unverified-email = true;
      };
    };
  };
}
