local pixy = require("pixy")

-- The caller's cwd when it passed one, else the environment's.
local function cwd_of(ctx)
  return ctx.values.cwd or pixy.host.env("PWD")
end
local git = pixy.git
local system = pixy.system
local progress = pixy.progress

local function has_glass_layers()
  local spec = pixy.host.env("TERM_EXT_OSC")
  if type(spec) ~= "string" or spec == "" then return false end
  for tok in spec:gmatch("[^,%s]+") do
    if tok:sub(1, 6) == "44200:" then return true end
  end
  return false
end

local use_glass_env = has_glass_layers()

local function is_glass(ctx)
  if ctx and ctx.layers ~= nil then return ctx.layers == true end
  return use_glass_env
end

local style_pill_fg = {fg = 0, bold = true}
local style_recording = {bg = 1, fg = 15, bold = true}

local function s_git(ctx) return {bg = 1, fg = 0} end
local function s_host(ctx) return {bg = 237, fg = 15, italic = true} end
local function s_dir(ctx) return {bg = 237, fg = 15} end
local function s_rec(ctx) return {bg = 1, fg = 15, bold = true} end

local glass_status = {
  role = "bar",
  panel_bg = "bg+8",
  panel_bg2 = "bg+3",
  panel_grad = "v",
  panel_a = 80,
  backdrop_blur = 16,
  border = "fg",
  border_a = 18,
  border_w = 1,
  radius = 10,
  pad_x = 8,
  pad_y = 2,
  shadow = 12,
  shadow_rgb = "#000000",
  shadow_dy = 3,
  shadow_a = 40,
}

local glass_prompt_left = {
  role = "prompt",
  panel_bg = "bg+7",
  panel_bg2 = "bg+3",
  panel_grad = "v",
  panel_a = 78,
  backdrop_blur = 14,
  border = "p1",
  border_a = 35,
  border_w = 1,
  radius = 10,
  pad_x = 8,
  pad_y = 3,
  shadow = 14,
  shadow_rgb = "#000000",
  shadow_dy = 4,
  shadow_a = 45,
}

local glass_prompt_right = {
  role = "prompt_right",
  mode = "overlay",
  panel_bg = "bg+10",
  panel_bg2 = "bg+5",
  panel_grad = "v",
  panel_a = 82,
  backdrop_blur = 14,
  border = "p2",
  border_a = 38,
  border_w = 1,
  radius = 8,
  pad_x = 6,
  pad_y = 2,
  shadow = 10,
  shadow_rgb = "#000000",
  shadow_dy = 2,
  shadow_a = 35,
}

local function value(ctx, name)
  if ctx.values and ctx.values[name] ~= nil then return ctx.values[name] end
  return nil
end

local function prompt_accent(ctx)
  return s_git(ctx)
end

local function pane_value(ctx, name)
  local direct = value(ctx, name)
  if direct ~= nil then return direct end
  local pane = value(ctx, "pane")
  if type(pane) == "table" then return pane[name] end
  return nil
end

local function trim(text)
  if type(text) ~= "string" then return nil end
  local result = text:match("^%s*(.-)%s*$")
  if result == "" then return nil end
  return result
end

local function execute(argv, options)
  local ok, result = pcall(pixy.host.exec, argv, options or {})
  if not ok or not result or result.status ~= 0 then return nil end
  return trim(result.stdout)
end

local function overridden(ctx, name, fallback)
  local selected = value(ctx, name)
  if selected == false then return nil end
  if selected ~= nil then return selected end
  return fallback()
end

