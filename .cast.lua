local cast = require("cast")

cast.flake_dir = "packages"
cast.cache = {
    default = "packages",
    pin = true,
    pin_name = "{name}-{system}",
}

cast.recipe { name = "packages", attribute = "checks" }
