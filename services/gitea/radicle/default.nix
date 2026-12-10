# Container-side Radicle node, identity, and backup units (synced by veco).
{ config, lib, pkgs, ... }:

let
  cfg = config.bresilla.services.gitea.radicle;
  identity = "/var/lib/radicle-identity";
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
  package = pkgs.radicle-node.overrideAttrs (previous: {
    checkFlags = previous.checkFlags ++ [
      "--skip=commands::patch::rad_patch_merge_unauthorized_branch"
    ];
  });
in {
  options.bresilla.services.gitea.radicle = {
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

    users.users.radicle.extraGroups = [ "git" ];

    systemd.services.radicle-node.serviceConfig = {
      UMask = lib.mkForce "0002";
      ExecStartPre = lib.mkAfter [
        "+${pkgs.writeShellScript "radicle-share-perms" ''
          set -euo pipefail
          install -d -m 2775 -o radicle -g git /var/lib/radicle /var/lib/radicle/storage /var/lib/radicle/node
          chgrp -R git /var/lib/radicle/storage /var/lib/radicle/node 2>/dev/null || true
          chmod -R g+rwX /var/lib/radicle/storage /var/lib/radicle/node 2>/dev/null || true
        ''}"
      ];
    };

    systemd.tmpfiles.rules = lib.mkBefore [
      "d /var/lib/radicle 2775 radicle git -"
      "d ${userHomes} 0700 radicle radicle -"
    ];
  }
  {
    systemd.services = lib.mapAttrs' (name: u: lib.nameValuePair "radicle-node@${name}" {
      description = "Radicle node of ${name}";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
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
    systemd.services.radicle-backup = lib.mkIf (cfg.backup.directory != null) {
      description = "Back up Radicle's state and keys";
      path = [ pkgs.gnutar pkgs.zstd pkgs.age pkgs.age-plugin-yubikey pkgs.coreutils pkgs.findutils ];
      serviceConfig = {
        Type = "oneshot";
        User = "git";
        Group = "git";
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
          dirs="radicle"
          [ -d /var/lib/radicle-users ] && dirs="$dirs radicle-users"
          tar -C /var/lib --exclude='radicle-users/*/keys' -cf - $dirs \
            | zstd -q -T0 > "$out/radicle-state.tar.zst"
          ${lib.optionalString (cfg.backup.recipients != [ ]) ''
            cd /var/lib
            # shellcheck disable=SC2046
            tar -cf - radicle-identity $(find radicle-users -mindepth 2 -maxdepth 2 -name keys 2>/dev/null) | zstd -q \
              | age ${lib.concatMapStringsSep " " (r: "-r ${lib.escapeShellArg r}") cfg.backup.recipients} \
              > "$out/radicle-keys.tar.zst.age"
          ''}
          chown -R git:git "$out"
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
  } ]);
}
