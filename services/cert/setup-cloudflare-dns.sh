#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  exec sudo "$0" "$@"
fi

uid=524288
dir=/var/lib/acme-secrets
env_file="$dir/cloudflare.env"
containers=(bank cast desk gate info silo veco warp)
domains=(
  bank.bresilla.com
  cache.bresilla.com
  cast.bresilla.com
  desk.bresilla.com
  gate.bresilla.com
  info.bresilla.com
  silo.bresilla.com
  veco.bresilla.com
  git.bresilla.com
  warp.bresilla.com
)

read -r -s -p "Paste Cloudflare API token (Zone:DNS:Edit on bresilla.com): " token
echo ""
token="$(printf '%s' "$token" | tr -d '[:space:]')"
[[ -n "$token" ]] || { echo "error: empty token" >&2; exit 1; }

install -d -m 0750 -o "$uid" -g "$uid" "$dir"
tmp="$(mktemp "$dir/.cloudflare.env.XXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
printf 'CF_API_TOKEN=%s\n' "$token" > "$tmp"
chown "$uid:$uid" "$tmp"
chmod 0400 "$tmp"
mv -f "$tmp" "$env_file"
echo "Saved $env_file (0400, $uid:$uid)."

echo "Clearing cached step-ca certs and restarting Caddy in all ${#containers[@]} containers..."
for c in "${containers[@]}"; do
  rm -rf "/var/lib/nixos-containers/$c/var/lib/caddy/.local/share/caddy/certificates"
  nixos-container run "$c" -- systemctl restart caddy
done

echo "Waiting 25s for DNS-01 issuance..."
sleep 25

echo "Checking active TLS issuers:"
for d in "${domains[@]}"; do
  issuer="$(curl -sSvI --max-time 10 "https://$d/" 2>&1 | sed -n 's/^\*  issuer: //p' | head -n 1 || true)"
  printf "  %-22s %s\n" "$d" "${issuer:-<pending>}"
done
