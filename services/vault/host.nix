{ config, lib, pkgs, termworks, ... }:
let
  mnt = config.bresilla.server.storage.mount;
  cfg = config.bresilla.server.vault;
  domain = "vault.bresilla.com";
  hostAddress = "10.231.5.1";
  address = "10.231.5.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  besaPkg = termworks.besa.packages.${pkgs.stdenv.hostPlatform.system}.default;
in {
  options.bresilla.server.vault.enable = lib.mkEnableOption "the Besa vault, vault.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "vault" ];
    bresilla.server.keep.vault = [ "/var/lib/nixos-containers/vault/var/lib/besa-key/identity.txt" ];
    bresilla.server.keepTo.vault = "${mnt}/vault/config";
    bresilla.server.overlay.sites.${domain} = "${address}:443";

    networking.nat = { enable = true; internalInterfaces = [ "ve-vault" ]; };
    bresilla.server.containerNet.vault = { host = hostAddress; local = address; };

    bresilla.server.shares."vault" = "vault";
    systemd.services.vault-backup = {
      description = "Copy vault.bresilla.com Besa vaults to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/vault" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.coreutils pkgs.findutils ];
      script = ''
        src=/var/lib/nixos-containers/vault/var/lib/besa
        dst=${mnt}/vault/data/$(date -u +%F)
        [ -d "$src" ] || exit 0
        install -d -m 0700 "$dst"
        for f in "$src"/vault.pkv.password "$src"/vault.pkv.passkey; do
          [ -f "$f" ] && [ ! -L "$f" ] && cp -P --preserve=timestamps "$f" "$dst/"
        done
        find ${mnt}/vault/data -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.vault-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "04:10 UTC"; Persistent = true; };
    };

    containers.vault = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        bresilla.services.vault = {
          inherit domain;
          besaPackage = besaPkg;
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/vault";
            client = "vault";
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
