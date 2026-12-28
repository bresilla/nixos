{
  config,
  lib,
  pkgs,
  termworks,
  ...
}:
let
  cfg = config.bresilla.services.knot;
  knot = termworks.knot.packages.${pkgs.stdenv.hostPlatform.system}.default;
  relayEnv = "/etc/knot-relay/env";
  relayCloak = "/var/lib/knot-relay/cloak.key";

  relayInitLua = pkgs.writeText "knot-relay-init.lua" ''
    local knot = require("knot")
    knot.node.name = "${config.networking.hostName}"
    knot.node.role = "relay"
    knot.stealth = true
    knot.public_stun = false
  '';

  applyRelayFw = pkgs.writeShellScript "knot-relay-fw-apply" ''
    set -euo pipefail
    [ -r "${relayEnv}" ] || exit 0
    set -a
    . "${relayEnv}"
    set +a
    PORT="''${KNOT_RELAY_PORT:-}"
    case "$PORT" in
      ""|*[!0-9]*) echo "knot-relay: invalid KNOT_RELAY_PORT in ${relayEnv}" >&2; exit 1 ;;
    esac
    if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
      echo "knot-relay: KNOT_RELAY_PORT out of range: $PORT" >&2
      exit 1
    fi
    ${pkgs.nftables}/bin/nft add element inet nixos-fw temp-ports "{ udp . $PORT }"
    ${pkgs.nftables}/bin/nft -f - <<EOF
table inet knot_relay
flush table inet knot_relay
table inet knot_relay {
  set flood_sources {
    type ipv4_addr
    size 65535
    flags dynamic, timeout
    timeout 60s
  }
  chain input {
    type filter hook input priority -10; policy accept;
    meta nfproto ipv6 udp dport $PORT counter drop
    udp dport $PORT udp length < 49 counter drop
    udp dport $PORT update @flood_sources { ip saddr limit rate over 2000/second burst 4000 packets } counter drop
    udp dport $PORT limit rate over 50000/second burst 100000 packets counter drop
  }
}
EOF
  '';

  removeRelayFw = pkgs.writeShellScript "knot-relay-fw-remove" ''
    set -eu
    if [ -r "${relayEnv}" ]; then
      set -a
      . "${relayEnv}"
      set +a
      PORT="''${KNOT_RELAY_PORT:-}"
      case "$PORT" in
        ""|*[!0-9]*) ;;
        *) ${pkgs.nftables}/bin/nft delete element inet nixos-fw temp-ports "{ udp . $PORT }" 2>/dev/null || true ;;
      esac
    fi
    ${pkgs.nftables}/bin/nft delete table inet knot_relay 2>/dev/null || true
  '';
in
{
  options.bresilla.services.knot = {
    enable = lib.mkEnableOption "the knot PQ QUIC mesh user daemon" // {
      default = !cfg.relay.enable;
    };

    relay.enable = lib.mkEnableOption "the locked-down knot blind relay (reads port from /etc/knot-relay/env)";
  };

  config = lib.mkIf (knot != null) (lib.mkMerge [
    (lib.mkIf cfg.enable {
      users.users.${config.bresilla.user.name}.linger = true;

      systemd.user.services.knot = {
        description = "knot PQ QUIC mesh daemon";
        documentation = [ "https://github.com/bresilla/knot" ];
        wants = [ "network-online.target" ];
        after = [ "network-online.target" ];
        wantedBy = [ "default.target" ];
        environment.PATH = lib.mkForce (lib.concatStringsSep ":" [
          "/run/wrappers/bin"
          "%h/.local/bin"
          "%h/.nix-profile/bin"
          "%h/.local/state/nix/profile/bin"
          "/etc/profiles/per-user/${config.bresilla.user.name}/bin"
          "/nix/var/nix/profiles/default/bin"
          "/run/current-system/sw/bin"
        ]);
        serviceConfig = {
          Type = "simple";
          EnvironmentFile = "-%h/.config/knot/env";
          ExecStart = "${knot}/bin/knot n run --userspace";
          Restart = "on-failure";
          RestartSec = 3;
          LimitNOFILE = 8192;
        };
      };
    })

    (lib.mkIf cfg.relay.enable {
      users.groups.knot-relay = { };
      users.users.knot-relay = {
        isSystemUser = true;
        group = "knot-relay";
        home = "/var/lib/knot-relay";
      };

      systemd.services.nftables.serviceConfig = {
        ExecStartPost = lib.mkAfter [ "${applyRelayFw}" ];
        ExecReload = lib.mkAfter [ "${applyRelayFw}" ];
      };

      systemd.services.knot-relay-firewall = {
        description = "knot blind relay dynamic nftables rules";
        after = [ "nftables.service" ];
        partOf = [ "nftables.service" ];
        before = [ "knot-relay.service" ];
        wantedBy = [ "multi-user.target" ];
        unitConfig.ConditionPathExists = relayEnv;
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${applyRelayFw}";
          ExecStop = "${removeRelayFw}";
        };
      };

      systemd.services.knot-relay = {
        description = "knot blind PQ QUIC mesh relay";
        documentation = [ "https://github.com/bresilla/knot" ];
        wants = [ "network-online.target" "knot-relay-firewall.service" ];
        after = [ "network-online.target" "knot-relay-firewall.service" ];
        wantedBy = [ "multi-user.target" ];
        unitConfig.ConditionPathExists = [ relayEnv relayCloak ];
        serviceConfig = {
          Type = "simple";
          User = "knot-relay";
          Group = "knot-relay";
          StateDirectory = "knot-relay";
          StateDirectoryMode = "0700";
          RuntimeDirectory = "knot-relay";
          RuntimeDirectoryMode = "0700";
          Environment = [
            "KNOT_STATE_DIR=/var/lib/knot-relay"
            "KNOT_RUNTIME_DIR=/run/knot-relay"
            "KNOT_CONFIG_DIR=/etc/knot-relay"
            "KNOT_DATA_DIR=/var/lib/knot-relay/data"
          ];
          EnvironmentFile = relayEnv;
          ExecStart = "${knot}/bin/knot n run --userspace --relay --config ${relayInitLua} --listen 0.0.0.0:\${KNOT_RELAY_PORT}";
          Restart = "on-failure";
          RestartSec = 3;

          NoNewPrivileges = true;
          CapabilityBoundingSet = "";
          AmbientCapabilities = "";
          LockPersonality = true;
          MemoryDenyWriteExecute = true;
          RestrictRealtime = true;
          RestrictSUIDSGID = true;
          RestrictNamespaces = true;
          RestrictAddressFamilies = [ "AF_INET" "AF_UNIX" ];
          SystemCallArchitectures = "native";
          SystemCallErrorNumber = "EPERM";
          SystemCallFilter = [
            "@system-service"
            "~@privileged @resources @mount @reboot @swap @module @raw-io @debug @clock @cpu-emulation @obsolete"
          ];

          PrivateTmp = true;
          PrivateDevices = true;
          ProtectSystem = "strict";
          ProtectHome = true;
          ProtectKernelTunables = true;
          ProtectKernelModules = true;
          ProtectKernelLogs = true;
          ProtectControlGroups = true;
          ProtectProc = "invisible";
          ProcSubset = "pid";
          ProtectClock = true;
          ProtectHostname = true;
          UMask = "0077";

          MemoryMax = "256M";
          TasksMax = 64;
          LimitNOFILE = 4096;
        };
      };
    })
  ]);
}
