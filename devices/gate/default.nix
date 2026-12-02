{ lib, modulesPath, ... }:
let
  mac = "ea:e8:d4:c6:fb:87";
in
{
  imports = [ (modulesPath + "/profiles/qemu-guest.nix") ./storage.nix ./pangolin.nix ./innernet.nix ../../shared/services/network/gate.nix ];
  networking.hostName = "gate";

  services.qemuGuest.enable = true;
  boot.kernelParams = [ "console=tty0" "console=ttyS0,115200" "consoleblank=0" "memhp_default_state=online" ];

  # Static addresses from the provider; it runs no DHCP.
  networking.networkmanager.ensureProfiles.profiles.uplink = {
    connection = { id = "uplink"; type = "ethernet"; autoconnect-priority = 10; };
    ethernet.mac-address = mac;
    ipv4 = {
      method = "manual";
      address1 = "179.67.215.154/24,179.67.215.254";
      dns = "153.92.2.6;1.1.1.1;";
    };
    ipv6 = {
      method = "manual";
      address1 = "2a02:4780:7e:606e::1/48,2a02:4780:7e::1";
      dns = "2606:4700:4700::1111;";
    };
  };

  # Public machine: nothing announced on the link.
  services.avahi.enable = lib.mkForce false;
  # A virtual disk has no S.M.A.R.T. data.
  services.smartd.enable = lib.mkForce false;
}
