import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { HiveSearchCliBackend } from "../src/backend";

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
});
