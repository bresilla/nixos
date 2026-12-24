{ config, lib, pkgs, pkgsUnstable, ... }:
let
  cfg = config.bresilla.features.system;
  caches = builtins.attrValues (builtins.fromJSON (builtins.readFile ../caches.json));
  # Updates from GitHub's main; /etc/nixos only supplies this machine's identity.
  update = pkgs.writeShellApplication {
    name = "nixos-update";
    runtimeInputs = [ pkgs.curl pkgs.bash pkgs.gitMinimal pkgs.coreutils ];
    text = ''
      installer=$(mktemp)
      trap 'rm -f -- "$installer"' EXIT
      if ! curl -fsSL --connect-timeout 10 -o "$installer" https://raw.githubusercontent.com/bresilla/nixos/refs/heads/main/install.sh; then
        curl -fsSL --connect-timeout 10 -o "$installer" https://veco.bresilla.com/bresilla/nixos/raw/branch/main/install.sh
      fi
      bash < "$installer"
    '';
  };
  downgrade = pkgs.writeShellApplication {
    name = "nixos-downgrade";
    runtimeInputs = [ config.system.build.nixos-rebuild config.nix.package pkgs.coreutils ];
    text = ''
      profile="/nix/var/nix/profiles/system"
      if [ "''${1:-}" = "list" ] || [ "''${1:-}" = "--list" ] || [ "''${1:-}" = "-l" ]; then
        exec nixos-rebuild list-generations
      fi
      if [ "$(id -u)" -ne 0 ]; then
        echo "error: run with sudo nixos-downgrade" >&2
        exit 1
      fi
      if [ "$#" -eq 0 ]; then
        exec nixos-rebuild switch --rollback
      fi
      if [ "$#" -eq 1 ] && [[ "$1" =~ ^[0-9]+$ ]]; then
        link="''${profile}-$1-link"
        if [ ! -e "$link" ]; then
          echo "error: generation $1 not found" >&2
          nixos-rebuild list-generations >&2 || true
          exit 1
        fi
        nix-env --profile "$profile" --switch-generation "$1"
        exec "$link/bin/switch-to-configuration" switch
      fi
      echo "usage: sudo nixos-downgrade [list | <generation>]" >&2
      exit 2
    '';
  };
