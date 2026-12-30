# Host module for veco.bresilla.com container, storage, and overlay.
{ config, lib, pkgs, veco, halo, servworks, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.veco;
  uid = 3000;
  address = "10.231.0.2";
  overlay = { inherit (config.bresilla.server.overlay) address interface; };
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.veco.enable = lib.mkEnableOption "veco, veco.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "veco" ];
    bresilla.server.keep.veco = map (p: "/var/lib/nixos-containers/veco/var/lib/veco/${p}") [
      "ssh_host_ed25519_key"
      "mirror_ed25519"
      "mirror_ed25519.pub"
      "mirror/known_hosts"
      "policy.toml"
      "radicle/keys"
      "users.json"
      "orgs.json"
      "ssh_keys.json"
      "tokens.json"
      "webhook_secrets.json"
      "jwt_tokens.json"
      "repos"
    ];
    bresilla.server.keepTo.veco = "${mnt}/veco/config";

    bresilla.server.shares."veco" = "veco";
    systemd.services."container@veco".unitConfig.RequiresMountsFor = [ "${mnt}/veco" ];

    bresilla.server.overlay.sites."veco.bresilla.com" = "${address}:443";
    bresilla.server.overlay.sites."git.bresilla.com" = "${address}:443";
    networking.firewall.interfaces.${overlay.interface}.allowedTCPPorts = [ 2222 ];
    systemd.sockets.veco-ssh-overlay = {
      wantedBy = [ "sockets.target" ];
      listenStreams = [ "${overlay.address}:2222" ];
      socketConfig.FreeBind = true;
    };
    systemd.services.veco-ssh-overlay = {
      requires = [ "container@veco.service" ];
      after = [ "container@veco.service" ];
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

    networking.nat = { enable = true; internalInterfaces = [ "ve-veco" ]; };
    bresilla.server.containerNet.veco = { host = "10.231.0.1"; local = address; };

    containers.veco = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/veco" = { hostPath = "${mnt}/veco/data"; isReadOnly = false; };
      config = {
        imports = [ ./. veco.nixosModules.veco halo.nixosModules.halo ];
        services.veco.package = lib.mkIf (servworks.veco.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.veco.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        networking.hosts = {
          "10.231.1.2" = [ "bank.bresilla.com" "cache.bresilla.com" ];
          "10.231.2.2" = [ "cast.bresilla.com" ];
        };
        bresilla.services.veco = {
          domain = "veco.bresilla.com";
          alias = "git.bresilla.com";
          inherit uid;
          radicle = {
            enable = true;
            alias = "bresilla";
            seeds = [
              "z6MkrLMMsiPWUcNPHcRajuMi9mDfYckSoJyPwwnknocNYPm7@iris.radicle.network:8776"
              "z6Mkmqogy2qEM2ummccUthFEaaHvyYmYBYh3dbe9W4ebScxo@rosa.radicle.network:8776"
              "z6MkuyPDChcwCruKGd2tw54FZo2HemY135JvTLzbVTvoWKJR@index.radicle.garden:8776"
              "z6MkmXdBVkNiieUuEAgS6Td4qMzqP969tFfTpe3Lx79iS2Wf@seed.pipapo.org:8776"
              "z6MkwfrBy9mKTfcVELcV4wc6zfN379FPMnAqsxnwt4j2TdQ2@radicle.jarg.io:8776"
              "z6MkmvNrdsAihAGD4vz3wN7U8hy7SmZpBoDe28K1m3GFjkf2@seed.cielago.xyz:8776"
              "z6MkiwJ4Y9Zuwx8oeTftuqQNdBDd9g6M8XCUoQXPz6bgkbQ7@seed.heptapod.dev:8776"
            ];
          };
          mirror.enable = true;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/veco";
            client = "veco";
            proxyEnvFile = "/var/lib/oidc/proxy.env";
            adminClaim = "veco_role";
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
