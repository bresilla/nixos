# Host side of the container boundary: the containers share this kernel, so it
# exposes as little as possible to them.
{ config, lib, pkgs, ... }:
let
  ciInnernet = (import ../../shared/ci-builder/hive.nix).innernet;
  lama = (lib.importJSON ../../devices/lama/device.json).netbird;
  tron = (lib.importJSON ../../devices/tron/device.json).netbird;
  ciNetbirdBuilders = "{ ${tron}, ${lama} }";
  # Memory and task ceilings per container, so neither can starve the server; only
  # for the containers its enabled services run.
  limits = lib.filterAttrs (name: _: lib.elem name config.bresilla.server.containers) {
    gitea = { MemoryMax = "3G"; TasksMax = 2048; };
    cache = { MemoryMax = "8G"; TasksMax = 4096; };
    ci = { MemoryMax = "14G"; TasksMax = 8192; };
    id = { MemoryMax = "1G"; TasksMax = 512; };
    s3 = { MemoryMax = "4G"; TasksMax = 4096; };
    vault = { MemoryMax = "1G"; TasksMax = 512; };
    innernet = { MemoryMax = "512M"; TasksMax = 256; };
    ca = { MemoryMax = "512M"; TasksMax = 256; };
    status = { MemoryMax = "512M"; TasksMax = 256; };
    search = { MemoryMax = "1G"; TasksMax = 512; };
    work = { MemoryMax = "512M"; TasksMax = 256; };
  };
  names = lib.attrNames limits;
  # Containers that run their own Nix daemon, for CI: a persistent writable store
  # over their store view, kept across restarts so queued publications survive.
  ownNix = [ "ci" ];
  ownNixFlags = name: [
    "--overlay=/var/lib/nixos-containers/${name}.store/lower:/var/lib/nixos-containers/${name}.store/upper:/nix/store"
    "--bind-ro=/var/lib/nixos-containers/${name}.store/reg:/var/lib/container-store"
    "--bind=/var/lib/nixos-containers/${name}.store/db:/var/lib/container-nix/db"
    "--bind=/var/lib/nixos-containers/${name}.store/gcroots:/var/lib/container-nix/gcroots"
    "--tmpfs=/nix/var/nix/daemon-socket"
    "--tmpfs=/nix/var/nix/gcroots"
  ];
  # Inside such a container: bind persistent db/gcroots over the shadowed tmpfs,
  # prune stale entries after host upgrades, and send builds to builders.
  ownNixConfig = { config, pkgs, ... }: {
    systemd.services.container-nix-mounts = {
      description = "Bind persistent Nix db and gcroots";
      unitConfig.DefaultDependencies = false;
      after = [ "local-fs-pre.target" ];
      before = [ "local-fs.target" "systemd-tmpfiles-setup.service" "store-register.service" ];
      wantedBy = [ "local-fs.target" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
      };
      script = ''
        for pair in "db:/nix/var/nix/db" "gcroots:/nix/var/nix/gcroots"; do
          src="/var/lib/container-nix/''${pair%%:*}"
          dst="''${pair#*:}"
          if [ "$(${pkgs.coreutils}/bin/stat -c '%d:%i' "$dst")" != "$(${pkgs.coreutils}/bin/stat -c '%d:%i' "$src")" ]; then
            ${pkgs.util-linux}/bin/mount --bind "$src" "$dst"
          fi
        done
      '';
    };
    systemd.services.store-register = {
      description = "Register the container's own paths in its store";
      unitConfig.DefaultDependencies = false;
      requires = [ "container-nix-mounts.service" ];
      after = [ "local-fs.target" "container-nix-mounts.service" ];
      before = [ "nix-daemon.socket" "nix-daemon.service" "sockets.target" ];
      wantedBy = [ "sockets.target" ];
      serviceConfig.Type = "oneshot";
      script = ''
        db=/nix/var/nix/db/db.sqlite
        if [ -s "$db" ]; then
          missing=$(${pkgs.coreutils}/bin/mktemp /nix/var/nix/db/.missing.XXXXXX)
          ${pkgs.sqlite}/bin/sqlite3 "$db" "SELECT path FROM ValidPaths;" | while IFS= read -r p; do
            [ -e "$p" ] || [ -L "$p" ] || printf '%s\n' "$p"
          done > "$missing"
          if [ -s "$missing" ]; then
            ${pkgs.sqlite}/bin/sqlite3 "$db" <<SQL
        PRAGMA foreign_keys = OFF;
        CREATE TEMP TABLE gone(path TEXT PRIMARY KEY);
        .import $missing gone
        CREATE TEMP TABLE doomed(id INTEGER PRIMARY KEY);
        WITH RECURSIVE d(id) AS (
          SELECT v.id FROM ValidPaths v JOIN gone g ON v.path = g.path
          UNION
          SELECT r.referrer FROM Refs r JOIN d ON r.reference = d.id
        )
        INSERT OR IGNORE INTO doomed SELECT id FROM d;
        DELETE FROM Refs WHERE referrer IN (SELECT id FROM doomed) OR reference IN (SELECT id FROM doomed);
        DELETE FROM DerivationOutputs WHERE drv IN (SELECT id FROM doomed);
        DELETE FROM ValidPaths WHERE id IN (SELECT id FROM doomed);
        SQL
          fi
          ${pkgs.coreutils}/bin/rm -f "$missing"
        fi
        ${config.nix.package}/bin/nix-store --load-db < /var/lib/container-store/registration
      '';
    };
    systemd.services.builder-key = {
      description = "Key this container signs in to builders with";
      wantedBy = [ "multi-user.target" ];
      serviceConfig.Type = "oneshot";
      script = ''
        mkdir -p /var/lib/ci
        [ -e /var/lib/ci/builder_ed25519 ] || ${pkgs.openssh}/bin/ssh-keygen -q -t ed25519 -N "" \
          -C "${config.networking.hostName}-ci-builder" -f /var/lib/ci/builder_ed25519
      '';
    };
    # Its own daemon writes the store; files from hive's show as nobody here,
    # which logrotate refuses (the journal keeps the logs).
    boot.nixStoreMountOpts = [ "nodev" "nosuid" ];
    services.logrotate.enable = false;
    nix.gc = {
      automatic = true;
      dates = "daily";
      options = "--delete-older-than 3d";
    };
    nix.settings = {
      max-jobs = 0;
      builders = lib.mkForce "@/var/lib/cast/machines";
      builders-use-substitutes = true;
      experimental-features = [ "nix-command" "flakes" ];
    };
    environment.systemPackages = [
      (pkgs.writeShellApplication {
        name = "ci-builders-test";
        runtimeInputs = [ config.nix.package pkgs.bubblewrap pkgs.coreutils pkgs.gawk pkgs.systemd ];
        text = builtins.readFile ./ci-builders-test.sh;
        # The derivation is Nix, single-quoted on purpose.
        excludeShellChecks = [ "SC2016" ];
      })
    ];
  };
  # Kernel calls no service here uses that keep showing up in privilege escalations.
  callFilter = map (c: "--system-call-filter=~${c}") [
    "@obsolete" "@cpu-emulation" "@debug" "@swap" "@raw-io" "@reboot" "@module"
    "bpf" "userfaultfd" "keyctl" "add_key" "request_key"
  ];
  # Each container sees only its own closure as /nix/store, filled by its own
  # unit before the container's namespace exists.
  storeSync = pkgs.writeShellApplication {
    name = "container-store";
    runtimeInputs = [ pkgs.systemd config.nix.package pkgs.coreutils pkgs.gnugrep pkgs.util-linux ];
    text = builtins.readFile ./container-store.sh;
  };
  nets = config.bresilla.server.containerNet;
  ip = "${pkgs.iproute2}/bin/ip";
  # Hive sets both ends of the link once the container runs, so the container
  # itself never needs network control.
  linkUp = name: net: ''
    pid=$(${pkgs.systemd}/bin/machinectl show ${name} -p Leader --value)
    inside() { ${pkgs.util-linux}/bin/nsenter -t "$pid" -n ${ip} "$@"; }
    inside link set host0 name eth0
    inside link set eth0 up
    inside addr add ${net.local} dev eth0
    inside route add ${net.host} dev eth0
    inside route add default via ${net.host}
    ${ip} link set ve-${name} up
    ${ip} addr replace ${net.host}/32 dev ve-${name}
    ${ip} route replace ${net.local}/32 dev ve-${name}
  '';
