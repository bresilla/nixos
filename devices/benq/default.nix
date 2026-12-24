{
  imports = [ ../../device-recipes/onlogic-k800/software/hardware.nix ./storage.nix ];
  networking.hostName = "benq";
  bresilla.nix.ciBuilder = { enable = true; cores = 12; maxJobs = 2; jobFeatures = [ "userns" "kvm" ]; };
}
