{
  description = "Packages not in nixpkgs, or built differently, served from cache.bresilla.com";

  # compiled/: built from source, or a patched nixpkgs package.
  # extracted/: a vendor's binary, only unpacked and patched.
  # Modules use these as `bresilla.<name>`; a missing pin stops the update.

  # Its own lock, so CI and every machine agree on the exact store paths.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
  # lan-mouse 0.11, which 26.05 does not have yet.
  inputs.nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";
  # RDP server for Hyprland: the bresilla fork, which adds SSH-key login (--auth-mode ssh)
  # and NVIDIA NVENC encoding (--h264-backend nvenc).
  inputs.hypr-rdp = {
    url = "github:bresilla/hypr-rdp/6a28d51b6dcd2be38e10b0785e9c08ee338d6548";
    inputs.nixpkgs.follows = "nixpkgs";
  };

  # Face authentication: only the core package (daemon, CLI, PAM modules), no GUI.
  # It keeps its own nixpkgs: it needs a newer Rust than nixos-26.05 ships.
  inputs.gaze.url = "github:GunduLabs/gaze/v0.3.10";


  outputs =
    { self, nixpkgs, nixpkgs-unstable, hypr-rdp, gaze, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
    in
    {
      packages = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = import nixpkgs {
            inherit system;
            config.allowUnfree = true;
            # Radicle 1.x: insecure for private repositories only (see compiled/radicle.nix).
            config.permittedInsecurePackages = [ "radicle-node-1.10.3" ];
          };
        in
        {
          age-plugin-yubikey = pkgs.callPackage ./compiled/age-plugin-yubikey.nix { };
          freerdp = pkgs.callPackage ./compiled/freerdp.nix { };
          inputplumber = pkgs.callPackage ./compiled/inputplumber.nix { };
          iptsd = pkgs.callPackage ./compiled/iptsd { };
          hyprpaper = pkgs.callPackage ./compiled/hyprpaper { };
          usb-signaller = pkgs.callPackage ./compiled/usb-signaller.nix { };
          steamos-manager = pkgs.callPackage ./compiled/steamos-manager.nix { };
          modemmanager = pkgs.callPackage ./compiled/modemmanager.nix { };
          tlp = pkgs.callPackage ./compiled/tlp.nix { };
          radicle = pkgs.callPackage ./compiled/radicle.nix { };
          lan-mouse = pkgs.callPackage ./compiled/lan-mouse.nix {
            unstable = nixpkgs-unstable.legacyPackages.${system};
          };
          nvtop = pkgs.callPackage ./compiled/nvtop.nix { };
          waypipe = pkgs.callPackage ./compiled/waypipe.nix {
            unstable = nixpkgs-unstable.legacyPackages.${system};
          };
          searx = pkgs.callPackage ./compiled/searx.nix { };
          gaze = gaze.packages.${system}.gaze;
          hypr-rdp = hypr-rdp.packages.${system}.hypr-rdp;
          breezex-cursor = pkgs.callPackage ./extracted/breezex-cursor.nix { };
          privaxy = pkgs.callPackage ./extracted/privaxy.nix { };
          tunnet = pkgs.callPackage ./extracted/tunnet.nix { };
        }
        # WiFiman Teleport: Ubiquiti ships the daemon for x86_64 only.
        // nixpkgs.lib.optionalAttrs (system == "x86_64-linux") {
          tunnet-dashboard = pkgs.callPackage ./compiled/tunnet {
            edgePackages = nixpkgs-unstable.legacyPackages.${system};
          };
          wifiman-desktopd = pkgs.callPackage ./extracted/wifiman-desktopd.nix { };
          wifiman = pkgs.callPackage ./compiled/wifiman.nix { };
          isaacsim = pkgs.callPackage ./extracted/isaacsim.nix { };
        }
        # The Fairphone 6's own drivers, and Windows games on ARM64 Steam.
        // nixpkgs.lib.optionalAttrs (system == "aarch64-linux") {
          proton-cachyos-arm64 = pkgs.callPackage ./extracted/proton-cachyos-arm64.nix { };
          ollama-cuda-bin = pkgs.callPackage ./extracted/ollama-cuda-bin.nix { };
          imsd = pkgs.callPackage ./compiled/imsd.nix { };
          fingerprintd = pkgs.callPackage ./compiled/fingerprintd.nix { };
          hexagonrpc = pkgs.callPackage ./compiled/hexagonrpc.nix { };
          callaudiod = pkgs.callPackage ./compiled/callaudiod.nix { };
          iio-sensor-proxy = pkgs.callPackage ./compiled/iio-sensor-proxy { };
        }
      );

      # build.bresilla.com builds every package on each push (see ../.muros.lua).
      checks = self.packages;
    };
}
