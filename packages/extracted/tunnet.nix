{ stdenvNoCC, fetchurl }:

let
  hashes = {
    x86_64-linux = "sha256-+JH2oHMERNVuHiKK6Kk42/DnPSk4cYr49q4ZLAJJchQ=";
    aarch64-linux = "sha256-Q0MBdryNaFNbXRfjux3ijAWHhWVCw9L1A9jd1L5SJgk=";
  };
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "tunnet";
  version = "0.9.1";

  src = fetchurl {
    url = "https://github.com/tunnetio/Tunnet/releases/download/v${finalAttrs.version}/tunnet-headless-${finalAttrs.version}-${stdenvNoCC.hostPlatform.parsed.cpu.name}-unknown-linux-musl.tar.gz";
    hash = hashes.${stdenvNoCC.hostPlatform.system};
  };

  dontStrip = true;
  installPhase = ''
    install -Dm755 -t "$out/bin" tunnet tunnetd
    install -Dm644 -t "$out/share/licenses/tunnet" LICENSE COMMERCIAL-LICENSE.md
  '';
  doInstallCheck = stdenvNoCC.buildPlatform.canExecute stdenvNoCC.hostPlatform;
  installCheckPhase = ''
    test "$("$out/bin/tunnet" --version)" = "tunnet ${finalAttrs.version}"
    "$out/bin/tunnet" tunnel --help > /dev/null
    "$out/bin/tunnetd" --help > /dev/null
  '';

  meta = {
    description = "Tunnet CLI and agent for mesh networking and public tunnels";
    homepage = "https://github.com/tunnetio/Tunnet";
    mainProgram = "tunnet";
    platforms = builtins.attrNames hashes;
  };
})
