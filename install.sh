#!/usr/bin/env bash
set -euo pipefail

die() { echo "error: $*" >&2; exit 1; }
spin_run() {
  local title=$1 log pid rc i=0
  shift
  local frames=('|' '/' '-' '\')
  log="$(mktemp)"
  "$@" >"$log" 2>&1 &
  pid=$!
  if [[ -w /dev/tty ]]; then
    while kill -0 "$pid" 2>/dev/null; do
      printf '\r\033[K\033[36m%s\033[0m %s' "${frames[i % 4]}" "$title" >/dev/tty
      i=$((i + 1))
      sleep 0.1
    done
    printf '\r\033[K' >/dev/tty
  fi
  if wait "$pid"; then
    rm -f -- "$log"
    return 0
  else
    rc=$?
    cat "$log" >&2
    rm -f -- "$log"
    return "$rc"
  fi
}
clone_dots() {
  local dest=$1 log
  local -a git_cmd=(git)
  if ! command -v git >/dev/null; then
    git_cmd=(nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#git --command git)
  fi
  if [[ -n ${NIXOS_REPO_URL:-} ]]; then
    spin_run "Fetching repository..." "${git_cmd[@]}" clone --depth 1 -- "$NIXOS_REPO_URL" "$dest"
  else
    log="$(mktemp)"
    if spin_run "Fetching repository..." "${git_cmd[@]}" clone --depth 1 -- https://github.com/bresilla/nixos.git "$dest.github" 2>"$log"; then
      rm -f -- "$log"
      mv -- "$dest.github" "$dest"
    else
      rm -f -- "$log"
      echo "GitHub clone failed. Retrying from veco.bresilla.com." >&2
      spin_run "Fetching repository from veco..." "${git_cmd[@]}" clone --depth 1 -- https://veco.bresilla.com/bresilla/nixos.git "$dest"
    fi
  fi
}
read_cache() {
  CACHES_FILE="$1" CACHE_FIELD="$2" nix --extra-experimental-features nix-command eval --impure --raw --expr '
    (builtins.fromJSON (builtins.readFile (builtins.getEnv "CACHES_FILE"))).bresilla.${builtins.getEnv "CACHE_FIELD"}'
}
# Outside NixOS only the dotfiles apply: ~/.dot holds this repository and
# configs/run_me.sh links it, as on any other Linux system.
if [[ ! -e /etc/NIXOS ]]; then
  for tool in git curl mktemp; do
    command -v "$tool" >/dev/null || die "$tool is missing"
  done
  dot_work="$(mktemp -d -t nixos-dot.XXXXXXXX)"
  trap 'rm -rf -- "$dot_work"' EXIT
  clone_dots "$dot_work/nixos"
  bash "$dot_work/nixos/shared/installer/prepare-configs.sh" "$HOME" \
    "$dot_work/nixos/shared/installer/update-dotfiles.sh"
  bash "$HOME/.dot/configs/run_me.sh" "$@"
  exit
fi
if [[ "${1:-}" == --install ]]; then
  export NIXOS_INSTALL_ACTION=install
  shift
fi
if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then
  echo "Usage: install.sh [--install] [laptop|server|phone|iot] [path/to/disko.nix]"
  echo "Run from a checkout, it builds that checkout; piped, it builds GitHub's main."
  echo "Installed machines keep only their identity in /etc/nixos."
  echo "Every machine keeps this repository in ~/.dot; outside NixOS it only links the dotfiles."
  echo "A live system (or --install) starts saved/new device installation."
  echo "Choose an existing Disko file or create one through the prompts."
  exit 0
fi
[[ $# -le 2 ]] || die "Usage: install.sh [laptop|server|phone|iot] [path/to/disko.nix]"
for tool in curl nix cp mktemp find; do
  command -v "$tool" >/dev/null || die "$tool is missing; use a system with Nix installed"
done
case "$(uname -m)" in
  x86_64) oslo_system=x86_64-linux ;;
  aarch64) oslo_system=aarch64-linux ;;
  *) die "Supported architectures: x86_64 and aarch64" ;;
esac
exec 3<>/dev/tty || die "An interactive terminal is required"

install_work="$(mktemp -d -t nixos-install.XXXXXXXX)"
trap 'rm -rf -- "$install_work"' EXIT
source_dir=""
refresh_checkout=false
# A checkout builds itself, local edits included; piped, GitHub's main is cloned.
if [[ -f "${BASH_SOURCE[0]:-}" ]]; then
  source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  # An older installation's full checkout in /etc/nixos pulls before it is retired.
  if [[ "$source_dir" == /etc/nixos ]]; then refresh_checkout=true; fi
fi
repo_dir="$install_work/nixos"
if [[ -n "$source_dir" && -f "$source_dir/flake.nix" && -f "$source_dir/shared/installer/install.lua" ]]; then
  if command -v git >/dev/null && git -C "$source_dir" rev-parse --git-dir >/dev/null 2>&1; then
    # Stage the complete checkout, including local edits, without copying
    # ignored runtime files or sockets. Keep a usable remote for future pulls.
    spin_run "Staging repository..." git clone --no-hardlinks -- "$source_dir" "$repo_dir"
    origin_url="$(git -C "$source_dir" remote get-url origin)"
    git -C "$repo_dir" remote set-url origin "$origin_url"
    while IFS= read -r -d '' relative; do
      if [[ -f "$source_dir/$relative" || -L "$source_dir/$relative" ]]; then
        mkdir -p -- "$(dirname -- "$repo_dir/$relative")"
        cp -a -- "$source_dir/$relative" "$repo_dir/$relative"
      else
        rm -f -- "$repo_dir/$relative"
      fi
    done < <(git -C "$source_dir" ls-files -z --cached --others --exclude-standard)
    # A clone has no empty folders; these are the ones local deletions emptied.
    find "$repo_dir" -mindepth 1 -depth -type d -empty -not -path "$repo_dir/.git/*" -delete
    if $refresh_checkout; then
      spin_run "Pulling latest commits..." git -C "$repo_dir" pull --ff-only
    fi
  else
    mkdir -p "$repo_dir"
    cp -a "$source_dir/flake.nix" "$source_dir/shared" "$source_dir/devices" \
      "$source_dir/configs" "$source_dir/services" "$source_dir/install.sh" "$source_dir/discio.sh" "$repo_dir/"
    [[ ! -f "$source_dir/README.md" ]] || cp -a "$source_dir/README.md" "$repo_dir/"
  fi
else
  clone_dots "$repo_dir"
fi
# Resolve the newest signed normal Oslo output by its stable cache name.
cache_host="bank.bresilla.com"
if curl -fsSL --connect-timeout 15 https://bank.bresilla.com/-/pins > "$install_work/pins.json"; then
  :
elif curl -fsSL --connect-timeout 15 https://cache.bresilla.com/-/pins > "$install_work/pins.json"; then
  cache_host="cache.bresilla.com"
else
  local_attic=/var/lib/nixos-containers/bank/var/lib/atticd
  if [[ -r "$local_attic/pins.json" && -r "$local_attic/server.db" ]] && command -v sqlite3 >/dev/null && command -v jq >/dev/null; then
    echo "bank.bresilla.com/-/pins unreachable; reading local atticd pins on hive..." >&2
    sqlite3 -readonly -json "$local_attic/server.db" \
      "SELECT c.name AS cache_name, o.store_path FROM object o JOIN cache c ON c.id = o.cache_id WHERE c.deleted_at IS NULL AND c.is_public = 1" \
      | jq --slurpfile pins "$local_attic/pins.json" '
          (reduce .[] as $r ({}; .[$r.store_path] = ((.[$r.store_path] // []) + [$r.cache_name] | unique | sort))) as $held
          | ($pins[0] | to_entries | sort_by(.key)
            | map({name: .key, lastRevision: {storePath: .value.storePath}, caches: ($held[.value.storePath] // [])})
            | map(select((.caches | length) > 0)))
        ' > "$install_work/pins.json"
  else
    die "Failed to fetch cache pins from https://bank.bresilla.com/-/pins"
  fi
fi
oslo_store="$(OSLO_PINS_FILE="$install_work/pins.json" OSLO_SYSTEM="$oslo_system" nix --extra-experimental-features nix-command eval --impure --raw --expr '
  let pins = builtins.fromJSON (builtins.readFile (builtins.getEnv "OSLO_PINS_FILE"));
      matches = builtins.filter (pin: pin.name == "oslo-" + builtins.getEnv "OSLO_SYSTEM") pins;
  in if builtins.length matches == 1 then (builtins.head matches).lastRevision.storePath
     else throw "The normal Oslo cache pin is missing or ambiguous"')"
[[ "$oslo_store" =~ ^/nix/store/[a-z0-9]{32}-oslo- ]] || die "Invalid normal Oslo cache path"
if (( EUID != 0 )) && [[ -S /nix/var/nix/daemon-socket/socket ]]; then
  command -v sudo >/dev/null || die "sudo is required to load binaries from the signed cache"
  sudo -v <&3
fi
if [[ ! -x "$oslo_store/bin/oslo" ]]; then
  oslo_cache_url="$(read_cache "$repo_dir/shared/caches.json" url)"
  oslo_cache_url="${oslo_cache_url/https:\/\/bank.bresilla.com/https://${cache_host}}"
  nix_copy=(nix --extra-experimental-features "nix-command flakes" copy
    --from "$oslo_cache_url"
    --extra-trusted-public-keys "$(read_cache "$repo_dir/shared/caches.json" key)")
  if (( EUID != 0 )) && [[ -S /nix/var/nix/daemon-socket/socket ]]; then
    nix_copy=(sudo "${nix_copy[@]}")
  fi
  spin_run "Loading Oslo..." "${nix_copy[@]}" "$oslo_store"
fi
oslo_bin="$oslo_store/bin/oslo"
spin_run "Syncing cached binaries..." env CACHE_HOST="$cache_host" bash "$repo_dir/shared/installer/cache-binaries.sh" "$repo_dir" "$oslo_system" "$install_work/pins.json"
OSLO_BIN="$oslo_bin" "$oslo_bin" --norc "$repo_dir/shared/installer/install.lua" "$repo_dir" "$@" <&3
