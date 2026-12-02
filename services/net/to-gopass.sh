#!/usr/bin/env bash
# Copies the coordinator's encrypted backups from Gate into gopass.
set -euo pipefail
net=${1:-skynet0}
host=${2:-bresilla@gate.bresilla.com}
store=$(gopass config mounts.path 2>/dev/null || echo "$HOME/.local/share/pass")
dir="$store/services/gate/innernet/$net"
[[ "$net" =~ ^skynet[0-9]+$ ]]

mkdir -p "$dir"
for name in server db oidc; do
  scp -q "$host:/var/lib/nixos-containers/innernet/var/lib/net-export/$net/$name.age" "$dir/$name.age.new"
  grep -aFxq -m1 'age-encryption.org/v1' "$dir/$name.age.new"
  if cmp -s "$dir/$name.age.new" "$dir/$name.age" 2>/dev/null; then
    rm "$dir/$name.age.new"
  else
    mv "$dir/$name.age.new" "$dir/$name.age"
  fi
done

path="services/gate/innernet/$net"
git -C "$store" add "$path"
if git -C "$store" diff --cached --quiet -- "$path"; then
  echo "gopass holds Gate's latest copies of $net"
else
  git -C "$store" -c commit.gpgsign=false commit -q -m "chore(net): back up $net on Gate" -- "$path"
  git -C "$store" push -q
  echo "saved $path/{server,db,oidc} in gopass"
fi
