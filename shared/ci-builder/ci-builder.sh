# Sets up, shows or removes this machine as a CI builder for build.bresilla.com.
# Any Linux with Nix (as a daemon) and systemd; on NixOS use the
# bresilla.nix.ciBuilder options instead.
usage() {
  cat <<EOF
usage: sudo ci-builder setup
       sudo ci-builder status
       sudo ci-builder remove

setup: emulation for $PLATFORMS and a nix-ssh login only the ci container's
key may use. Give Hive the builder's reachable Innernet, LAN or NetBird address.
EOF
  exit "${1:-0}"
}

action=${1:-}
[ "$action" = setup ] || [ "$action" = status ] || [ "$action" = remove ] || usage 1
shift
case ${1:-} in -h|--help) usage ;; esac
[ $# -eq 0 ] || usage 1

[ "$(id -u)" = 0 ] || { echo "run it with sudo" >&2; exit 1; }
[ -e /etc/NIXOS ] && { echo "On NixOS, set bresilla.nix.ciBuilder.enable" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "needs systemd" >&2; exit 1; }

# Determinate's installer keeps local settings in nix.custom.conf.
nixconf=/etc/nix/nix.conf
[ -e /etc/nix/nix.custom.conf ] && nixconf=/etc/nix/nix.custom.conf
self=$(readlink -f "$0")
home=/var/lib/nix-ssh
unit=/etc/systemd/system/nix-ci-cicd0.service

drop_block() {
  [ -e "$nixconf" ] && sed -i '/^# nix-ci-builder begin$/,/^# nix-ci-builder end$/d' "$nixconf"
  return 0
}

if [ "$action" = status ]; then
  echo "emulation:"
  for p in $PLATFORMS; do
    printf '  %-14s %s\n' "$p" "$(head -1 "/proc/sys/fs/binfmt_misc/nix-ci-$p" 2>/dev/null || echo "not registered")"
  done
  echo "nix: $(grep -A3 '^# nix-ci-builder begin' "$nixconf" 2>/dev/null | grep extra-platforms || echo "not set up")"
  echo "login: $(grep -c ci-ci-builder "$home/.ssh/authorized_keys" 2>/dev/null || echo 0) ci key(s) for nix-ssh"
  exit 0
fi

if [ -f "$unit" ]; then
  systemctl disable --now nix-ci-cicd0.service
  if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
    ufw --force delete allow in on cicd0 to any port 22 proto tcp >/dev/null
  fi
  if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    if firewall-cmd --permanent --zone=trusted --query-interface=cicd0 >/dev/null; then
      firewall-cmd --permanent --zone=trusted --remove-interface=cicd0 >/dev/null
      firewall-cmd --reload >/dev/null
    fi
  fi
  rm -f "$unit" /etc/wireguard/cicd0.conf
  systemctl daemon-reload
fi

if [ "$action" = remove ]; then
  rm -f /etc/binfmt.d/nix-ci-builder.conf /nix/var/nix/gcroots/nix-ci-builder
  for p in $PLATFORMS; do [ -e "/proc/sys/fs/binfmt_misc/nix-ci-$p" ] && echo -1 > "/proc/sys/fs/binfmt_misc/nix-ci-$p"; done
  drop_block
  systemctl daemon-reload
  systemctl restart nix-daemon.service 2>/dev/null || true
  rm -f "$home/.ssh/authorized_keys"
  echo "CI builder configuration removed"
  exit 0
fi

# Everything below runs from the Nix store; this root keeps it there.
nix-store --add-root /nix/var/nix/gcroots/nix-ci-builder -r "$self" >/dev/null

echo "emulation for $PLATFORMS"
install -D -m 0644 "$BINFMT" /etc/binfmt.d/nix-ci-builder.conf
for p in $PLATFORMS; do [ -e "/proc/sys/fs/binfmt_misc/nix-ci-$p" ] && echo -1 > "/proc/sys/fs/binfmt_misc/nix-ci-$p"; done
systemctl restart systemd-binfmt.service

echo "nix: extra platforms, nix-ssh trusted"
drop_block
cat >> "$nixconf" <<EOF2
# nix-ci-builder begin
extra-platforms = $PLATFORMS
extra-trusted-users = nix-ssh
$([ -n "$SANDBOX_LIST" ] && echo "extra-sandbox-paths = $(tr "\n" " " < "$SANDBOX_LIST")")
# nix-ci-builder end
EOF2
systemctl restart nix-daemon.service

echo "nix-ssh: only the ci container's key, only nix-daemon --stdio"
id nix-ssh >/dev/null 2>&1 || useradd --system --home-dir "$home" --create-home --shell /bin/sh nix-ssh
daemon=$(command -v nix-daemon || echo /nix/var/nix/profiles/default/bin/nix-daemon)
install -d -m 0700 -o nix-ssh -g "$(id -gn nix-ssh)" "$home/.ssh"
echo "restrict,command=\"$daemon --stdio\" $CI_KEY" > "$home/.ssh/authorized_keys"
chown nix-ssh "$home/.ssh/authorized_keys"
chmod 0600 "$home/.ssh/authorized_keys"
systemctl is-active -q sshd.service || systemctl is-active -q ssh.service \
  || echo "   warning: no running sshd; install and start openssh-server"

host=$(hostname -s)
cat <<EOF2

On https://build.bresilla.com/-/builders add $host with its Innernet, LAN or NetBird
address, then select "Fetch host key" and assign its build systems.
Check the local configuration with sudo ci-builder status.
EOF2
