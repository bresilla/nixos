#!/usr/bin/env bash
# Copies a server's encrypted secrets into gopass and commits them. They are already
# encrypted to the store's own recipients, so no YubiKey is needed here; one is needed
# only to read them back (README.md).
#   to-gopass.sh [host] [address]      default: hive hive.netbird
set -euo pipefail
host=${1:-hive}
address=${2:-$host.netbird}
store=$(gopass config mounts.path 2>/dev/null || echo "$HOME/.local/share/pass")
dir="$store/services/$host/keep"
[[ "$host" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]

mkdir -p "$dir"
stage=$(mktemp -d "$(git -C "$store" rev-parse --absolute-git-dir)/keep-import.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
scp -q "$address:/var/lib/server-keep/*.age" "$stage/"
bash "$(dirname "$0")/check-exports.sh" "$store/.age-recipients" "$stage"/*.age
for file in "$stage"/*.age; do
  mv -fT -- "$file" "$dir/${file##*/}"
done

path="services/$host/keep"
git -C "$store" add -- "$path"
if git -C "$store" diff --cached --quiet -- "$path"; then
  echo "gopass already holds $host's latest secrets"
else
  git -C "$store" -c commit.gpgsign=false commit -q -m "chore(secrets): back up $host" -- "$path"
  git -C "$store" push -q
  echo "saved $(ls "$dir" | sed 's/\.age$//' | tr '\n' ' ')in services/$host/keep/"
fi
