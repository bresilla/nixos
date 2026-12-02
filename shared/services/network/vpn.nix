{
  config,
  lib,
  pkgs,
  ...
}:
let
  netbird = config.bresilla.services.netbird;
  tailscale = config.bresilla.services.tailscale;
  zerotier = config.bresilla.services.zerotier;
  wireguard = config.bresilla.services.wireguard;
  vpn = config.bresilla.services.vpnClients;
  innernet = config.bresilla.services.innernet;
  relayPorts = { hive = 42795; core = 42796; };
  host = config.networking.hostName;
  relayed = builtins.hasAttr host relayPorts;
  recipients = lib.escapeShellArgs (lib.concatMap (r: [ "-r" r ]) (import ../../users/recipients.nix));
  # What the NixOS firewall opens globally and on netbird0, as nft set elements.
  fw = config.networking.firewall;
  nb = fw.interfaces.netbird0 or { };
  elements = ports: ranges:
    lib.concatStringsSep ", " (map toString (lib.unique ports)
      ++ map (r: "${toString r.from}-${toString r.to}") ranges);
  guard = {
    tcp = elements (fw.allowedTCPPorts ++ nb.allowedTCPPorts or [ ])
      (fw.allowedTCPPortRanges ++ nb.allowedTCPPortRanges or [ ]);
    udp = elements (fw.allowedUDPPorts ++ nb.allowedUDPPorts or [ ])
      (fw.allowedUDPPortRanges ++ nb.allowedUDPPortRanges or [ ]);
  };
