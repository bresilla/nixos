{
  lib,
  stdenv,
  fetchFromGitHub,
  cmake,
  libpcap,
}:

stdenv.mkDerivation {
  pname = "portsentry";
  version = "2.0.7-unstable-2026-10-18";

  src = fetchFromGitHub {
    owner = "portsentry";
    repo = "portsentry";
    rev = "08c827140d111c4dbb4228c30bd38d9c8e250c1d";
    hash = "sha256-2LvCrzKKYgU85zhYWMyGm9izibRp2PJX4yjLN7vwFvc=";
  };

  nativeBuildInputs = [ cmake ];
  buildInputs = [ libpcap ];

  cmakeFlags = [
    (lib.cmakeBool "USE_SYSTEMD" false)
    (lib.cmakeBool "BUILD_TESTS" true)
    (lib.cmakeBool "BUILD_FUZZER" false)
    (lib.cmakeBool "INSTALL_LICENSE" true)
  ];

  doCheck = true;

  meta = {
    description = "Port scan detection and active defense daemon";
    homepage = "https://portsentry.xyz";
    license = lib.licenses.bsd2;
    mainProgram = "portsentry";
    platforms = lib.platforms.linux;
  };
}
