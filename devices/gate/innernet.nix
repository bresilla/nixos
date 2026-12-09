{ config, lib, pkgs, ... }:
let
  address = "10.231.7.2";
  pki = ../../shared/system/pki;
  callFilter = map (c: "--system-call-filter=~${c}") [
    "@obsolete" "@cpu-emulation" "@debug" "@swap" "@raw-io" "@reboot" "@module"
    "bpf" "userfaultfd" "keyctl" "add_key" "request_key"
  ];
in {
  networking.nat = {
    enable = true;
    externalInterface = "eth0";
    internalInterfaces = [ "ve-innernet" ];
    forwardPorts = [{ proto = "udp"; sourcePort = 42793; destination = "${address}:42793"; }];
  };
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
        iifname "ve-innernet" ct state established,related accept
        iifname "ve-innernet" drop
      }
      chain forward {
        type filter hook forward priority filter; policy accept;
        iifname "ve-innernet" ct state established,related accept
        iifname "ve-innernet" meta nfproto ipv6 drop
        iifname "ve-innernet" ip daddr @private4 drop
        oifname "ve-innernet" ct state established,related accept
        oifname "ve-innernet" ct status dnat accept
        oifname "ve-innernet" drop
      }
    '';
  };
  systemd.services."container@innernet" = {
    unitConfig.ConditionPathExists = [
      "!/var/lib/innernet-gate/hold"
      "/var/lib/nixos-containers/innernet/etc/innernet-server/skynet0.conf"
      "/var/lib/nixos-containers/innernet/var/lib/innernet-server/skynet0.db"
    ];
    serviceConfig = {
      MemoryMax = "512M";
      TasksMax = 256;
      RestrictAddressFamilies = [ "AF_UNIX" "AF_NETLINK" "AF_INET" "AF_INET6" ];
    };
  };
  containers.innernet = {
    autoStart = true;
    privateNetwork = true;
    privateUsers = 524288;
    extraFlags = [
      "--private-users-ownership=auto"
      "--drop-capability=CAP_NET_RAW,CAP_MKNOD,CAP_AUDIT_CONTROL"
      "--no-new-privileges=yes"
      "--tmpfs=/nix/var/nix/db"
    ] ++ callFilter;
    hostAddress = "10.231.7.1";
    localAddress = address;
    config = { lib, pkgs, ... }: {
      imports = [ ../../services/net ];
      bresilla.services.net = {
        networks.skynet0 = {
          cidr = "10.20.0.0/16";
          endpoint = "gate.bresilla.com:42793";
          port = 42793;
        };
        domain = "net.bresilla.com";
        login = {
          issuer = "https://id.bresilla.com/oauth2/openid/net";
          client = "net";
          envFile = "/var/lib/oidc/proxy.env";
          adminClaim = "net_role";
        };
        ca = {
          name = "cert.bresilla.com";
          address = "10.20.1.1";
          directory = "https://cert.bresilla.com:8443/acme/acme/directory";
          root = pki + "/bresilla-root.crt";
        };
        backup.recipients = import ../../shared/users/recipients.nix;
      };
      systemd.services.innernet-skynet0-init.enable = false;
      systemd.services.net-backup-skynet0 = {
        wantedBy = [ "multi-user.target" ];
        after = [ "innernet-server-skynet0.service" ];
      };
      networking.firewall.extraInputRules = ''iifname "skynet0" ip saddr 10.20.1.1 ip daddr 10.20.0.1 tcp dport 8180 accept'';
      services.caddy.virtualHosts."http://:8180".extraConfig = ''
        root * /var/lib/net-export
        file_server
      '';
      systemd.services.net-backup-skynet0.postStart = ''
        install -d -m 0755 /var/lib/net-export/skynet0
        for f in server db; do
          install -m 0644 "/var/lib/net-backup/skynet0/$f.age" "/var/lib/net-export/skynet0/$f.age.new"
          mv -T "/var/lib/net-export/skynet0/$f.age.new" "/var/lib/net-export/skynet0/$f.age"
        done
        umask 077
        ${pkgs.age}/bin/age ${lib.escapeShellArgs (lib.concatMap (r: [ "-r" r ]) (import ../../shared/users/recipients.nix))} \
          -o /var/lib/net-export/skynet0/oidc.age.new /var/lib/oidc/proxy.env
        chmod 0644 /var/lib/net-export/skynet0/oidc.age.new
        mv -T /var/lib/net-export/skynet0/oidc.age.new /var/lib/net-export/skynet0/oidc.age
      '';
    };
  };
}
