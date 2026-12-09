{ config, lib, pkgs, termworks, ... }:
let
  cfg = config.bresilla.server.work;
  mnt = config.bresilla.server.storage.mount;
  domain = "work.bresilla.com";
  hostAddress = "10.231.11.1";
  address = "10.231.11.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  workPkg = termworks.work.packages.${pkgs.stdenv.hostPlatform.system}.work;
in {
  options.bresilla.server.work.enable = lib.mkEnableOption "work.bresilla.com";

  config = lib.mkIf cfg.enable {

    bresilla.server.containers = [ "work" ];
    bresilla.server.keep.work = [ "/var/lib/nixos-containers/work/var/lib/work/secrets.json" ];
    bresilla.server.keepTo.work = "${mnt}/work/config";
    bresilla.server.overlay.sites.${domain} = "${address}:443";
    networking.nat = { enable = true; internalInterfaces = [ "ve-work" ]; };
    bresilla.server.containerNet.work = { host = hostAddress; local = address; };

    bresilla.server.shares."work" = "work";
    systemd.services.work-backup = {
      description = "Copy ${domain}'s vault to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/work" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; PrivateTmp = true; UMask = "0077"; };
      path = [ pkgs.git pkgs.util-linux pkgs.coreutils pkgs.findutils ];
      script = ''
        state=/var/lib/nixos-containers/work/var/lib/work
        vault=$state/vault
        dst=${mnt}/work/data/$(date -u +%F)
        install -d -m 0700 "$dst"
        restore=$(mktemp -d)
        trap 'rm -rf -- "$restore"; rm -f -- "$dst/vault.bundle.new" "$dst/secrets.json.new"' EXIT
        setpriv --reuid="$(stat -c %u "$state")" --regid="$(stat -c %g "$state")" --clear-groups --no-new-privs \
          git -C "$vault" bundle create - --all > "$dst/vault.bundle.new"
        git clone --quiet --mirror "$dst/vault.bundle.new" "$restore"
        git -C "$restore" rev-parse --verify --quiet 'HEAD^{commit}' > /dev/null
        git -C "$restore" fsck --full --no-dangling
        mv "$dst/vault.bundle.new" "$dst/vault.bundle"
        find ${mnt}/work/data -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
      '';
    };
    systemd.timers.work-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "hourly"; Persistent = true; };
    };

    containers.work = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        networking.hosts."10.231.0.2" = [ "git.bresilla.com" ];
        bresilla.services.work = {
          inherit domain workPkg;
          seed = {
            templates = "${workPkg}/share/work/templates";
            skills = "https://git.bresilla.com/bresilla/skills.git";
          };
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/work";
            client = "work";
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
