{ config, lib, pkgs, ... }:
let
  link = lib.importJSON ../nest/link.json;
  peerPort = 42795;
in
{
  imports = [ ../../device-recipes/minisforum-hm90/software/hardware.nix ../../device-recipes/minisforum-hm90/software/thermal.nix ./storage.nix ../../services ../../services2 ];
  networking.hostName = "hive";
  networking.firewall.interfaces.${config.bresilla.server.uplink}.allowedUDPPorts = [ peerPort ];
  systemd.services.innernet-hive-endpoint = {
    description = "Publish Hive's DDNS endpoint to Innernet peers";
    wantedBy = [ "multi-user.target" ];
    requires = [ "innernet-skynet0.service" ];
    after = [ "innernet-skynet0.service" ];
    partOf = [ "innernet-skynet0.service" ];
    unitConfig.ConditionPathExists = "/etc/innernet/skynet0.conf";
    path = [ pkgs.innernet ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; Restart = "on-failure"; RestartSec = 10; };
    script = ''
      innernet set-listen-port --yes --listen-port ${toString peerPort} skynet0
      innernet override-endpoint --yes --endpoint ddns.bresilla.net:${toString peerPort} skynet0
    '';
  };

  # The services hive hosts (services/), and the modules its own hardware uses.
  bresilla.server = {
    tunnel = { enable = true; id = "12c748bd-aa30-49a8-a0d4-2bb7f21267de"; credentials = "/var/lib/cloudflared-hive-nix.json"; };
    ca.enable = true;
    net.enable = true;
    # Tier 1-4 migrated to services2 (uncomment here & disable in server2 to roll back):
    # gitea.enable = true;
    # status.enable = true;
    # search.enable = true;
    # work.enable = true;
    # s3.enable = true;
    # cache.enable = true;
    # ci.enable = true;
    # id.enable = true;
    # vault.enable = true;
    kernelModules = ./modules.txt;
    uplink = "enp4s0";
    storage.host = "nest.link";
    overlay.address = (lib.importJSON ./device.json).netbird;
    # The two YubiKeys gopass encrypts to: hive's own secrets go out only this way.
    recipients = import ../../shared/users/recipients.nix;
  };

  bresilla.server2 = {
    status.enable = true;
    search.enable = true;
    work.enable = true;
    s3.enable = true;
    cache.enable = true;
    ci.enable = true;
    id.enable = true;
    vault.enable = true;
    gitea.enable = true;
  };

  # dump's hub, on the cable to nest; the status page edits its target list.
  bresilla.dump.hub = { enable = true; address = link.hive; manager = link.nest; };

  # md0 can assemble just before switch-root, which kills udev's activation of
  # "data" and nothing retries it. Activate it again from the real system.
  systemd.services.activate-data-vg = {
    description = "Activate the data volume group";
    unitConfig.DefaultDependencies = false;
    after = [ "systemd-udevd.service" ];
    before = [ "local-fs-pre.target" ];
    wantedBy = [ "local-fs-pre.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    path = [ pkgs.lvm2.bin pkgs.coreutils ];
    script = ''
      for _ in $(seq 60); do
        vgchange -ay data && exit 0
        sleep 1
      done
      exit 1
    '';
  };

  # Direct cable to nest, for NFS.
  networking.networkmanager.ensureProfiles.profiles.nest-link = {
    connection = { id = "nest-link"; type = "ethernet"; autoconnect-priority = 10; };
    ethernet.mac-address = "1c:83:41:31:2b:56";
    ipv4 = { method = "manual"; address1 = "${link.hive}/${toString link.prefix}"; never-default = true; };
    ipv6.method = "disabled";
  };
}
