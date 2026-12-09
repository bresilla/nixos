# Host-side TPM SSH agent serving git-mirror via a Unix socket.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services2.gitMirrorAgent;
  socket = "${cfg.socketDir}/agent.sock";
in {
  options.bresilla.services2.gitMirrorAgent = {
    enable = lib.mkEnableOption "TPM SSH agent for git-mirror (services2)";
    keyDir = lib.mkOption {
      type = lib.types.strMatching "/var/lib/[A-Za-z0-9._-]+";
      default = "/var/lib/git-mirror";
    };
    socketDir = lib.mkOption {
      type = lib.types.str;
      default = "/run/git-mirror-agent";
    };
    gid = lib.mkOption {
      type = lib.types.int;
    };
  };

  config = lib.mkIf cfg.enable {
    security.tpm2.enable = true;
    users.users.git-mirror-agent = { isSystemUser = true; group = "git-mirror-agent"; };
    users.groups.git-mirror-agent = { };
    users.groups.git-mirror-socket.gid = cfg.gid;
    systemd.tmpfiles.rules = [ "d ${cfg.socketDir} 0750 git-mirror-agent git-mirror-socket -" ];

    systemd.services.git-mirror-agent = {
      description = "SSH agent of the git mirror (key in the TPM)";
      wantedBy = [ "multi-user.target" ];
      environment.HOME = cfg.keyDir;
      serviceConfig = {
        User = "git-mirror-agent";
        Group = "git-mirror-socket";
        SupplementaryGroups = [ "tss" ];
        StateDirectory = lib.removePrefix "/var/lib/" cfg.keyDir;
        StateDirectoryMode = "0700";
        ExecStartPre = "${pkgs.coreutils}/bin/rm -f ${socket}";
        ExecStart = "${pkgs.ssh-tpm-agent}/bin/ssh-tpm-agent -l ${socket} --key-dir ${cfg.keyDir}";
        Restart = "always";
        RestartSec = 5;
        UMask = "0007";
        DevicePolicy = "closed";
        DeviceAllow = [ "/dev/tpmrm0 rw" ];
        ReadWritePaths = [ cfg.socketDir ];
        PrivateNetwork = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectProc = "invisible";
        ProtectClock = true;
        ProtectHostname = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        NoNewPrivileges = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" ];
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        SystemCallFilter = [ "@system-service" "~@privileged" ];
      };
    };
  };
}
