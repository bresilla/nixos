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
local BASE_PADDING = 30
term.window.width = 640
term.window.height = 400
term.window.padding = BASE_PADDING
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

term.performance.repaint_delay = 20
term.performance.input_delay = 3
term.performance.sync_to_monitor = true

-- Live lule / pywal palette watcher (updates instantly when wallpaper/theme changes)
local function apply_palette(data)
  if type(data) ~= "table" then return end
  term.color.apply_wal(data, { derive_selection = true })
  -- Keep ANSI white and bright-black legible for muted terminal UI text.
  term.colors.palette[7] = "#b8adb8"
  term.colors.palette[8] = "#807580"
end

local lule_json = "~/.cache/lule/colors.json"
local wal_json = "~/.cache/wal/colors.json"
local palette_path = term.fs.exists(lule_json) and lule_json or wal_json
term.watch.json(palette_path, { debounce_ms = 30, immediate = true }, function(data)
  apply_palette(data)
end)

-- Dynamic hexe_margin (replaces kitty hexe_margin.py via OSC 1337 SetUserVar)
term.on.user_var(function(ev)
  if ev.key ~= "hexe_margin" then return end
  local val = type(ev.value) == "string" and ev.value or ""
  if val == "" then
    term.window.padding_width = tostring(BASE_PADDING)
    return
  end
  local t, b, l, r = val:match("^(%d+),(%d+),(%d+),(%d+)$")
  if not t then return end
  local sz = term.screen.size()
  local cw = (sz and sz.cell_w and sz.cell_w > 0) and sz.cell_w or 9
  local ch = (sz and sz.cell_h and sz.cell_h > 0) and sz.cell_h or 16
  local pt = math.max(0, BASE_PADDING - (tonumber(t) * ch))
  local pr = math.max(0, BASE_PADDING - (tonumber(r) * cw))
  local pb = math.max(0, BASE_PADDING - (tonumber(b) * ch))
  local pl = math.max(0, BASE_PADDING - (tonumber(l) * cw))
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
term.keys["ctrl+shift+t"] = false
