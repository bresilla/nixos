# search.bresilla.com on hive: searx and its page, out through the Cloudflare tunnel and
# only after signing in at id.bresilla.com. The container keeps only its signing key.
{ config, lib, bresilla, ... }:
let
  cfg = config.bresilla.server.search;
  domain = "search.bresilla.com";
  hostAddress = "10.231.10.1";
  address = "10.231.10.2";
  # Its own things: gitea and work on hive, and lama's Ollama over NetBird for the quick answer.
  gitea = "10.231.0.2";
  work = "10.231.11.2";
  lama = (lib.importJSON ../../devices/lama/device.json).netbird;
  # Every machine's NetBird name, so settings can name an Ollama as tron.netbird and the like.
  netbirds = lib.filterAttrs (_: ip: ip != null) (lib.mapAttrs (n: _:
    (lib.importJSON ../../devices/${n}/device.json).netbird or null)
    (lib.filterAttrs (n: t: t == "directory" && builtins.pathExists ../../devices/${n}/device.json) (builtins.readDir ../../devices)));
in {
  options.bresilla.server.search.enable = lib.mkEnableOption "web search, search.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "search" ];
    bresilla.server.tunnel.ingress.${domain} = "http://${address}:8080";
    # Outbound only (the search providers); nothing outside hive opens a connection to it.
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
        };
      };
    };
  };
}
