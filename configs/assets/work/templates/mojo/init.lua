local work = require("work")

-- This template is a logical unit, not just a pile of files. What it generates assumes the flake's
-- dev shell: `.env.lua` brings it up and `.make.lua` runs the toolchain it provides.
--
-- Mojo makes that dependence sharper than most: it is not in any distribution's package manager,
-- so "install it yourself" means fetching Modular's conda package by hand. The flake is the
-- supported route, and this hook says so before the first `make build` finds out.

work.on.check(function(ctx)
  if work.sys.has("nix") then
    return
  end
  work.warn("nix is not installed, so the flake dev shell and .env.lua will not work here")

  if not work.sys.has("mojo") then
    work.warn("  and mojo is not on $PATH either, so `make build` has nothing to build with")
    work.warn("  mojo comes from Modular's conda channel; the flake is what unpacks it")
  end
end)
