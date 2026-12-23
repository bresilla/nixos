{ lib, pkgs, modulesPath, ... }:
{
  imports = [
    (modulesPath + "/installer/scan/not-detected.nix")
    ./storage.nix
  ];
  networking.hostName = "temp";

  # Used at the PC's own screen, unlike what the profile sets.
  bresilla.system.remote.headless = lib.mkForce false;

  # The drive moves between PCs, so it carries drivers for all of them.
  bresilla.features.system = {
    architecture = "x86_64";
    nvidia.enable = true;
  };
  hardware.cpu.intel.updateMicrocode = true;
  hardware.cpu.amd.updateMicrocode = true;
  hardware.graphics.extraPackages = [ pkgs.intel-media-driver ];
  boot.kernelModules = [ "kvm-intel" "kvm-amd" ];
  boot.initrd.availableKernelModules = [
    "uas" "thunderbolt" "vmd" "xhci_pci_renesas" "sdhci_pci" "hid_generic"
  ];

  # Started from the PC's boot menu; its firmware settings stay as they were.
  boot.loader.efi.canTouchEfiVariables = lib.mkForce false;
}
