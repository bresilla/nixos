{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.server2.status;
  domain = "status.bresilla.com";
  hostAddress = "10.231.8.1";
  address = "10.231.8.2";
  reports = "/var/lib/status";
  dumpOwner = config.bresilla.server.idBase + 950;
  pki = ../../shared/system/pki;
  caReady = builtins.pathExists (pki + "/bresilla-root.crt");
  collect = pkgs.writeShellApplication {
    name = "status-collect";
    runtimeInputs = with pkgs; [ systemd jq coreutils util-linux openssl findutils gawk gnused gnugrep btrfs-progs smartmontools sqlite curl ];
    text = builtins.readFile ../../services/status/collect.sh;
  };
  certs = [
    "vault.bresilla.com=10.231.5.2:443"
    "cert.bresilla.com=10.231.6.2:8443"
    "net.bresilla.com=10.20.0.1:443"
    "${domain}=${address}:443"
    "id.bresilla.com=id.bresilla.com:443"
    "git.bresilla.com=git.bresilla.com:443"
    "cache.bresilla.com=cache.bresilla.com:443"
    "build.bresilla.com=build.bresilla.com:443"
    "storage.bresilla.com=storage.bresilla.com:443"
    "search.bresilla.com=search.bresilla.com:443"
    "work.bresilla.com=10.231.11.2:443"
  ];
  roots = [ "bresilla-root=${pki}/bresilla-root.crt" "bresilla-intermediate=${pki}/bresilla-intermediate.crt" ];
  fetchFrom = url: file: ''
    if curl -sf --max-time 30 ${url} -o ${reports}/${file}.new && jq -e .at ${reports}/${file}.new > /dev/null; then
      chmod 0644 ${reports}/${file}.new && mv ${reports}/${file}.new ${reports}/${file}
    fi
    rm -f ${reports}/${file}.new
  '';
  fetch = name: fetchFrom "http://nest.link:9101/${name}" name;
  history = pkgs.writeText "status-history.jq" ''
    def by(k; v): map({(k): v}) | add // {};
    {at: now | floor,
     shares: ($ns.live // [] | by(.share; .total)),
     snapshots: ($ns.snapshots // [] | by(.share; .exclusive)),
     disks: ((($h.disks // []) | by("hive:" + .target; .used)) + (($n.disks // []) | by("nest:" + .target; .used))),
     cache: ($h.cache_stats.caches // [] | by(.name; .size)),
     chunks: ([$h.cache_stats.chunks // [] | .[] | select(.state == "V") | .size] | add // 0),
     nix: {hive: $h.nix_store.size, nest: $n.nix_store.size},
     containers: ($hs.container_disk // [] | by(.name; .size))}
  '';
in {
  options.bresilla.server2.status.enable = lib.mkEnableOption "status.bresilla.com (services2 Bun+CLI)";

  config = lib.mkIf cfg.enable {
    assertions = [{
      assertion = !config.bresilla.server.status.enable;
      message = "Enable either bresilla.server.status or bresilla.server2.status, not both.";
    }];

    bresilla.server.containers = [ "status" ];
    bresilla.server.overlay.sites.${domain} = "${address}:443";
    networking.nat = { enable = true; internalInterfaces = [ "ve-status" ]; };
    bresilla.server.containerNet.status = { host = hostAddress; local = address; };
    systemd.tmpfiles.rules = [ "d ${reports} 0755 root root -" "d /var/lib/dump 0755 ${toString dumpOwner} ${toString dumpOwner} -" ];

    systemd.services.status-collect = {
      description = "Write hive's report and fetch nest's, for ${domain}";
      serviceConfig = { Type = "oneshot"; Nice = 10; TimeoutStartSec = "3min"; };
      environment = {
        CERTS = toString certs;
        ROOTS = lib.optionalString caReady (toString roots);
        CACHE_DB = "/var/lib/nixos-containers/cache/var/lib/atticd/server.db";
        CACHE_MACHINE = "cache";
        PINS_URL = "https://cache.bresilla.com/-/pins";
        BTRFS_MOUNTS = "/ /var/lib/nixos-containers";
      };
      path = [ pkgs.curl pkgs.jq pkgs.coreutils ];
      script = ''
        install -d -m 0755 ${reports}
        ${lib.getExe collect} ${reports}/hive.json certs disks raid smart btrfs_errors nix_store cache_stats pins
        ${fetch "nest.json"}
      '';
    };
    systemd.timers.status-collect = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnBootSec = "1min"; OnUnitActiveSec = "5min"; };
    };

    systemd.services.status-live = {
      description = "Write hive's live state and fetch nest's, for ${domain}";
      serviceConfig = { Type = "oneshot"; Nice = 5; TimeoutStartSec = "25s"; LogLevelMax = "notice"; };
      path = [ pkgs.curl pkgs.jq pkgs.coreutils ];
      script = ''
        install -d -m 0755 ${reports}
        ${lib.getExe collect} ${reports}/hive-live.json failed containers container_stats timers inner_timers vitals
        ${fetch "nest-live.json"}
      '';
    };
    systemd.timers.status-live = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnBootSec = "30s"; OnUnitActiveSec = "30s"; AccuracySec = "1s"; };
    };

    systemd.services.status-sizes = {
      description = "Measure disk use for ${domain} and keep its history";
      after = [ "status-collect.service" ];
      serviceConfig = { Type = "oneshot"; Nice = 19; IOSchedulingClass = "idle"; TimeoutStartSec = "30min"; };
      path = [ pkgs.curl pkgs.jq pkgs.coreutils ];
      script = ''
        ${lib.getExe collect} ${reports}/hive-sizes.json container_disk
        ${fetch "nest-sizes.json"}
        r=${reports}
        read_or() { [ -s "$1" ] && cat "$1" || echo '{}'; }
        jq -cn --argjson h "$(read_or $r/hive.json)" --argjson n "$(read_or $r/nest.json)" \
          --argjson hs "$(read_or $r/hive-sizes.json)" --argjson ns "$(read_or $r/nest-sizes.json | jq '.shares_du // {}')" \
          -f ${history} >> $r/history.jsonl
        cutoff=$(( $(date +%s) - 90 * 86400 ))
        jq -c --argjson c "$cutoff" 'select(.at > $c)' $r/history.jsonl > $r/history.new && chmod 0644 $r/history.new && mv $r/history.new $r/history.jsonl
      '';
    };
    systemd.timers.status-sizes = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnBootSec = "15min"; OnCalendar = "*:20"; };
    };

    containers.status = {
      autoStart = true;
      extraFlags = [ "--private-users-ownership=auto" ];
      privateNetwork = true;
      bindMounts.${reports} = { hostPath = reports; isReadOnly = true; };
      bindMounts."/var/lib/dump" = { hostPath = "/var/lib/dump"; isReadOnly = false; };
      config = {
        imports = [ ./. ];
        bresilla.services2.status = {
          inherit domain;
          login = {
            issuer = "https://id.bresilla.com/oauth2/openid/status";
            client = "status";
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
