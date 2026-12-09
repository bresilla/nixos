# NVIDIA Isaac Sim standalone build, unpacked as shipped; the isaacsim module runs it in an FHS env.
{ stdenvNoCC, fetchurl, unzip, lib }:
stdenvNoCC.mkDerivation rec {
  pname = "isaacsim";
  version = "6.2.0";

  src = fetchurl {
    url = "https://downloads.isaacsim.nvidia.com/isaac-sim-standalone-${version}-linux-x86_64.zip";
    hash = "sha256-qsT5Bl821W9WplI5MXEPrT6pw+XusGe3gfpTCY/PGfI=";
  };

  nativeBuildInputs = [ unzip ];
  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;
  # Prebuilt Ubuntu binaries: no stripping or patching of the 25 GB tree.
  dontFixup = true;

  # post_install.sh without its desktop icon: the module ships its own launcher.
  installPhase = ''
    mkdir -p $out
    rc=0
    unzip -q $src -d $out || rc=$?
    [ "$rc" -le 1 ]
    ln -sfn exts/isaacsim.examples.interactive/isaacsim/examples/interactive $out/extension_examples
  '';

  meta = {
    description = "NVIDIA robotics simulator, standalone build";
    homepage = "https://developer.nvidia.com/isaac/sim";
    license = lib.licenses.unfree;
    platforms = [ "x86_64-linux" ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
