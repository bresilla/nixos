# Container-side Radicle node, repository sync, bridge, and backup units.
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services2.gitea.radicle;
  gitea = config.services.gitea;
  identity = "/var/lib/radicle-identity";
  state = "/var/lib/radicle-sync";
  bot = "/var/lib/radicle-bot";
  userHomes = "/var/lib/radicle-users";
  json = pkgs.formats.json { };
  keyInstall = pkgs.writeShellScript "radicle-key-install" ''
    set -euo pipefail
    export PATH=${lib.makeBinPath [ pkgs.openssh pkgs.coreutils ]}
    key=$1 home=$2 from=''${3:-}
    pub() { ssh-keygen -y -f "$1" | cut -d' ' -f1,2; }
    if [ -n "$from" ] && [ ! -s "$from" ]; then
      echo "warning: $from is missing, the node keeps its key" >&2
    elif [ -n "$from" ] && { [ ! -s "$key" ] || [ "$(pub "$from")" != "$(pub "$key")" ]; }; then
      if [ -s "$key" ]; then
        mkdir -p "$(dirname "$key")/retired"
        mv "$key" "$(dirname "$key")/retired/$(date +%s)"
      fi
      install -m 0600 "$from" "$key"
      rm -f "$home/node/fingerprint"
      echo "node key imported from $from"
    fi
    if [ ! -s "$key" ]; then
      rm -f "$key.new" "$key.new.pub"
      ssh-keygen -q -t ed25519 -N "" -C "" -f "$key.new"
      mv "$key.new" "$key"
      rm -f "$key.new.pub"
    fi
    pub "$key" > "$key.pub.new"
    chmod 0644 "$key.pub.new"
    mv "$key.pub.new" "$key.pub"
  '';
  userConfig = name: json.generate "radicle-${name}.json"
    (lib.recursiveUpdate config.services.radicle.settings { node.alias = name; });
  nodes = json.generate "radicle-nodes.json" ([ { user = cfg.user; home = ""; recovery = cfg.recovery; } ]
    ++ lib.mapAttrsToList (name: u: { user = name; home = "${userHomes}/${name}"; inherit (u) recovery; }) cfg.users);
  giteaCli = "${gitea.package}/bin/gitea --config ${gitea.customDir}/conf/app.ini";
  package = pkgs.radicle-node.overrideAttrs (previous: {
    checkFlags = previous.checkFlags ++ [
      "--skip=commands::patch::rad_patch_merge_unauthorized_branch"
    ];
  });
  radicleJob = pkgs.radicle-job.override { radicle-node = package; };
