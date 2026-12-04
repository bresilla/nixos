data=${XDG_DATA_HOME:-"$HOME/.local/share"}
if [[ -d "$data/secy" && ! -L "$data/besa" ]]; then
  if [[ ! -e "$data/besa" || -n "$(find "$data/besa" -maxdepth 0 -type d -empty)" ]]; then
    mv -T -- "$data/secy" "$data/besa"
  fi
fi

[[ -d "$data/besa" ]] || exit 0
cd -- "$data/besa"
for old in vault.pkv vault.pkv.passwords; do
  case "$old" in
    vault.pkv) new=vault.pkv.passkey ;;
    vault.pkv.passwords) new=vault.pkv.password ;;
  esac
  for suffix in '' .tpm .lock .tx .stage .prev .tpm.stage .tpm.prev; do
    if [[ -e "$old$suffix" ]]; then
      mv -T --update=none-fail -- "$old$suffix" "$new$suffix"
    fi
  done
done
