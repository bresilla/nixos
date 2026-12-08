import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderSurfacesCss, renderTokensCss } from "../src/css";
import { band, bar, box, icon, page, pill, section, segmented, tile } from "../src/site-ui";
import { ICONS, SERVICES } from "../src/tokens";

const root = resolve(dirname(import.meta.path), "..");
const logoPath = resolve(root, "..", "..", "configs", "assets", "bresilla.svg");
const port = Number(process.env.PORT || "4173");

async function compileBundle(): Promise<{ style: string; script: string; logo: string }> {
  const built = await Bun.build({
    entrypoints: [join(root, "src", "runtime", "index.ts")],
    target: "browser",
    format: "iife",
    minify: { whitespace: false, syntax: true, identifiers: false },
  });
  if (!built.success) {
    throw new Error(built.logs.map((l) => l.message).join("\n"));
  }
  const themeJs = await built.outputs[0].text();
  const headerCss =
    readFileSync(join(root, "src", "styles", "header.css"), "utf8").replaceAll("@HEADER@", "header") +
    "\n" +
    readFileSync(join(root, "src", "styles", "palette.css"), "utf8");
  const baseCss = readFileSync(join(root, "src", "styles", "base.css"), "utf8");
  const style = renderTokensCss() + renderSurfacesCss("--accent") + headerCss + baseCss;
  const script = themeJs + "\nBresillaUI.init({iconFromHeader: true, selects: true});\n";
  const logo = readFileSync(logoPath, "utf8")
    .split("?>")
    .pop()!
    .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"');
  return { style, script, logo };
}

function galleryBody(): string {
  const [diskBar, diskState] = bar(0.62);
  const [warnBar, warnState] = bar(0.86);
  const [failBar, failState] = bar(0.95);

  const head = band("Shared UI Workbench", "overview", {
    crumbs: [["/", "ui"]],
    summary: `<button type="button" class="ghost small" onclick="BresillaUI.reroll()">New accent</button>
      <button type="button" class="ghost small" onclick="BresillaUI.palette.open()">Switcher (Ctrl+K)</button>
      <button type="button" class="ghost small" onclick="document.documentElement.classList.toggle('dark');document.documentElement.classList.toggle('light', !document.documentElement.classList.contains('dark'))">Toggle light/dark</button>`,
    items: [
      ["/", "Components", "overview", "", "", true],
      ["/icons", "Icons", "code", Object.keys(ICONS).length, "", false],
      ["/service/work", "Service Shells", "globe", SERVICES.length, "", false],
    ],
  });

  const tiles = `<div class="grid">
    ${tile("hive", [["disk", diskBar], ["containers", "10 running"], ["accent", pill("ok", "synced")]], diskState, { href: "/service/status" })}
    ${tile("nest", [["pool", warnBar], ["snapshots", "hourly"], ["dump", pill("warn", "active")]], warnState, { href: "/service/cache" })}
    ${tile("ci-builder", [["load", failBar], ["queue", "3 pending"], ["status", pill("fail", "busy")]], failState, { href: "/service/build" })}
  </div>`;

  const toolbar = `<div class="tb">
    <div class="joined"><input type="search" placeholder="Filter items…"><button type="button">Filter</button></div>
    ${segmented([["#open", "Open", true], ["#closed", "Closed", false]])}
    <a class="btn primary" href="#new">${icon("plus")}New item</a>
  </div>`;

  const listBox = box(
    "Recent activity",
    `<div class="it"><span class="ic">${icon("repo")}</span><div class="main"><a class="ttl" href="/service/git">bresilla/nixos</a><div class="sub">git.bresilla.com · updated 4m ago</div></div><div class="aside">${pill("ok", "passed")}</div></div>
     <div class="it"><span class="ic">${icon("builds")}</span><div class="main"><a class="ttl" href="/service/build">Build #412</a><div class="sub">x86_64-linux · 1m 24s</div></div><div class="aside">${pill("warn", "running")}</div></div>`,
    "history",
    '<span class="mute">2 items</span>',
    false,
  );

  const sideBox = box(
    "Controls",
    `<dl class="kv"><dt>Mode</dt><dd>Random per reload</dd><dt>Cookie</dt><dd>.bresilla.com</dd></dl>
     <div class="chips" style="margin-top:12px"><span class="chip">bun</span><span class="chip">typescript</span><span class="chip">zero-deps</span></div>`,
    "settings",
  );

  const forms = section(
    "Interactive primitives",
    `<div class="fields">
      <label for="demo-select">Custom select</label>
      <select id="demo-select"><option value="git">git.bresilla.com</option><option value="build">build.bresilla.com</option><option value="work">work.bresilla.com</option></select>
      <label>Copy &amp; save</label>
      <div class="actions">
        <pre id="demo-cmd" style="flex:1">nix build .#nixosConfigurations.hive.config.system.build.toplevel</pre>
        <button type="button" class="ghost small" data-copy="demo-cmd">Copy</button>
        <button type="button" class="ghost small" data-save="demo-cmd" data-name="build.sh">Save</button>
        <details class="menu"><summary>Menu</summary><div><button type="button" class="ghost small">Inspect</button><button type="button" class="danger small">Reset</button></div></details>
      </div>
    </div>`,
    "ok",
    "click to verify",
  );

  return `${head}${tiles}${toolbar}<div class="cols"><div>${listBox}</div><div class="side">${sideBox}</div></div><div style="margin-top:20px">${forms}</div>`;
}

