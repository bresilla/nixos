{ config, lib, pkgs, ... }:
let
  address = "10.231.7.2";
  pki = ../../shared/system/pki;
in {
  networking.nat = {
    enable = true;
    externalInterface = "eth0";
    internalInterfaces = [ "ve-innernet" ];
    forwardPorts = [{ proto = "udp"; sourcePort = 42793; destination = "${address}:42793"; }];
  };
  systemd.services."container@innernet".unitConfig.ConditionPathExists = [
    "!/var/lib/innernet-gate/hold"
    "/var/lib/nixos-containers/innernet/etc/innernet-server/skynet0.conf"
    "/var/lib/nixos-containers/innernet/var/lib/innernet-server/skynet0.db"
  ];
  containers.innernet = {
    autoStart = true;
    privateNetwork = true;
    privateUsers = 524288;
    extraFlags = [ "--private-users-ownership=auto" ];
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
        checkers = [ "10.231.6.2" "10.232.0.2" ];
        ca = {
          name = "cert.bresilla.com";
          address = "10.231.6.2";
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
      networking.firewall.extraInputRules = ''iifname "eth0" ip saddr 10.232.0.2 tcp dport 8180 accept'';
      services.caddy.virtualHosts."http://${address}:8180".extraConfig = ''
        bind ${address}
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
