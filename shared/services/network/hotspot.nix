# A Wi-Fi hotspot on demand: `hotspot up` shares this machine's internet through a second,
# virtual interface on the Wi-Fi card, so its own Wi-Fi stays connected. lnxrouter runs
# hostapd, dnsmasq and the NAT; the settings are kept between runs.
{ config, lib, pkgs, termworks, ... }:

let
  cfg = config.bresilla.services.hotspot;
  user = config.bresilla.user.name;
  state = "/var/lib/hotspot";
  iface = "hot0";
  gateway = "192.168.42.1";
  run = "/run/hotspot";

  # Reads one key from the settings file; the card falls back to the configured one.
  getter = ''
    get() { sed -n "s/^$1=//p" ${state}/settings 2>/dev/null | head -n1 || true; }
    card() { local c; c=$(get card); echo "''${c:-${cfg.interface}}"; }
  '';

  # The service: the kept settings as lnxrouter's arguments.
  serve = pkgs.writeShellScript "hotspot-serve" ''
    set -eu
    PATH=${lib.makeBinPath [ pkgs.gnused pkgs.coreutils ]}:$PATH
    ${getter}
    set -- --ap "$(card)" "$(get name)" --virt-name ${iface} -g ${gateway} --no-haveged
    case "$(get security)" in
      open) ;;
      wpa1+2) set -- "$@" -p "$(get password)" -w 1+2 ;;
      *) set -- "$@" -p "$(get password)" -w 2 ;;
    esac
    case "$(get band)" in
      5) set -- "$@" --freq-band 5 ;;
      2.4) set -- "$@" --freq-band 2.4 ;;
    esac
    c=$(get channel); [ -z "$c" ] || set -- "$@" -c "$c"
    [ "$(get hidden)" = 1 ] && set -- "$@" --hidden
    [ "$(get isolate)" = 1 ] && set -- "$@" --isolate-clients
    ${lib.optionalString (cfg.country != null) ''set -- "$@" --country ${cfg.country}''}
    exec ${pkgs.linux-router}/bin/lnxrouter "$@"
  '';

  root = pkgs.writeShellApplication {
    name = "hotspot-root";
    runtimeInputs = with pkgs; [ coreutils gnused gnugrep gawk findutils systemd iproute2 iw jq linux-router util-linux networkmanager ];
    text = ''
      ${getter}
      band() { awk -v f="$1" 'BEGIN { print (f >= 5000 ? "5" : "2.4") }'; }

      # The card's own connection as "ssid<TAB>freq", empty when it has none.
      link() {
        iw dev "$1" link 2>/dev/null | awk '/^\s*SSID:/ {sub(/^\s*SSID: /, ""); s = $0} /freq:/ {f = int($2)} END {if (f) printf "%s\t%s\n", s, f}'
      }

      # Whether the card may start a network on that frequency.
      transmits() {
        local phy; phy=$(cat "/sys/class/net/$1/phy80211/name" 2>/dev/null) || return 0
        ! iw phy "$phy" channels 2>/dev/null | awk -v f="$2" '
          /^\s*\* [0-9]+ MHz/ { on = (int($2) == f) ; next }
          on && /No IR|disabled/ { bad = 1 }
          END { exit !bad }'
      }

      # Frees the card: its radio on, and it joins no Wi-Fi by itself while the hotspot runs.
      # What was changed is kept in ${run}, for release to put back.
      claim() {
        local c=$1 rf
        mkdir -p ${run}
        for rf in /sys/class/net/"$c"/phy80211/rfkill*; do
          [ -e "$rf/soft" ] || continue
          [ "$(cat "$rf/hard")" = 0 ] || { echo "$c is switched off by a hardware switch or the firmware" >&2; exit 1; }
          if [ "$(cat "$rf/soft")" = 1 ]; then
            cat "$rf/index" > ${run}/unblocked
            echo "turning $c's radio on" >&2
          fi
        done
        if [ -z "$(link "$c")" ] && [ "$(nmcli -g GENERAL.AUTOCONNECT device show "$c" 2>/dev/null)" = yes ]; then
          nmcli device set "$c" autoconnect no && echo "$c" > ${run}/noauto
        fi
        if [ -s ${run}/unblocked ]; then
          rfkill unblock "$(cat ${run}/unblocked)"
          sleep 1
        fi
      }

      # Puts back what claim changed.
      release() {
        if [ -s ${run}/noauto ]; then nmcli device set "$(cat ${run}/noauto)" autoconnect yes || true; fi
        if [ -s ${run}/reconnect ]; then nmcli device connect "$(cat ${run}/reconnect)" >/dev/null 2>&1 || true; fi
        if [ -s ${run}/unblocked ]; then rfkill block "$(cat ${run}/unblocked)" || true; fi
        rm -f ${run}/noauto ${run}/reconnect ${run}/unblocked
      }

      # Another interface with a default route: the internet does not need the card's own Wi-Fi.
      elsewhere() {
        ip -o route show default 2>/dev/null \
          | awk '{for (i = 1; i < NF; i++) if ($i == "dev") print $(i + 1)}' | grep -vxF "$1" | head -n1 || true
      }

      # Takes the card off its Wi-Fi for the hotspot when another interface carries the internet.
      vacate() {
        local c=$1 ssid freq other
        IFS=$'\t' read -r ssid freq < <(link "$c") || return 1
        other=$(elsewhere "$c")
        if [ -z "$other" ]; then
          echo "  $ssid is this machine's only internet, so it stays connected" >&2
          return 1
        fi
        echo "disconnecting $c from $ssid for the hotspot; the internet goes through $other, and $c reconnects on hotspot down" >&2
        if [ "$(nmcli -g GENERAL.AUTOCONNECT device show "$c" 2>/dev/null)" = yes ] && [ ! -s ${run}/noauto ]; then
          nmcli device set "$c" autoconnect no && echo "$c" > ${run}/noauto
        fi
        nmcli device disconnect "$c" >/dev/null && echo "$c" > ${run}/reconnect
        sleep 1
      }

      # Why the hotspot cannot start with these settings, if it cannot.
      check() {
        local c ssid freq want have ch
        c=$(card)
        [ -d "/sys/class/net/$c/wireless" ] || { echo "no Wi-Fi card $c: pick one with --card" >&2; return 1; }
        IFS=$'\t' read -r ssid freq < <(link "$c") || true
        [ -n "''${freq:-}" ] || return 0
        ch=$(iw dev "$c" info 2>/dev/null | awk '/channel/ {print $2; exit}')
        have=$(band "$freq")
        want=$(get band)
        if [ -n "$want" ] && [ "$want" != "$have" ]; then
          echo "$c is on $ssid at $have GHz (channel $ch); the hotspot shares its channel, so it cannot be $want GHz." >&2
          echo "  drop the band (-b auto), disconnect its Wi-Fi, or use another card (--card)" >&2
          return 1
        fi
        if ! transmits "$c" "$freq"; then
          echo "$c is on $ssid at $have GHz channel $ch, where this card may not start a network." >&2
          echo "  disconnect its Wi-Fi (nmcli device disconnect $c), or use another card (--card)" >&2
          return 1
        fi
      }

      # Who is connected: the radio's stations joined with dnsmasq's leases.
      clients() {
        local leases stations
        leases=$(find /dev/shm/lnxrouter_tmp -path "*lnxrouter.$(card).conf.*/dnsmasq.leases" -exec cat {} + 2>/dev/null || true)
        stations=$(iw dev ${iface} station dump 2>/dev/null | awk '
          /^Station/ { if (m) print m "\t" s "\t" t "\t" rx "\t" tx; m = $2; s = ""; t = ""; rx = 0; tx = 0 }
          /signal:/ { s = $2 } /connected time:/ { t = $3 } /rx bytes:/ { rx = $3 } /tx bytes:/ { tx = $3 }
          END { if (m) print m "\t" s "\t" t "\t" rx "\t" tx }')
        jq -nc --arg st "$stations" --arg le "$leases" '
          ($le | split("\n") | map(select(length > 0) | split(" ")) | sort_by(.[0] | tonumber? // 0)
            | map({key: .[1], value: {ip: .[2], host: (if .[3] == "*" then null else .[3] end)}}) | from_entries) as $l
          | $st | split("\n") | map(select(length > 0) | split("\t")
            | {mac: .[0], signal: (.[1] | tonumber? // null), connected: (.[2] | tonumber? // 0),
               rx: (.[3] | tonumber? // 0), tx: (.[4] | tonumber? // 0)} + ($l[.[0]] // {}))'
      }

      cmd=''${1:-}; shift || true
      case "$cmd" in
        # key=value lines on stdin, each checked, merged into the kept settings.
        set)
          umask 077; mkdir -p ${state}; touch ${state}/settings
          while IFS= read -r line; do
            key=''${line%%=*} value=''${line#*=}
            case "$key" in
              name) [ -n "$value" ] && [ "$(printf %s "$value" | wc -c)" -le 32 ] || { echo "a name is 1 to 32 bytes" >&2; exit 1; } ;;
              password) [[ "$value" =~ ^[[:print:]]{8,63}$ ]] || { echo "a password is 8 to 63 printable characters" >&2; exit 1; } ;;
              security) [[ "$value" =~ ^(wpa2|wpa1\+2|open)$ ]] || { echo "security is wpa2, wpa1+2 or open" >&2; exit 1; } ;;
              band) [[ "$value" =~ ^(2\.4|5|auto)$ ]] || { echo "the band is 2.4, 5 or auto" >&2; exit 1; }
                [ "$value" = auto ] && value= ;;
              channel) [[ "$value" =~ ^[0-9]{0,3}$ ]] || { echo "a channel is a number" >&2; exit 1; } ;;
              card) [ -d "/sys/class/net/$value/wireless" ] || { echo "$value is not a Wi-Fi card" >&2; exit 1; } ;;
              hidden|isolate) [[ "$value" =~ ^[01]$ ]] || exit 1 ;;
              *) echo "no setting $key" >&2; exit 1 ;;
            esac
            grep -v "^$key=" ${state}/settings > ${state}/settings.new || true
            [ -z "$value" ] || printf '%s=%s\n' "$key" "$value" >> ${state}/settings.new
            mv ${state}/settings.new ${state}/settings
          done
          ;;
        # Exit 2 without a name, 3 without a needed password.
        ready)
          [ -n "$(get name)" ] || exit 2
          [ "$(get security)" = open ] || [ -n "$(get password)" ] || exit 3
          ;;
        check) check ;;
        up)
          claim "$(card)"
          if ! check 2>/dev/null; then
            if [ -n "$(link "$(card)")" ]; then vacate "$(card)" || true; fi
            check || { release; exit 1; }
          fi
          systemctl restart hotspot
          for _ in $(seq 25); do
            if ip -4 -o addr show dev ${iface} 2>/dev/null | grep -q inet && iw dev ${iface} info 2>/dev/null | grep -q ssid; then
              exit 0
            fi
            systemctl is-active -q hotspot || break
            sleep 1
          done
          if systemctl is-active -q hotspot; then
            IFS=$'\t' read -r ssid freq < <(link "$(card)") || true
            echo "the hotspot started but is not broadcasting''${ssid:+: $(card) joined $ssid at $(band "$freq") GHz and took the radio}" >&2
            echo "  disconnect it (nmcli device disconnect $(card)) and run hotspot up again" >&2
          else
            echo "the hotspot did not come up; its log:" >&2
            journalctl -u hotspot -n 6 --no-pager -o cat | sed 's/^/  /' >&2
          fi
          systemctl stop hotspot; release
          exit 1
          ;;
        down) systemctl stop hotspot; release ;;
        # Everything about it as JSON; the password only as whether one is set.
        status)
          up=false ch=null freq=null uplink="" since=0 cl='[]'
          if systemctl is-active -q hotspot && ip link show ${iface} >/dev/null 2>&1; then
            up=true
            read -r ch freq < <(iw dev ${iface} info 2>/dev/null | awk '/channel/ {print $2, int(substr($3, 2)); exit}') || true
            uplink=$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')
            t=$(systemctl show --timestamp=unix -p ActiveEnterTimestamp --value hotspot)
            t=''${t#@}; since=''${t:-0}
            cl=$(clients)
          fi
          IFS=$'\t' read -r lssid lfreq < <(link "$(card)") || true
          jq -n --argjson up "$up" --arg name "$(get name)" --arg sec "$(get security)" --arg band "$(get band)" \
            --arg chan "$(get channel)" --arg card "$(card)" --argjson ch "''${ch:-null}" --argjson freq "''${freq:-null}" \
            --arg uplink "$uplink" --argjson since "$since" --argjson clients "$cl" \
            --arg hidden "$(get hidden)" --arg isolate "$(get isolate)" --argjson pass "$([ -n "$(get password)" ] && echo true || echo false)" \
            --arg lssid "''${lssid:-}" --arg lfreq "''${lfreq:-}" '
            {up: $up, name: $name, security: (if $sec == "" then "wpa2" else $sec end), password: $pass,
             band: (if $band == "" then "auto" else $band end), channel: (if $chan == "" then null else ($chan | tonumber) end),
             card: $card, interface: "${iface}", gateway: "${gateway}", subnet: "${gateway}/24",
             hidden: ($hidden == "1"), isolate: ($isolate == "1"),
             live: (if $up then {channel: $ch, freq: $freq, uplink: $uplink, since: $since} else null end),
             wifi: (if $lfreq == "" then null else {ssid: $lssid, freq: ($lfreq | tonumber)} end),
             clients: $clients}'
          ;;
        # The string a phone's camera joins with.
        qr)
          esc() { printf %s "$1" | sed 's/[\\;,:"]/\\&/g'; }
          t=WPA; [ "$(get security)" = open ] && t=nopass
          printf 'WIFI:T:%s;S:%s;' "$t" "$(esc "$(get name)")"
          [ "$t" = nopass ] || printf 'P:%s;' "$(esc "$(get password)")"
          [ "$(get hidden)" = 1 ] && printf 'H:true;'
          printf ';\n'
          ;;
        password) get password ;;
        log) exec journalctl -u hotspot -n "''${1:-40}" --no-pager -o short ;;
        *) echo "hotspot-root: set, ready, check, up, down, status, qr, password or log" >&2; exit 1 ;;
      esac
    '';
  };

  hotspot = pkgs.writeTextFile {
    name = "hotspot";
    executable = true;
    destination = "/bin/hotspot";
    text = builtins.replaceStrings [ "@oslo@" "@path@" ] [
      "${termworks.oslo.packages.${pkgs.stdenv.hostPlatform.system}.oslo}/bin/oslo"
      (lib.makeBinPath [ pkgs.coreutils pkgs.qrencode pkgs.jq ])
    ] (builtins.readFile ./hotspot.oslo);
  };
