{ bank, halo, servworks, config, lib, pkgs, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.bank;
  uid = 3001;
  hostAddress = "10.231.1.1";
  address = "10.231.1.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.bank.enable = lib.mkEnableOption "bank.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "bank" ];
    bresilla.server.keep.bank = [
      "/var/lib/nixos-containers/bank/var/lib/bank.env"
      "/var/lib/nixos-containers/bank/var/lib/cache-ui.env"
    ];
    bresilla.server.keepTo.bank = "${mnt}/cache/config";
    bresilla.server.shares."cache" = "cache";
    bresilla.server.shares."cache/data/storage" = "cache-chunks";
    systemd.services."container@bank".unitConfig.RequiresMountsFor = [ "${mnt}/cache" "${mnt}/cache/data/storage" ];

    bresilla.server.overlay.sites."bank.bresilla.com" = "${address}:443";
    bresilla.server.overlay.sites."cache.bresilla.com" = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-bank" ]; };
    bresilla.server.containerNet.bank = { host = hostAddress; local = address; };

    containers.bank = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts."/srv/bank" = { hostPath = "${mnt}/cache/data"; isReadOnly = false; };
      config = {
        imports = [ bank.nixosModules.bank halo.nixosModules.halo ./. ];
        services.bank.package = lib.mkIf (servworks.bank.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.bank.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        bresilla.services.bank = {
          url = "https://bank.bresilla.com";
          alias = "cache.bresilla.com";
          inherit uid;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/bank";
            client = "bank";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "bank_role";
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
