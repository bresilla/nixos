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

  # Reads one key from the settings file.
  getter = ''
    get() { sed -n "s/^$1=//p" ${state}/settings 2>/dev/null | head -n1; }
  '';

  # The service: the kept settings as lnxrouter's arguments.
  serve = pkgs.writeShellScript "hotspot-serve" ''
    set -eu
    PATH=${lib.makeBinPath [ pkgs.gnused pkgs.coreutils ]}:$PATH
    ${getter}
    set -- --ap ${cfg.interface} "$(get name)" --virt-name ${iface} -g ${gateway} --no-haveged
    case "$(get security)" in
      open) ;;
      wpa1+2) set -- "$@" -p "$(get password)" -w 1+2 ;;
      *) set -- "$@" -p "$(get password)" -w 2 ;;
    esac
    [ "$(get band)" = 5 ] && set -- "$@" --freq-band 5
    c=$(get channel); [ -z "$c" ] || set -- "$@" -c "$c"
    [ "$(get hidden)" = 1 ] && set -- "$@" --hidden
    [ "$(get isolate)" = 1 ] && set -- "$@" --isolate-clients
    ${lib.optionalString (cfg.country != null) ''set -- "$@" --country ${cfg.country}''}
    exec ${pkgs.linux-router}/bin/lnxrouter "$@"
  '';

  root = pkgs.writeShellApplication {
    name = "hotspot-root";
    runtimeInputs = with pkgs; [ coreutils gnused gnugrep systemd iproute2 linux-router ];
    text = ''
      ${getter}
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
              band) [[ "$value" =~ ^(2\.4|5)$ ]] || { echo "the band is 2.4 or 5" >&2; exit 1; } ;;
              channel) [[ "$value" =~ ^[0-9]{0,3}$ ]] || { echo "a channel is a number" >&2; exit 1; } ;;
              hidden|isolate) [[ "$value" =~ ^[01]$ ]] || exit 1 ;;
              *) echo "no setting $key" >&2; exit 1 ;;
            esac
            grep -v "^$key=" ${state}/settings > ${state}/settings.new || true
            printf '%s=%s\n' "$key" "$value" >> ${state}/settings.new
            mv ${state}/settings.new ${state}/settings
          done
          ;;
        # The settings without the password.
        show) grep -v '^password=' ${state}/settings 2>/dev/null || true ;;
        # Whether a password is needed and kept.
        ready)
          [ -n "$(get name)" ] || exit 2
          [ "$(get security)" = open ] || [ -n "$(get password)" ] || exit 3
          ;;
        up)
          systemctl restart hotspot
          for _ in $(seq 20); do
            ip -4 -o addr show dev ${iface} 2>/dev/null | grep -q inet && { echo "hotspot up: $(get name)"; exit 0; }
            systemctl is-active -q hotspot || break
            sleep 1
          done
          echo "not up: hotspot log" >&2; exit 1
          ;;
        down) systemctl stop hotspot ;;
        status)
          if systemctl is-active -q hotspot; then
            n=$(lnxrouter --lc ${iface} 2>/dev/null | grep -cE '([0-9a-f]{2}:){5}' || true)
            echo "up    $(get name)  $(get security)  $(get band) GHz  ${gateway}/24  clients $n"
          else echo "down  $(get name)"; fi
          ;;
        clients) exec lnxrouter --lc ${iface} ;;
        # The string a phone's camera joins with.
        qr)
          esc() { printf %s "$1" | sed 's/[\\;,:"]/\\&/g'; }
          t=WPA; [ "$(get security)" = open ] && t=nopass
          printf 'WIFI:T:%s;S:%s;' "$t" "$(esc "$(get name)")"
          [ "$t" = nopass ] || printf 'P:%s;' "$(esc "$(get password)")"
          [ "$(get hidden)" = 1 ] && printf 'H:true;'
          printf ';\n'
          ;;
        log) exec journalctl -u hotspot -n "''${1:-40}" --no-pager ;;
        *) echo "hotspot-root: set, show, ready, up, down, status, clients, qr or log" >&2; exit 1 ;;
      esac
    '';
  };

  hotspot = pkgs.writeTextFile {
    name = "hotspot";
    executable = true;
    destination = "/bin/hotspot";
    text = builtins.replaceStrings [ "@oslo@" "@path@" ] [
      "${termworks.oslo.packages.${pkgs.stdenv.hostPlatform.system}.oslo}/bin/oslo"
      (lib.makeBinPath [ pkgs.coreutils pkgs.qrencode ])
    ] (builtins.readFile ./hotspot.oslo);
  };
in
{
  options.bresilla.services.hotspot = {
    enable = lib.mkEnableOption "a Wi-Fi hotspot on demand (hotspot up)";
    interface = lib.mkOption {
      type = lib.types.str;
      default = "wlan0";
      description = "The Wi-Fi card the hotspot shares; its own connection stays up.";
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
