{
  description = "Personal NixOS configurations";

  # nixConfig must be a literal; keep it in sync with shared/caches.json.
  nixConfig = {
    extra-substituters = [
      "https://bank.bresilla.com/bresilla"
      "https://bank.bresilla.com/packages"
      "https://bank.bresilla.com/kernels"
      "https://bank.bresilla.com/firmwares"
      "https://cache.numtide.com"
      "https://nix-community.cachix.org"
      "https://ros.cachix.org"
      "https://devenv.cachix.org"
    ];
    extra-trusted-public-keys = [
      "bresilla:zsecaZYIrjCJQS4AuGPmEVU5PRkiMmB/Mds3KaCzTvE="
      "packages:xPzXK5L3tv3hfJvrfzbtQcgB//M29aqQl4uUWfn+MCw="
      "kernels:0xZuay5PzDV/ME/UMs3bIdIfF0ycwyC6i+M2YUuKbxA="
      "firmwares:qw8oRExHp2piySwHqyArmcZ8OoWWb4QAgutbrtfM0wQ="
      "niks3.numtide.com-1:DTx8wZduET09hRmMtKdQDxNNthLQETkc/yaX7M4qK0g="
      "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
      "ros.cachix.org-1:dSyZxI8geDCJrwgvCOHDoAfOm5sV1wCPjBkKL+38Rvo="
      "devenv.cachix.org-1:w1cLUi8dv3hnoSPGAuibQv+f9TZLr6cv/Hm9XgU50cw="
    ];
  };

  # Termworks tools and evaa are not inputs: they come only as pinned binaries
  # from bank.bresilla.com (shared/installer/cached-inputs.nix). The inputs left are
  # source; none uses GitHub's API, which allows a home 60 calls an hour:
  # nixpkgs comes from channels.nixos.org, the rest over plain git.
  inputs = {
    nixpkgs.url = "https://channels.nixos.org/nixos-26.05/nixexprs.tar.xz";
    nixpkgs-unstable.url = "https://channels.nixos.org/nixos-unstable/nixexprs.tar.xz";
    # Keeps its own nixpkgs-unstable so builds match cache.numtide.com.
    llm-agents.url = "git+https://github.com/numtide/llm-agents.nix?shallow=1";
    # Board support used by one device each (jetpack-nixos, nixos-dgx-spark,
    # nixos-raspberrypi, nixos-hardware) is fetched by that device's own folder.
    disko.url = "git+https://github.com/nix-community/disko?shallow=1";
    disko.inputs.nixpkgs.follows = "nixpkgs";
    home-manager.url = "git+https://github.com/nix-community/home-manager?ref=release-26.05&shallow=1";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    warp.url = "git+https://github.com/servworks/warp?shallow=1";
    bank.url = "git+https://github.com/servworks/bank?shallow=1";
    cast.url = "git+https://github.com/servworks/cast?shallow=1";
    veco.url = "git+https://github.com/servworks/veco?shallow=1";
    silo.url = "git+https://github.com/servworks/silo?shallow=1";
    gate.url = "git+https://github.com/servworks/gate?shallow=1";
    halo.url = "git+https://github.com/servworks/halo?shallow=1";
    desk.url = "git+https://github.com/servworks/desk?shallow=1";
  };

  outputs = inputs@{ nixpkgs, disko, home-manager, ... }:
    let
      lib = nixpkgs.lib;
      roles = [ "laptop" "workstation" "builder" "server" "phone" "handheld" "iot" ];
      deviceDirs = lib.filterAttrs (name: type:
        type == "directory" && builtins.pathExists (./devices + "/${name}/device.json")
      ) (builtins.readDir ./devices);
      devices = builtins.mapAttrs (name: _: builtins.fromJSON
        (builtins.readFile (./devices + "/${name}/device.json"))) deviceDirs;
      # Folders are named after hosts; an identity saved before that names the model.
      byModel = lib.mapAttrs' (name: info: lib.nameValuePair (info.model or name) name) devices;
      selected = if builtins.pathExists ./machine.nix then (let m = import ./machine.nix;
        in m // lib.optionalAttrs (m ? device) { device = byModel.${m.device} or m.device; }) else null;
      legacy = selected == null && (builtins.pathExists ./disko.nix || builtins.pathExists ./hardware.nix);
      defaultDevice = role:
        if selected != null && selected.profile == role then selected.device
        else if legacy then null
        else { laptop = "nova"; phone = "fair"; }.${role} or null;
      cachedFor = system: import ./shared/installer/cached-inputs.nix {
        inherit system;
        manifest = if builtins.pathExists ./cache-binaries.json
          then builtins.fromJSON (builtins.readFile ./cache-binaries.json) else null;
      };
      # evaa's NixOS module, which the updater copies out of evaa's pinned output.
      eva = if builtins.pathExists ./eva-module/default.nix
        then import ./eva-module {
          packages = system: let paneworks = (cachedFor system).paneworks; in {
            evaa = paneworks.evaa.packages.${system}.evaa;
            eva = paneworks.evaa.packages.${system}.evaa;
          };
        }
        else throw "eva-module is missing: run the updater, which copies it from evaa's cache pin";
      shared = { pkgs, ... }: let
        cached = cachedFor pkgs.stdenv.hostPlatform.system;
      in {
        imports = [ disko.nixosModules.disko home-manager.nixosModules.home-manager
          inputs.cast.nixosModules.worker eva ./shared/default.nix ];
        _module.args = {
          inherit (cached) termworks paneworks servworks firmwares aiNerv;
          # A system without cache pins (riscv64) takes nixpkgs' own build where it has one.
          bresilla = lib.mapAttrs (name: p: if p == null then pkgs.${name} or null else p) cached.bresilla;
          pkgsUnstable = import inputs.nixpkgs-unstable {
            inherit (pkgs) config;
            system = pkgs.stdenv.hostPlatform.system;
          };
          llmAgents = inputs.llm-agents;
          warp = inputs.warp;
          bank = inputs.bank;
          cast = inputs.cast;
          veco = inputs.veco;
          silo = inputs.silo;
          gate = inputs.gate;
          halo = inputs.halo;
          desk = inputs.desk;
        };
      };
      profiles = lib.genAttrs roles (role: {
        imports = [ shared (./shared/profiles + "/${role}") ];
      });
      runtime = {
        # local.nix: this machine's own settings, kept in /etc/nixos and never committed.
        imports = lib.optional (builtins.pathExists ./user.nix) ./user.nix
          ++ lib.optional (builtins.pathExists ./local.nix) ./local.nix;
      };
      # A device keeps the kernel it runs: device.json's kernelNixpkgs names the nixpkgs
      # revision that built it, and the device's own config is evaluated once more with
      # that nixpkgs, only for its kernel. Change the revision to move to a new kernel.
      # kernelPackages picks a series other than that revision's default.
      mkHost = role: device: pcBootTools: let
        specialArgs = { };
        kernelRev = if device != null then devices.${device}.kernelNixpkgs or null else null;
        kernelAttr = if device != null then devices.${device}.kernelPackages or null else null;
        kernelSystem = let
          src = builtins.fetchGit { url = "https://github.com/NixOS/nixpkgs"; rev = kernelRev; shallow = true; };
        in import (src + "/nixos/lib/eval-config.nix") {
          inherit specialArgs;
          modules = modules ++ lib.optional (kernelAttr != null)
            ({ pkgs, ... }: { boot.kernelPackages = lib.mkForce pkgs.${kernelAttr}; });
          lib = import (src + "/lib");
          system = null;
        };
        pinKernel = lib.optional (kernelRev != null) {
          boot.kernelPackages = lib.mkOverride 10 kernelSystem.config.boot.kernelPackages;
        };
        modules = [ profiles.${role} runtime ({ pkgs, ... }: {
          _module.args = {
            fp6BuildPkgs = if pcBootTools then nixpkgs.legacyPackages.x86_64-linux else pkgs;
          };
          nixpkgs.hostPlatform = lib.mkDefault (if device != null then devices.${device}.system
            else if builtins.elem role [ "phone" "handheld" "iot" ] then "aarch64-linux" else "x86_64-linux");
          networking.hostName = lib.mkDefault (if device != null then device else role);
          assertions = [ {
            assertion = device != null || legacy;
            message = "Select a saved device or supply hardware.nix/disko.nix through install.sh.";
          } ];
        }) ] ++ (if device != null then [ (./devices + "/${device}") ]
          # device.json "loader": the shared systemd-boot setup, unless the recipe boots it.
          ++ lib.optional ((devices.${device}.loader or "") == "systemd-boot") ./shared/system/boot/uefi.nix
          else
          lib.optional (builtins.pathExists ./hardware.nix) ./hardware.nix
          ++ lib.optional (builtins.pathExists ./disko.nix) ./disko.nix
          ++ lib.optional (builtins.elem role [ "laptop" "workstation" "builder" "server" ]) ./shared/system/boot/uefi.nix);
      in nixpkgs.lib.nixosSystem { inherit specialArgs; modules = modules ++ pinKernel; };
      configurations = lib.genAttrs roles (role: mkHost role (defaultDevice role) false)
        // lib.mapAttrs (name: info: mkHost info.profile name false)
          (lib.filterAttrs (name: _: !(builtins.elem name roles)) devices);
      crossPhone = mkHost "phone" "fair" true;
      odin3Kernel = system: import ./device-recipes/ayn-odin3/kernel { buildSystem = system; };
      tb321fuKernel = system: import ./device-recipes/lenovo-tb321fu/kernel { buildSystem = system; };
      # The USB image cross-compiles its kernel; the device then builds its own.
      odin3Image = system: (configurations.odin.extendModules {
        modules = [ { bresilla.odin3 = { kernelBuildSystem = system; storage = "usb"; }; } ];
      }).config.system.build.odin3Image;
    in {
      lib.deviceCatalog = devices;
      nixosModules = { default = shared; } // profiles;
      nixosConfigurations = configurations;
      packages.aarch64-linux = {
        ci-builder = import ./shared/ci-builder { inherit nixpkgs; system = "aarch64-linux"; };
        fp6-boot = configurations.fair.config.system.build.fp6BootImage;
        fp6-userdata = configurations.fair.config.system.build.image;
        odin3-image = odin3Image "aarch64-linux";
        rasp-image = configurations.rasp.config.system.build.sdImage;
        odin3-kernel-config = (odin3Kernel "aarch64-linux").config;
        tb321fu-images = configurations.lego.config.system.build.tb321fuImages;
        tb321fu-kernel-config = (tb321fuKernel "aarch64-linux").config;
      };
      packages.x86_64-linux = {
        ci-builder = import ./shared/ci-builder { inherit nixpkgs; system = "x86_64-linux"; };
        fp6-boot = crossPhone.config.system.build.fp6BootImage;
        fp6-userdata = crossPhone.config.system.build.image;
        odin3-image = odin3Image "x86_64-linux";
        # Cross-built like the rest of risc, which has no binary cache upstream.
        risc-image = configurations.risc.config.system.build.sdImage;
        installer-iso = (nixpkgs.lib.nixosSystem {
          modules = [ ./shared/installer/iso.nix ];
        }).config.system.build.isoImage;
        odin3-kernel-config = (odin3Kernel "x86_64-linux").config;
        tb321fu-images = configurations.lego.config.system.build.tb321fuImages;
        tb321fu-kernel-config = (tb321fuKernel "x86_64-linux").config;
      };
      devShells = lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: {
        fp6 = import ./device-recipes/fairphone-fp6/kernel/development/shell.nix { pkgs = import nixpkgs { inherit system; }; };
      });
    };
}