in {
  options.bresilla.server.containers = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = "The containers the enabled services run; each service adds its own.";
  };
  options.bresilla.server.uplink = lib.mkOption {
    type = lib.types.str;
    description = "The server's interface to the internet, which the containers are NATed through.";
  };
  options.bresilla.server.storage = {
    host = lib.mkOption { type = lib.types.str; description = "The storage machine serving the shares over NFS."; };
    root = lib.mkOption { type = lib.types.str; default = "/data"; description = "Where its exports sit."; };
    mount = lib.mkOption { type = lib.types.str; default = "/mnt/nest"; description = "Where they are mounted here."; };
  };
  options.bresilla.server.shares = lib.mkOption {
    type = lib.types.attrsOf lib.types.str;
    default = { };
    description = "Each mount point under storage.mount and the export it mounts.";
  };
  options.bresilla.server.idBase = lib.mkOption {
    type = lib.types.int;
    default = 524288;
    description = "Host uid of every container's root; uid n inside is idBase + n here and on nest's shares.";
  };
  options.bresilla.server.containerNet = lib.mkOption {
    description = "Each container's link to the server: the server's address and the container's.";
    default = { };
    type = lib.types.attrsOf (lib.types.submodule {
      options.host = lib.mkOption { type = lib.types.str; };
      options.local = lib.mkOption { type = lib.types.str; };
      options.netAdmin = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Keeps network control over the container's own namespace, for a VPN server inside.";
      };
      options.lanUdpPorts = lib.mkOption {
        type = lib.types.listOf lib.types.port;
        default = [ ];
        description = "UDP ports the container may answer the LAN from, for a VPN server's peers there.";
      };
    });
  };

  config = {
    systemd.network.networks = lib.mapAttrs' (name: net: lib.nameValuePair "79-hive-${name}" {
      matchConfig = { Name = "ve-${name}"; Kind = "veth"; };
      linkConfig.RequiredForOnline = "no";
      address = [ "0.0.0.0/28" "${net.host}/32" ];
      networkConfig = {
        LinkLocalAddressing = "yes";
        DHCPServer = true;
        IPMasquerade = "both";
        LLDP = true;
        EmitLLDP = "customer-bridge";
        IPv6AcceptRA = false;
        IPv6SendRA = true;
        KeepConfiguration = "static";
      };
      dhcpServerConfig = { PersistLeases = "runtime"; LocalLeaseDomain = "_dhcp"; };
      routes = [{ Destination = "${net.local}/32"; Scope = "link"; }];
    }) nets;
    assertions = [{
      assertion = lib.all (n: lib.elem n names) config.bresilla.server.containers;
      message = "every container needs its limits in services/boundary, which also confine it";
    }];
    fileSystems = let s = config.bresilla.server.storage; in lib.mapAttrs' (path: export:
      lib.nameValuePair "${s.mount}/${path}" {
        device = "${s.host}:${s.root}/${export}";
        fsType = "nfs4";
        options = [ "_netdev" "nofail" "noatime" ];
      }) config.bresilla.server.shares;
    networking.nat.externalInterface = lib.mkIf (config.bresilla.server.containers != [ ]) config.bresilla.server.uplink;
    # Capabilities no service inside needs, and no gaining privileges through setuid.
    containers = lib.mapAttrs (name: _: {
      privateUsers = config.bresilla.server.idBase;
      # Nothing in a container hands its static nameservers to resolvconf.
      config = { config, ... }: {
        imports = lib.optional (lib.elem name ownNix) ownNixConfig;
        networking.resolvconf.extraConfig = "name_servers='${toString config.networking.nameservers}'";
        security.pki.certificateFiles = lib.optional (builtins.pathExists ../../shared/system/pki/bresilla-root.crt) ../../shared/system/pki/bresilla-root.crt;
      };
      extraFlags = [
        "--drop-capability=CAP_NET_RAW,CAP_MKNOD,CAP_AUDIT_CONTROL"
        "--no-new-privileges=yes"
        # Hive's store database would still list every path hive has.
        "--tmpfs=/nix/var/nix/db"
      ] ++ callFilter ++ lib.optionals (lib.elem name ownNix) (ownNixFlags name) ++ lib.optionals (nets ? ${name}) [
        # Without addresses the module asks for no veth pair; nspawn makes it directly.
        "--network-veth"
      ] ++ lib.optionals (nets ? ${name} && !nets.${name}.netAdmin) [
        "--drop-capability=CAP_NET_ADMIN"
      ];
    }) limits;
    systemd.services = lib.concatMapAttrs (name: cfg: {
      # Only the socket families the services inside use.
      "container@${name}" = {
        serviceConfig = cfg // {
          BindReadOnlyPaths = [ "/nix/var/nix/container-stores/${name}:/nix/store" ];
          RestrictAddressFamilies = [ "AF_UNIX" "AF_NETLINK" "AF_INET" "AF_INET6" ];
        };
        postStart = lib.mkIf (nets ? ${name}) (lib.mkAfter (linkUp name nets.${name}));
        requires = [ "container-store-${name}.service" ];
        after = [ "container-store-${name}.service" ];
      };
      "container-store-${name}" = {
        description = "Store view of container '${name}'";
        environment = { INSTANCE = name; } // lib.optionalAttrs (lib.elem name ownNix) { OWN_NIX = "1"; };
        serviceConfig = {
          Type = "oneshot";
          PrivateMounts = true;
          EnvironmentFile = "/etc/nixos-containers/${name}.conf";
          ExecStart = "${storeSync}/bin/container-store";
        };
      };
    }) limits // {
      # A switch skips containers that gave up after failing; a fixed config brings
      # them back. Store views of removed containers go.
      containers-up = {
        description = "Start containers that gave up";
        wantedBy = [ "multi-user.target" ];
        after = map (n: "container@${n}.service") names;
        restartTriggers = [ storeSync ] ++ map (n: config.environment.etc."nixos-containers/${n}.conf".text) names;
        serviceConfig.Type = "oneshot";
        script = lib.concatMapStrings (n: ''
          if systemctl is-failed -q container@${n}; then
            systemctl reset-failed container@${n}
            systemctl start --no-block container@${n}
          fi
        '') names + ''
          for d in /nix/var/nix/container-stores/* /var/lib/nixos-containers/*.store; do
            case " ${toString names} " in *" $(basename "$d" .store) "*) ;; *) while ${pkgs.util-linux}/bin/mountpoint -q "$d/lower"; do ${pkgs.util-linux}/bin/umount "$d/lower"; done; rm -rf "$d" ;; esac
          done
        '';
      };
    };

    # The containers see the daemon socket; their shifted uids may not use it.
    nix.settings.allowed-users = [ "root" "@wheel" ];

    # io_uring is a frequent source of kernel exploits and nothing here uses it.
    boot.kernel.sysctl."kernel.io_uring_disabled" = 2;

    # Rare network protocols load on demand when any process opens their socket.
    boot.blacklistedKernelModules = [
      "6lowpan" "appletalk" "atm" "ax25" "batman_adv" "caif" "hsr" "ieee802154"
      "ieee802154_6lowpan" "kcm" "l2tp_core" "l2tp_eth" "l2tp_ip" "l2tp_ip6"
      "l2tp_netlink" "l2tp_ppp" "lapb" "mac802154" "netrom" "nfc" "openvswitch"
      "phonet" "qrtr" "rds" "rds_tcp" "rose" "rxrpc" "sctp" "smc" "tipc" "x25"
    ];

    # Containers reach the internet only: not hive, the LAN, nest, the VPNs or each other.
    networking.nftables.tables.containers = {
      family = "inet";
      content = ''
        set private4 {
          type ipv4_addr; flags interval
          elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16,
                       172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 240.0.0.0/4 }
        }
        chain input {
          type filter hook input priority filter; policy accept;
          iifname "ve-*" ct state established,related accept
          iifname "ve-*" drop
        }
        chain forward {
          type filter hook forward priority filter; policy accept;
          iifname "ve-*" ct state established,related accept
          iifname "ve-*" meta nfproto ipv6 drop
          # Builders on skynet0 and netbird0; public-IP builders fall through after @private4 drop.
          ${lib.concatMapStrings (n: ''
            iifname "ve-${n}" oifname "${ciInnernet.interface}" ip daddr ${ciInnernet.builders} tcp dport 22 accept
            iifname "ve-${n}" oifname "netbird0" ip daddr ${ciNetbirdBuilders} tcp dport 22 accept
          '') ownNix}
          # CI pushes its results to cache and reads git/cache over HTTPS.
          iifname "ve-ci" ip daddr 10.231.1.2 tcp dport { 443, 8080 } accept
          iifname "ve-ci" ip daddr 10.231.0.2 tcp dport 443 accept
          # Gitea webhooks and Radicle CI bridge call build.bresilla.com.
          iifname "ve-gitea" ip daddr 10.231.2.2 tcp dport 443 accept
          # Work seeds skills from git.bresilla.com.
          iifname "ve-work" ip daddr 10.231.0.2 tcp dport 443 accept
          # OIDC services reach id.bresilla.com directly.
          iifname { "ve-gitea", "ve-cache", "ve-ci", "ve-s3", "ve-vault", "ve-status", "ve-search", "ve-work" } ip daddr 10.231.3.2 tcp dport 443 accept
          # Overlay services ask the CA for certificates; the CA verifies their port 443.
          iifname { "ve-gitea", "ve-cache", "ve-ci", "ve-id", "ve-s3", "ve-vault", "ve-status", "ve-search", "ve-work" } ip daddr 10.231.6.2 tcp dport 8443 accept
          iifname "ve-ca" ip daddr { 10.231.0.2, 10.231.1.2, 10.231.2.2, 10.231.3.2, 10.231.4.2, 10.231.5.2, 10.231.8.2, 10.231.10.2, 10.231.11.2 } tcp dport 443 accept
          iifname "ve-ca" oifname "skynet0" ip daddr 10.20.0.1 tcp dport 443 accept
          # CA needs no internet or other outbound access.
          iifname "ve-ca" drop
          # Search reads gitea's public repositories, work's API, and Ollama on lama.
          iifname "ve-search" ip daddr 10.231.0.2 tcp dport 80 accept
          iifname "ve-search" ip daddr 10.231.11.2 tcp dport 443 accept
          iifname "ve-search" oifname "netbird0" ip daddr ${lama} tcp dport 11434 accept
          # VPN servers answer their peers on the LAN from their own ports.
          ${lib.concatStrings (lib.mapAttrsToList (n: net: lib.optionalString (net.lanUdpPorts != [ ]) ''
            iifname "ve-${n}" udp sport { ${lib.concatMapStringsSep ", " toString net.lanUdpPorts} } accept
          '') nets)}
          iifname "ve-*" ip daddr @private4 drop
          # From outside, only port forwards come in; hive's own proxies are not forwarded.
          oifname "ve-*" ct state established,related accept
          oifname "ve-*" ct status dnat accept
          oifname "ve-*" drop
        }
        chain postrouting {
          type nat hook postrouting priority srcnat; policy accept;
          iifname "ve-search" oifname "netbird0" ip daddr ${lama} tcp dport 11434 masquerade
          iifname "ve-ci" oifname "${ciInnernet.interface}" ip daddr ${ciInnernet.builders} tcp dport 22 snat ip to ${ciInnernet.address}
          iifname "ve-ci" oifname "netbird0" ip daddr ${ciNetbirdBuilders} tcp dport 22 masquerade
          iifname "ve-ca" oifname "skynet0" ip daddr 10.20.0.1 tcp dport 443 snat ip to ${ciInnernet.address}
        }
      '';
    };

    # Read-only report on the containers' boundary, runnable without a password.
    environment.systemPackages = [
      (pkgs.writeShellApplication {
        name = "hive-check";
        runtimeInputs = [ pkgs.systemd pkgs.nixos-container pkgs.coreutils pkgs.gnugrep pkgs.procps pkgs.openssh ];
        text = builtins.readFile ./hive-check.sh;
        # The probe is single-quoted on purpose: it expands inside the container.
        excludeShellChecks = [ "SC2016" ];
      })
      # Restarts a repository's failed CI jobs: `sudo ci-restart <owner>/<name>`.
      (pkgs.writeShellApplication {
        name = "ci-restart";
        runtimeInputs = [ pkgs.systemd pkgs.nixos-container pkgs.coreutils pkgs.gnugrep pkgs.jq ];
        text = builtins.readFile ./ci-restart.sh;
      })
    ];
    security.sudo.extraRules = [{
      groups = [ "wheel" ];
      commands = [{ command = ''/run/current-system/sw/bin/hive-check ""''; options = [ "NOPASSWD" ]; }];
    }];
  };
}
