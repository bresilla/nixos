{ config, lib, pkgs, ... }:
let
  host = config.networking.hostName;
  peers = {
    gate = { ip = "10.232.0.1"; key = "NEMxf4Atkm/1Bg+32TidQ0eojGJ+7st3WRUAYRPFMTU="; };
    hive = { ip = "10.232.0.2"; key = "IxY8w2FX58lGMPdHeXPaZb8lm8H5vH/U6PxfJikMuR8="; port = 42795; };
    core = { ip = "10.232.0.3"; key = "mYQUD6LqaGHb0ejr2Ikie8YTA6ajhrQ7ge3SrDgcLww="; port = 42796; };
  };
  self = peers.${host};
  isGate = host == "gate";
  keyFile = "/var/lib/wireguard/gate0.key";
  inbox = "${config.users.users.${config.bresilla.user.name}.home}/.cache/innernet-gate/gate0.age";
  ip = "${pkgs.iproute2}/bin/ip";
  port = toString self.port;
in {
  config = lib.mkIf (builtins.hasAttr host peers) (lib.mkMerge [
    {
      networking.networkmanager.unmanaged = [ "interface-name:gate0" ];
      networking.wireguard.interfaces.gate0 = {
        ips = [ "${self.ip}/32" ];
        privateKeyFile = keyFile;
        allowedIPsAsRoutes = isGate;
        preSetup = ''
          if ! test -s ${keyFile}; then
            umask 077
            install -d -m 0700 /var/lib/wireguard
            ${pkgs.age}/bin/age -d -i /etc/ssh/ssh_host_ed25519_key ${inbox} > ${keyFile}.new
            test "$(${pkgs.wireguard-tools}/bin/wg pubkey < ${keyFile}.new)" = '${self.key}'
            mv -T ${keyFile}.new ${keyFile}
          fi
        '';
        peers = if isGate then map (name: {
          inherit name;
          publicKey = peers.${name}.key;
          allowedIPs = [ "${peers.${name}.ip}/32" ] ++ lib.optional (name == "hive") "10.231.6.2/32";
        }) [ "hive" "core" ] else [{
          name = "gate";
          publicKey = peers.gate.key;
          endpoint = "179.67.215.154:42800";
          persistentKeepalive = 25;
          allowedIPs = [ "0.0.0.0/0" ];
        }];
      };
    }
    (lib.mkIf isGate {
      networking.wireguard.interfaces.gate0.listenPort = 42800;
      networking.firewall.allowedUDPPorts = [ 42800 ];
      boot.kernel.sysctl."net.ipv4.ip_forward" = 1;
      networking.nftables.tables.gate-relay = {
        family = "ip";
        content = ''
          chain ingress {
            type nat hook prerouting priority dstnat - 1; policy accept;
            iifname "gate0" ip daddr 179.67.215.154 udp dport 42793 dnat to 10.231.7.2:42793
            iifname { "eth0", "gate0" } ip daddr 179.67.215.154 udp dport 42795 dnat to 10.232.0.2:42795
            iifname { "eth0", "gate0" } ip daddr 179.67.215.154 udp dport 42796 dnat to 10.232.0.3:42796
          }
          chain egress {
            type nat hook postrouting priority srcnat - 1; policy accept;
            oifname "eth0" ip saddr 10.232.0.2 udp sport 42795 snat to 179.67.215.154:42795
            oifname "eth0" ip saddr 10.232.0.3 udp sport 42796 snat to 179.67.215.154:42796
            iifname "gate0" oifname "gate0" ct status dnat masquerade
          }
          chain forward {
            type filter hook forward priority filter; policy accept;
            ct state established,related accept
            iifname "gate0" ip saddr 10.232.0.2 udp sport 42795 accept
            iifname "gate0" ip saddr 10.232.0.3 udp sport 42796 accept
            iifname "gate0" ip saddr { 10.232.0.2, 10.231.6.2 } ip daddr 10.231.7.2 tcp dport 443 accept
            iifname "gate0" ip saddr 10.232.0.2 ip daddr 10.231.7.2 tcp dport 8180 accept
            iifname "gate0" drop
          }
        '';
      };
    })
    (lib.mkIf (!isGate) {
      systemd.network.config.networkConfig.ManageForeignRoutingPolicyRules = false;
      systemd.services.skynet0-peer-endpoint = {
        description = "Publish Gate as ${host}'s Innernet endpoint";
        wantedBy = [ "multi-user.target" ];
        requires = [ "innernet-skynet0.service" ];
        after = [ "innernet-skynet0.service" ];
        partOf = [ "innernet-skynet0.service" ];
        unitConfig.ConditionPathExists = "/etc/innernet/skynet0.conf";
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          Restart = "on-failure";
          RestartSec = 10;
          ExecStart = "${pkgs.innernet}/bin/innernet override-endpoint --yes --endpoint gate.bresilla.com:${port} skynet0";
        };
      };
      networking.wireguard.interfaces.gate0 = {
        postSetup = ''
          ${ip} route replace 10.232.0.1/32 dev gate0
          ${ip} route replace 10.231.7.2/32 dev gate0
          ${ip} route replace default dev gate0 src ${self.ip} table ${port}
          ${ip} rule add priority 70 ipproto udp sport ${port} table ${port}
        '';
        postShutdown = "${ip} rule del priority 70 ipproto udp sport ${port} table ${port} || true";
      };
      networking.firewall.extraReversePathFilterRules = ''iifname "gate0" udp dport ${port} accept'';
      networking.firewall.interfaces.gate0.allowedUDPPorts = [ self.port ];
      networking.nftables.tables.innernet-egress = {
        family = "inet";
        content = ''
          chain output {
            type filter hook output priority filter; policy accept;
            udp sport ${port} oifname != "gate0" drop
          }
          chain postrouting {
            type nat hook postrouting priority srcnat - 1; policy accept;
            oifname "gate0" udp sport ${port} snat ip to ${self.ip}
          }
        '';
      };
    })
  ]);
}
