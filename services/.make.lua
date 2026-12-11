local make = oslo.make

local DEFAULT_PORT = "4180"
local APP_ALIASES = { id = "gate", kanidm = "gate", git = "veco", build = "cast", cache = "bank", storage = "silo", s3 = "silo", status = "info" }

local function resolve_app(name)
  local app = name or "info"
  return APP_ALIASES[app] or app
end

local function build_site_ui()
  local out = "/tmp/bresilla-site-ui-dev"
  local res = oslo.run{ "bun", "ui/src/build.ts", "--out", out, "--logo", "../configs/assets/bresilla.svg" }
  assert(res.ok, "failed to build ui: " .. (res.err or ""))
  return out
end

make.recipe{
  name = "dev",
  desc = "run a service web app locally",
  params = {
    { "--app", desc = "service app name under apps/", default = "info" },
    { "--port", desc = "listen port" },
    { "--role", desc = "dev roles (comma-separated)", default = "admin" },
    { "--mode", desc = "fixture or live", default = "fixture" },
  },
  run = function(a)
    local app = resolve_app(a.app)
    local entry = "apps/" .. app .. "/src/server.ts"
    assert(oslo.fs.stat(entry), "app entrypoint not found: " .. entry)
    local port = a.port or DEFAULT_PORT
    local ui = build_site_ui()
    local res = oslo.run{
      "env",
      "SITE_UI=" .. ui,
      "WEB_MODE=" .. (a.mode or "fixture"),
      "WEB_LISTEN=127.0.0.1:" .. port,
      "DEV_USER=bresilla",
      "DEV_ROLES=" .. (a.role or "admin"),
      "bun", "--watch", entry,
    }
    assert(res.ok, "dev server exited with error")
  end,
}

make.recipe{
  name = "test",
  desc = "run shared lib and app tests",
  params = {
    { "--app", desc = "only test a single app under apps/" },
  },
  run = function(a)
    local ui = build_site_ui()
    local argv = { "env", "SITE_UI=" .. ui, "bun", "test" }
    if a.app and a.app ~= "" then
      table.insert(argv, "apps/" .. resolve_app(a.app) .. "/tests/")
    else
      table.insert(argv, "tests/")
      for _, dir in ipairs(oslo.fs.glob("apps/*/tests")) do
        table.insert(argv, dir)
      end
    end
    local res = oslo.run(argv)
    assert(res.ok, "tests failed")
  end,
}
make.alias("t", "test")