local function fish_path(path)
  if not path or path == "" then return "/" end
  local home = pixy.host.env("HOME") or ""
  local current = path
  if home ~= "" and current:sub(1, #home) == home then current = "~" .. current:sub(#home + 1) end
  local prefix = ""
  if current:sub(1, 1) == "~" then
    prefix = "~"
    current = current:sub(2)
  elseif current:sub(1, 1) == "/" then
    prefix = "/"
    current = current:sub(2)
  end
  local parts = {}
  for part in current:gmatch("[^/]+") do parts[#parts + 1] = part end
  if #parts == 0 then return prefix end
  for index = 1, #parts - 1 do
    local part = parts[index]
    parts[index] = part:sub(1, 1) == "." and "." .. part:sub(2, 2) or part:sub(1, 1)
  end
  return prefix .. table.concat(parts, "/")
end

local function hostname(ctx)
  return trim(tostring(overridden(ctx, "hostname", function()
    return system.hostname() or execute({"hostname"}, {timeout_ms = 30, ttl_ms = 60000})
  end) or ""))
end

local function username(ctx)
  return trim(tostring(overridden(ctx, "username", system.username) or ""))
end

local function distro(ctx)
  return trim(tostring(overridden(ctx, "distro", function()
    local home = pixy.host.env("HOME")
    if not home then return nil end
    return execute({home .. "/.local/sbin/distrologo"}, {timeout_ms = 100, ttl_ms = 86400000})
  end) or ""))
end

local function container(ctx)
  return trim(tostring(overridden(ctx, "container", function()
    return execute({"systemd-detect-virt"}, {timeout_ms = 50, ttl_ms = 86400000})
  end) or ""))
end

local function scratch_count(ctx)
  local selected = value(ctx, "scratch_count")
  if selected ~= nil then return tonumber(selected) or 0 end
  local output = execute({"oslo", "scratch", "-l"}, {timeout_ms = 100, ttl_ms = 5000})
  if not output then return 0 end
  local count = 0
  for _ in (output .. "\n"):gmatch("[^\n]+\n") do count = count + 1 end
  return count
end

local function clock(ctx)
  return trim(tostring(overridden(ctx, "time", function()
    -- In process, from the time pixy already holds. `date` costs a fork a
    -- prompt and reads the zone with whatever libc is first on PATH; the nix
    -- coreutils one carries no zoneinfo under its own TZDIR, so it cannot
    -- resolve $TZ and quietly answers UTC -- two hours behind here.
    --
    -- No `now_ms` means now: `os.date` reads the clock itself when it is given
    -- no time, and a caller that holds one is not the only caller. The zone
    -- comes from libc either way. It used to fall back to `0`, which is the
    -- epoch -- a caller without `now_ms` was told the command ran in 1970.
    local held = tonumber(ctx and ctx.now_ms)
    return os.date("%H:%M:%S", held and math.floor(held / 1000) or nil)
  end) or "")) or "--:--:--"
end

local function prompt_ssh(ctx)
  if not pixy.host.env("SSH_CONNECTION") then return nil end
  return pixy.text(" //", s_host(ctx))
end

local function prompt_hostname(ctx)
  local text = hostname(ctx)
  if not text then return nil end
  local asp = pixy.host.env("SSH_CONNECTION") and "" or " "
  return pixy.text(asp .. text .. " ", s_host(ctx))
end

local function prompt_distro(ctx)
  local text = distro(ctx)
  if not text then return nil end
  return pixy.text(" " .. text, prompt_accent(ctx))
end

local function prompt_username(ctx)
  local text = username(ctx)
  if not text then return nil end
  return pixy.text(" " .. text .. " ", prompt_accent(ctx))
end

local function prompt_direnv(ctx)
  if not pixy.host.env("DIRENV_DIR") then return nil end
  return pixy.text("▓", prompt_accent(ctx))
end

local function prompt_nix(ctx)
  if not pixy.host.env("IN_NIX_SHELL") then return nil end
  return pixy.row({pixy.text("|", {fg = 7}), pixy.text(" ❄ ", s_dir(ctx))})
end

local function prompt_sudo(ctx)
  local active = value(ctx, "sudo")
  if active == nil then active = system.sudo(ctx) end
  if active ~= true then return nil end
  return pixy.text(" sudo ", {bold = true, bg = 240, fg = 171})
end

local function prompt_scratch(ctx)
  local name = trim(pixy.host.env("SCRATCH") or "")
  if name then
    return pixy.row({pixy.text("|", {fg = 7}), pixy.text(" " .. name .. " ", s_host(ctx))})
  end
  local count = scratch_count(ctx)
  if count <= 0 then return nil end
  return pixy.row({pixy.text("|", {fg = 7}), pixy.text(" " .. tostring(count) .. " ", s_host(ctx))})
end

local function prompt_status(ctx)
  local status = tonumber(ctx.values.status or 0) or 0
  if status == 0 then return nil end
  return pixy.text(" " .. tostring(status) .. " ", {bg = 0, fg = 9})
end

local function prompt_container(ctx)
  local kind = container(ctx)
  if not kind or kind == "none" then return nil end
  local mark = kind == "lxc" and " >> " or " :: "
  return pixy.row({pixy.text(" ", {bg = 0, fg = 0}), pixy.text(mark, {bg = 5, fg = 0})})
end

local function prompt_language(ctx)
  if not ctx.values.language then return nil end
  local style = is_glass(ctx) and {fg = 1} or {bg = 0, fg = 1}
  return pixy.text(ctx.values.language == "lua" and " λ " or " $ ", style)
end

local function prompt_pod(ctx)
  local name = trim(tostring(value(ctx, "pod_name") or pixy.host.env("HEXE_POD_NAME") or ""))
  if not name then return nil end
  return pixy.text("| " .. name .. " |", {bg = 5, fg = 0})
end

local function prompt_directory(ctx)
  if not cwd_of(ctx) then return nil end
  return pixy.text(" " .. fish_path(cwd_of(ctx)) .. " ", s_dir(ctx))
end

local function prompt_git_branch(ctx)
  local branch = git.branch(ctx)
  if not branch then return nil end
  return pixy.text(" " .. branch .. " ", prompt_accent(ctx))
end

local function prompt_git_status(ctx)
  local text = value(ctx, "git_status_text")
  if text == false then return nil end
  if text == nil then
    local status = git.status(ctx)
    if status == "dirty" then text = "!" end
  end
  text = trim(tostring(text or ""))
  if not text then return nil end
  return pixy.text(" " .. text .. " ", prompt_accent(ctx))
end

-- **The turning glyph, on the clock.** It used to turn on a counter the caller kept and sent as
-- `--set frame=$frame`, because pixy was a fresh process each time and had no memory of the last
-- one. That made the caller re-run pixy once per frame purely to move it, and made the animation
-- impossible to enumerate: a frame number is not a duration, so nothing could say what the next
-- picture was or when it fell due.
--
-- Reading the clock makes the cycle derivable, so the whole of it can be asked for at once (see
-- `frames_ms`) and the caller animates from that without asking again. A `frame` that is sent
-- still wins, so a caller that has not moved over keeps the spinner it had.
--
-- **The whole cell, not the top of it.** A braille cell is 4 rows by 2, and the familiar
-- `⠋ ⠙ ⠹ …` spinner only ever lights the top three rows — so it sits high against a background,
-- with a visible gap under it, which is what makes it look wrong beside a full-height block. These
-- eight light seven of the eight dots each, with the gap travelling round the ring, so every frame
-- fills the cell top to bottom and only the hole moves.
local SPIN_FRAMES = { "⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷" }

local SPIN_INTERVAL_MS = 150

local function prompt_spinner(ctx)
  local dstyle = s_dir(ctx)
  local n = tonumber(value(ctx, "frame"))
  if n then
    return pixy.text(" " .. SPIN_FRAMES[(math.floor(n) % #SPIN_FRAMES) + 1] .. " ", dstyle)
  end
  return pixy.row({
    pixy.text(" ", dstyle),
    pixy.spinner({
      frames = SPIN_FRAMES,
      interval_ms = SPIN_INTERVAL_MS,
      started_at_ms = 0,
      style = dstyle,
    }),
    pixy.text(" ", dstyle),
  })
end

local function prompt_vimode(ctx)
  if not ctx.values.vimode then return nil end
  local marks = {I = " I ", insert = " I ", N = " N ", normal = " N ", R = " R ", replace = " R ", V = " V ", visual = " V "}
  local mark = marks[ctx.values.vimode] or " " .. ctx.values.vimode .. " "
  local resting = ctx.values.vimode == "I" or ctx.values.vimode == "insert"
  return pixy.text(mark, resting and s_dir(ctx) or prompt_accent(ctx))
end

local function status_spinner(ctx)
  local running = pane_value(ctx, "shell_running") == true and pane_value(ctx, "alt_screen") ~= true
  if not running and pane_value(ctx, "adhoc_float") ~= true then return nil end
  local supplied = trim(tostring(value(ctx, "spinner") or ""))
  if supplied then return pixy.text(" " .. supplied .. " ", {bg = 0, fg = 1}) end
  return pixy.spinner({
    kind = "knight_rider",
    width = 10,
    step = 40,
    hold = 20,
    colors = {243, 242, 241, 240, 239, 238, 237, 236},
    bg = 0,
    prefix = pixy.text(" ", {bg = 0}),
    suffix = pixy.text(" ", {bg = 0}),
    started_at_ms = ctx.values.started_at_ms,
  })
end

local function pokemon_sprite(ctx)
  if value(ctx, "sprite_visible") == false then return nil end
  local pane = value(ctx, "pane")
  if type(pane) ~= "table" then pane = {} end
  local name = trim(tostring(value(ctx, "sprite_name") or pane.pokemon_name or pane.name or "pikachu")) or "pikachu"
  local shiny = value(ctx, "sprite_shiny") == true
  local item = trim(tostring(value(ctx, "sprite_item") or ""))
  if not item then item = (shiny and "shiny/" or "regular/") .. name end
  local fallback = (shiny and "shiny/" or "regular/") .. "pikachu"
  local frames = value(ctx, "sprite_frames") or value(ctx, "sprite_frame")
  return pixy.sprite({
    pack = tostring(value(ctx, "sprite_pack") or "pokemon"),
    name = item,
    fallback_name = fallback,
    frames = frames,
    format = value(ctx, "sprite_format") or "ansi",
    graphics = value(ctx, "graphics") or "kitty",
    cols = value(ctx, "sprite_cols"),
    rows = value(ctx, "sprite_rows"),
    position = value(ctx, "sprite_position") or "topright",
    transparent = true,
  })
end

local function status_random(ctx)
  local running = pane_value(ctx, "shell_running") == true and pane_value(ctx, "alt_screen") ~= true
  if not running and pane_value(ctx, "adhoc_float") ~= true then return nil end
  local text = trim(tostring(value(ctx, "randomdo") or ""))
  if not text then text = system.random(ctx, {"do", "make", "build", "ship"}) end
  return text and pixy.text(text .. " ", {bg = 0, fg = 1}) or nil
end

local function status_tabs(ctx)
  local tabs = value(ctx, "tabs")
  if type(tabs) ~= "table" then return nil end
  local children = {}
  for index, tab in ipairs(tabs) do
    local title = type(tab) == "table" and tostring(tab.title or tab.name or index) or tostring(tab)
    local active = type(tab) == "table" and tab.active == true or value(ctx, "active_tab") == index - 1
    if #children > 0 then children[#children + 1] = pixy.text("|", {fg = 7}) end
    children[#children + 1] = pixy.text(" " .. title .. " ", active and s_git(ctx) or {bg = 237, fg = 250})
  end
  return pixy.row(children)
end

local function status_battery(ctx)
  local battery
  if value(ctx, "battery_percent") ~= nil then
    battery = {percent = tonumber(value(ctx, "battery_percent")), status = value(ctx, "battery_status")}
  else
    battery = system.battery(ctx)
  end
  if not battery or not battery.percent then return nil end
  return pixy.text(" " .. tostring(battery.percent) .. "% ", {bg = 237, fg = 250})
end

local function status_recording(ctx)
  local active = value(ctx, "recording") == true
  return pixy.text(active and " REC " or " rec ", s_rec(ctx))
end

-- The padding takes the body's background, not a fixed one.
--
-- A space shows only its background, so an edge pinned to `bg = 1` while the
-- body dimmed left two blocks of the ACTIVE colour framing an inactive title --
-- reading as decoration that had failed to update rather than as padding. The
-- whole label is one slab, so it changes as one.
--
-- The container title keeps its `bg = 0` edges deliberately: black is the
-- surrounding colour there, so those spaces are a gap rather than a slab, and
-- there is nothing for them to fail to match.
local function title(ctx, container_title)
  local text = trim(tostring(value(ctx, "title") or ""))
  if not text then return nil end
  local active = value(ctx, "active") ~= false
  local body = not active and {bg = 237, fg = 250} or s_git(ctx)
  local edge = container_title and {bg = 0, fg = 1} or body
  local parts = {pixy.text(" ", edge), pixy.text(text, body), pixy.text(" ", edge)}
  local family = value(ctx, "family")
  if type(family) == "table" and #family >= 2 then
    local current = tonumber(value(ctx, "family_index"))
    local horiz = trim(tostring(value(ctx, "border_horizontal") or "")) or "═"
    local frame_style = {fg = active and 1 or 237}
    local chip_selected = active and {bg = 1, fg = 0, bold = true} or {bg = 237, fg = 250, bold = true}
    local chip_idle = {bg = 237, fg = 250}
    parts[#parts + 1] = pixy.text(horiz .. horiz, frame_style)
    for i, idx in ipairs(family) do
      if i > 1 then
        parts[#parts + 1] = pixy.text("|", frame_style)
      end
      local st = (tonumber(idx) == current) and chip_selected or chip_idle
      parts[#parts + 1] = pixy.text(" " .. tostring(idx) .. " ", st)
    end
  end
  return pixy.row(parts)
end

local function popup(ctx, default_offset)
  local message = tostring(value(ctx, "message") or "")
  local block = pixy.style(pixy.pad(message, {left = 3, right = 3, top = 1, bottom = 1}), {
    bg = 1,
    fg = 232,
    bold = true,
  })
  local scope = tostring(value(ctx, "scope") or "mux")
  local configured_offset = default_offset and (scope == "pane" and 2 or 3) or 0
  local offset = tonumber(value(ctx, "offset")) or configured_offset
  local maximum = math.max(0, (ctx.height or 3) - 3)
  local top = math.max(0, math.min(maximum, math.floor(maximum / 2) + offset))
  local values = {}
  for _ = 1, top do values[#values + 1] = pixy.text("") end
  values[#values + 1] = pixy.regions({center = {block}})
  return pixy.surface(values)
end

local border = {
  top_left = "╔",
  top_right = "╗",
  bottom_left = "╚",
  bottom_right = "╝",
  horizontal = "═",
  vertical = "║",
}

local function frame_line(width, left, right, horizontal, frame_style, title_node, title_width, title_right)
  if width <= 1 then return pixy.text(left, frame_style) end
  local inside = width - 2
  local children = {pixy.text(left, frame_style)}
  if title_node and title_width <= inside then
    local remaining = inside - title_width
    local before = title_right and remaining or 0
    local after = title_right and 0 or remaining
    if before > 0 then children[#children + 1] = pixy.text(string.rep(horizontal, before), frame_style) end
    children[#children + 1] = title_node
    if after > 0 then children[#children + 1] = pixy.text(string.rep(horizontal, after), frame_style) end
  else
    children[#children + 1] = pixy.text(string.rep(horizontal, inside), frame_style)
  end
  children[#children + 1] = pixy.text(right, frame_style)
  return pixy.row(children)
end

local function frame(ctx, container_frame)
  local width = math.max(1, tonumber(ctx.width) or 1)
  local height = math.max(1, tonumber(ctx.height) or 1)
  local shadow = container_frame and value(ctx, "shadow") ~= false and width > 1 and height > 1
  local frame_width = shadow and width - 1 or width
  local frame_height = shadow and height - 1 or height
  local active = value(ctx, "active") ~= false
  local frame_style = {fg = active and 1 or 237}
  local title_node = title(ctx, container_frame)
  local title_text = trim(tostring(value(ctx, "title") or ""))
  local title_width = title_text and pixy.host.cell_width(title_text) + 2 or 0
  local title_top = container_frame
  local lines = {
    frame_line(frame_width, border.top_left, border.top_right, border.horizontal, frame_style,
      title_top and title_node or nil, title_width, true),
  }
  for _ = 2, frame_height - 1 do
    if frame_width <= 1 then
      lines[#lines + 1] = pixy.text(border.vertical, frame_style)
    else
      lines[#lines + 1] = pixy.row({
        pixy.text(border.vertical, frame_style),
        pixy.transparent(frame_width - 2),
        pixy.text(border.vertical, frame_style),
      })
    end
  end
  if frame_height > 1 then
    lines[#lines + 1] = frame_line(frame_width, border.bottom_left, border.bottom_right,
      border.horizontal, frame_style, title_top and nil or title_node, title_width, true)
  end
  if shadow then
    for index = 2, #lines do
      lines[index] = pixy.row({lines[index], pixy.text(" ", {bg = 236})})
    end
    lines[#lines + 1] = pixy.row({pixy.transparent(1), pixy.text(string.rep(" ", frame_width), {bg = 236})})
  end
  return pixy.surface(lines)
end

local function chooser(ctx)
  local choices = value(ctx, "choices")
  if type(choices) ~= "table" then return nil end
  local selected = math.max(1, tonumber(value(ctx, "selected")) or 1)
  local first = math.max(1, selected - 9)
  local last = math.min(#choices, first + 9)
  local lines = {}
  for index = first, last do
    local item = choices[index]
    local label = type(item) == "table" and tostring(item.label or item.name or index) or tostring(item)
    local row_style = index == selected and {fg = 1, bg = 232} or {fg = 232, bg = 1}
    lines[#lines + 1] = pixy.region(
      pixy.style(pixy.pad(label, {left = 1, right = 1}), row_style),
      {id = "choice." .. tostring(index), actions = {left = "choose." .. tostring(index)}}
    )
  end
  return pixy.surface(lines)
end

local report_colors = {
  loaded = 2,
  unloaded = 8,
  blocked = 3,
  denied = 1,
  failed = 1,
  watched = 6,
  added = 2,
  changed = 3,
  removed = 1,
  aliases = 5,
  value = 8,
}

local function home_path(path)
  local home = pixy.host.env("HOME") or ""
  if home ~= "" and path:sub(1, #home) == home then return "~" .. path:sub(#home + 1) end
  return path
end

local function report_head(state, owner, problem)
  local color = report_colors[state] or report_colors.failed
  local word = state == "unloaded" and "left" or state
  local rest = home_path(owner or "")
  if state == "blocked" then rest = rest .. "  → direnv allow" end
  if state ~= "loaded" and state ~= "unloaded" and state ~= "blocked" and state ~= "denied" then
    rest = rest .. "  " .. tostring(problem or "")
  end
  return pixy.row({
    pixy.text("direnv", {fg = color, bold = true}),
    pixy.text(" " .. word, {fg = color}),
    pixy.text(rest ~= "" and " " .. rest or ""),
  })
end

local function report_row(ctx, label, text, color)
  local prefix = label .. " "
  local available = math.max(0, (ctx.width or 80) - pixy.host.cell_width(prefix))
  local value_color = (label == "TOP_HEAD" or label == "PATH") and report_colors.value or color
  return pixy.row({
    pixy.text(label, {fg = color}),
    pixy.text(" "),
    pixy.truncate(pixy.text(text, {fg = value_color}), available, "…"),
  })
end

local function direnv_report(ctx)
  local report = value(ctx, "direnv")
  if type(report) ~= "table" or not report.state then return nil end
  local lines = {report_head(report.state, report.owner, report.problem)}
  if report.state ~= "loaded" then return pixy.surface(lines) end
  for _, name in ipairs({"TOP_HEAD", "PATH"}) do
    local watched = report.watched and report.watched[name]
    if watched ~= nil then
      lines[#lines + 1] = report_row(ctx, name, tostring(watched), report_colors.watched)
    end
  end
  local grouped = {}
  for _, changed in ipairs(report.changed or {}) do
    if changed.name ~= "TOP_HEAD" and changed.name ~= "PATH" then
      local change = tostring(changed.change or "changed")
      grouped[change] = grouped[change] or {}
      grouped[change][#grouped[change] + 1] = tostring(changed.name or "")
    end
  end
  for _, change in ipairs({"added", "changed", "removed"}) do
    if grouped[change] and #grouped[change] > 0 then
      lines[#lines + 1] = report_row(ctx, change, table.concat(grouped[change], " "), report_colors[change])
    end
  end
  local aliases = {}
  for _, alias in ipairs(report.aliases or {}) do
    aliases[#aliases + 1] = type(alias) == "table" and tostring(alias.name or "") or tostring(alias)
  end
  if #aliases > 0 then
    lines[#lines + 1] = report_row(ctx, "aliases", table.concat(aliases, " "), report_colors.aliases)
  end
  return pixy.surface(lines)
end

local status_left = {
  pixy.segment("clock", function(ctx)
    return pixy.text(" " .. clock(ctx) .. " ", {bg = 237, fg = 250, bold = true})
  end, {priority = 10}),
  pixy.segment("session", function(ctx)
    local session = trim(tostring(value(ctx, "session") or ""))
    if not session then return nil end
    return pixy.text("| " .. session .. " |", s_git(ctx))
  end, {priority = 30}),
  pixy.segment("spinner", status_spinner, {priority = 20}),
  pixy.segment("random", status_random, {priority = 200000}),

}

local status_center = {
  pixy.segment("tabs", status_tabs, {priority = 1}),

}

local status_right = {
  -- OSC 9;4 as the host reported it: a bar when it knows how far along the
  -- work is, a sweeping block when it does not, nothing when nothing runs.
  pixy.segment("progress", function(ctx)
    local bar = progress.segment({width = 10, bg = 0, label = true}, ctx)
    if not bar then return nil end
    return pixy.row({bar, pixy.text(" ", {bg = 0})})
  end, {priority = 8}),
  pixy.segment("recording", status_recording, {
    priority = 11,
    id = "recording",
    actions = {left = "record.switch", right = "record.stop"},
    hover_style = {bg = 15, fg = 1, bold = true},
    press_styles = {
      left = {bg = 2, fg = 0, bold = true},
      middle = {bg = 3, fg = 0, bold = true},
      right = style_recording,
    },
  }),
  pixy.segment("battery", status_battery, {priority = 40}),
  pixy.segment("directory", function(ctx)
    local cwd = cwd_of(ctx) or pane_value(ctx, "cwd")
    return cwd and pixy.text(" " .. fish_path(cwd) .. " ", s_dir(ctx)) or nil
  end, {
    priority = 50,
    id = "directory",
    actions = {left = "clipboard.copy.cwd"},
    hover_style = {bg = 15, fg = 237, bold = true},
    press_styles = {
      left = {bg = 2, fg = 0, bold = true},
    },
  }),

}

local status_bar = {}
for _, segment in ipairs(status_left) do status_bar[#status_bar + 1] = segment end
status_bar[#status_bar + 1] = pixy.segment("gap_left", function() return pixy.spacer() end)
for _, segment in ipairs(status_center) do status_bar[#status_bar + 1] = segment end
status_bar[#status_bar + 1] = pixy.segment("gap_right", function() return pixy.spacer() end)
for _, segment in ipairs(status_right) do status_bar[#status_bar + 1] = segment end

pixy.zone("prompt.left", {
  pixy.segment("ssh", prompt_ssh, {priority = 60}),
  pixy.segment("hostname", prompt_hostname, {priority = 15}),
  pixy.segment("distro", prompt_distro, {priority = 10}),
  pixy.segment("username", prompt_username, {priority = 1}),
  pixy.segment("direnv", prompt_direnv, {priority = 25}),
  pixy.segment("nix", prompt_nix, {priority = 24}),
  pixy.segment("sudo", prompt_sudo, {priority = 6}),
  pixy.segment("scratch", prompt_scratch, {priority = 35}),
  pixy.segment("status", prompt_status, {priority = 3}),
  pixy.segment("container", prompt_container, {priority = 50}),
  pixy.segment("separator", function() return pixy.text("|", {fg = 7}) end, {priority = 20}),
  pixy.segment("language", prompt_language, {priority = 3}),
}, { layer = glass_prompt_left })

pixy.zone("prompt.right", {
  pixy.segment("spinner", prompt_spinner, {priority = 1}),
  pixy.segment("pod", prompt_pod, {priority = 1}),
  pixy.segment("directory", prompt_directory, {priority = 2}),
  pixy.segment("git_branch", prompt_git_branch, {priority = 4}),
  pixy.segment("git_status", prompt_git_status, {priority = 5}),
  pixy.segment("vimode", prompt_vimode, {priority = 2}),
}, { layer = glass_prompt_right })


-- **The whole line a finished command leaves behind.** oslo clears the prompt when a line runs and
-- puts this in its place; everything the row shows is drawn here, colours included. oslo supplies
-- only what pixy cannot know — the width (as `--width`, so `ctx.width`), how the command *above*
-- ended, and whether this is the first row of the command or one hanging under it.
--
--   ---[ 0 ]--------------------------------------[ cargo test --lib ]---
--
-- The status is the command *before* this one: a frame is drawn between Enter and the command
-- starting, so it can never report its own. That is why it sits at the left, directly under the
-- last line of the output it is closing off.
--
-- **Indexed colours, so a palette can retint them.** `fg = 1` is entry 1 rather than a hex value,
-- which is what lets `OSC 1330` recolour a whole pane's dividers after the fact.
local style_divider = {fg = 1}
local style_command = {fg = 15, bold = true}
local TRANSCRIPT_TAIL = 3

-- **`or ""` is wrong for a context value.** pixy reads `--set cmd=false` as the boolean, and Lua's
-- `or` treats that as absent — so the command `false` rendered nothing at all and the row silently
-- fell back to oslo's own drawing. Anything that is not nil is a value, including `false`.
local function said(ctx, name)
  local raw = value(ctx, name)
  if raw == nil then return nil end
  return trim(tostring(raw))
end

-- The command at the left-hand end, the clock at the right.
--
-- **Not the exit status, which used to sit on the left.** oslo draws this row when Enter is
-- pressed, so the command below it has not run: the only status available is the *previous*
-- command's, and it read as this one's. The clock has no such problem -- the moment the row is
-- drawn is the moment the command starts -- so it is the one fact the row can honestly carry
-- about the command it heads.
local function transcript_row(ctx)
  local cmd = said(ctx, "cmd")
  if not cmd then return nil end
  local first = said(ctx, "first")

  -- A row hanging under the first draws its brackets and nothing else; oslo indents it.
  if not first then
    return pixy.row({
      pixy.text("[ ", style_divider),
      pixy.text(cmd, style_command),
      pixy.text(" ]", style_divider),
    })
  end

  local tail = string.rep("-", TRANSCRIPT_TAIL)
  local closed = "[ " .. clock(ctx) .. " ]" .. tail

  -- The rule is a fill, not a count: under hexe with `--stretch auto` the
  -- terminal draws it, so the line stays full width when the pane is resized.
  return pixy.row({
    pixy.text(tail .. "[ ", style_divider),
    pixy.text(cmd, style_command),
    pixy.text(" ]", style_divider),
    pixy.spacer({fill = "-", style = style_divider}),
    pixy.text(closed, style_divider),
  })
end

pixy.zone("transcript", {
  pixy.segment("row", transcript_row, {priority = 1}),
})

pixy.zone("status.left", status_left, { layer = glass_status })
pixy.zone("status.center", status_center, { layer = glass_status })
pixy.zone("status.right", status_right, { layer = glass_status })
pixy.zone("status", status_bar, { layer = glass_status })
pixy.zone("overlay", {
  pixy.segment("sprite", pokemon_sprite),
})

local function ai_tool_for_ctx(ctx)
  local function normalize(raw)
    if type(raw) ~= "string" or raw == "" then return nil end
    local base = raw:match("([^/%s]+)$") or raw
    base = base:gsub("^%.", ""):gsub("%-wrapped$", ""):lower()
    if base == "claude" then return "claude", "claude" end
    if base == "codex" then return "codex", "codex" end
    if base == "agy" or base == "antigravity" then return "antigravity", "agy" end
    return nil
  end
  local prov, label = normalize(value(ctx, "process"))
  if prov then return prov, label end
  if value(ctx, "command_running") == true or value(ctx, "shell_running") == true then
    local cmd = value(ctx, "last_command")
    if type(cmd) == "string" then
      local first = cmd:match("^%s*(%S+)")
      prov, label = normalize(first)
      if prov then return prov, label end
    end
  end
  return nil
end

local function parse_ailimit_window(raw, key)
  local block = raw:match('"' .. key .. '":(%b{})')
  if not block then return nil end
  local rem = tonumber(block:match('"remaining_percent":([%d%.]+)'))
  local tre = tonumber(block:match('"time_remaining_percent":([%d%.]+)'))
  local sec = tonumber(block:match('"reset_in_seconds":(%d+)'))
  if not rem then return nil end
  return { left = rem, time_left = tre or 0, reset_sec = sec or 0 }
end

local function short_reset(sec)
  if sec <= 0 then return "in 0s" end
  local d = math.floor(sec / 86400)
  local h = math.floor((sec % 86400) / 3600)
  local m = math.floor((sec % 3600) / 60)
  local s = math.floor(sec % 60)
  if d > 0 then return string.format("in %dd %dh", d, h) end
  if h > 0 then return string.format("in %dh %dm", h, m) end
  if m > 0 then return string.format("in %dm %ds", m, s) end
  return string.format("in %ds", s)
end

local function ailimit_overlay_bar(parts, usage_left, time_left, width, active)
  local u_cells = math.floor((width * math.max(0, math.min(100, usage_left)) / 100) + 0.5)
  local t_cells = math.floor((width * math.max(0, math.min(100, time_left)) / 100) + 0.5)
  local use_bg = active and 1 or 237
  local time_fg = 239
  local pipe_st = active and {} or { fg = 245 }
  parts[#parts + 1] = pixy.text("|", pipe_st)
  for i = 1, width do
    local u_on = i <= u_cells
    local t_on = i <= t_cells
    local st = {}
    if u_on then st.bg = use_bg end
    if t_on then st.fg = time_fg end
    parts[#parts + 1] = pixy.text(t_on and "━" or " ", st)
  end
  parts[#parts + 1] = pixy.text("|", pipe_st)
end

local function append_ailimit_window(parts, win, width, active)
  local txt_st = active and {} or { fg = 245 }
  parts[#parts + 1] = pixy.text(string.format("%d%% ", math.floor(win.left + 0.5)), txt_st)
  ailimit_overlay_bar(parts, win.left, win.time_left, width, active)
  parts[#parts + 1] = pixy.text(" " .. short_reset(win.reset_sec), txt_st)
end

local function float_ailimit(ctx)
  local provider = ai_tool_for_ctx(ctx)
  if not provider then return nil end

  local raw = execute({ "ailimit", "--provider", provider, "--json", "--cached", "300", "--bg" }, {
    timeout_ms = 500,
    ttl_ms = 5000,
  })
  if not raw then return nil end

  local sess = parse_ailimit_window(raw, "session")
  local week = parse_ailimit_window(raw, "weekly")
  local primary = sess or week
  if not primary then return nil end

  local active = value(ctx, "active") ~= false
  local max_w = tonumber(ctx and ctx.width) or 80
  local parts = { pixy.text(" ", {}) }
  if sess and week and max_w >= 62 then
    append_ailimit_window(parts, sess, 12, active)
    parts[#parts + 1] = pixy.text("  ", {})
    append_ailimit_window(parts, week, 12, active)
  else
    local bar_w = max_w >= 36 and 16 or math.max(8, max_w - 20)
    append_ailimit_window(parts, primary, bar_w, active)
  end
  parts[#parts + 1] = pixy.text(" ", {})
  return pixy.row(parts)
end

pixy.zone("float.title", {
  pixy.segment("content", function(ctx) return title(ctx, false) end),
})

pixy.zone("float.ailimit", {
  pixy.segment("usage", float_ailimit),
})

pixy.zone("container.title", {
  pixy.segment("content", function(ctx) return title(ctx, true) end),
})

pixy.zone("float.frame", {
  pixy.segment("border", function(ctx) return frame(ctx, false) end),
})

pixy.zone("container.frame", {
  pixy.segment("border", function(ctx) return frame(ctx, true) end),
})

pixy.zone("split.vertical", {
  pixy.segment("divider", function(ctx)
    return pixy.text("│", {fg = value(ctx, "active") == false and 237 or 1})
  end),
})

pixy.zone("split.horizontal", {
  pixy.segment("divider", function(ctx)
    return pixy.text("─", {fg = value(ctx, "active") == false and 237 or 1})
  end),
})

pixy.zone("pop.notify", {
  pixy.segment("message", function(ctx) return popup(ctx, true) end),
})

pixy.zone("pop.confirm", {
  pixy.segment("message", function(ctx) return popup(ctx, false) end),
})

pixy.zone("pop.choose", {
  pixy.segment("choices", chooser),
})

pixy.zone("oslo.direnv", {
  pixy.segment("report", direnv_report),
})

local function trek_header(ctx)
  local tab = tostring(value(ctx, "tab") or "tree")
  local title = tostring(value(ctx, "title") or "")
  local detail = tostring(value(ctx, "detail") or "")
  local meta = tostring(value(ctx, "meta") or "")
  local flat = value(ctx, "flat") == true
  local hidden = value(ctx, "hidden") == true
  local preview = value(ctx, "preview") == true
  local branch = tostring(value(ctx, "branch") or "")
  local has_repo = value(ctx, "has_repo") == true
  local ahead = tonumber(value(ctx, "ahead")) or 0
  local behind = tonumber(value(ctx, "behind")) or 0

  local parts = { pixy.text(" ", {}) }
  if tab == "tree" then
    local label = flat and fish_path(title) or title:upper()
    parts[#parts + 1] = pixy.text(label, { fg = 1, bold = true })
    if flat then
      parts[#parts + 1] = pixy.text(" ▸", { fg = 245, dim = true })
    end
  else
    parts[#parts + 1] = pixy.text("▾ " .. title, { fg = 1, bold = true })
    if detail ~= "" then
      parts[#parts + 1] = pixy.text("  " .. detail, { fg = 6 })
    end
    if meta ~= "" then
      parts[#parts + 1] = pixy.text(" · " .. meta, { fg = 245, dim = true })
    end
  end

  if tab == "tree" and has_repo and branch ~= "" then
    parts[#parts + 1] = pixy.text("  " .. branch, { fg = 6 })
    if ahead > 0 then
      parts[#parts + 1] = pixy.text(" ↑" .. tostring(ahead), { fg = 2 })
    end
    if behind > 0 then
      parts[#parts + 1] = pixy.text(" ↓" .. tostring(behind), { fg = 3 })
    end
  end

  parts[#parts + 1] = pixy.spacer()
  if preview then
    parts[#parts + 1] = pixy.text("◉ ", { fg = 2 })
  end
  if hidden then
    parts[#parts + 1] = pixy.text("◌ ", { fg = 3 })
  end
  local actions = (tab == "tree") and "     " or "   "
  parts[#parts + 1] = pixy.text(actions, { fg = 245, dim = true })
  return pixy.row(parts)
end

local function trek_footer(ctx)
  local footer = tostring(value(ctx, "footer") or "")
  local sel = tostring(value(ctx, "selected_name") or "")
  local kind = tostring(value(ctx, "selected_kind") or "")
  local staged = tonumber(value(ctx, "staged")) or 0
  local modified = tonumber(value(ctx, "modified")) or 0
  local untracked = tonumber(value(ctx, "untracked")) or 0
  local cursor = tonumber(value(ctx, "cursor")) or 0
  local total = tonumber(value(ctx, "row_count")) or 0
  local has_repo = value(ctx, "has_repo") == true

  local parts = { pixy.text(" ", {}) }
  if footer ~= "" then
    local is_err = footer:find("failed") or footer:find("could not") or footer:find("invalid") or footer:find("timed out")
    parts[#parts + 1] = pixy.text(footer, { fg = is_err and 1 or 250, italic = true })
  elseif sel ~= "" then
    parts[#parts + 1] = pixy.text(sel, { fg = 250 })
    if kind ~= "" and kind ~= "code" then
      local kfg = kind == "video" and 5 or (kind == "pdf" and 3 or (kind == "image" and 6 or (kind == "audio" and 2 or 245)))
      parts[#parts + 1] = pixy.text(" [" .. kind .. "]", { fg = kfg, dim = true })
    end
  end

  parts[#parts + 1] = pixy.spacer()
  if has_repo then
    if staged > 0 then
      parts[#parts + 1] = pixy.text("+" .. tostring(staged) .. " ", { fg = 2 })
    end
    if modified > 0 then
      parts[#parts + 1] = pixy.text("~" .. tostring(modified) .. " ", { fg = 3 })
    end
    if untracked > 0 then
      parts[#parts + 1] = pixy.text("?" .. tostring(untracked) .. " ", { fg = 6 })
    end
  end
  if total > 0 then
    parts[#parts + 1] = pixy.text(tostring(cursor) .. "/" .. tostring(total) .. " ", { fg = 245, dim = true })
  end
  return pixy.row(parts)
end

local function trek_dialog(ctx)
  local title = tostring(value(ctx, "dialog_title") or "")
  local danger = value(ctx, "danger") == true
  if danger then
    return pixy.text(" ◆ " .. title .. " ", { fg = 1, bg = 236, bold = true })
  end
  return pixy.text(" " .. title .. " ", { fg = 1, bg = 236, bold = true })
end

local function trek_empty(ctx)
  local tab = tostring(value(ctx, "tab") or "tree")
  local label = tab == "changes" and "✓ working tree clean" or (tab == "graph" and "◇ no commits" or "◇ empty directory")
  return pixy.row({
    pixy.spacer(),
    pixy.text(label, { fg = 245, dim = true, italic = true }),
    pixy.spacer(),
  })
end

local glass_trek_sidebar = {
  role = "bar",
  pad_x = 10,
  pad_y = 6,
  border_w = 2,
  active_bg = "p1",
  active_a = 100,
  active_fg = 0,
  active_pad_x = 8,
  active_pad_y = 4,
  hover_bg = "bg+14",
  hover_a = 80,
  panel_bg = "bg+8",
  panel_bg2 = "bg+3",
  panel_grad = "v",
  panel_a = 84,
  backdrop_blur = 16,
  border = "p1",
  border_a = 36,
  radius = 0,
}

local function trek_sidebar(ctx)
  local w = tonumber(value(ctx, "sidebar_width")) or 1
  local h = tonumber(value(ctx, "sidebar_height")) or 24
  local origin = tonumber(value(ctx, "sidebar_origin")) or 0
  local slot_h = tonumber(value(ctx, "sidebar_slot")) or 2
  local help_row = tonumber(value(ctx, "help_row")) or -1
  local hover_help = value(ctx, "hover_help") == true
  local tabs = value(ctx, "sidebar_tabs")
  if type(tabs) ~= "table" then tabs = {} end

  local pad_l = w >= 3 and " " or ""
  local pad_r = w >= 3 and " " or ""
  local blank = string.rep(" ", w)
  local cap_top = string.rep("▄", w)
  local cap_bot = string.rep("▀", w)

  local rows = {}
  for y = 0, h - 1 do
    rows[y] = pixy.text(blank, {})
  end

  local function put_capsule(mid, icon, col_bg, col_fg, is_bold)
    if mid - 1 >= 0 and mid - 1 < h then
      rows[mid - 1] = pixy.text(cap_top, { fg = col_bg })
    end
    if mid >= 0 and mid < h then
      rows[mid] = pixy.text(pad_l .. icon .. pad_r, { fg = col_fg, bg = col_bg, bold = is_bold })
    end
    if mid + 1 >= 0 and mid + 1 < h then
      rows[mid + 1] = pixy.text(cap_bot, { fg = col_bg })
    end
  end

  local glass = is_glass(ctx)
  local hover_tab, hover_mid = nil, -1
  local active_tab, active_mid = nil, -1
  for i = 1, #tabs do
    local t = tabs[i]
    if type(t) == "table" then
      local mid = origin + (i - 1) * slot_h + math.floor(slot_h / 2)
      local icon = tostring(t.icon or " ")
      if t.active then
        active_tab, active_mid = icon, mid
      elseif t.hover then
        hover_tab, hover_mid = icon, mid
      elseif mid >= 0 and mid < h then
        rows[mid] = pixy.text(pad_l .. icon .. pad_r, { fg = 245, dim = true })
      end
    end
  end
  if not glass then
    if hover_tab then
      put_capsule(hover_mid, hover_tab, 237, 15, false)
    end
    if active_tab then
      put_capsule(active_mid, active_tab, 1, 0, true)
    end
  end
  if help_row > 0 and help_row < h then
    rows[help_row] = pixy.text(pad_l .. "?" .. pad_r, hover_help and { fg = 15, bold = true } or { fg = 245, dim = true })
  end

  local out = {}
  for y = 0, h - 1 do
    out[#out + 1] = rows[y]
  end
  return pixy.column(out)
end

pixy.zone("trek.header", { pixy.segment("bar", trek_header) })
pixy.zone("trek.footer", { pixy.segment("bar", trek_footer) })
pixy.zone("trek.dialog", { pixy.segment("title", trek_dialog) })
pixy.zone("trek.empty", { pixy.segment("banner", trek_empty) })
pixy.zone("trek.sidebar", { pixy.segment("rail", trek_sidebar) }, { layer = glass_trek_sidebar })

if pixy.spark then
  pixy.spark({
    enabled = true,
    fps = 60,
    intensity = 1.25,
    scale = 1.15,
    speed = 1.0,
    cadence = true,
    dampen = true,
    palette = "term",
    effects = {
      -- Type (8)
      ["scope"]          = false,
      ["ember"]          = false,
      ["fountain"]       = false,
      ["relay"]          = false,
      ["fireflies"]      = true,
      ["prism"]          = false,
      ["typewriter"]     = false,
      ["plasma"]         = false,
      -- Move 1 char (2)
      ["chevron"]        = true,
      ["afterimage"]     = false,
      -- Jump (9)
      ["comet"]          = true,
      ["shadow"]         = true,
      ["grapple"]        = true,
      ["portals"]        = false,
      ["lightcycle"]     = false,
      ["comic-panels"]   = false,
      ["lightning"]      = false,
      ["warp"]           = false,
      ["laser"]          = false,
      -- Complete with Tab (7)
      ["overprint"]      = false,
      ["hard-drop"]      = false,
      ["flipboard"]      = true,
      ["zipper"]         = false,
      ["inkbrush"]       = false,
      ["terrain-scan"]   = false,
      ["neon-sweep"]     = false,
      -- Backspace (4)
      ["vortex"]         = true,
      ["chomp"]          = false,
      ["implode"]        = false,
      ["vaporize"]       = false,
      -- Forward delete (3)
      ["shatter"]        = true,
      ["supernova"]      = false,
      ["glitch"]         = false,
      -- Cut word Ctrl+W (5)
      ["slash"]          = true,
      ["swallow"]        = false,
      ["gravity-well"]   = false,
      ["rollup"]         = false,
      ["blackhole"]      = false,
      -- Yank Ctrl+Y / Paste (5)
      ["rejoin"]         = true,
      ["release"]        = false,
      ["gravity-return"] = false,
      ["unroll"]         = false,
      ["materialize"]    = false,
      -- Space (2)
      ["ripples"]        = true,
      ["seismic"]        = false,
      -- History Up/Down (6)
      ["tape-seek"]      = true,
      ["etching"]        = true,
      ["hard-cut"]       = true,
      ["pages"]          = false,
      ["dither-drift"]   = false,
      ["timewarp"]       = false,
      -- Transpose Ctrl+T (3)
      ["cube-turn"]      = true,
      ["crossing"]       = false,
      ["orbit"]          = false,
      -- Lifecycle & pane triggers (6)
      ["launch-flare"]   = true,
      ["shockwave"]      = false,
      ["abort-crackle"]  = true,
      ["exit-burst"]     = true,
      ["error-glitch"]   = true,
      ["focus-frame"]    = true,
      -- Semantic command & environment HUD (15)
      ["unknown-flash"]   = true,
      ["valid-ping"]      = false,
      ["macro-peek"]      = true,
      ["missing-path"]    = true,
      ["clobber-warn"]    = true,
      ["unclosed-mark"]   = true,
      ["sudo-aura"]       = true,
      ["danger-pulse"]    = true,
      ["branch-guard"]    = true,
      ["secret-shield"]   = true,
      ["context-frame"]   = true,
      ["jobs-badge"]      = true,
      ["direnv-pulse"]    = true,
      ["long-done"]       = true,
      ["exit-cue"]        = true,
      -- Multiplexer & pane native HUDs (13)
      ["pane-status"]     = true,
      ["progress-bar"]    = true,
      ["sync-broadcast"]  = true,
      ["password-shield"] = true,
      ["zoom-burst"]      = true,
      ["copy-mode"]       = true,
      ["search-mode"]     = true,
      ["tab-sweep"]       = false,
      ["chip-slide"]      = false,
      ["bell-ripple"]     = true,
      ["scroll-edge"]     = true,
      ["share-badge"]     = true,
      ["running-pulse"]   = true,
      -- Extended shell, editor & lifecycle effects (16)
      ["vi-mode"]         = true,
      ["lang-toggle"]     = true,
      ["pair-glimmer"]    = true,
      ["glob-nomatch"]    = true,
      ["glob-expand"]     = true,
      ["coord-ping"]      = true,
      ["abbr-sweep"]      = true,
      ["hint-glide"]      = true,
      ["repair-flash"]    = true,
      ["chain-stopped"]   = true,
      ["job-notify"]      = true,
      ["cd-sweep"]        = true,
      ["veto-flash"]      = true,
      ["secret-pulse"]    = true,
      ["sync-pulse"]      = true,
      ["copy-flash"]      = true,
      -- Outer-border mux & editor polish effects (12)
      ["capture-pulse"]   = true,
      ["split-flash"]     = true,
      ["resize-edge"]     = true,
      ["prompt-jump"]     = true,
      ["config-reload"]   = true,
      ["unset-var"]       = true,
      ["operator-glint"]  = true,
      ["recall-arg"]      = true,
      ["undo-wave"]       = true,
      ["case-flip"]       = true,
      ["search-accept"]   = true,
      ["vi-op"]           = true,
      -- Screen-space multiplexer UI sparks (9)
      ["tab-spark"]       = true,
      ["split-zip"]       = true,
      ["focus-hop"]       = true,
      ["float-pop"]       = false,
      ["float-matrix"]    = false,
      ["split-matrix"]    = true,
      ["zoom-shockwave"]  = true,
      ["chip-spark"]      = true,
      ["bar-click"]       = true,
      ["focus-wake"]      = true,
      -- Round 2 Oslo & clear effects (13)
      ["clear-trail"]     = true,
      ["trash-whoosh"]    = true,
      ["job-stash"]       = true,
      ["finder-lens"]     = true,
      ["menu-fan"]        = true,
      ["scratch-portal"]  = true,
      ["mark-pin"]        = true,
      ["make-forge"]      = true,
      ["nav-warp"]        = true,
      ["ssh-tunnel"]      = true,
      ["rewrite-wink"]    = true,
      ["idle-drift"]      = true,
      ["user-spark"]      = true,
      -- Trek file-explorer sparks (20)
      ["trek-glide"]      = true,
      ["trek-warp"]       = true,
      ["trek-fold"]       = true,
      ["trek-tab"]        = true,
      ["trek-preview"]    = true,
      ["trek-create"]     = true,
      ["trek-rename"]     = true,
      ["trek-yank"]       = true,
      ["trek-danger"]     = true,
      ["trek-delete"]     = true,
      ["trek-git"]        = true,
      ["trek-scan"]       = true,
      ["trek-bounce"]     = true,
      ["trek-mode"]       = true,
      ["trek-boot"]       = false,
      ["trek-dialog"]     = true,
      ["trek-type"]       = true,
      ["trek-click"]      = true,
      ["trek-scroll"]     = true,
      ["trek-graph"]      = true,
    },
  })
end

-- Custom Lua spark example (uncomment to enable):
-- if pixy.spark_effect then
--   pixy.spark_effect("my_halo", {
--     on = { "accept", "space" },
--     duration_ms = 320,
--     render = function(cv, ev, t)
--       local r = 2 + t * 8
--       cv:ring(ev.x0 * 2 + 1, ev.y0 * 4 + 2, r, r * 0.65, "#ffaa44", (1 - t) * 90, 24)
--     end,
--   })
-- end
