# What a server hosts: each service is a NixOS container with its host side in
# <service>/host.nix, off until the machine enables it (bresilla.server.<service>).
# boundary/ is what every container on the machine shares. What every machine runs,
# server or not, lives in shared/services/ instead.
{
  imports = [
    ./boundary
    ./keep
    ./veco/host.nix
    ./bank/host.nix
    ./cast/host.nix
    ./gate/host.nix
    ./silo/host.nix
    ./warp/host.nix
    ./ca/host.nix
    ./status/host.nix
    ./search/host.nix
    ./overlay.nix
  ];
}
