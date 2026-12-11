#!/usr/bin/env bash
set -euo pipefail
user_home="${1:?user home required}"
update="${2:?checkout updater required}"
checkout="$user_home/.dot"
fetch=https://github.com/bresilla/nixos.git
push=git@github.com:bresilla/nixos.git

test -d "$user_home" || { echo "User home does not exist: $user_home" >&2; exit 1; }
# Root writes Git metadata here; the owner keeps access even if a merge stops.
trap 'test ! -d "$checkout" || chown -R -h --reference="$user_home" "$checkout"' EXIT

origin=""
if [[ -e "$checkout/.git" ]]; then
  origin="$(git -c safe.directory="$checkout" -C "$checkout" remote get-url origin 2>/dev/null || true)"
  origin="${origin%/}"; origin="${origin%.git}"
fi
# An older dotfiles checkout, or anything else, moves aside; nothing is deleted.
if [[ ( -e "$checkout" || -L "$checkout" ) && "$origin" != */bresilla/nixos && "$origin" != *:bresilla/nixos ]]; then
  old="$checkout.old-dotfiles"
  [[ ! -e "$old" ]] || old="$old.$(date +%Y%m%d%H%M%S)"
  mv -- "$checkout" "$old"
  echo "Moved the previous $checkout to $old."
fi

if [[ -e "$checkout" ]]; then
  # ~/.config links here, so a checkout that cannot fast-forward stays as it is.
  bash "$update" "$checkout" main || echo "Left $checkout as it is; ~/.config links to its current files." >&2
else
  if ! GIT_TERMINAL_PROMPT=0 git clone -- "$fetch" "$checkout"; then
    GIT_TERMINAL_PROMPT=0 git clone -- https://veco.bresilla.com/bresilla/nixos.git "$checkout"
    git -C "$checkout" remote set-url origin "$fetch"
  fi
  git -C "$checkout" remote set-url --push origin "$push"
fi
