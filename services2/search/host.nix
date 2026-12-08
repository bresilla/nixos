{ config, lib, bresilla, ... }:
let
  cfg = config.bresilla.server2.search;
  domain = "search.bresilla.com";
  hostAddress = "10.231.10.1";
  address = "10.231.10.2";
  gitea = "10.231.0.2";
  work = "10.231.11.2";
  lama = (lib.importJSON ../../devices/lama/device.json).netbird;
  netbirds = lib.filterAttrs (_: ip: ip != null) (lib.mapAttrs (n: _:
    (lib.importJSON ../../devices/${n}/device.json).netbird or null)
    (lib.filterAttrs (n: t: t == "directory" && builtins.pathExists ../../devices/${n}/device.json) (builtins.readDir ../../devices)));
in {
  options.bresilla.server2.search.enable = lib.mkEnableOption "search.bresilla.com (services2 Bun+CLI)";

  config = lib.mkIf cfg.enable {
    assertions = [{
      assertion = !config.bresilla.server.search.enable;
      message = "Enable either bresilla.server.search or bresilla.server2.search, not both.";
    }];

    bresilla.server.containers = [ "search" ];
    bresilla.server.tunnel.ingress.${domain} = "http://${address}:8080";
    networking.nat = { enable = true; internalInterfaces = [ "ve-search" ]; };
    bresilla.server.containerNet.search = { host = hostAddress; local = address; };

    containers.search = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        networking.hosts = lib.mapAttrs' (n: ip: lib.nameValuePair ip [ "${n}.netbird" ]) netbirds;
        bresilla.services2.search = {
          inherit domain;
          searx = bresilla.searx;
          own = { gitea = "http://${gitea}:80"; work = "https://work.bresilla.com"; workAddress = work; };
          ollama = "http://${lama}:11434";
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/search";
            client = "search";
            envFile = "/var/lib/oidc/proxy.env";
          };
        };
      };
    };
  };
}
