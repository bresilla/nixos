# Cast CI workers accept Hive's SSH key and build the configured systems.
{ config, lib, pkgs, ... }:
let
  cfg = config.bresilla.nix.ciBuilder;
  hive = import ./hive.nix;
  hiveNetbird = (lib.importJSON ../../devices/hive/device.json).netbird;
  emulated = builtins.filter (s: s != pkgs.stdenv.hostPlatform.system) hive.systems;
in
{
  options.bresilla.nix.ciBuilder = {
    enable = lib.mkEnableOption "building for build.bresilla.com";
    cores = lib.mkOption {
      type = lib.types.ints.between 1 1024;
      default = 8;
      description = "Cores each build of the Cast worker session may use.";
    };
    maxJobs = lib.mkOption {
      type = lib.types.ints.between 1 1024;
      default = 2;
      description = "Builds the Cast worker session runs at once.";
    };
    jobFeatures = lib.mkOption {
      type = lib.types.listOf (lib.types.enum [ "kvm" "userns" ]);
      default = [ "userns" ];
      description = "Sandbox relaxations Cast CI jobs may request on this machine.";
    };
  };

  config = lib.mkIf cfg.enable {
    # Above any other setting, mkForce included;
    # the list never holds the machine's own system.
    boot.binfmt.emulatedSystems = lib.mkOverride 49 emulated;
    # Static qemu is cached and links only on x86_64; elsewhere NixOS adds the
    # dynamic one's libraries to the build sandbox itself.
    boot.binfmt.preferStaticEmulators = pkgs.stdenv.hostPlatform.system == "x86_64-linux";

    nix.sshServe = {
      enable = true;
      protocol = "ssh-ng";
      write = true;
      keys = [ hive.ciKey ];
    };
    # Builds arrive with unsigned inputs, which only a trusted user may add.
    nix.settings.trusted-users = [ "nix-ssh" ];

    # The Cast worker session: builds, execution probes and CI jobs as cast-worker.
    services.cast-worker = {
      enable = true;
      acknowledgeTrustedAccess = true;
      authorizedKeys = [ hive.ciKey ];
      emulatedSystems = emulated;
      inherit (cfg) cores maxJobs;
      jobs = { enable = true; features = cfg.jobFeatures; };
    };

    networking.firewall.extraInputRules = ''
      iifname "${hive.innernet.interface}" ip saddr ${hive.innernet.address} tcp dport 22 accept
      iifname "netbird0" ip saddr ${hiveNetbird} tcp dport 22 accept
    '';
  };
}
