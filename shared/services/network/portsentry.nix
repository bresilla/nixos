{
  config,
  lib,
  pkgs,
  utils,
  bresilla,
  ...
}:
let
  cfg = config.bresilla.services.portsentry;
  pkg = bresilla.portsentry or (throw "portsentry is not cached yet; build and publish packages#portsentry first");

  ignoreFile = pkgs.writeText "portsentry.ignore" (
    lib.concatStringsSep "\n" cfg.ignoreHosts + "\n"
  );

  configFile = pkgs.writeText "portsentry.conf" (
    lib.concatStringsSep "\n" (
      [
        ''IGNORE_FILE="${ignoreFile}"''
        ''HISTORY_FILE="/var/log/portsentry/portsentry.log"''
        ''BLOCK_TCP="0"''
        ''BLOCK_UDP="0"''
        ''RESOLVE_HOST="0"''
        ''SCAN_TRIGGER="${toString cfg.scanTrigger}"''
      ]
      ++ lib.optional (cfg.tcpPorts != [ ]) ''TCP_PORTS="${lib.concatStringsSep "," cfg.tcpPorts}"''
      ++ lib.optional (cfg.udpPorts != [ ]) ''UDP_PORTS="${lib.concatStringsSep "," cfg.udpPorts}"''
    )
    + "\n"
  );

  capabilities = [
    "CAP_NET_RAW"
    "CAP_NET_BIND_SERVICE"
  ];
in
{
  options.bresilla.services.portsentry = {
    enable = lib.mkEnableOption "the PortSentry port scan detector";

    interface = lib.mkOption {
      type = lib.types.str;
      default = "ALL_NLO";
      description = "Interface to monitor (ALL, ALL_NLO, or a specific interface name).";
    };

    tcpPorts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "1-1813" "3306" "3389" "5432" "5900" "6379" "8080" "8443" ];
      description = "TCP ports or ranges to monitor; ports bound by local services are skipped automatically.";
    };

    udpPorts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "7" "9" "13" "19" "111" "389" "513" "517-518" ];
      description = "UDP ports or ranges to monitor; ports bound by local services are skipped automatically.";
    };

    ignoreHosts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "127.0.0.1/32" "::1/128" "100.64.0.0/10" "10.99.0.0/24" ];
      description = "IP addresses or CIDRs never alerted on.";
    };

    scanTrigger = lib.mkOption {
      type = lib.types.int;
      default = 0;
      description = "Number of probes tolerated before alerting (0 reacts immediately).";
    };

    fail2ban = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Add a fail2ban jail banning scanners across all ports when fail2ban is enabled.";
      };
      bantime = lib.mkOption {
        type = lib.types.str;
        default = "24h";
        description = "Ban duration for detected port scanners.";
      };
      findtime = lib.mkOption {
        type = lib.types.str;
        default = "10m";
        description = "Window for counting scan alerts.";
      };
      maxretry = lib.mkOption {
        type = lib.types.ints.positive;
        default = 1;
        description = "Alerts required before banning the source address.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.tcpPorts != [ ] || cfg.udpPorts != [ ];
        message = "bresilla.services.portsentry: set tcpPorts and/or udpPorts.";
      }
    ];

    environment.systemPackages = [ pkg ];

    systemd.services.portsentry = {
      description = "PortSentry port scan detector";
      documentation = [ "man:portsentry(8)" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];

      serviceConfig = {
        Type = "simple";
        ExecStart = utils.escapeSystemdExecArgs [
          "${pkg}/bin/portsentry"
          "--stealth"
          "-m"
          "pcap"
          "-i"
          cfg.interface
          "-l"
          "syslog"
          "-c"
          configFile
        ];
        Restart = "on-failure";
        RestartSec = 1;

        AmbientCapabilities = capabilities;
        CapabilityBoundingSet = capabilities;
        RuntimeDirectory = "portsentry";
        RuntimeDirectoryMode = "0750";
        LogsDirectory = "portsentry";
        LogsDirectoryMode = "0750";

        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectClock = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectHostname = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" "AF_PACKET" "AF_NETLINK" ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" ];
        UMask = "0027";
      };
    };

    services.fail2ban.jails.portsentry = lib.mkIf (cfg.fail2ban.enable && config.services.fail2ban.enable) {
      filter = {
        Definition = {
          failregex = ''^.*Scan from: \[<HOST>\].*ignored: \[false\] triggered: \[true\]'';
          ignoreregex = "";
        };
      };
      settings = {
        backend = "systemd";
        journalmatch = "_SYSTEMD_UNIT=portsentry.service";
        banaction = config.services.fail2ban.banaction-allports;
        maxretry = cfg.fail2ban.maxretry;
        findtime = cfg.fail2ban.findtime;
        bantime = cfg.fail2ban.bantime;
      };
    };
  };
}
