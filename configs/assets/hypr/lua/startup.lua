return function(ctx)
    hl.on("hyprland.start", function()
        hl.exec_cmd("eval $(gnome-keyring-daemon --start)")
        hl.exec_cmd("export SSH_AUTH_SOCK")

        hl.exec_cmd("hyprpaper")
        -- The desktop shell: evaa (embedding morf).
        hl.exec_cmd("evaa shell")
        hl.exec_cmd('bash "$HOME/.config/lule/wallpaper.sh" restore')
        hl.exec_cmd(ctx.home .. "/.local/bin/clipse -listen")
        hl.exec_cmd(ctx.home .. "/.local/bin/evsieve --input /dev/input/event2 grab --map key:capslock key:f12 --output")
        hl.exec_cmd([[hyprctl setcursor "BreezeX-Black" 60]])
        -- hl.exec_cmd("systemctl --user start hyprpolkitagent")  -- evaa is the polkit agent

    end)
end
