local trek = require("trek")

trek.hidden = false
trek.start_tab = "tree"
trek.icon_scale = 2
trek.preview_shrink = 40

-- Multiplexer-neutral preview provider (hexe floats or tmux splits).
local hexe_sock = os.getenv("HEXE_PANE_API_SOCKET")
if hexe_sock and hexe_sock ~= "" then
  trek.preview = {
    geometry = function()
      local res = trek.sys.unix_rpc(hexe_sock, '{"call":"pane"}')
      local pane = res and res.ok and res.result and res.result[1]
      if not pane or not pane.is_float then
        return nil, "preview needs a float to sit beside"
      end
      return {
        x = pane.pos_x_pct,
        y = pane.pos_y_pct,
        width = pane.width_pct,
        height = pane.height_pct,
        id = pane.uuid,
      }
    end,
    open = function(p)
      local size = string.format("%d,%d,%d,%d", p.rect.width, p.rect.height, p.rect.x - 50, p.rect.y - 50)
      local env = (p.rect.id and p.rect.id ~= "") and { HEXE_PANE_UUID = p.rect.id } or nil
      return trek.sys.spawn({
        "hexe", "terminal", "float",
        "--title", p.title,
        "--size", size,
        "--command", p.command,
      }, { env = env })
    end,
    move = function(rect)
      trek.sys.unix_rpc(hexe_sock, string.format('{"call":"geometry","arg":{"x":%d,"width":%d}}', rect.x, rect.width))
    end,
    focus = function()
      trek.sys.unix_rpc(hexe_sock, '{"call":"focus"}')
    end,
    focused = function()
      local res = trek.sys.unix_rpc(hexe_sock, '{"call":"pane"}')
      local pane = res and res.ok and res.result and res.result[1]
      if not pane or pane.focused == nil then return true end
      return pane.focused
    end,
  }
elseif os.getenv("TMUX") then
  trek.preview = {
    open = function(p)
      local res = trek.sys.run({
        "tmux", "split-window", "-h", "-d", "-P", "-F", "#{pane_id}",
        "-l", tostring(p.width) .. "%", p.command,
      })
      if not res.ok then return false, "tmux could not open preview split" end
      return res.stdout:gsub("%s+$", "")
    end,
    close = function(pane_id)
      if pane_id and pane_id ~= "" then
        trek.sys.run({ "tmux", "kill-pane", "-t", pane_id })
      end
    end,
  }
end

-- Delegate chrome painting to pixy while keeping built-in fallback if unavailable.
trek.decor = {
  exec = "pixy serve --stdio",
  header = "trek.header",
  footer = "trek.footer",
  dialog = "trek.dialog",
  empty = "trek.empty",
  sidebar = "trek.sidebar",
  refresh_ms = 250,
}

trek.keys.tree["ctrl+e"] = function(ctx)
  if ctx.row and not ctx.row.is_dir then
    ctx.suspend({os.getenv("EDITOR") or "vi", ctx.row.path})
  end
end

trek.keys.changes["ctrl+s"] = function(ctx)
  if ctx.row then ctx.stage(ctx.row.path) end
end

local oslo_sock = os.getenv("OSLO_SOCK")
if oslo_sock and oslo_sock ~= "" then
  local json_escapes = {
    ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b',
    ['\f'] = '\\f', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
  }
  trek.on.root(function(path)
    if type(path) ~= "string" or path == "" then return end
    local esc = path:gsub('[%c"\\]', function(c)
      return json_escapes[c] or string.format('\\u%04x', c:byte())
    end)
    trek.sys.unix_send(oslo_sock, '{"call":"cd","args":["' .. esc .. '"]}')
  end)
end
