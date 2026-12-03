{ lib, age-plugin-yubikey, fetchFromGitHub, rustPlatform }:
if lib.versionAtLeast age-plugin-yubikey.version "0.6.0" then age-plugin-yubikey
else age-plugin-yubikey.overrideAttrs (final: _: {
  version = "0.6.0";
  src = fetchFromGitHub {
    owner = "str4d";
    repo = "age-plugin-yubikey";
    tag = "v${final.version}";
    hash = "sha256-BLiwOLXYR8cXV0RwB/mgGeYubAi3vwvvkHpnZz2FayY=";
  };
  cargoDeps = rustPlatform.fetchCargoVendor {
    inherit (final) src pname version;
    hash = "sha256-vtamtRysiB22GA40gaeScQiElH9+VZcSa97CjTodhHA=";
  };
})
