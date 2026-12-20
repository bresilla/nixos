local trek = require("trek")

trek.hidden = false
trek.start_tab = "tree"
trek.icon_scale = 2
trek.preview_shrink = 40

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
