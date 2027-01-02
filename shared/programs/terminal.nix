{ config, lib, pkgs, pkgsUnstable, bresilla, ... }:

let
  desktop = config.bresilla.features.desktop;
  ailimit = pkgs.writers.writePython3Bin "ailimit" {
    doCheck = false;
  } (builtins.readFile ./ailimit.py);
in
{
  config = lib.mkIf config.bresilla.programs.essential.enable {
    # Only what builds for this system: riscv64 lacks some (bun, deno, …).
    environment.systemPackages = builtins.filter (lib.meta.availableOn pkgs.stdenv.hostPlatform) (with pkgs; [
      # Shell and files
      argc
      asciinema
      atuin
      bat
      caligula
      choose
      dfc
      duf
      eza
      gomi
      jq
      pastel
      sd
      sl
      starship
      tab-rs
      tealdeer
      television
      yazi
      zoxide

      # Git and releases
      act
      pkgsUnstable.cargo-release
      delta
      ec
      gh
      gh-dash
      git-cliff
      git-lfs
      git-town
      git-who
      gitflow
      gitmux
      hub
      jujutsu
      lazygit
      onefetch
      soft-serve

      # Development environments and editor tools
      # For the Python scripts in ~/.local/sbin (animegen, input_ssh_*).
      ailimit
      (python3.withPackages (ps: [ ps.evdev ps.requests ]))
      bun
      deno
      devbox
      devenv
      direnv
      lua-language-server
      micromamba
      pixi
      uv
      gnumake

      # Networking and transfer
      arp-scan
      bandwhich
      bore-cli
      boringtun
      croc
      dufs
      ffsend
      ipinfo
      mole
      netbird
      nmap
      portal
      qrcp
      rustscan
      socat
      sshfs
      termshark
      trippy
      warpgate
      websocat
      wireproxy

      # Credentials and encryption
      age
      gpg-tui
      horcrux
      proton-pass-cli
      step-cli

      # Documents, notes and media
      allmark
      anytype-cli
      bibiman
      dnote
      lockbook
      mdbook
      presenterm
      slides
      tectonic
      typst

      # System inspection
      pik
      systemd-manager-tui

    ] ++ (with pkgsUnstable; [
      # These applications are currently absent from the stable package set.
      qrc
      unifly
    ]) ++ lib.optionals desktop.enable (with pkgs; [
      # Desktop applications and input utilities; services are configured separately.
      bluetuith
      mpd-mpris
      ncpamixer
      wdisplays
    ]) ++ lib.optionals (desktop.enable && desktop.environment == "hyprland") [
      pkgs.hyprdynamicmonitors
      pkgs.hyprsome
      pkgsUnstable.hyprscratch
    ])
    # cpufetch picks its x86 sources from the build machine, so it cannot cross-build for RISC-V.
    ++ lib.optional (!pkgs.stdenv.hostPlatform.isRiscV) pkgs.cpufetch
    ++ builtins.filter (p: p != null) [
      (bresilla.radicle or null)
    ];
  };
}
