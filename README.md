# NixOS

My machines, one flake. `install.sh` installs and updates them.

```text
shared/      profiles (laptop, workstation, builder, handheld, phone, server, iot) and the modules they use
devices/     one folder per hostname: device.json, disks, machine-only settings
services/    what hive hosts, one NixOS container each
packages/    built by CI into bank.bresilla.com
configs/     dotfiles, linked from ~/.dot
```

Hardware recipes (kernels, firmware) live in
[bresilla/devices](https://github.com/bresilla/devices). The desktop is
[eva](https://github.com/bresilla/eva). Both arrive as pinned binaries from
bank.bresilla.com, so machines download and never compile.

## Machines

| Host | Role |
| --- | --- |
| hive | every service, each in its own container |
| nest | storage: NFS shares for hive, snapshots, backups |
| tron | workstation, x86_64 and CI builder |
| gate | public VPS |
| others | laptops, phones, handhelds, boards: see `devices/` |

All machines join NetBird as `<host>.netbird`. Every service on hive is
reached only over the NetBird overlay with TLS certificates from `cert.bresilla.com`.

| Service | Address |
| --- | --- |
| veco | veco.bresilla.com |
| bank | bank.bresilla.com |
| cast | cast.bresilla.com |
| gate | gate.bresilla.com |
| silo | silo.bresilla.com |
| warp | warp.bresilla.com |
| cert | cert.bresilla.com |
| info | info.bresilla.com |

Backups: each service copies itself nightly into its share on nest, btrbk
snapshots hourly, and dump pushes the daily snapshot to the targets on
`info.bresilla.com`. Secrets leave only encrypted to the two YubiKeys.

## Update

```sh
sudo nixos-update                       # GitHub's main
sudo nixos-downgrade                    # roll back one generation
~/.dot/install.sh                       # this checkout, local edits included
curl -fsSL https://nix.bresilla.dev | bash
```

## Install

Boot a live system and run `./install.sh` (or `--install`). Pick a saved device or
**New device**; disks are confirmed three times before they are erased.
`./discio.sh` designs a disk layout without touching disks. Devices that install
from an image (fair, odin, lego, rasp, gate) explain how in `devices/<host>/`.

`/etc/nixos` keeps only the machine's identity:

```nix
# machine.nix
{ profile = "server"; device = "hive"; }
# user.nix
{ bresilla.user.name = "bresilla"; }
```

## Checks

```sh
oslo --norc tests/hypr-layouts.lua
```
