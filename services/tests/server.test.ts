import { describe, expect, test } from "bun:test";
import { CliError } from "../lib/runner";
import { createWebHandler, jsonResponse, loadBaseConfig, safeRedirectPath, secureHtmlResponse } from "../lib/server";
import { safeHttpUrl } from "../lib/ui";

describe("lib/server", () => {
  test("serves /health, delegates routes, and maps CliError responses", async () => {
    const cfg = loadBaseConfig("cache", 8082, "/tmp/fixtures", { WEB_MODE: "fixture" });
    const handler = createWebHandler(cfg, async ({ url }) => {
      if (url.pathname === "/ok") return jsonResponse({ ok: true });
      if (url.pathname === "/fail") throw new CliError("cache down", 503, "unavailable");
      return null;
    });

    const health = await handler(new Request("http://127.0.0.1:8082/health"));
    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(await health.json()).toEqual({ ok: true, site: "cache", mode: "fixture" });

    const healthPost = await handler(new Request("http://127.0.0.1:8082/health", { method: "POST" }));
    expect(healthPost.status).toBe(405);

    const ok = await handler(new Request("http://127.0.0.1:8082/ok"));
    expect(ok.status).toBe(200);

    const fail = await handler(new Request("http://127.0.0.1:8082/fail"));
    expect(fail.status).toBe(503);
    expect(await fail.json()).toEqual({ error: "cache down", kind: "unavailable" });

    const missing = await handler(new Request("http://127.0.0.1:8082/nope"));
    expect(missing.status).toBe(404);
  });

  test("hardens redirect paths, external URLs, and CSP nonces", async () => {
    expect(safeRedirectPath("/repos?a=1", "/")).toBe("/repos?a=1");
    expect(safeRedirectPath("//evil.com", "/")).toBe("/");
    expect(safeRedirectPath("/\\evil.com", "/")).toBe("/");
    expect(safeRedirectPath("https://evil.com", "/")).toBe("/");

    expect(safeHttpUrl("https://bresilla.com/docs")).toBe("https://bresilla.com/docs");
    expect(safeHttpUrl("javascript:alert(1)")).toBe("");
    expect(safeHttpUrl("data:text/html,hi")).toBe("");

    const res = secureHtmlResponse("<script data-site-csp>ok()</script><script>untrusted()</script>");
    const csp = res.headers.get("content-security-policy") || "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">ok()</script>`);
    expect(html).toContain("<script>untrusted()</script>");
  });
});
