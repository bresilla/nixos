import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { HiveSearchCliBackend, validateOllamaAddress } from "../src/backend";

const cliEntry = resolve(dirname(import.meta.path), "../src/cli.ts");

function makeWrapper(dir: string): string {
  const bin = join(dir, "hive-search");
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cliEntry)} "$@"\n`, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

describe("apps/search hive-search CLI", () => {
  test("persists per-user sites, prefs, and history via hive-search CLI as JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hive-search-test-"));
    try {
      const bin = makeWrapper(dir);
      const backend = new HiveSearchCliBackend({ bin, stateDir: dir });

      const set = await backend.setSite("bresilla", "nixos.org", "raise");
      expect(set.act).toBe("raise");
      expect((await backend.getSites("bresilla"))["nixos.org"]).toBe("raise");

      const prefs = await backend.savePrefs("bresilla", { strips: false, engine: "bing", on: false });
      expect(prefs.strips).toBe(false);
      expect(prefs.off).toEqual(["bing"]);

      await backend.updateHistory("bresilla", "on");
      await backend.updateHistory("bresilla", "add", "bun test");
      const h = await backend.getHistory("bresilla");
      expect(h.on).toBe(true);
      expect(h.items).toEqual(["bun test"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("flushes large SearXNG query JSON (>200KB) without truncating stdout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hive-search-large-"));
    const bigResults = Array.from({ length: 400 }, (_, i) => ({
      title: `Result ${i} — NixOS documentation`,
      url: `https://example${i}.org/path/${"a".repeat(200)}`,
      content: `Detailed description ${i} ${"x".repeat(300)}`,
      engine: "duckduckgo",
      engines: ["duckduckgo", "bing"],
    }));
    const searx = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/config") {
          return Response.json({ engines: [{ name: "duckduckgo", enabled: true, categories: ["general"] }] });
        }
        return Response.json({ results: bigResults, number_of_results: 400, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [] });
      },
    });
    try {
      const bin = makeWrapper(dir);
      const backend = new HiveSearchCliBackend({ bin, stateDir: dir, engineHost: `127.0.0.1:${searx.port}` });
      const res = await backend.query({ q: "nixos", category: "general", time: "", page: 1, user: "bresilla" });
      expect(res.results.length).toBe(400);
      expect(res.strips.images.length).toBeLessThanOrEqual(16);
    } finally {
      searx.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("blocks IPv6, IPv4-mapped, CGNAT, loopback SSRF in read and enforces Ollama port 11434", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hive-search-ssrf-"));
    try {
      const bin = makeWrapper(dir);
      const backend = new HiveSearchCliBackend({ bin, stateDir: dir });

      for (const bad of [
        "http://[::1]:80/",
        "http://[::ffff:127.0.0.1]/",
        "http://100.64.0.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[fc00::1]/",
        "http://[fe80::1]/",
      ]) {
        const res = await backend.readUrl(bad);
        expect(res.error).toContain("not a public address");
      }

      const badPort = await backend.listOllamaModels("http://100.64.0.1:8080");
      expect(badPort.error).toContain("11434");

      expect(await validateOllamaAddress("http://127.0.0.1:11434")).toBeNull();
      expect(await validateOllamaAddress("http://100.64.0.1:8080")).toBeNull();
      expect(await validateOllamaAddress("http://100.64.0.1:11434")).toBe("http://100.64.0.1:11434");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
