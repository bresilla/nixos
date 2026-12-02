{ pkgs }:
let
  ui = import ../ui { inherit pkgs; };
in pkgs.fosrl-pangolin.overrideAttrs (old: {
  postPatch = (old.postPatch or "") + ''
    patch -p1 < ${./layout.patch}
    dir=src/components/gate
    mkdir -p "$dir"
    cp ${./Header.tsx} "$dir/Header.tsx"
    sed -e '1{/^<?xml/d;}' -e 's/fill="#[0-9a-fA-F]*"/fill="currentColor"/g' ${ui}/logo.svg \
      | ${pkgs.jq}/bin/jq -Rs '"export const mark = " + tojson + ";"' -r > "$dir/mark.ts"
    cat ${ui}/theme.js ${./theme.js} > "$dir/theme.js"
    cat ${ui}/tokens.css ${ui}/id-header.css ${./theme.css} >> src/app/globals.css
  '';
})
