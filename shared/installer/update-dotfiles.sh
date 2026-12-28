#!/usr/bin/env bash
set -euo pipefail
checkout="${1:?checkout required}"
revision="${2:?revision required}"
git=(git -c safe.directory="$checkout" -C "$checkout")
log="$(mktemp)"
trap 'rm -f -- "$log"' EXIT

before="$("${git[@]}" rev-parse --short HEAD 2>/dev/null || true)"
# Root fetches without keys, so always over HTTPS whatever origin points at.
refspec="+$revision:refs/remotes/origin/$revision"
if ! GIT_TERMINAL_PROMPT=0 "${git[@]}" fetch https://github.com/bresilla/nixos.git "$refspec" >"$log" 2>&1; then
  if ! GIT_TERMINAL_PROMPT=0 "${git[@]}" fetch https://veco.bresilla.com/bresilla/nixos.git "$refspec" >"$log" 2>&1; then
    cat "$log" >&2
    exit 1
  fi
fi
# Fast-forward upstream while saving and restoring tracked local preferences.
# Untracked files remain in place. Divergent commits or collisions stop here.
if ! "${git[@]}" -c user.name='Dotfiles update' -c user.email=dotfiles@localhost \
  merge --ff-only --autostash FETCH_HEAD >"$log" 2>&1; then
  cat "$log" >&2
  exit 1
fi
if [[ -n "$("${git[@]}" diff --name-only --diff-filter=U)" ]]; then
  echo "Dotfiles updated, but local edits conflict. Resolve the files in $checkout before updating again; Git retained the autostash." >&2
  exit 1
fi
after="$("${git[@]}" rev-parse --short HEAD)"
if [[ "$after" != "$before" ]]; then
  echo "Dotfiles updated: ${before:-none} -> $after."
fi
