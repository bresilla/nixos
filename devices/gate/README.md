# gate

Hostinger KVM VPS: 2 vCPU (EPYC 9354P), 8 GB, 100 GB disk, BIOS boot.
Public addresses 179.67.215.154 and 2a02:4780:7e:606e::1, set statically
(the provider runs no DHCP).

Its disk is the provider's NixOS image: one ext4 partition, no LVM.

Gate hosts the Innernet coordinator and forwards Hive's and Core's
Innernet endpoints over their outbound tunnels. See [Innernet](../../services/net/README.md).

## Install

1. In the provider's panel, install its NixOS 26.05 image with your SSH key.
2. As root on the VPS, write the identity and update:

   ```sh
   mkdir -p /etc/nixos
   echo '{ profile = "server"; device = "gate"; }' > /etc/nixos/machine.nix
   echo '{ bresilla.user.name = "bresilla"; }' > /etc/nixos/user.nix
   curl -fsSL https://raw.githubusercontent.com/bresilla/nixos/refs/heads/main/install.sh | bash
   passwd bresilla
   ```

After the switch, root no longer logs in over SSH: use `bresilla` with your key.
The root password still works on the provider's web console.
