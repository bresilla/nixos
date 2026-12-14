# Container module for veco.bresilla.com: unified veco engine (Git + embedded Radicle + russh mirror) + halo web UI.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.veco;
  reposDir = "/srv/veco/repositories";
  vecoStateDir = "/var/lib/veco";
  vecoSocket = "${vecoStateDir}/veco.sock";
in {
  options.bresilla.services.veco = {
    domain = lib.mkOption { type = lib.types.str; };
    alias = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    uid = lib.mkOption { type = lib.types.int; };
    radicle = {
      enable = lib.mkEnableOption "embedded Radicle P2P node inside veco";
      alias = lib.mkOption { type = lib.types.str; default = "bresilla"; };
      seeds = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; };
    };
    mirror = {
      enable = lib.mkEnableOption "mirroring repositories to and from remote git hosts";
      keyFile = lib.mkOption {
        type = lib.types.str;
        default = "${vecoStateDir}/mirror_ed25519";
      };
    };
    login = lib.mkOption {
      default = null;
      type = lib.types.nullOr (lib.types.submodule {
        options = {
          issuer = lib.mkOption { type = lib.types.str; };
          client = lib.mkOption { type = lib.types.str; };
          proxyEnvFile = lib.mkOption { type = lib.types.str; default = "/var/lib/oidc/proxy.env"; };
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
    system.stateVersion = "26.05";
    networking.firewall.enable = false;
    networking.useHostResolvConf = false;
    networking.nameservers = [ "1.1.1.1" "9.9.9.9" ];
    networking.hosts = lib.mkIf (cfg.ca != null) { ${cfg.ca.address} = [ cfg.ca.name ]; };

    users.users.git.uid = cfg.uid;
    users.groups.git.gid = cfg.uid;
    environment.systemPackages = [ config.services.veco.package ];

    services.veco = {
      enable = true;
      logFormat = "json";
      user = "git";
      group = "git";
      sshUser = "git";
      domain = cfg.domain;
      reposDir = reposDir;
      stateDir = vecoStateDir;
      httpAddr = "127.0.0.1:3000";
      unixSocket = vecoSocket;
      sshAddr = "0.0.0.0:2222";
      defaultBranch = "main";
      privateByDefault = false;
      pushToCreate = true;
      credentials.revocation-webhook-secret = "/var/lib/revocation/secret";
      auth = {
        externalLogin = cfg.login != null;
        adminGroup = "veco_admin";
        trustedUnixSocket = true;
        token = {
          jwksUrl = "https://gate.bresilla.com/.well-known/servworks-pq-jwks.json";
          issuer = "https://gate.bresilla.com/";
          audience = "veco";
          revocationWebhookSecretFile = "/run/credentials/veco.service/revocation-webhook-secret";
        };
      } // lib.optionalAttrs (cfg.login != null) {
        kanidmUrl = "https://${builtins.elemAt (lib.splitString "/" cfg.login.issuer) 2}";
      };
      radicle = {
        enable = cfg.radicle.enable;
        nodeEnable = cfg.radicle.enable;
        home = "${vecoStateDir}/radicle";
        listen = [ "127.0.0.1:8776" ];
        alias = cfg.radicle.alias;
        defaultSeeds = cfg.radicle.seeds;
      };
      mirror = {
        enable = cfg.mirror.enable;
        intervalSecs = 300;
        sshKeyFile = if cfg.mirror.enable then cfg.mirror.keyFile else null;
        githubPort443 = true;
        allowPrivatePush = false;
      };
      ci = {
        castUrl = "https://cast.bresilla.com";
        triggerFormat = "cast_v1";
        bankUrl = "https://bank.bresilla.com";
      };
      lfs = {
        endpoint = "https://bank.bresilla.com";
        cache = "lfs";
        tokenExchangeUrl = "https://gate.bresilla.com/api/v1/auth/token-exchange";
        tokenAudience = "bank";
      };
    };

    systemd.tmpfiles.rules = [ "d ${vecoStateDir} 0750 git git -" ];

    systemd.services.veco = {
      path = [ pkgs.bash config.services.veco.package ];
      environment.VECO_HOOK_BIN = "/run/current-system/sw/bin/veco";
      serviceConfig = lib.optionalAttrs cfg.mirror.enable {
        ExecStartPre = [
          "${pkgs.bash}/bin/bash -c '[ -s ${lib.escapeShellArg cfg.mirror.keyFile} ] || ${pkgs.openssh}/bin/ssh-keygen -q -t ed25519 -N \"\" -C veco@${cfg.domain} -f ${lib.escapeShellArg cfg.mirror.keyFile}'"
        ];
      };
    };

    services.halo = {
      enable = true;
      app = "veco";
      listen = "127.0.0.1:8096";
      publicOrigin = "https://${cfg.domain}";
      aliasOrigins = lib.optional (cfg.alias != null) "https://${cfg.alias}";
      user = "git";
      group = "git";
      readWritePaths = [ vecoStateDir ];
      oidcEnvFile = if cfg.login != null then cfg.login.proxyEnvFile else null;
      environment = {
        VECO_SOCKET = vecoSocket;
        VECO_STATE_DIR = vecoStateDir;
      } // lib.optionalAttrs (cfg.login != null) {
        OIDC_ISSUER = cfg.login.issuer;
        OIDC_CLIENT_ID = cfg.login.client;
        OIDC_REDIRECT_URL = "https://${cfg.domain}/oauth2/callback";
        OIDC_COOKIE_NAME = "_veco_login";
        OIDC_GROUPS_CLAIM = cfg.login.adminClaim;
      };
    };

    systemd.services.halo = {
      after = [ "veco.service" ];
      wants = [ "veco.service" ];
    };

    services.caddy = let
      routes = ''
        ${import ../headers.nix}
        request_header -X-Forwarded-User
        request_header -X-Forwarded-Preferred-Username
        request_header -X-Forwarded-Groups
        request_header -X-Forwarded-Email
        ${lib.optionalString (cfg.login != null) ''
        handle /oauth2/* {
          reverse_proxy 127.0.0.1:8096
        }
        ''}
        @health {
          method GET HEAD
          path /health
        }
        handle @health {
          reverse_proxy 127.0.0.1:8096
        }
        @vecoApi path /api/v1/* /healthz /readyz /metrics
        handle @vecoApi {
          reverse_proxy 127.0.0.1:3000
        }
        @gitHttp path */info/refs */info/lfs/* */git-upload-pack */git-receive-pack *.git/HEAD *.git/objects/*
        handle @gitHttp {
          reverse_proxy 127.0.0.1:3000
        }
        handle {
          route {
            ${lib.optionalString (cfg.login != null) ''
            forward_auth 127.0.0.1:8096 {
              uri /oauth2/auth
              copy_headers X-Auth-Request-Preferred-Username>X-Forwarded-Preferred-Username X-Auth-Request-Groups>X-Forwarded-Groups
              @out status 401
              handle_response @out {
              }
            }
            ''}
            reverse_proxy 127.0.0.1:8096
          }
        }
      '';
      tlsBlock = (import ../tls.nix { inherit pkgs; }).tlsBlock cfg.ca;
    in {
      enable = true;
      globalConfig = ''
        auto_https disable_redirects
      '';
      virtualHosts = {
        "${cfg.domain}:443".extraConfig = ''
          ${tlsBlock}
          ${routes}
        '';
      } // lib.optionalAttrs (cfg.alias != null) {
        "${cfg.alias}:443".extraConfig = ''
          ${tlsBlock}
          ${routes}
        '';
      };
    };
  };
}
