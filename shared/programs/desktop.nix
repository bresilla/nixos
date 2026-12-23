{ config, lib, pkgs, pkgsUnstable, bresilla, ... }:

let
  cfg = config.bresilla.programs.desktop;
  # The cursor Hyprland is told to use; built by packages/ and pinned.
  inherit (bresilla) breezex-cursor;
in
{
  options.bresilla.programs.desktop = {
    enable = lib.mkEnableOption "desktop session utilities" // {
      default = true;
    };
    packages = lib.mkOption {
      type = lib.types.listOf lib.types.package;
      default = with pkgs; [
        adwaita-icon-theme
        alacritty
        android-tools
        brightnessctl
        chafa
        ddcutil
        ffmpeg
        bresilla.freerdp
        fzy
        grim
        hyprlock
        (bresilla.hyprpaper or hyprpaper)
        hyprpicker
        imv
        jq
        kitty
        libnotify
        material-design-icons
        material-icons
        moonlight-qt
        mpv
        nordzy-cursor-theme
        breezex-cursor
        p7zip
        pamixer
        pavucontrol
        playerctl
        poppler-utils
        quickshell
        satty
        slurp
        spotifyd
        sqlite
        # 26.05 marks surf broken; unstable has the build that works.
        pkgsUnstable.surf
        surfraw
        tesseract
        tigervnc
        wayvnc
        wev
        wf-recorder
        wl-clipboard
        zathura
      ]
      # Only machines serving the remote session.
      ++ lib.optional config.bresilla.system.remote.rdp.enable bresilla.hypr-rdp;
      description = "Non-essential desktop/session utilities installed only when the desktop feature is enabled.";
    };
  };

  config = lib.mkIf (cfg.enable && config.bresilla.features.desktop.enable) {
    # eva's clipboard watcher execs `sh`, which its unit's PATH lacks.
    systemd.user.services.eva-clipboard = lib.mkIf (config.programs.eva.enable or false) {
      path = [ pkgs.bash ];
    };
    # Screen recording for `capture video`, with the helper that may read the screen directly.
    programs.gpu-screen-recorder.enable = true;
    environment.systemPackages = cfg.packages;
    fonts.packages = with pkgs; [
      nerd-fonts.iosevka-term
      nerd-fonts.gohufont
      nerd-fonts.symbols-only
      material-design-icons
      material-icons
      noto-fonts-color-emoji
    ];
  };
}