in {
  options.bresilla.services2.gitea.radicle = {
    enable = lib.mkEnableOption "publishing public repositories on Radicle";
    alias = lib.mkOption { type = lib.types.str; };
    network = lib.mkOption { type = lib.types.enum [ "main" "test" ]; default = "main"; };
    externalAddress = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    hideNodes = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; };
    optOut = lib.mkOption { type = lib.types.str; default = "no-radicle"; };
    user = lib.mkOption {
      type = lib.types.strMatching "[A-Za-z0-9._-]+";
      default = cfg.alias;
      defaultText = lib.literalExpression "alias";
    };
    identityFrom = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    recovery = lib.mkOption {
      type = lib.types.listOf (lib.types.strMatching "did:key:z6Mk[1-9A-HJ-NP-Za-km-z]+");
      default = [ ];
    };
    users = lib.mkOption {
      default = { };
      type = lib.types.attrsOf (lib.types.submodule {
        options = {
          identityFrom = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
          recovery = lib.mkOption {
            type = lib.types.listOf (lib.types.strMatching "did:key:z6Mk[1-9A-HJ-NP-Za-km-z]+");
            default = [ ];
          };
        };
      });
    };
    backup = {
      directory = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
      recipients = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; };
    };
    bridge = {
      enable = lib.mkEnableOption "issues, patches and pull requests both ways";
      bot = lib.mkOption { type = lib.types.str; default = "radicle"; };
      ci = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    };
    package = lib.mkOption {
      type = lib.types.package;
      internal = true;
      readOnly = true;
      default = package;
    };
  };

  config = lib.mkIf cfg.enable (lib.mkMerge [ {
    nixpkgs.config.permittedInsecurePackages = [ "radicle-node-1.10.3" ];

    services.radicle = {
      enable = true;
      inherit package;
      publicKey = "${identity}/radicle.pub";
      privateKey = "${identity}/radicle";
      node.listenAddress = if cfg.externalAddress == null then "127.0.0.1" else "0.0.0.0";
      node.openFirewall = cfg.externalAddress != null;
      settings.node = {
        inherit (cfg) alias network;
        externalAddresses = lib.optional (cfg.externalAddress != null) cfg.externalAddress;
        seedingPolicy.default = "block";
      };
    };

    systemd.services.radicle-identity = {
      description = "Radicle node identity";
      before = [ "radicle-node.service" ];
      requiredBy = [ "radicle-node.service" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        StateDirectory = "radicle-identity";
        StateDirectoryMode = "0700";
        UMask = "0077";
        ExecStart = "${keyInstall} ${identity}/radicle /var/lib/radicle ${lib.optionalString (cfg.identityFrom != null) (lib.escapeShellArg cfg.identityFrom)}";
      };
    };

    users.users.radicle.extraGroups = [ gitea.group ];

    systemd.tmpfiles.rules = [
      "d ${userHomes} 0700 radicle radicle -"
      "d ${state} 0755 radicle radicle -"
      "d ${state}/settings 2775 radicle radicle -"
      "d ${state}/users 2775 radicle radicle -"
    ];
  }
  {
    systemd.services = lib.mapAttrs' (name: u: lib.nameValuePair "radicle-node@${name}" {
      description = "Radicle node of ${name}";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      before = [ "radicle-sync.service" ];
      wantedBy = [ "multi-user.target" "radicle-sync.service" ];
      environment = { RAD_HOME = "${userHomes}/${name}"; HOME = "${userHomes}/${name}"; RUST_LOG = "info"; };
      path = [ pkgs.gitMinimal ];
      serviceConfig = {
        User = "radicle";
        Group = "radicle";
        ExecStartPre = "+${pkgs.writeShellScript "radicle-home-${name}" ''
          set -euo pipefail
          home=${userHomes}/${name}
          install -d -m 0700 -o radicle -g radicle "$home" "$home/keys"
          ${keyInstall} "$home/keys/radicle" "$home" ${lib.optionalString (u.identityFrom != null) (lib.escapeShellArg u.identityFrom)}
          chown -R radicle:radicle "$home/keys"
          ln -sfn ${userConfig name} "$home/config.json"
        ''}";
        ExecStart = "${package}/bin/radicle-node --force";
        Restart = "on-failure";
        RestartSec = "30";
        StateDirectory = "radicle-users/${name}";
        StateDirectoryMode = "0700";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
        LockPersonality = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        UMask = "0077";
      };
    }) cfg.users;
  }
  {
    systemd.services.radicle-sync = {
      description = "Publish gitea's public repositories on Radicle";
      requires = [ "radicle-node.service" ] ++ lib.optional cfg.bridge.enable "radicle-bot.service";
      after = [ "radicle-node.service" "gitea.service" ] ++ lib.optional cfg.bridge.enable "radicle-bot.service";
      path = [ package pkgs.gitMinimal pkgs.openssh pkgs.sqlite pkgs.jq pkgs.coreutils pkgs.findutils pkgs.gawk pkgs.gnugrep ]
        ++ lib.optional cfg.bridge.enable pkgs.python3
        ++ lib.optional (cfg.bridge.enable && cfg.bridge.ci != null) radicleJob;
      environment = {
        DATABASE = gitea.database.path;
        REPOSITORIES = gitea.repositoryRoot;
        RADICLE = config.services.radicle.settings.node.alias;
        RAD_STATE = "/var/lib/radicle";
        RAD_CONFIG = "${config.services.radicle.configFile}";
        SYNC_STATE = state;
        OPT_OUT = cfg.optOut;
        HIDE_NODES = toString cfg.hideNodes;
        ORIGIN = "https://${config.bresilla.services2.gitea.domain}";
        NODES = "${nodes}";
      } // lib.optionalAttrs cfg.bridge.enable {
        BRIDGE = "${./bridge.py}";
        GITEA_URL = "http://127.0.0.1:3000";
        BOT = cfg.bridge.bot;
      } // lib.optionalAttrs (cfg.bridge.enable && cfg.bridge.ci != null) {
        CI_URL = cfg.bridge.ci;
      };
      serviceConfig = {
        Type = "oneshot";
        User = "radicle";
        Group = "radicle";
        SupplementaryGroups = [ gitea.group ];
        LoadCredential = [ "key:${identity}/radicle" ] ++ lib.optional cfg.bridge.enable "token:${bot}/token";
        StateDirectory = "radicle-sync";
        StateDirectoryMode = "0755";
        RuntimeDirectory = "radicle-sync";
        RuntimeDirectoryMode = "0700";
        ReadWritePaths = [ "/var/lib/radicle" "-${userHomes}" ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
        LockPersonality = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        UMask = "0022";
      };
      script = builtins.readFile ./sync.sh;
    };
    systemd.timers.radicle-sync = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "*:*:0/30"; AccuracySec = "1s"; };
    };

    systemd.services.radicle-backup = lib.mkIf (cfg.backup.directory != null) {
      description = "Back up Radicle's state and keys";
      path = [ pkgs.gnutar pkgs.zstd pkgs.age pkgs.age-plugin-yubikey pkgs.coreutils pkgs.findutils ];
      serviceConfig = {
        Type = "oneshot";
        User = gitea.user;
        Group = gitea.group;
        RuntimeDirectory = "radicle-backup";
        RuntimeDirectoryMode = "0700";
        ReadWritePaths = [ cfg.backup.directory ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        UMask = "0077";
        ExecStartPre = "+${pkgs.writeShellScript "radicle-backup-pack" ''
          set -euo pipefail
          export PATH=${lib.makeBinPath [ pkgs.gnutar pkgs.zstd pkgs.age pkgs.age-plugin-yubikey pkgs.coreutils pkgs.findutils ]}
          out=/run/radicle-backup
          tar -C /var/lib --exclude='radicle-users/*/keys' -cf - radicle radicle-sync radicle-users \
            | zstd -q -T0 > "$out/radicle-state.tar.zst"
          ${lib.optionalString (cfg.backup.recipients != [ ]) ''
            cd /var/lib
            # shellcheck disable=SC2046
            tar -cf - radicle-identity $(find radicle-users -mindepth 2 -maxdepth 2 -name keys) | zstd -q \
              | age ${lib.concatMapStringsSep " " (r: "-r ${lib.escapeShellArg r}") cfg.backup.recipients} \
              > "$out/radicle-keys.tar.zst.age"
          ''}
          chown -R ${gitea.user}:${gitea.group} "$out"
        ''}";
      };
      script = ''
        dir=${cfg.backup.directory}/$(date +%F)
        mkdir -p "$dir"
        cp /run/radicle-backup/* "$dir/"
      '';
    };
    systemd.timers.radicle-backup = lib.mkIf (cfg.backup.directory != null) {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnCalendar = "*-*-* 03:30"; Persistent = true; };
    };

    systemd.services.radicle-bot = lib.mkIf cfg.bridge.enable {
      description = "Gitea account of the Radicle bridge";
      after = [ "gitea.service" ];
      requires = [ "gitea.service" ];
      environment.GITEA_WORK_DIR = gitea.stateDir;
      path = [ pkgs.gawk pkgs.gnugrep pkgs.coreutils ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = gitea.user;
        Group = gitea.group;
        StateDirectory = "radicle-bot";
        StateDirectoryMode = "0700";
        ReadWritePaths = [ gitea.stateDir (dirOf gitea.database.path) ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        PrivateNetwork = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" ];
        LockPersonality = true;
        CapabilityBoundingSet = "";
        SystemCallArchitectures = "native";
        UMask = "0077";
      };
      script = ''
        token=${bot}/token
        [ -s "$token" ] && exit 0
        if ! ${giteaCli} admin user list | awk 'NR > 1 { print tolower($2) }' | grep -qxF ${lib.toLower cfg.bridge.bot}; then
          ${giteaCli} admin user create --username ${cfg.bridge.bot} --random-password --admin \
            --email ${cfg.bridge.bot}@noreply.${config.bresilla.services2.gitea.domain} --must-change-password=false >/dev/null
        fi
        ${giteaCli} admin user generate-access-token --username ${cfg.bridge.bot} --raw \
          --token-name "radicle-bridge-$(date +%s)" --scopes public-only,write:repository,write:issue > "$token.new"
        mv "$token.new" "$token"
      '';
    };
  } ]);
}
