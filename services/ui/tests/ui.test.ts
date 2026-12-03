import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderSurfacesCss, renderTokensCss } from "../src/css";
import { escapeHtml } from "../src/runtime/header";
import { band, bar, box, icon, page, pill, segmented, tabTitle, tile } from "../src/site-ui";
import { ICONS, SERVICES, TOKENS } from "../src/tokens";

const uiDir = resolve(dirname(import.meta.path), "..");
const outDir = resolve(process.env.SITE_UI || join(uiDir, "result"));

describe("tokens and service catalog", () => {
  test("every service has a unique id, valid URL, and defined icon", () => {
    const ids = new Set<string>();
    for (const service of SERVICES) {
      expect(ids.has(service.id)).toBe(false);
      ids.add(service.id);
      expect(service.url.startsWith("https://")).toBe(true);
      expect(ICONS[service.icon]).toBeDefined();
      expect(["public", "overlay"]).toContain(service.scope);
    }
    expect(SERVICES.filter((s) => s.scope === "public").map((s) => s.id)).toEqual([
      "gate", "git", "build", "cache", "storage", "search", "id",
    ]);
    expect(SERVICES.filter((s) => s.scope === "overlay").map((s) => s.id)).toEqual([
      "work", "status", "net", "vault",
    ]);
  });

  test("renderTokensCss emits every token as --site-*", () => {
    const css = renderTokensCss();
    for (const [name, value] of Object.entries(TOKENS)) {
      expect(css).toContain(`--site-${name}: ${value};`);
    }
  });

  test("renderSurfacesCss supports both --accent and --brand", () => {
    const accentCss = renderSurfacesCss("--accent");
    const brandCss = renderSurfacesCss("--brand");
    expect(accentCss).toContain("--accent: hsl(");
    expect(accentCss).toContain("--site-accent: var(--accent);");
    expect(brandCss).toContain("--brand: hsl(");
    expect(brandCss).toContain("--site-accent: var(--brand);");
    expect(brandCss).not.toContain("--accent:");
  });
});

describe("site-ui TypeScript SSR helpers", () => {
  test("escapes untrusted strings while preserving trusted body HTML", () => {
    const html = page({
      site: '<img onerror="x">',
      title: "<&>",
      body: "<b>trusted</b>",
      links: [["k", '/"<', "<label>"]],
      active: "k",
      name: "alice <&>",
      here: "/test?a=1&b=2",
      flash: "<alert>",
      style: "",
      script: "",
      logo: "<svg></svg>",
    });
    expect(html).toContain("&lt;img onerror=&quot;x&quot;&gt;");
    expect(html).toContain("<b>trusted</b>");
    expect(html).not.toContain('<img onerror="x">');
    expect(html).toContain("data-site-switcher");
  });

  test("formats tab titles and UI helpers", () => {
    expect(tabTitle("cache", "caches")).toBe("Caches · cache");
    expect(tabTitle("cache", "cache")).toBe("cache");
    expect(escapeHtml(`a&b<c>"d'e`)).toBe("a&amp;b&lt;c&gt;&quot;d&#x27;e");
    expect(icon("repo")).toContain("<svg");
    expect(pill("ok", "ready")).toContain('class="pill ok"');
    expect(bar(0.95)[1]).toBe("fail");
    expect(bar(0.85)[1]).toBe("warn");
    expect(bar(0.4)[1]).toBe("ok");
    expect(band("Peers", "globe")).toContain('class=band');
    expect(tile("hive", [["disk", "50%"]], "ok")).toContain('class="st ok"');
    expect(segmented([["/a", "A", true], ["/b", "B", false]])).toContain("class=seg");
    expect(box("Files", "<p>body</p>", "folder")).toContain("class=box");
  });
});

describe("built Nix package outputs", () => {
  const expected = [
    "tokens.json",
    "icons.json",
    "services.json",
    "tokens.css",
    "surfaces.css",
    "surfaces-brand.css",
    "palette.css",
    "header.css",
    "id-header.css",
    "base.css",
    "header.html",
    "theme.js",
    "logo.svg",
    "logo-black.svg",
    "site_ui.py",
    "site-ui.ts",
    "tokens.ts",
  ];

  test("contains all expected generated artifacts", () => {
    for (const file of expected) {
      expect(existsSync(join(outDir, file))).toBe(true);
    }
    const themeJs = readFileSync(join(outDir, "theme.js"), "utf8");
    expect(themeJs).toContain("BresillaUI");
    expect(themeJs).toContain("bresilla_hue");
    expect(themeJs).toContain("bresilla_zoom");
    const logoBlack = readFileSync(join(outDir, "logo-black.svg"), "utf8");
    expect(logoBlack).toContain('fill="#1a1a1a"');
  });
});
