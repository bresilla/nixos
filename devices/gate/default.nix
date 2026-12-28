{ lib, modulesPath, ... }:
let
  mac = "ea:e8:d4:c6:fb:87";
in
{
  imports = [ (modulesPath + "/profiles/qemu-guest.nix") ./storage.nix ];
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
  # Blind PQ QUIC relay for the knot mesh (port & cloak key stay local outside git).
  bresilla.services.knot.relay.enable = true;
  bresilla.services.portsentry.enable = true;

  # Kernel and Nix daemon hardening matching services/boundary.
  nix.settings.allowed-users = [ "root" "@wheel" ];
  boot.kernel.sysctl."kernel.io_uring_disabled" = 2;
  boot.blacklistedKernelModules = [
    "6lowpan" "appletalk" "atm" "ax25" "batman_adv" "caif" "hsr" "ieee802154"
    "ieee802154_6lowpan" "kcm" "l2tp_core" "l2tp_eth" "l2tp_ip" "l2tp_ip6"
    "l2tp_netlink" "l2tp_ppp" "lapb" "mac802154" "netrom" "nfc" "openvswitch"
    "phonet" "qrtr" "rds" "rds_tcp" "rose" "rxrpc" "sctp" "smc" "tipc" "x25"
  ];
}
