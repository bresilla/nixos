#!/usr/bin/env bash
set -euo pipefail
repo="${1:?repository required}"
system="${2:?architecture required}"
# bank.bresilla.com/-/pins, already fetched by the caller: Termworks, Paneworks and ai-nerv.
cache_pins="${3:?cache pin response required}"
work="$(mktemp -d -t nixos-cache.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT

quiet_run() {
  local rc
  if "$@" >"$work/cmd.log" 2>&1; then
    return 0
  else
    rc=$?
    grep -v -- "--add-root" "$work/cmd.log" >&2 || true
    return "$rc"
  fi
}

use_sudo=false
if (( EUID != 0 )) && [[ -S /nix/var/nix/daemon-socket/socket ]]; then
  sudo -n true 2>/dev/null || sudo -v </dev/tty
  use_sudo=true
fi

# Every pin is on bank.bresilla.com; each says which caches hold it, which sorts the
# kernel, firmware and package ones into the shapes below. A missing pin stops the update.
CACHE_PINS="$cache_pins" nix --extra-experimental-features nix-command eval --impure --json --expr '
  let
    pins = builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHE_PINS"));
    held = cache: builtins.filter (pin: builtins.elem cache (pin.caches or [ ])) pins;
    named = list: builtins.listToAttrs (map (pin: { inherit (pin) name; value = pin.lastRevision.storePath; }) list);
    bySystem = cache: builtins.listToAttrs (map (system: {
      name = system;
      value = builtins.listToAttrs (map (pin: {
        name = builtins.substring 0 (builtins.stringLength pin.name - builtins.stringLength system - 1) pin.name;
        value = pin.lastRevision.storePath;
      }) (builtins.filter (pin: builtins.match ".+-${system}" pin.name != null) (held cache)));
    }) [ "x86_64-linux" "aarch64-linux" ]);
  in {
    firmware = { aarch64-linux = named (held "firmwares"); kernels = named (held "kernels"); };
    packages = bySystem "packages";
  }' > "$work/pins.json"
for part in firmware packages; do
  PINS="$work/pins.json" PART="$part" nix --extra-experimental-features nix-command eval --impure --json --expr '
    (builtins.fromJSON (builtins.readFile (builtins.getEnv "PINS"))).${builtins.getEnv "PART"}' > "$work/$part-pins.json"
done
CACHIX_SYSTEM="$system" CACHIX_TERMWORKS_PINS="$cache_pins" \
  CACHIX_PANEWORKS_PINS="$cache_pins" BRESILLA_PINS="$work/packages-pins.json" \
  FIRMWARE_PINS="$work/firmware-pins.json" CACHIX_AI_NERV_PINS="$cache_pins" \
  nix --extra-experimental-features nix-command eval --impure --json \
    --file "$repo/shared/installer/cache-binaries.nix" > "$work/resolved.json"