in
{
  options.bresilla.services.netbird = {
    enable = lib.mkEnableOption "NetBird VPN client" // {
      default = true;
    };

    routingFeatures = lib.mkOption {
      type = lib.types.enum [
        "none"
        "client"
        "server"
        "both"
      ];
      default = "none";
      description = "NetBird routing feature mode.";
    };
  };

  options.bresilla.services.tailscale = {
    enable = lib.mkEnableOption "Tailscale mesh VPN" // {
      default = true;
    };
  };

  options.bresilla.services.zerotier = {
    enable = lib.mkEnableOption "ZeroTier network client" // {
      default = true;
    };
  };

  options.bresilla.services.wireguard = {
    enable = lib.mkEnableOption "WireGuard support" // {
      default = true;
    };
  };

  options.bresilla.services.innernet = {
    enable = lib.mkEnableOption "Innernet networks coordinated on Gate" // {
      default = true;
    };
    networks = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "skynet0" ];
      description = "Networks joined once their invitation is installed; each is its own interface of that name.";
    };
  };

  options.bresilla.services.vpnClients = {
    mullvad = {
      enable = lib.mkEnableOption "Mullvad VPN runtime support";
      autostart = lib.mkEnableOption "Mullvad VPN daemon boot autostart";
      gui.enable = lib.mkEnableOption "Mullvad VPN GUI package";
      excludeWrapper.enable = lib.mkEnableOption "mullvad-exclude setuid wrapper";
    };
  };

  config = lib.mkMerge [
    (lib.mkIf netbird.enable {
      services.netbird = {
        enable = true;
        useRoutingFeatures = netbird.routingFeatures;
        clients.default = {
          interface = "netbird0";
          config.DisableDNS = true;
        };
      };

      # NetBird puts an accept for its interface at the top of every input chain, the
      # NixOS firewall's included. Before input, this drops what that firewall does not
      # open globally or on netbird0, for this machine only (routed traffic passes).
      networking.nftables.tables.netbird-guard = {
        family = "inet";
        content = ''
          chain prerouting {
            type filter hook prerouting priority mangle + 10; policy accept;
            iifname != "netbird0" return
            ${lib.optionalString (config.networking.firewall.checkReversePath != false) "fib daddr type != local return"}
            ct state established,related accept
            meta l4proto { icmp, ipv6-icmp } accept
            ${lib.optionalString (guard.tcp != [ ]) "tcp dport { ${guard.tcp} } accept"}
            ${lib.optionalString (guard.udp != [ ]) "udp dport { ${guard.udp} } accept"}
            drop
          }
        '';
      };
    })

    (lib.mkIf tailscale.enable {
      services.tailscale = {
        enable = true;
        interfaceName = "tailscale0";
        # Its default netfilter rules drop all 100.64.0.0/10 traffic not on
        # tailscale0, which includes NetBird; NixOS's firewall decides instead.
        extraSetFlags = [ "--netfilter-mode=nodivert" ];
      };
      # Not trusted as a whole either: only what a machine opens on tailscale0.
    })

    # Joined networks and the node identity stay in /var/lib/zerotier-one.
    (lib.mkIf zerotier.enable {
      services.zerotierone.enable = true;
    })

    # A network comes up only once `sudo innernet install --default-name --no-write-hosts
    # <invitation>` has written /etc/innernet/<network>.conf; until then nothing runs.
    (lib.mkIf innernet.enable {
      environment.systemPackages = [ pkgs.innernet ];
      systemd.services = lib.listToAttrs (map (net: let
        migrated = net == "skynet0";
        throughGate = migrated && relayed;
        endpoint = "gate.bresilla.com:42793";
        file = "/etc/innernet/${net}.conf";
      in {
        name = "innernet-${net}";
        value = {
          description = "innernet network ${net}";
          after = [ "network-online.target" "nss-lookup.target" ] ++ lib.optional throughGate "wireguard-gate0.target";
          requires = lib.optional throughGate "wireguard-gate0.target";
          wants = [ "network-online.target" "nss-lookup.target" ];
          wantedBy = [ "multi-user.target" ];
          unitConfig.ConditionPathExists = file;
          path = with pkgs; [ age age-plugin-yubikey ];
          preStart = lib.mkIf migrated ''
            set -eu
            umask 077
            file=${file}
            work=$(mktemp "${file}.XXXXXX")
            trap 'rm -f "$work"' EXIT
            ${pkgs.gnused}/bin/sed -E \
              -e 's|^external-endpoint = .*|external-endpoint = "${endpoint}"|' \
              ${lib.optionalString throughGate ''-e '/^listen-port = /d' -e '/^\[interface\]$/a listen-port = ${toString relayPorts.${host}}' ''} \
              "$file" > "$work"
            ${pkgs.gnugrep}/bin/grep -Fxq 'external-endpoint = "${endpoint}"' "$work"
            ${lib.optionalString throughGate ''${pkgs.gnugrep}/bin/grep -Fxq 'listen-port = ${toString relayPorts.${host}}' "$work"''}
            if ! ${pkgs.diffutils}/bin/cmp -s "$work" "$file"; then
              if ${pkgs.iproute2}/bin/ip link show ${net} >/dev/null 2>&1; then
                ${pkgs.innernet}/bin/innernet down ${net}
              fi
              mv -T "$work" "$file"
            fi
            cache=/var/lib/innernet/${net}.json
            if test -s "$cache"; then
              tmp=$(mktemp "$cache.XXXXXX")
              trap 'rm -f "$work" "$tmp"' EXIT
              ${pkgs.jq}/bin/jq '
                .peers |= map(
                  if .name == "innernet-server" then .endpoint="gate.bresilla.com:42793" | .candidates=[]
                  elif .name == "hive" then .endpoint="gate.bresilla.com:42795" | .candidates=[]
                  elif .name == "core" then .endpoint="gate.bresilla.com:42796" | .candidates=[]
                  else . end)
              ' "$cache" > "$tmp"
              mv -T "$tmp" "$cache"
            fi
            dst=/var/lib/innernet-gopass
            install -d -m 0755 "$dst"
            age ${recipients} -o "$dst/${net}.age.new" "$file"
            chmod 0644 "$dst/${net}.age.new"
            mv -T "$dst/${net}.age.new" "$dst/${net}.age"
          '';
          serviceConfig = {
            # /etc/hosts belongs to NixOS; names come from shared/system/hosts.nix.
            ExecStart = "${pkgs.innernet}/bin/innernet up ${net} --daemon --interval 60 --no-write-hosts ${lib.optionalString throughGate "--no-nat-traversal --exclude-nat-candidates 0.0.0.0/0 --exclude-nat-candidates ::/0"}";
            Restart = "always";
            RestartSec = 10;
          };
        };
      }) innernet.networks);
      # Its interfaces are innernet's alone.
      networking.networkmanager.unmanaged = map (net: "interface-name:${net}") innernet.networks;
      # Not trusted as a whole: peers reach only what a machine opens on these.
    })

    (lib.mkIf wireguard.enable {
      networking.wireguard.enable = true;
    })

    (lib.mkIf vpn.mullvad.enable {
      services.mullvad-vpn = {
        enable = true;
        package = if vpn.mullvad.gui.enable then pkgs.mullvad-vpn else pkgs.mullvad;
        enableEarlyBootBlocking = false;
        enableExcludeWrapper = vpn.mullvad.excludeWrapper.enable;
      };

      systemd.services.mullvad-daemon.wantedBy = lib.mkIf (!vpn.mullvad.autostart) (lib.mkForce [ ]);
    })
  ];
}
