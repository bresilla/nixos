# Host module for git.bresilla.com container, storage, overlay, and TPM agent.
{ config, lib, pkgs, pkgsUnstable, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.gitea;
  uid = 3000;
  idBase = config.bresilla.server.idBase;
  address = "10.231.0.2";
  mirrorUid = 3010;
  overlay = { inherit (config.bresilla.server.overlay) address interface; };
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  imports = [ ./mirror/agent.nix ];
  options.bresilla.server.gitea.enable = lib.mkEnableOption "git, git.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "gitea" ];
    bresilla.server.keep.gitea = [
      "/var/lib/nixos-containers/gitea/var/lib/gitea/custom/conf"
      "/var/lib/nixos-containers/gitea/var/lib/git-mirror-bot"
      "/var/lib/nixos-containers/gitea/var/lib/git-ui-bot"
      "/var/lib/nixos-containers/gitea/var/lib/radicle-identity"
    ];
    bresilla.server.keepTo.gitea = "${mnt}/git/config";

    bresilla.services.gitMirrorAgent = { enable = true; gid = idBase + mirrorUid + 1; };

    bresilla.server.shares."git" = "git";
    systemd.services."container@gitea".unitConfig.RequiresMountsFor = [ "${mnt}/git" ];

    bresilla.server.overlay.sites."git.bresilla.com" = "${address}:443";
    networking.firewall.interfaces.${overlay.interface}.allowedTCPPorts = [ 2222 ];
    systemd.sockets.gitea-ssh-overlay = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${overlay.address}:2222" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.gitea-ssh-overlay = {
      requires = [ "container@gitea.service" ];
      after = [ "container@gitea.service" ];
      serviceConfig = {
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd ${address}:2222";
        DynamicUser = true;
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictNamespaces = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        CapabilityBoundingSet = "";
      };
    };

    networking.nat = { enable = true; internalInterfaces = [ "ve-gitea" ]; };
    bresilla.server.containerNet.gitea = { host = "10.231.0.1"; local = address; };

    containers.gitea = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/gitea" = { hostPath = "${mnt}/git/data"; isReadOnly = false; };
      bindMounts."/run/git-mirror-agent" = { hostPath = "/run/git-mirror-agent"; isReadOnly = true; };
      config = {
        imports = [ ./. ];
        networking.hosts."10.231.2.2" = [ "build.bresilla.com" ];
        services.gitea.package = pkgsUnstable.gitea;
        services.radicle.settings.node.connect = [
          "z6MkrLMMsiPWUcNPHcRajuMi9mDfYckSoJyPwwnknocNYPm7@iris.radicle.network:8776"
          "z6Mkmqogy2qEM2ummccUthFEaaHvyYmYBYh3dbe9W4ebScxo@rosa.radicle.network:8776"
          "z6MkuyPDChcwCruKGd2tw54FZo2HemY135JvTLzbVTvoWKJR@index.radicle.garden:8776"
          "z6MkmXdBVkNiieUuEAgS6Td4qMzqP969tFfTpe3Lx79iS2Wf@seed.pipapo.org:8776"
          "z6MkwfrBy9mKTfcVELcV4wc6zfN379FPMnAqsxnwt4j2TdQ2@radicle.jarg.io:8776"
          "z6MkmvNrdsAihAGD4vz3wN7U8hy7SmZpBoDe28K1m3GFjkf2@seed.cielago.xyz:8776"
          "z6MkiwJ4Y9Zuwx8oeTftuqQNdBDd9g6M8XCUoQXPz6bgkbQ7@seed.heptapod.dev:8776"
        ];
        bresilla.services.gitea = {
          domain = "git.bresilla.com";
          appName = "bresilla";
          inherit uid;
          proxy = "10.231.0.1";
          radicle = {
            enable = true;
            alias = "bresilla";
            user = "bresilla";
            hideNodes = [
              "z6MkkNwbjgvcxTX38CxaXh9GwqFGYTQGVQ4n5P2Ce4xxnPEH"
              "z6Mkrp2UV6FAYpqiyXNigr2ViLSG29xk1v7NWZ1DdcVGJgDX"
              "z6MkmXyLV2GJcDE7GJmmGZWRtBEX9bzGsYW78dfUQEt9RkrN"
            ];
            backup = {
              directory = "/srv/gitea/backups";
              recipients = config.bresilla.server.recipients;
            };
            bridge.enable = true;
            bridge.ci = "https://build.bresilla.com";
          };
          mirror = {
            enable = true;
            uid = mirrorUid;
          };
          login = {
            name = "id";
            discovery = "https://id.bresilla.com/oauth2/openid/gitea/.well-known/openid-configuration";
            issuer = "https://id.bresilla.com/oauth2/openid/git";
            client = "git";
            giteaClient = "gitea";
            secretFile = "/var/lib/oidc/gitea";
            proxyEnvFile = "/var/lib/oidc/proxy.env";
            adminClaim = "git_role";
          };
          ca = lib.mkIf caReady {
            name = "cert.bresilla.com";
            address = "10.231.6.2";
            directory = "https://cert.bresilla.com:8443/acme/acme/directory";
            root = pki + "/bresilla-root.crt";
          };
        };
      };
    };
  };
}
