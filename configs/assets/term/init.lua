-- term configuration (synced across machines via ~/.dot/configs/assets/term)
local term = require("term")

-- Compatibility & environment
term.term = "xterm-256color"

-- Font (matches Goku setup from kitty.conf)
term.font.family = "Goku"
term.font.size = 13
term.font.bold = "postscript_name=Goku-700"
term.font.italic = "postscript_name=Goku-200Italic"
term.font.bold_italic = "postscript_name=Goku-600Italic"
term.font.features = { "calt", "liga" }

-- Window & padding
local BASE_PADDING = 36
term.window.width = 640
term.window.height = 400
term.window.padding = BASE_PADDING
term.window.padding_flex = 50
term.window.hide_decorations = true
term.window.remember_size = false
term.window.opacity = 100
term.window.dynamic_opacity = false
term.window.confirm_close = false
term.window.inactive_text_alpha = 100
term.window.scrollbar = "auto"

-- Cursor
term.cursor.shape = "block"
term.cursor.blink_interval = 500
term.cursor.stop_blinking_after = 60
term.cursor.trail = 1
term.cursor.click_to_move = true

-- Scrollback, selection, clipboard, mouse, bell, performance
term.scrollback.lines = 10000
term.scrollback.pager = "less --chop-long-lines --RAW-CONTROL-CHARS +INPUT_LINE_NUMBER"

term.selection.copy_on_select = "clipboard"
term.selection.word_chars = ":@-./_~?&=%+#"

term.clipboard.paste_protection = true
term.clipboard.quote_urls_at_prompt = true

term.mouse.hide_while_typing = true
term.mouse.scroll_multiplier = 2

term.bell.audio = false

term.performance.repaint_delay = 8
term.performance.input_delay = 2
term.performance.sync_to_monitor = true

-- Unified UI Kit & Overlay Theme ("pixel" | "tsugumori" | "material")
term.ui.theme = "tsugumori"
term.ui.glass = true
term.ui.motion = "full"

-- Live lule / pywal ANSI + 256-color palette watcher
local function derive_muted_grays(bg, fg)
  if not bg or not fg then return end
  local c7 = term.color.mix(bg, fg, 0.72, "oklab")
  local c8 = term.color.mix(bg, fg, 0.48, "oklab")
  if c7 then term.colors.palette[7] = c7 end
  if c8 then term.colors.palette[8] = c8 end
end

local function apply_palette_json(data)
  if type(data) ~= "table" then return end
  term.color.apply_wal(data, { derive_selection = true })
  local sp = data.special or {}
  local cols = data.colors or {}
  local bg = sp.background or cols[1] or cols.color0
  local fg = sp.foreground or cols[16] or cols.color15
  derive_muted_grays(bg, fg)
end

local function apply_palette_lines(lines)
  if type(lines) ~= "table" or #lines < 16 then return end
  local bg = lines[1]
  local cursor = lines[2]
  local fg = lines[16]
  if bg then term.colors.bg = bg end
  if fg then term.colors.fg = fg end
  if cursor then term.colors.cursor = cursor end
  local max_i = math.min(#lines, 256)
  for i = 1, max_i do
    local c = lines[i]
    if type(c) == "string" and c:match("^#%x%x%x%x%x%x$") then
      term.colors.palette[i - 1] = c
    end
  end
  if bg and cursor then
    local sbg = term.color.mix(bg, cursor, 0.35, "oklab")
    if sbg then
      term.colors.selection_bg = sbg
      if fg then term.colors.selection_fg = term.color.readable_fg(sbg, bg, fg) end
    end
  end
  derive_muted_grays(bg, fg)
end

local lule_json = "~/.cache/lule/colors.json"
local lule_colors = "~/.cache/lule/colors"
local wal_json = "~/.cache/wal/colors.json"

if term.fs.exists(lule_json) then
  term.watch.json(lule_json, { debounce_ms = 30, immediate = true }, apply_palette_json)
  if term.fs.exists(lule_colors) then
    term.watch.lines(lule_colors, { debounce_ms = 30, immediate = false }, apply_palette_lines)
  end
elseif term.fs.exists(lule_colors) then
  term.watch.lines(lule_colors, { debounce_ms = 30, immediate = true }, apply_palette_lines)
elseif term.fs.exists(wal_json) then
  term.watch.json(wal_json, { debounce_ms = 30, immediate = true }, apply_palette_json)
end

-- Dynamic hexe_margin (replaces kitty `watcher hexe_margin.py` via OSC 1337 SetUserVar)
term.on.user_var(function(ev)
  if ev.key ~= "hexe_margin" then return end
  local val = type(ev.value) == "string" and ev.value or ""
  if val == "" then
    term.window.padding = BASE_PADDING
    return
  end
  local t, b, l, r = val:match("^(%d+),(%d+),(%d+),(%d+)$")
  if not t then return end
  local sz = term.screen.size()
  local cw = (sz and sz.cell_w and sz.cell_w > 0) and sz.cell_w or 9
  local ch = (sz and sz.cell_h and sz.cell_h > 0) and sz.cell_h or 16
  local scale = (term.window.scale and term.window.scale()) or 1.0
  if scale <= 0 then scale = 1.0 end
  local pt = math.max(0, math.floor(BASE_PADDING - ((tonumber(t) * ch) / scale) + 0.5))
  local pr = math.max(0, math.floor(BASE_PADDING - ((tonumber(r) * cw) / scale) + 0.5))
  local pb = math.max(0, math.floor(BASE_PADDING - ((tonumber(b) * ch) / scale) + 0.5))
  local pl = math.max(0, math.floor(BASE_PADDING - ((tonumber(l) * cw) / scale) + 0.5))
  term.window.padding_width = string.format("%d %d %d %d", pt, pr, pb, pl)
end)

-- Keybindings
term.keys["ctrl+equal"] = "increase_font_size:1"
term.keys["ctrl+shift+equal"] = "increase_font_size:1"
term.keys["ctrl+plus"] = "increase_font_size:1"
term.keys["ctrl+shift+plus"] = "increase_font_size:1"
term.keys["ctrl+kp_add"] = "increase_font_size:1"
term.keys["ctrl+minus"] = "decrease_font_size:1"
term.keys["ctrl+shift+minus"] = "decrease_font_size:1"
term.keys["ctrl+kp_subtract"] = "decrease_font_size:1"
term.keys["ctrl+0"] = "reset_font_size"
term.keys["ctrl+shift+0"] = "reset_font_size"
term.keys["ctrl+kp_0"] = "reset_font_size"
term.keys["ctrl+shift+backspace"] = "reset_font_size"
term.keys["ctrl+shift+c"] = "copy_to_clipboard"
term.keys["ctrl+shift+v"] = "paste_from_clipboard"
term.keys["ctrl+shift+s"] = "paste_from_selection"
term.keys["shift+insert"] = "paste_from_selection"
term.keys["ctrl+shift+r"] = "reload_config"
term.keys["ctrl+shift+u"] = "cycle_ui_theme"
term.keys["ctrl+shift+t"] = false
