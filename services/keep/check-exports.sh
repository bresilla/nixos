#!/usr/bin/env bash
set -euo pipefail
recipients=$1
shift
(( $# > 0 ))
count=$(awk 'NF && $1 !~ /^#/ { if (NF != 1 || $1 !~ /^age1tagpq1/ || seen[$1]++) exit 1; n++ } END { print n+0 }' "$recipients")
(( count > 0 ))
for file in "$@"; do
  if ! age-inspect --json "$file" | jq -e --argjson n "$count" '
    .stanza_types | length == $n and all(.[]; . == "mlkem768p256tag" or . == "mlkem768p256tagv2")
  ' >/dev/null; then
    echo "Unexpected age recipients in ${file##*/}. Import stopped." >&2
    exit 1
  fi
done
