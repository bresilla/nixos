{ stdenvNoCC, stdenv, fetchzip, fetchurl, bun, cacert, makeWrapper, patchelf, edgePackages }:
let
  version = "0.9.1";
  src = fetchzip {
    url = "https://codeload.github.com/tunnetio/Tunnet/tar.gz/936c9e8bdb79cf0f1636b02b53d4e62eb84f0173";
    extension = "tar.gz";
    hash = "sha256-1amAFVWAJPvy7xhKGF7MBPnV8x3JfFv+i6rWJRUPGAc=";
  };
  server = fetchurl {
    url = "https://github.com/tunnetio/Tunnet/releases/download/v${version}/tunnet-server-${version}-x86_64-unknown-linux-musl.tar.gz";
    sha256 = "3392b1da62f1ac7a8072ac65b8f20f16abf5539171671c18f6bd131cff6d77e7";
  };
  edge = edgePackages.callPackage ./edge.nix { inherit src version; };
  dependencies = stdenvNoCC.mkDerivation {
    pname = "tunnet-dashboard-dependencies";
    inherit version src;
    nativeBuildInputs = [ bun cacert ];
    buildPhase = ''
      export HOME="$TMPDIR"
      bun install --frozen-lockfile --ignore-scripts --linker hoisted \
        --filter @tunnet/dashboard --filter @tunnet/management --filter @tunnet/db
    '';
    installPhase = ''
      mv node_modules "$out"
    '';
    dontFixup = true;
    outputHashMode = "recursive";
    outputHash = "sha256-Ry1CtemKckDQqR0uvSwG+vb6DcfnODmLy1x+jL3+DxM=";
  };
in stdenvNoCC.mkDerivation {
  pname = "tunnet-dashboard";
  inherit version src;
  patches = [ ./dashboard.patch ./auth-schema.patch ./kanidm.patch ];
  nativeBuildInputs = [ bun makeWrapper patchelf ];
  buildPhase = ''
    export HOME="$TMPDIR"
    cp -R --no-preserve=mode ${dependencies} node_modules
    cp ${./site-header.tsx} apps/dashboard/src/components/app/site-header.tsx
    cp ${./workspace.tsx} apps/dashboard/src/components/app/workspace.tsx
    cp ${./login.tsx} apps/dashboard/src/routes/login.tsx
    cp ${./gate.css} apps/dashboard/public/gate.css
    cp ${../../shared/gitea-repo-tabs.css} apps/dashboard/public/gitea-repo-tabs.css
    cp ${./theme-init.js} apps/dashboard/public/theme-init.js
    cp ${./migrate.ts} packages/db/migrate.ts
    bun build packages/db/migrate.ts --target=bun --outfile migrate.js
    bun build apps/management/src/index.ts --target=bun --external argon2 --outfile management.js
    (cd apps/dashboard && NODE_ENV=production NITRO_COMPATIBILITY_DATE=2026-12-01 DASHBOARD_URL=https://gate.bresilla.com \
      MANAGEMENT_URL=https://gate.bresilla.com CONTROL_PLANE_URL=https://gate.bresilla.com \
      bun --bun ../../node_modules/vite/bin/vite.js build)
  '';
  installPhase = ''
    mkdir -p "$out"/{lib/node_modules,bin,share/licenses}
    cp -R apps/dashboard/.output "$out/lib/dashboard"
    cp -R packages/db/drizzle "$out/lib/migrations"
    cp management.js migrate.js "$out/lib/"
    modules="$out/lib/node_modules"
    cp -R node_modules/{node-gyp-build,@phc} "$modules/"
    mkdir -p "$modules/argon2/prebuilds/linux-x64"
    cp node_modules/argon2/{package.json,argon2.cjs,LICENSE} "$modules/argon2/"
    native="$modules/argon2/prebuilds/linux-x64/argon2.glibc.node"
    cp node_modules/argon2/prebuilds/linux-x64/argon2.glibc.node "$native"
    patchelf --set-rpath ${stdenv.cc.cc.lib}/lib "$native"
    tar xf ${server} --strip-components=1 -C "$out/bin" --wildcards '*/tunnet-control'
    ln -s ${edge}/bin/tunnet-edge "$out/bin/tunnet-edge"
    cp LICENSE COMMERCIAL-LICENSE.md "$out/share/licenses/"
    makeWrapper ${bun}/bin/bun "$out/bin/tunnet-dashboard" --add-flags "$out/lib/dashboard/server/index.mjs"
    makeWrapper ${bun}/bin/bun "$out/bin/tunnet-management" --add-flags "$out/lib/management.js"
    makeWrapper ${bun}/bin/bun "$out/bin/tunnet-migrate" --add-flags "$out/lib/migrate.js $out/lib/migrations"
  '';
  dontStrip = true;
  meta.platforms = [ "x86_64-linux" ];
}
