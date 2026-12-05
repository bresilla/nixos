{ rustPlatform, cmake, perl, pkg-config, src, version }:
rustPlatform.buildRustPackage {
  pname = "tunnet-edge";
  inherit version src;
  patches = [ ./edge-tls.patch ];
  cargoHash = "sha256-jEKN4lLTTvt734W35gYoydWAbmzrVen6yDBVGeF6Hrc=";
  cargoBuildFlags = [ "-p" "tunnet-edge" ];
  cargoTestFlags = [ "-p" "tunnet-edge" ];
  nativeBuildInputs = [ cmake perl pkg-config ];
  dontUseCmakeConfigure = true;
}
