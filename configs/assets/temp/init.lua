-- temp configuration (~/.config/temp/init.lua).
-- Built-in templates ship alongside the temp binary in <binary>/../share/temp/templates.
local temp = require("temp")

temp.store.repo = "bresilla/temp"

-- temp.code_root = "~/data/code"
-- temp.editor = "hx"
-- temp.default_flavour = "nix"
-- temp.skills.targets = { "~/.claude/skills", "~/.codex/skills", "~/.agents/skills", "~/.config/magi/skills" }

-- temp.ui.colors.accent = "#a78bfa"
-- temp.tui.colors.primary = "#a78bfa"
-- temp.tui.start_tab = "templates"

-- temp.tui.decor = {
--   exec = "pixy serve --stdio",
--   header = "temp.header",
--   footer = "temp.footer",
--   dialog = "temp.dialog",
--   empty = "temp.empty",
--   refresh_ms = 250,
-- }
