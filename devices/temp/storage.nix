# EFI + LVM. The names differ from the other machines' "disk1" and "pool",
# so a PC with those on its own disks can never be mistaken for this drive.
{ lib, ... }:
let
  btrfs = subvolume: mountpoint: {
    type = "btrfs";
    extraArgs = [ "-f" ];
    subvolumes.${subvolume} = { inherit mountpoint; mountOptions = [ "noatime" "compress=zstd:3" "ssd" ]; };
  };
in
{
  disko.devices = {
    disk.temp = {
      type = "disk";
      # The installer asks for the drive and saves it in /etc/nixos/local.nix.
      device = lib.mkDefault "/dev/disk/by-id/chosen-by-the-installer";
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            priority = 1;
            size = "1024M";
            type = "EF00";
            content = { type = "filesystem"; format = "vfat"; mountpoint = "/boot"; mountOptions = [ "umask=0077" ]; };
          };
          pv = { size = "100%"; content = { type = "lvm_pv"; vg = "temp"; }; };
        };
      };
    };
    lvm_vg.temp = {
      type = "lvm_vg";
      lvs = {
        swap = { size = "32G"; content.type = "swap"; };
        root = { size = "64G"; content = btrfs "/@root" "/"; };
        nix = { size = "200G"; content = btrfs "/@nix" "/nix"; };
        home = { size = "100%FREE"; content = btrfs "/@home" "/home"; };
      };
    };
  };
}
