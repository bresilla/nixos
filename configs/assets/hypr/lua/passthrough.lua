-- Over a focused RDP window, workspace keys and scratchpads stay local.
return function(ctx)
    local remote_classes = {
        ["xfreerdp"] = true,
        ["xfreerdp3"] = true,
        ["com.freerdp.FreeRDP"] = true,
        ["sdl-freerdp"] = true,
        ["sdl-freerdp3"] = true,
    }

    hl.define_submap("passthrough", function()
        hl.bind("SUPER + ALT + Escape", hl.dsp.submap("reset"))
        for _, binding in ipairs(ctx.scratchpads and ctx.scratchpads.bindings or {}) do
            hl.bind(binding.keys, binding.toggle)
        end
    end)

    local function pointer_inside(window)
        local cursor = hl.get_cursor_pos()
        local at, size = window.at, window.size
        if not cursor or not at or not size then
            return false
        end
        return cursor.x >= at.x and cursor.x < at.x + size.x and cursor.y >= at.y and cursor.y < at.y + size.y
    end

    local function over_remote(window)
        return window and remote_classes[window.class] and pointer_inside(window)
    end

    local function swipe_workspace(arrow)
        if not over_remote(hl.get_active_window()) then
            return
        end

        -- FreeRDP forwards individual modifier presses and releases as scancodes.
        local function send(key, state)
            hl.dispatch(hl.dsp.send_key_state({ mods = "", key = key, state = state }))
        end
        send("Super_L", "down")
        send("Alt_L", "down")
        send(arrow, "down")
        send(arrow, "up")
        send("Alt_L", "up")
        send("Super_L", "up")
    end

    for _, arrow in ipairs({ "Up", "Down" }) do
        hl.gesture({
            fingers = 3,
            direction = arrow:lower(),
            action = function() swipe_workspace(arrow) end,
            disable_inhibit = true,
        })
    end

    -- Escape releases passthrough until the pointer leaves or focus changes.
    local released = nil

    local function follow()
        local window = hl.get_active_window()
        local remote = over_remote(window)
        local current = hl.get_current_submap()
        local address = window and window.address

        if not remote or released ~= address then
            released = nil
        end

        if remote and current ~= "passthrough" and released == nil then
            hl.dispatch(hl.dsp.submap("passthrough"))
        elseif not remote and current == "passthrough" then
            hl.dispatch(hl.dsp.submap("reset"))
        end
    end

    hl.on("keybinds.submap", function(name)
        if name ~= "passthrough" and hl.get_current_submap() ~= "passthrough" then
            local window = hl.get_active_window()
            if over_remote(window) then
                released = window.address
            end
        end
    end)

    hl.on("window.active", follow)
    hl.on("window.close", follow)
    -- No pointer event exists, so the pointer position is polled.
    hl.timer(follow, { timeout = 100, type = "repeat" })
end
