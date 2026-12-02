import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderSurfacesCss, renderTokensCss } from "./css";
import { HEADER_MARKUP } from "./runtime/header";
import { ICONS, SERVICES, TOKENS } from "./tokens";

function parseArgs(argv: string[]): { out: string; logo: string } {
  let out = "";
  let logo = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) out = argv[++i];
    else if (argv[i] === "--logo" && argv[i + 1]) logo = argv[++i];
  }
  const root = resolve(dirname(import.meta.path), "..");
  return {
    out: resolve(out || join(root, "result")),
    logo: resolve(logo || join(root, "..", "..", "configs", "assets", "bresilla.svg")),
  };
}

const { out, logo: logoPath } = parseArgs(process.argv.slice(2));
const root = resolve(dirname(import.meta.path), "..");
mkdirSync(out, { recursive: true });

/* Compile browser runtime bundle with Bun. */
const built = await Bun.build({
  entrypoints: [join(root, "src", "runtime", "index.ts")],
  target: "browser",
  format: "iife",
  minify: { whitespace: false, syntax: true, identifiers: false },
});
if (!built.success) {
  for (const msg of built.logs) console.error(msg);
  process.exit(1);
}
const themeJs = await built.outputs[0].text();

/* Read CSS templates and assemble output stylesheets. */
const headerTemplate = readFileSync(join(root, "src", "styles", "header.css"), "utf8");
const paletteCss = readFileSync(join(root, "src", "styles", "palette.css"), "utf8");
const baseCss = readFileSync(join(root, "src", "styles", "base.css"), "utf8");
const renderHeader = (selector: string) =>
  headerTemplate.replaceAll("@HEADER@", selector) + "\n" + paletteCss;

const logoSvg = readFileSync(logoPath, "utf8");
const logoBlackSvg = logoSvg.replace(/fill="#[0-9a-fA-F]+"/g, 'fill="#1a1a1a"');

writeFileSync(join(out, "tokens.json"), JSON.stringify(TOKENS, null, 2) + "\n");
writeFileSync(join(out, "icons.json"), JSON.stringify(ICONS, null, 2) + "\n");
writeFileSync(join(out, "services.json"), JSON.stringify(SERVICES, null, 2) + "\n");
writeFileSync(join(out, "tokens.css"), renderTokensCss());
writeFileSync(join(out, "surfaces.css"), renderSurfacesCss("--accent"));
writeFileSync(join(out, "surfaces-brand.css"), renderSurfacesCss("--brand"));
writeFileSync(join(out, "palette.css"), paletteCss);
writeFileSync(join(out, "header.css"), renderHeader("header"));
writeFileSync(join(out, "id-header.css"), renderHeader("header.site"));
writeFileSync(join(out, "base.css"), baseCss);
writeFileSync(join(out, "header.html"), HEADER_MARKUP + "\n");
writeFileSync(join(out, "theme.js"), themeJs);
writeFileSync(join(out, "logo.svg"), logoSvg);
writeFileSync(join(out, "logo-black.svg"), logoBlackSvg);
writeFileSync(join(out, "site_ui.py"), readFileSync(join(root, "site_ui.py"), "utf8"));
writeFileSync(join(out, "site-ui.ts"), readFileSync(join(root, "src", "site-ui.ts"), "utf8"));
writeFileSync(join(out, "tokens.ts"), readFileSync(join(root, "src", "tokens.ts"), "utf8"));