in
{
  imports = [
    ./hardware.nix
    ./udev.nix
    ./desktop.nix
    ./network.nix
    ./dns.nix
    ./hosts.nix
    ./pki.nix
    ./remote.nix
    ./open.nix
    ./builders.nix
    ./usb-signaller.nix
    ./charge-limit.nix
    ./patty
    ./u2f
    ./gaze
  ];

  options.bresilla.features.system.virtualisation.enable =
    lib.mkEnableOption "libvirt and QEMU virtualisation";

  config = lib.mkMerge [
    # riscv64 has nothing in cache.nixos.org, and these do not cross-compile to it:
    # GHC, gh, fish and tree-sitter in the tool sets, llm-agents, fwupd, ModemManager,
    # LVM's thin tools, and appimage-run's FHS root (PipeWire, ModemManager).
    (lib.mkIf pkgs.stdenv.hostPlatform.isRiscV {
      bresilla.programs = {
        agents.enable = lib.mkDefault false;
        essential.enable = lib.mkDefault false;
        system.enable = lib.mkDefault false;
        appimage.enable = lib.mkDefault false;
      };
      services.fwupd.enable = lib.mkForce false;
      networking.modemmanager.enable = lib.mkForce false;
      services.lvm.boot.thin.enable = lib.mkForce false;
    })
    {
      nix.settings.experimental-features = [
        "nix-command"
        "flakes"
      ];
      nix.settings.auto-optimise-store = true;
      # 26.05 has no build of deno in any cache (its V8 fails); unstable has the same version,
      # built. yt-dlp and the shell tools take it from there.
      nixpkgs.overlays = [ (_final: _prev: { deno = pkgsUnstable.deno; }) ];
      # Builds made on one machine are copied unsigned to others, which needs trust.
      nix.settings.trusted-users = [ "root" "@wheel" ];
      # A GitHub token, kept out of the repository, lifts the API rate limit.
      nix.extraOptions = ''
        !include ${config.users.users.${config.bresilla.user.name}.home}/.local/share/nix/access-tokens.conf
      '';
      nix.settings.substituters = [ "https://cache.nixos.org" ] ++ map (cache: cache.url) caches;
      nix.settings.trusted-public-keys = [
        "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
      ] ++ map (cache: cache.key) caches;

      environment.systemPackages = [ update downgrade ];

      # Keep the last five systems; below 10G free, Nix collects until 30G is free.
      nix.gc = {
        automatic = true;
        dates = "daily";
        options = "--delete-older-than 30d";
      };
      systemd.services.nix-gc.preStart = ''
        ${config.nix.package}/bin/nix-env --profile /nix/var/nix/profiles/system --delete-generations +5
      '';
      nix.settings.min-free = 10 * 1024 * 1024 * 1024;
      nix.settings.max-free = 30 * 1024 * 1024 * 1024;

      time.timeZone = "Europe/Amsterdam";
      i18n.defaultLocale = "en_US.UTF-8";
      console.keyMap = "us";
      services.xserver.xkb = {
        layout = "us";
        variant = "euro";
      };

      boot.loader.systemd-boot.configurationLimit = 5;
      boot.kernelParams = [ "panic=10" ];
      boot.tmp.cleanOnBoot = true;
      hardware.enableRedistributableFirmware = true;
      boot.kernel.sysctl = {
        "kernel.kptr_restrict" = 2;
        "kernel.dmesg_restrict" = 1;
        "kernel.unprivileged_bpf_disabled" = 1;
        "kernel.sysrq" = 0;
      };

      security.protectKernelImage = lib.mkDefault true;
      security.tpm2.enable = true;
      security.sudo.wheelNeedsPassword = lib.mkDefault true;
      # The password prompt names the machine, so a remote one is never mistaken for
      # this one; machine and user drawn like the shell prompt, then the question.
      security.sudo.extraConfig = let
        sgr = code: "${builtins.fromJSON ''"\u001b"''}[${code}m";
      in ''
        Defaults passprompt="${sgr "3;97;48;5;237"} %h ${sgr "23;30;41"} %p ${sgr "0"} password for ${sgr "30;48;2;204;36;29"} sudo ${sgr "0"}: ", passprompt_override
      '';
      # The updater and rollback commands only; "" forbids arguments.
      security.sudo.extraRules = [
        {
          users = [ config.bresilla.user.name ];
          commands = [
            {
              command = ''/run/current-system/sw/bin/nixos-update ""'';
              options = [ "NOPASSWD" ];
            }
            {
              command = ''/run/current-system/sw/bin/nixos-downgrade ""'';
              options = [ "NOPASSWD" ];
            }
          ];
        }
      ];
      services.dbus.implementation = "broker";
      services.journald.extraConfig = ''
        Storage=persistent
        MaxRetentionSec=15day
      '';
      services.fstrim.enable = true;
      services.timesyncd.enable = true;
      systemd.oomd.enable = true;
      systemd.tmpfiles.rules = [
        "q /var/tmp 1777 root root 7d"
      ];
      services.btrfs.autoScrub = {
        enable = builtins.any (fs: fs.fsType == "btrfs") (builtins.attrValues config.fileSystems);
        interval = "monthly";
      };
      services.smartd.enable = lib.mkDefault true;

      system.stateVersion = "26.05";
    }

    (lib.mkIf cfg.virtualisation.enable {
      virtualisation.libvirtd.enable = true;
      programs.virt-manager.enable = true;
      # cloud-hypervisor 53.1 is marked insecure and its driver is unused
      systemd.services.virtchd.path = lib.mkForce [ ];
    })
  ];
}
