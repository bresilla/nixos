#!/usr/bin/env bash
set -euo pipefail

die() { echo "error: $*" >&2; exit 1; }
read_cache() {
  CACHES_FILE="$1" CACHE_FIELD="$2" nix --extra-experimental-features nix-command eval --impure --raw --expr '
    (builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHES_FILE"))).bresilla.${builtins.getEnv "CACHE_FIELD"}'
}
if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then
  echo "Usage: discio.sh [--remote user@host] [output.nix]"
  echo "Design and save a machine-specific Disko layout using Oslo."
  echo "Remote mode inspects disks over SSH and saves the file locally."
  echo "This tool never partitions, formats or mounts disks."
  exit 0
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec 3<>/dev/tty || die "An interactive terminal is required"
if [[ -n "${OSLO_BIN:-}" ]]; then
  [[ -x "$OSLO_BIN" ]] || die "OSLO_BIN is not executable"
  oslo_bin="$OSLO_BIN"
else
  case "$(uname -m)" in
    x86_64) oslo_system=x86_64-linux ;;
    aarch64) oslo_system=aarch64-linux ;;
    *) die "Supported architectures: x86_64 and aarch64" ;;
  esac
  command -v nix >/dev/null || die "Nix is required to load Oslo from the binary cache"
  command -v curl >/dev/null || die "curl is required to resolve the current Oslo cache pin"
  oslo_work="$(mktemp -d -t nixos-oslo.XXXXXXXX)"
  trap 'rm -rf -- "$oslo_work"' EXIT
  echo "Loading the latest normal Oslo from bank.bresilla.com..."
  cache_host="bank.bresilla.com"
  if curl -fsSL https://bank.bresilla.com/-/pins > "$oslo_work/pins.json"; then
    :
  elif curl -fsSL https://cache.bresilla.com/-/pins > "$oslo_work/pins.json"; then
    cache_host="cache.bresilla.com"
  else
    die "Failed to fetch cache pins from https://bank.bresilla.com/-/pins"
  fi
  oslo_store="$(OSLO_PINS_FILE="$oslo_work/pins.json" OSLO_SYSTEM="$oslo_system" nix --extra-experimental-features nix-command eval --impure --raw --expr '
    let pins = builtins.fromJSON (builtins.readFile (builtins.getEnv "OSLO_PINS_FILE"));
        matches = builtins.filter (pin: pin.name == "oslo-" + builtins.getEnv "OSLO_SYSTEM") pins;
    in if builtins.length matches == 1 then (builtins.head matches).lastRevision.storePath
       else throw "The normal Oslo cache pin is missing or ambiguous"')"
  [[ "$oslo_store" =~ ^/nix/store/[a-z0-9]{32}-oslo- ]] || die "Invalid normal Oslo cache path"
  if [[ ! -x "$oslo_store/bin/oslo" ]]; then
    oslo_cache_url="$(read_cache "$script_dir/shared/caches.json" url)"
    oslo_cache_url="${oslo_cache_url/https:\/\/bank.bresilla.com/https://${cache_host}}"
    nix_copy=(nix --extra-experimental-features "nix-command flakes" copy
      --from "$oslo_cache_url"
      --extra-trusted-public-keys "$(read_cache "$script_dir/shared/caches.json" key)")
    if (( EUID != 0 )) && [[ -S /nix/var/nix/daemon-socket/socket ]]; then
      command -v sudo >/dev/null || die "sudo is required to load Oslo from the signed cache"
      nix_copy=(sudo "${nix_copy[@]}")
    fi
    "${nix_copy[@]}" "$oslo_store" <&3
  fi
  oslo_bin="$oslo_store/bin/oslo"

fi
"$oslo_bin" --norc "$script_dir/shared/installer/discio.lua" "$script_dir/shared/installer" "$@" <&3
