# work.bresilla.com on hive: projects, tasks and plans, never on the internet. Only the
# overlay reaches it (overlay.nix), by the name shared/system/hosts.nix gives it; its
# certificate comes from bresilla's CA. Pages only after signing in at id.bresilla.com;
# /api for the work CLI with its own token.
{ config, lib, pkgs, termworks, ... }:
let
  cfg = config.bresilla.server.work;
  mnt = config.bresilla.server.storage.mount;
  domain = "work.bresilla.com";
  hostAddress = "10.231.11.1";
  address = "10.231.11.2";
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
in {
  options.bresilla.server.work.enable = lib.mkEnableOption "projects and tasks, work.bresilla.com";
  config = lib.mkIf cfg.enable {
    bresilla.server.containers = [ "work" ];
    bresilla.server.overlay.sites.${domain} = "${address}:443";
    # Outbound only (git and build for project facts); nothing outside hive opens a connection to it.
    networking.nat = { enable = true; internalInterfaces = [ "ve-work" ]; };
    bresilla.server.containerNet.work = { host = hostAddress; local = address; };

    # The database, copied every hour to work's share on nest (snapshotted there hourly),
    # one folder a day for 14 days; SQLite's own backup is safe while it is in use. Each copy
    # is opened again and read before it counts: a copy that cannot be restored fails the unit.
    bresilla.server.shares."work" = "work";
    systemd.services.work-backup = {
      description = "Copy ${domain}'s vault to nest";
      unitConfig.RequiresMountsFor = [ "${mnt}/work" ];
      serviceConfig = { Type = "oneshot"; Nice = 10; };
      path = [ pkgs.git pkgs.gnutar pkgs.gzip pkgs.coreutils pkgs.findutils ];
      script = ''
        state=/var/lib/nixos-containers/work/var/lib/work
        vault=$state/vault
        [ -d "$vault" ] || exit 0
        dst=${mnt}/work/data/$(date -u +%F)
        install -d -m 0700 "$dst"
        git -C "$vault" bundle create "$dst/vault.bundle.new" --all
        if ! git bundle verify "$dst/vault.bundle.new" > /dev/null 2>&1; then
          echo "the git bundle of $vault did not verify; the last good one is kept" >&2
          rm -f "$dst/vault.bundle.new"
          exit 1
        fi
        mv "$dst/vault.bundle.new" "$dst/vault.bundle"
        if [ -f "$state/secrets.json" ]; then
          install -m 0600 "$state/secrets.json" "$dst/secrets.json"
        fi
        find ${mnt}/work/data -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
      '';
    };
    systemd.timers.work-backup = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "hourly"; Persistent = true; };
    };

    # The site was wing.bresilla.com until 2026-11-29: its data comes over once, before the
    # container first starts. The old container's folder is left as it was.
    systemd.services.work-from-wing = {
      description = "Move wing.bresilla.com's data to ${domain}";
      before = [ "container@work.service" ];
      requiredBy = [ "container@work.service" ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.coreutils ];
      script = ''
        old=/var/lib/nixos-containers/wing/var/lib/wing
        new=/var/lib/nixos-containers/work/var/lib/work
        [ -f "$old/wing.db" ] && [ ! -e "$new/work.db" ] || exit 0
        install -d -m 0755 /var/lib/nixos-containers/work/var/lib
        cp -a "$old" "$new"
        for f in "$new"/wing.db*; do mv "$f" "$new/work.db''${f#"$new"/wing.db}"; done
      '';
    };

    containers.work = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      config = {
        imports = [ ./. ];
        bresilla.services.work = {
          inherit domain;
          # What a new site starts with: the templates work ships, and the skills repository.
          seed = { templates = "${termworks.work.packages.${pkgs.stdenv.hostPlatform.system}.work}/share/work/templates"; skills = "https://git.bresilla.com/bresilla/skills.git"; };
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
