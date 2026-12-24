{ pkgs, ... }:

# `open FILE...` picks the program from the file's contents. On a desktop it runs there;
# over SSH from a machine with one it runs through `way` and shows up on that desktop.
let
  open = pkgs.writeShellApplication {
    name = "open";
    runtimeInputs = with pkgs; [ coreutils file less util-linux ];
    text = ''
      if [ $# -eq 0 ]; then
        echo "usage: open FILE|DIRECTORY|LINK..." >&2
        exit 2
      fi

      # Programs started before a hexe reattach keep the old values; hexe's file has the live ones.
      if [ -n "''${HEXE_CLIENT_ENV:-}" ] && [ -r "$HEXE_CLIENT_ENV" ]; then
        while IFS= read -r line; do
          case "$line" in
            '!WAYLAND_DISPLAY'|'!DISPLAY'|'!WAYPIPE_SOCK'|'!HYPRLAND_INSTANCE_SIGNATURE') unset "''${line#!}" ;;
            WAYLAND_DISPLAY=*|DISPLAY=*|WAYPIPE_SOCK=*|HYPRLAND_INSTANCE_SIGNATURE=*) export "''${line?}" ;;
          esac
        done < "$HEXE_CLIENT_ENV"
      fi
      if [ -n "''${WAYLAND_DISPLAY:-}" ]; then where=here
      elif [ -n "''${WAYPIPE_SOCK:-}" ]; then where=way
      else where=terminal
      fi

      failed=0
      fail() { echo "open: $*" >&2; failed=1; }

      # Runs a window in the background, and still reports one that fails right away.
      window() {
        local log pid
        if [ "$where" = way ]; then set -- way "$@"
        else
          [ "$1" = --x11 ] && shift
          command -v "$1" > /dev/null || { fail "$1 is not installed here"; return; }
        fi
        log=$(mktemp)
        setsid "$@" < /dev/null > "$log" 2>&1 &
        pid=$!
        sleep 0.7
        if ! kill -0 "$pid" 2> /dev/null && ! wait "$pid"; then
          fail "$* failed:"
          tail -n 5 "$log" >&2
        fi
        rm -f "$log"
      }
      # The desktop's own choice, for links and files without a program below.
      desktop() {
        if [ "$where" = here ]; then window xdg-open "$1"
        else fail "$1: no program for $2 over SSH"
        fi
      }

      images=() media=() documents=() texts=() folders=()
      for item in "$@"; do
        case "$item" in
          file://*) item=''${item#file://}; printf -v item '%b' "''${item//%/\\x}" ;;
          *://*|mailto:*)
            if [ "$where" = way ]; then window --x11 surf "$item"; else desktop "$item" "links"; fi
            continue ;;
        esac
        # A name starting with a dash must not read as an option.
        case "$item" in -*) item=./$item ;; esac
        [ -e "$item" ] || { fail "$item: no such file"; continue; }
        [ -r "$item" ] || { fail "$item: not readable"; continue; }
        type=$(file --brief --dereference --mime-type -- "$item")
        case "$type" in
          inode/directory) folders+=("$item") ;;
          text/html)
            if [ "$where" = way ]; then window --x11 surf "$(realpath "$item")"
            elif [ "$where" = here ]; then desktop "$item" "$type"
            else texts+=("$item")
            fi ;;
          image/vnd.djvu*|application/pdf|application/postscript|application/epub+zip) documents+=("$item") ;;
          image/*) images+=("$item") ;;
          video/*|audio/*|application/ogg) media+=("$item") ;;
          text/*|inode/x-empty|application/json|application/x-ndjson|application/javascript|application/xml|application/toml|application/yaml|application/x-*script) texts+=("$item") ;;
          *)
            # Containers the contents alone do not settle.
            case "''${item,,}" in
              *.mp4|*.mkv|*.webm|*.avi|*.mov|*.ts|*.mp3|*.flac|*.opus|*.m4a) media+=("$item") ;;
              *.cbz|*.xps) documents+=("$item") ;;
              *) desktop "$item" "$type" ;;
            esac ;;
        esac
      done

      if [ "$where" = terminal ]; then
        [ ''${#media[@]} -eq 0 ] || fail "''${media[*]}: this session has no desktop to show on"
        for item in "''${images[@]}"; do
          if command -v chafa > /dev/null; then chafa -- "$item"; else fail "$item: chafa is not installed here"; fi
        done
        for item in "''${documents[@]}"; do
          if command -v pdftotext > /dev/null; then pdftotext -layout "$item" - | less
          else fail "$item: pdftotext is not installed here"
          fi
        done
      else
        [ ''${#images[@]} -eq 0 ] || window imv "''${images[@]}"
        [ ''${#media[@]} -eq 0 ] || window mpv --force-window=yes "''${media[@]}"
        [ ''${#documents[@]} -eq 0 ] || window zathura "''${documents[@]}"
      fi

      # These stay in this terminal.
      if [ ''${#texts[@]} -gt 0 ]; then
        if [ -t 0 ] && [ -t 1 ]; then
          nvim "''${texts[@]}" || failed=1
        else
          for item in "''${texts[@]}"; do desktop "$item" "text without a terminal"; done
        fi
      fi
      for item in "''${folders[@]}"; do
        if [ -t 0 ] && [ -t 1 ]; then trek "$item" || failed=1
        else desktop "$item" "folders without a terminal"
        fi
      done
      exit "$failed"
    '';
  };
in
{
  environment.systemPackages = [ open ];
}