setting() {
  local val
  val="$(CACHES_FILE="$repo/shared/caches.json" CACHE_NAME="$1" CACHE_FIELD="$2" \
    nix --extra-experimental-features nix-command eval --impure --raw --expr '
      (builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHES_FILE"))).${builtins.getEnv "CACHE_NAME"}.${builtins.getEnv "CACHE_FIELD"}')"
  if [[ "$2" == url && -n "${CACHE_HOST:-}" ]]; then
    val="${val/https:\/\/bank.bresilla.com/https://${CACHE_HOST}}"
  fi
  printf '%s' "$val"
}
# bresilla/devices' kernels and modules join the flake like the manifest, as pure
# evaluation can't import from a store path. Every system takes them: tron builds
# for the others, and an update must never run on recipes older than its pins.
recipes="$(FIRMWARE_PINS="$work/firmware-pins.json" nix --extra-experimental-features nix-command eval --impure --raw --expr '
  (builtins.fromJSON (builtins.readFile (builtins.getEnv "FIRMWARE_PINS"))).aarch64-linux.device-recipes')"
[[ "$recipes" =~ ^/nix/store/[a-z0-9]{32}-device-recipes$ ]] || { echo "Invalid device recipes pin" >&2; exit 1; }
copy=(nix-store --realise --option max-jobs 0 --option builders '' --option narinfo-cache-negative-ttl 0
  --option extra-substituters "$(setting firmwares url)"
  --option extra-trusted-public-keys "$(setting firmwares key)")
if $use_sudo; then
  copy=(sudo "${copy[@]}")
fi
quiet_run "${copy[@]}" "$recipes"
rm -rf -- "${repo:?}/device-recipes"
cp -r --no-preserve=mode "$recipes" "$repo/device-recipes"

# Phones, tablets and handhelds skip the bulk load of packages/: their build
# substitutes only what it uses, instead of every aarch64 pin (CUDA included).
profile="$(sed -n 's/.*profile = "\([^"]*\)".*/\1/p' "$repo/machine.nix" 2>/dev/null || true)"
for cache in termworks paneworks servworks bresilla firmwares ai-nerv; do
  if [[ "$cache" == bresilla && "$profile" =~ ^(phone|handheld)$ ]]; then
    continue
  fi
  # Termworks, Paneworks and ai-nerv live in /bresilla; the repo's packages/ in
  # /packages; bresilla/devices' firmware in /firmwares.
  case "$cache" in
    bresilla) stores="packages" ;;
    firmwares) stores="firmwares" ;;
    *) stores="bresilla" ;;
  esac
  url="$(for store in $stores; do setting "$store" url; echo; done | paste -sd' ')"
  key="$(for store in $stores; do setting "$store" key; echo; done | paste -sd' ')"
  # Eval must succeed before mapfile, so a missing pin cannot be skipped.
  # Only the host's binaries load now; other systems' substitute when a build needs them.
  CACHIX_RESOLVED="$work/resolved.json" CACHIX_CACHE="$cache" CACHIX_SYSTEM="$system" \
    nix --extra-experimental-features nix-command eval --impure --raw --expr '
      let resolved = builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHIX_RESOLVED"));
      in builtins.concatStringsSep "\n" (builtins.attrValues
        resolved.${builtins.getEnv "CACHIX_SYSTEM"}.${builtins.getEnv "CACHIX_CACHE"})
    ' > "$work/paths"
  mapfile -t paths < "$work/paths"
  # Only the firmware this device's modules name; an install has no machine.nix yet.
  device="$(sed -n 's/.*device = "\([^"]*\)".*/\1/p' "$repo/machine.nix" 2>/dev/null || true)"
  if [[ "$cache" == firmwares && -n "$device" ]]; then
    # Device folders are hosts; their recipes in device-recipes keep the model's name.
    model="$(sed -n 's/.*"model": *"\([^"]*\)".*/\1/p' "$repo/devices/$device/device.json" 2>/dev/null || true)"
    used="$(grep -rhoE 'firmwares\.[a-z0-9-]+' "$repo/devices/$device" "$repo/device-recipes/${model:-$device}" 2>/dev/null | sed 's/^firmwares\.//' | sort -u || true)"
    all=("${paths[@]}"); paths=()
    for path in "${all[@]}"; do
      for name in $used; do
        [[ "$(basename "$path" | cut -d- -f2-)" == "$name"* ]] && paths+=("$path")
      done
    done
  fi
  (( ${#paths[@]} )) || continue
  copy=(nix-store --realise --option max-jobs 0 --option builders '' --option narinfo-cache-negative-ttl 0
    --option extra-substituters "$url"
    --option extra-trusted-public-keys "$key")
  if $use_sudo; then
    copy=(sudo "${copy[@]}")
  fi
  # Verify signatures and allow dependencies from the normal NixOS cache too.
  # Disable all builders: missing binaries must not trigger source builds.
  quiet_run "${copy[@]}" "${paths[@]}"
done
# evaa's NixOS module joins the flake the same way, from the host's evaa output.
evaa="$(CACHIX_RESOLVED="$work/resolved.json" CACHIX_SYSTEM="$system" \
  nix --extra-experimental-features nix-command eval --impure --raw --expr '
    (builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHIX_RESOLVED"))).${builtins.getEnv "CACHIX_SYSTEM"}.paneworks.evaa')"
[[ -f "$evaa/nixos/default.nix" ]] || { echo "No NixOS module in $evaa" >&2; exit 1; }
rm -rf -- "${repo:?}/eva-module"
cp -r -- "$evaa/nixos" "$repo/eva-module"
chmod -R u+w -- "$repo/eva-module"
cp "$work/resolved.json" "$repo/cache-binaries.json"
