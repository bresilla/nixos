{ config, lib, pkgs, ... }:
let
  inherit (import ./hive.nix) innernet;
  host = config.networking.hostName;
  user = config.bresilla.user.name;
  hosts = {
    hive = {
      ip = innernet.address;
      cidr = "servers";
      sshKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN3xGC+qqHvYU1jNXX8SVzoiWfxTmH1FouGAmtlnk3ZB";
    };
    tron = {
      ip = "10.20.3.8";
      cidr = "ci";
      sshKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID4Nhv+W7uVPTu7It9ZGeMdJvMuAl/kwoSV5uXqYUBKD";
    };
    lama = {
      ip = "10.20.3.9";
      cidr = "ci";
      sshKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGgmI4oQ23K+d0q97UROsVwjpFivsOR3EkswMASIGR1t";
    };
  };
  stateDir = "/var/lib/ci-innernet-enroll";
  inbox = "${config.users.users.${user}.home}/.cache/ci-innernet-enroll";
  inviteBase = if host == "hive" then "${stateDir}/hive.age" else "${inbox}/invite.age";
  hostKey = "/etc/ssh/ssh_host_ed25519_key";
  signNamespace = "bresilla-skynet0-invite";
  signers = pkgs.writeText "skynet0-invite-signers" "hive ${hosts.hive.sshKey}\n";
  recipients = lib.escapeShellArgs (lib.concatMap (recipient: [ "-r" recipient ]) (import ../users/recipients.nix));
  tools = with pkgs; [ age age-plugin-yubikey coreutils pkgs.innernet iproute2 openssh util-linux ];
  makeInvite = name: peer: ''
    if [ ! -s "${stateDir}/${name}.age.sig" ]; then
      invitation="/var/lib/innernet-server/skynet0-${name}.invite"
      if ! container test -s "$invitation"; then
        container innernet-server add-peer skynet0 \
          --name ${name} --cidr ${peer.cidr} --ip ${peer.ip} --admin false \
          --invite-expires 24h --save-config "$invitation" --yes >&2
      fi
      container cat "$invitation" | age -r ${lib.escapeShellArg peer.sshKey} -o "$work/${name}.age"
      ssh-keygen -Y sign -f ${hostKey} -n ${signNamespace} "$work/${name}.age"
      install -m 0644 "$work/${name}.age" "${stateDir}/${name}.age"
      install -m 0644 "$work/${name}.age.sig" "${stateDir}/${name}.age.sig"
      container rm -- "$invitation"
    fi
  '';
in
lib.mkIf (builtins.hasAttr host hosts && config.bresilla.services.innernet.enable) {
  systemd.services.skynet0-invites = lib.mkIf (host == "hive") {
    description = "Create encrypted Innernet invitations for CI hosts";
    requires = [ "container@innernet.service" ];
    after = [ "container@innernet.service" "sshd.service" ];
    path = tools;
    serviceConfig = { Type = "oneshot"; StateDirectory = "ci-innernet-enroll"; UMask = "0077"; };
    script = ''
      set -o pipefail
      container() { /run/current-system/sw/bin/nixos-container run innernet -- "$@"; }
      work=$(mktemp -d)
      trap 'rm -rf -- "$work"' EXIT
      timeout 30 ${pkgs.bash}/bin/bash -c '
        until /run/current-system/sw/bin/nixos-container run innernet -- systemctl is-active --quiet innernet-server-skynet0; do sleep 1; done
      '
      ${lib.concatStrings (lib.mapAttrsToList makeInvite hosts)}
    '';
  };

  systemd.services.skynet0-enroll = {
    description = "Enroll this host in Innernet and encrypt its peer backup";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ] ++ lib.optional (host == "hive") "skynet0-invites.service";
    wants = [ "network-online.target" ] ++ lib.optional (host == "hive") "skynet0-invites.service";
    unitConfig.ConditionPathExists = [ "!${stateDir}/peer.age" ] ++ lib.optional (host != "hive") "${inviteBase}.sig";
    path = tools;
    serviceConfig = { Type = "oneshot"; StateDirectory = "ci-innernet-enroll"; UMask = "0077"; };
    script = ''
      set -o pipefail
      work=$(mktemp -d)
      trap 'rm -rf -- "$work"' EXIT
      config=/etc/innernet/skynet0.conf
      if [ ! -s "$config" ]; then
        fetch() {
          ${if host == "hive" then ''cat -- "$1"'' else ''timeout 10 runuser -u ${lib.escapeShellArg user} -- cat -- "$1"''}
        }
        fetch "${inviteBase}" > "$work/invite.age"
        fetch "${inviteBase}.sig" > "$work/invite.age.sig"
        ssh-keygen -Y verify -f ${signers} -I hive -n ${signNamespace} -s "$work/invite.age.sig" < "$work/invite.age"
        age -d -i ${hostKey} -o "$work/invite.toml" "$work/invite.age"
        ${lib.optionalString (host == "hive") ''
          ${pkgs.gnused}/bin/sed -i 's/^external-endpoint = .*/external-endpoint = "10.231.7.2:42793"/' "$work/invite.toml"
        ''}
        innernet install --default-name --no-write-hosts --delete-invite "$work/invite.toml"
      fi
      systemctl start innernet-skynet0
      ip -4 -o addr show dev skynet0 | grep -F 'inet ${hosts.${host}.ip}/' >/dev/null
      age ${recipients} -o "$work/peer.age" "$config"
      install -m 0644 "$work/peer.age" "${stateDir}/peer.age.new"
      mv -f "${stateDir}/peer.age.new" "${stateDir}/peer.age"
    '';
  };

  systemd.paths.skynet0-enroll = lib.mkIf (host != "hive") {
    wantedBy = [ "paths.target" ];
    pathConfig.PathChanged = "${inviteBase}.sig";
  };

  systemd.services.skynet0-peer-endpoint = lib.mkIf (host == "hive") {
    path = tools;
    postStart = ''
      age ${recipients} -o "${stateDir}/peer.age.new" /etc/innernet/skynet0.conf
      chmod 0644 "${stateDir}/peer.age.new"
      mv -f "${stateDir}/peer.age.new" "${stateDir}/peer.age"
      /run/current-system/sw/bin/nixos-container run innernet -- systemctl start net-backup-skynet0
      systemctl start net-backup-copy-skynet0
    '';
  };
}