in
{
  options.bresilla.services.hotspot = {
    enable = lib.mkEnableOption "a Wi-Fi hotspot on demand (hotspot up)";
    interface = lib.mkOption {
      type = lib.types.str;
      default = "wlan0";
      description = "The Wi-Fi card the hotspot uses unless --card picks another; its own connection stays up.";
    };
    country = lib.mkOption {
      type = lib.types.nullOr (lib.types.strMatching "[A-Z]{2}");
      default = null;
      example = "NL";
      description = "The regulatory country, which decides the channels 5 GHz may use.";
    };
  };

  config = lib.mkIf cfg.enable {
    environment.systemPackages = [ hotspot root ];
    systemd.tmpfiles.rules = [ "d ${state} 0700 root root -" ];

    systemd.services.hotspot = {
      description = "Wi-Fi hotspot";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.ConditionPathExists = "${state}/settings";
      restartIfChanged = false;
      path = with pkgs; [ iw hostapd dnsmasq iptables iproute2 procps networkmanager ];
      serviceConfig.ExecStart = serve;
    };

    networking.networkmanager.unmanaged = [ "interface-name:${iface}" ];
    # DHCP and DNS from dnsmasq on the hotspot's side.
    networking.firewall.interfaces.${iface} = {
      allowedUDPPorts = [ 53 67 ];
      allowedTCPPorts = [ 53 ];
    };

    security.sudo.extraRules = [{
      users = [ user ];
      commands = [{ command = "/run/current-system/sw/bin/hotspot-root"; options = [ "NOPASSWD" ]; }];
    }];
  };
}
