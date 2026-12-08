import { describe, expect, test } from "bun:test";
import { band, bar, box, loadSiteUi, pill, renderPage, segmented, tile } from "../lib/ui";

describe("lib/ui", () => {
  test("loads built site-ui assets and renders shared primitives", () => {
    const assets = loadSiteUi(process.env.SITE_UI || "");
    expect(assets.style).toContain("--site-header-height");
    expect(assets.script).toContain("BresillaUI.init");

    const [barHtml, barState] = bar(0.85);
    expect(barState).toBe("warn");
    expect(barHtml).toContain("85%");

    const body =
      band(assets, "Caches", "database", {
        items: [["/", "Caches", "database", 4, "ok", true]],
      }) +
      segmented(assets, [
        ["/a", "A", true],
        ["/b", "B", false],
      ]) +
      tile("hive", [["status", pill("ok", "healthy")]], "ok") +
      box(assets, "Details", "<p>ok</p>", "overview");

    const html = renderPage(assets, {
      site: "cache",
      title: "caches",
      body,
      links: [["caches", "/", "Caches"]],
      active: "caches",
      user: "bresilla",
      here: "/",
      accountMenuItems: [["/-/settings", "Settings", "settings"]],
    });

    expect(html).toContain("<title>Caches · cache</title>");
    expect(html).toContain("bresilla account");
    expect(html).toContain('href="/-/settings" class=item');
    expect(html).toContain("<span>Settings</span>");
    expect(html).toContain("healthy");
  });
});
