#!/usr/bin/env bash
# Copies the coordinator's encrypted backups from Gate into gopass.
set -euo pipefail
net=${1:-skynet0}
host=${2:-bresilla@gate.bresilla.com}
store=$(gopass config mounts.path 2>/dev/null || echo "$HOME/.local/share/pass")
dir="$store/services/gate/innernet/$net"
[[ "$net" =~ ^skynet[0-9]+$ ]]
[[ "$host" =~ ^([A-Za-z0-9][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._-]*$ ]]

mkdir -p -- "$dir"
stage=$(mktemp -d "$(git -C "$store" rev-parse --absolute-git-dir)/net-import.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
for name in server db oidc; do
  scp -q -- "$host:/var/lib/nixos-containers/innernet/var/lib/net-export/$net/$name.age" "$stage/$name.age"
done
bash "$(dirname "$0")/../keep/check-exports.sh" "$store/.age-recipients" "$stage"/*.age
for name in server db oidc; do
  mv -fT -- "$stage/$name.age" "$dir/$name.age"
done

path="services/gate/innernet/$net"
git -C "$store" add -- "$path"
if git -C "$store" diff --cached --quiet -- "$path"; then
  echo "gopass holds Gate's latest copies of $net"
else
  git -C "$store" -c commit.gpgsign=false commit -q -m "chore(net): back up $net on Gate" -- "$path"
  git -C "$store" push -q
  echo "saved $path/{server,db,oidc} in gopass"
fi
