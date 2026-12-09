import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { HiveStatusCliBackend } from "../src/backend";

const cliEntry = resolve(dirname(import.meta.path), "../src/cli.ts");

function makeWrapper(dir: string): string {
  const bin = join(dir, "hive-status");
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cliEntry)} "$@"\n`, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

describe("apps/status hive-status CLI", () => {
  test("evaluates reports, lists problems, and persists dump target mutations as JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hive-status-test-"));
    const dataDir = join(dir, "status");
    const dumpDir = join(dir, "dump");
    try {
      const bin = makeWrapper(dir);
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(join(dir, "init"), "");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(dataDir);
      mkdirSync(dumpDir);
      writeFileSync(
        join(dataDir, "hive.json"),
        JSON.stringify({ at: now - 30, failed: [{ unit: "broken.service", sub: "failed" }], certs: [], containers: [], disks: [] }),
      );
      writeFileSync(join(dataDir, "nest.json"), JSON.stringify({ at: now - 30, backups: { taken: [], snapshots: [] }, disks: [] }));
      writeFileSync(join(dumpDir, "targets.json"), JSON.stringify({}));
      writeFileSync(join(dumpDir, "agents.json"), JSON.stringify({ manager: { key: "ssh-ed25519 AAAA", targets: {} } }));

      const backend = new HiveStatusCliBackend({ bin, dataDir, dumpDir });
      const snap = await backend.snapshot();
      expect(snap.problems.some((p) => p.text.includes("broken.service"))).toBe(true);

      const hiveProblems = await backend.problems({ host: "hive", topic: "host" });
      expect(hiveProblems.length).toBe(1);

      const added = await backend.dumpChange("add", { name: "box1", kind: "restic", repository: "rclone:b2:box1", keep: "7d 4w" });
      expect(added.ok).toBe(true);
      const saved = JSON.parse(readFileSync(join(dumpDir, "targets.json"), "utf8")) as Record<string, { repository: string }>;
      expect(saved.box1.repository).toBe("rclone:b2:box1");

      const bigHistory = Array.from({ length: 1500 }, (_, i) =>
        JSON.stringify({ at: now - i * 3600, disks: { "hive:/": 1000 + i }, nix: { hive: 5000 + i, nest: 4000 + i }, containers: { status: 100 + i } }),
      ).join("\n");
      writeFileSync(join(dataDir, "history.jsonl"), `${bigHistory}\n`, "utf8");
      const largeSnap = await backend.snapshot();
      expect(largeSnap.history.length).toBe(1500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
