import { describe, expect, test } from "bun:test";
import { CliError } from "../lib/runner";
import { createWebHandler, jsonResponse, loadBaseConfig } from "../lib/server";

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
    expect(await health.json()).toEqual({ ok: true, site: "cache", mode: "fixture" });

    const ok = await handler(new Request("http://127.0.0.1:8082/ok"));
    expect(ok.status).toBe(200);

    const fail = await handler(new Request("http://127.0.0.1:8082/fail"));
    expect(fail.status).toBe(503);
    expect(await fail.json()).toEqual({ error: "cache down", kind: "unavailable" });

    const missing = await handler(new Request("http://127.0.0.1:8082/nope"));
    expect(missing.status).toBe(404);
  });
});
