{ config, lib, pkgs, ... }:
let
  mount = config.bresilla.server.storage.mount;
in {
  options.bresilla.server.net.enable = lib.mkEnableOption "mirror Gate's encrypted Innernet backups to Nest";
  config = lib.mkIf config.bresilla.server.net.enable {
    bresilla.server.shares.net = "net";
    systemd.services.net-backup-copy-skynet0 = {
      description = "Mirror Gate's encrypted Innernet backups to Nest";
      wants = [ "innernet-skynet0.service" ];
      after = [ "innernet-skynet0.service" ];
      unitConfig.RequiresMountsFor = [ "${mount}/net" ];
      serviceConfig = { Type = "oneshot"; UMask = "0077"; };
      path = with pkgs; [ curl coreutils findutils gnugrep ];
      script = ''
        dst=/var/lib/net-backup/skynet0
        install -d -m 0755 "$dst"
        for file in server db; do
          curl --fail --silent --show-error --noproxy '*' --max-time 20 \
            "http://10.20.0.1:8180/skynet0/$file.age" -o "$dst/$file.age.new"
          grep -aFxq -m1 'age-encryption.org/v1' "$dst/$file.age.new"
          chmod 0644 "$dst/$file.age.new"
          mv -T "$dst/$file.age.new" "$dst/$file.age"
        done
        day=${mount}/net/data/skynet0/$(date -u +%F)
        install -d -m 0700 "${mount}/net/config/skynet0" "$day"
        install -m 0600 "$dst/server.age" "${mount}/net/config/skynet0/server.age"
        install -m 0600 "$dst/db.age" "$day/db.age"
        find "${mount}/net/data/skynet0" -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
      '';
    };
    systemd.timers.net-backup-copy-skynet0 = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "hourly"; Persistent = true; };
    };
  };
}
