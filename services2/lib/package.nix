# Reusable Nix builder for standalone Bun + TypeScript service websites.
{ pkgs }:
{
  name,
  appDir,
  libDir ? ./.,
  siteUi,
  entrypoint ? "src/server.ts",
  cliName ? null,
  cliEntrypoint ? "src/cli.ts",
  cliEnvVar ? null,
  hasFixtures ? true,
  extraEnv ? { },
}:
let
  lib = pkgs.lib;
  envFlags = lib.concatStringsSep " " (
    lib.mapAttrsToList (k: v: "--set-default ${lib.escapeShellArg k} ${lib.escapeShellArg v}") extraEnv
  );
in
pkgs.runCommand "bresilla-${name}-web" {
  nativeBuildInputs = [ pkgs.bun pkgs.makeWrapper ];
} ''
  export HOME="$TMPDIR"
  mkdir -p "$out/lib/app" "$out/lib/shared" "$out/bin"

  cp -r ${libDir}/* "$out/lib/shared/"
  cp -r ${appDir}/src "$out/lib/app/src"
  ${lib.optionalString hasFixtures ''
    if [ -d ${appDir}/fixtures ]; then
      cp -r ${appDir}/fixtures "$out/lib/app/fixtures"
    fi
  ''}

  # Bundle relative imports against the staged shared kit.
  mkdir -p buildroot/lib buildroot/apps/${name}
  cp -r ${libDir}/* buildroot/lib/
  cp -r ${appDir}/src buildroot/apps/${name}/src
  bun build "buildroot/apps/${name}/${entrypoint}" \
    --target=bun \
    --outfile="$out/lib/app/server.js"

  ${lib.optionalString (cliName != null) ''
    bun build "buildroot/apps/${name}/${cliEntrypoint}" \
      --target=bun \
      --outfile="$out/lib/app/${cliName}.js"
    makeWrapper ${pkgs.bun}/bin/bun "$out/bin/${cliName}" \
      --add-flags "$out/lib/app/${cliName}.js"
  ''}

  makeWrapper ${pkgs.bun}/bin/bun "$out/bin/bresilla-${name}-web" \
    --add-flags "$out/lib/app/server.js" \
    --set-default SITE_UI "${siteUi}" \
    ${lib.optionalString hasFixtures "--set-default FIXTURES_DIR \"$out/lib/app/fixtures\""} \
    ${lib.optionalString (cliName != null && cliEnvVar != null) "--set-default ${lib.escapeShellArg cliEnvVar} \"$out/bin/${cliName}\""} \
    ${envFlags}
''
