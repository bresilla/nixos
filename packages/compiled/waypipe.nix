# waypipe from upstream main past 0.11.3, with timestamps before a clock's epoch clamped to it.
{ unstable }:
unstable.waypipe.overrideAttrs (old: rec {
  version = "0.11.3-unstable-2026-11-19";
  src = unstable.fetchFromGitLab {
    domain = "gitlab.freedesktop.org";
    owner = "mstoeckl";
    repo = "waypipe";
    rev = "b447c7f0eac4442e8e37d95caee973ea1df43d03";
    hash = "sha256-mZBvyTRHTubidZHHdIJD2YV4+jdwmudKIchUJHy5CoA=";
  };
  cargoDeps = unstable.rustPlatform.fetchCargoVendor {
    inherit (old) pname;
    inherit version src;
    hash = "sha256-1ByTuQ2PenNPgWFHbAUjhGj2WCwlZ9sd5esloSzqfBI=";
  };
  patches = (old.patches or [ ]) ++ [ ./waypipe-timestamp-clamp.patch ];
})