function iconsBody(): string {
  const head = band("Icon Set", "code", {
    crumbs: [["/", "ui"]],
    items: [
      ["/", "Components", "overview", "", "", false],
      ["/icons", "Icons", "code", Object.keys(ICONS).length, "", true],
      ["/service/work", "Service Shells", "globe", SERVICES.length, "", false],
    ],
  });
  const cards = Object.keys(ICONS)
    .map((name) => `<div class="tile" style="align-items:center;text-align:center"><div>${icon(name)}</div><code>${name}</code></div>`)
    .join("");
  return `${head}<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(120px,1fr))">${cards}</div>`;
}

function serviceBody(id: string): string {
  const service = SERVICES.find((s) => s.id === id) || SERVICES[0];
  const links = SERVICES.map((s) => [`/service/${s.id}`, s.name, s.icon, "", "", s.id === service.id] as const);
  const head = band(service.name, service.icon, {
    crumbs: [["/", "ui"]],
    summary: `${pill(service.scope === "public" ? "ok" : "warn", service.scope)} <code>${service.host}</code>`,
    items: links,
  });
  return `${head}${section(service.description, `<p>Mock shell for <code>${service.url}</code>. Press <code>Ctrl+K</code> or click the logo mark in the header to test the cross-service switcher.</p>`)}`;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const { style, script, logo } = await compileBundle();
    const nav = [
      ["gallery", "/", "Components"],
      ["icons", "/icons", "Icons"],
      ["shells", "/service/work", "Shells"],
    ] as const;

    if (url.pathname === "/icons") {
      return new Response(
        page({ site: "ui", title: "Icons", body: iconsBody(), links: nav, active: "icons", name: "bresilla", style, script, logo }),
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    if (url.pathname.startsWith("/service/")) {
      const id = url.pathname.slice("/service/".length);
      return new Response(
        page({ site: id || "ui", title: "Preview", body: serviceBody(id), links: nav, active: "shells", name: "bresilla", style, script, logo }),
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    return new Response(
      page({ site: "ui", title: "Workbench", body: galleryBody(), links: nav, active: "gallery", name: "bresilla", flash: "Live local preview — refresh rolls a fresh accent hue.", style, script, logo }),
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  },
});

console.log(`UI workbench running at http://${server.hostname}:${server.port}`);
