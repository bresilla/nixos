# Host module for warp.bresilla.com (Servworks Warp control plane & web UI).
{ config, lib, pkgs, warp, halo, servworks, ... }:
let
  cfg = config.bresilla.server.warp;
  hostAddress = "10.231.5.1";
  address = "10.231.5.2";
  domain = "warp.bresilla.com";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.warp.enable = lib.mkEnableOption "warp.bresilla.com";

  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "warp" ];
    bresilla.server.keep.warp = [ "/var/lib/nixos-containers/warp/var/lib/warp-secrets" ];
    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-warp" ]; };
    bresilla.server.containerNet.warp = { host = hostAddress; local = address; };

    containers.warp = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ warp.nixosModules.warp halo.nixosModules.halo ./. ];
        services.warp.package = lib.mkIf (servworks.warp.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.warp.packages.${pkgs.stdenv.hostPlatform.system}.default;
        services.halo.package = lib.mkIf (servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default != null)
          servworks.halo.packages.${pkgs.stdenv.hostPlatform.system}.default;
        bresilla.services.warp = {
          inherit domain;
          login = {
            issuer = "https://gate.bresilla.com/oauth2/openid/warp";
            client = "warp";
            envFile = "/var/lib/oidc/proxy.env";
            adminClaim = "warp_role";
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
