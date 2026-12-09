# Container-side git-mirror sync and probe units (bare git + refs/forge/meta).
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.gitea.mirror;
  reposDir = "/srv/gitea/repositories";
  configDir = "/var/lib/git-mirror-config";
  state = "/var/lib/git-mirror";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./common.ts ./mirror.ts ];
  };
  knownHosts = pkgs.writeText "git-mirror-known-hosts" (lib.concatLines cfg.knownHosts);
  common = {
    REPOSITORIES = reposDir;
    GIT_REPOS_DIR = reposDir;
    GIT_STATE_DIR = "${reposDir}/.forge";
    MIRROR_CONFIG = configDir;
    MIRROR_STATE = state;
    KNOWN_HOSTS = "${knownHosts}";
  };
  confined = {
    NoNewPrivileges = true;
    PrivateTmp = true;
    PrivateDevices = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectControlGroups = true;
    RestrictSUIDSGID = true;
    LockPersonality = true;
    CapabilityBoundingSet = "";
    SystemCallArchitectures = "native";
  };
  runner = what: {
    description = if what == "sync" then "Mirror git repositories" else "Probe mirror targets";
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    unitConfig.StartLimitIntervalSec = 0;
    path = [ pkgs.gitMinimal pkgs.openssh ];
    environment = common // {
      SSH_AUTH_SOCK = cfg.agentSocket;
    };
    serviceConfig = confined // {
      Type = "oneshot";
      User = "git-mirror";
      Group = "git-mirror";
      SupplementaryGroups = [ "git" "git-mirror-agent" ];
      ExecStart = "${pkgs.util-linux}/bin/flock -x ${state}/.lock-${what} ${pkgs.bun}/bin/bun ${src}/mirror.ts ${what}";
      StateDirectory = "git-mirror";
      StateDirectoryMode = "0755";
      RuntimeDirectory = "git-mirror-${what}";
      RuntimeDirectoryMode = "0700";
      ReadWritePaths = [ configDir reposDir ];
      TimeoutStartSec = "1h";
      RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
      UMask = "0002";
    };
  };
in {
  options.bresilla.services.gitea.mirror = {
    enable = lib.mkEnableOption "mirroring public repositories to and from remote git hosts";
    agentSocket = lib.mkOption {
      type = lib.types.str;
      default = "/run/git-mirror-agent/agent.sock";
    };
    uid = lib.mkOption {
      type = lib.types.int;
      default = 3010;
    };
    knownHosts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
        "github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg="
        "github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk="
      ];
    };
    knownHostsFile = lib.mkOption {
      type = lib.types.str;
      internal = true;
      readOnly = true;
      default = "${knownHosts}";
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.git-mirror = { uid = cfg.uid; group = "git-mirror"; isSystemUser = true; };
    users.groups.git-mirror.gid = cfg.uid;
    users.groups.git-mirror-agent.gid = cfg.uid + 1;
    users.users.git-mirror-ui = { uid = cfg.uid + 2; group = "git-mirror"; isSystemUser = true; };

    systemd.tmpfiles.rules = [
      "d ${configDir} 2770 git-mirror-ui git-mirror -"
      "d ${configDir}/links 2770 git-mirror-ui git-mirror -"
      "d ${configDir}/owners 2770 git-mirror-ui git-mirror -"
      "d ${configDir}/spool 2770 git-mirror-ui git-mirror -"
      "d ${configDir}/spool/probe 2770 git-mirror-ui git-mirror -"
      "d ${configDir}/spool/sync 2770 git-mirror-ui git-mirror -"
    ];

    systemd.services.git-mirror = runner "sync";
    systemd.services.git-mirror-probe = runner "probe";
    systemd.timers.git-mirror = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "*:*:0/30"; AccuracySec = "1s"; };
    };
    systemd.paths.git-mirror = {
      wantedBy = [ "paths.target" ];
      pathConfig.DirectoryNotEmpty = "${configDir}/spool/sync";
    };
    systemd.paths.git-mirror-probe = {
      wantedBy = [ "paths.target" ];
      pathConfig.DirectoryNotEmpty = "${configDir}/spool/probe";
    };
  };
}
