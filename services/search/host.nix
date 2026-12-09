{ config, lib, bresilla, ... }:
let
  cfg = config.bresilla.server.search;
  domain = "search.bresilla.com";
  hostAddress = "10.231.10.1";
  address = "10.231.10.2";
  gitea = "10.231.0.2";
  work = "10.231.11.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  lama = (lib.importJSON ../../devices/lama/device.json).netbird;
  netbirds = lib.filterAttrs (_: ip: ip != null) (lib.mapAttrs (n: _:
    (lib.importJSON ../../devices/${n}/device.json).netbird or null)
    (lib.filterAttrs (n: t: t == "directory" && builtins.pathExists ../../devices/${n}/device.json) (builtins.readDir ../../devices)));
in {
  options.bresilla.server.search.enable = lib.mkEnableOption "search.bresilla.com";

  config = lib.mkIf cfg.enable {

    bresilla.server.containers = [ "search" ];
    bresilla.server.overlay.sites.${domain} = "${address}:443";
    networking.nat = { enable = true; internalInterfaces = [ "ve-search" ]; };
    bresilla.server.containerNet.search = { host = hostAddress; local = address; };

    containers.search = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        networking.hosts = lib.mapAttrs' (n: ip: lib.nameValuePair ip [ "${n}.netbird" ]) netbirds;
        bresilla.services.search = {
          inherit domain;
          searx = bresilla.searx;
          own = { gitea = "http://${gitea}:80"; work = "https://work.bresilla.com"; workAddress = work; };
          ollama = "http://${lama}:11434";
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/search";
            client = "search";
            envFile = "/var/lib/oidc/proxy.env";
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
