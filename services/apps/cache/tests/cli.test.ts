import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { AtticServerBackend, extractPublicKey } from "../src/backend";

function seedAtticDb(dbPath: string): void {
  const db = new Database(dbPath, { create: true });
  db.exec(`
    CREATE TABLE "cache" (
      "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
      "name" varchar(50) NOT NULL UNIQUE,
      "keypair" varchar NOT NULL,
      "is_public" boolean NOT NULL,
      "store_dir" varchar NOT NULL,
      "priority" integer NOT NULL,
      "upstream_cache_key_names" varchar NOT NULL,
      "created_at" timestamp_with_timezone_text NOT NULL,
      "deleted_at" timestamp_with_timezone_text NULL,
      "retention_period" integer NULL
    );
    CREATE TABLE "nar" (
      "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
      "state" char(1) NOT NULL,
      "nar_hash" varchar NOT NULL,
      "nar_size" bigint NOT NULL,
      "compression" varchar NOT NULL,
      "num_chunks" integer NOT NULL DEFAULT 1,
      "holders_count" integer NOT NULL DEFAULT 0,
      "created_at" timestamp_with_timezone_text NOT NULL,
      "completeness_hint" boolean NOT NULL DEFAULT TRUE
    );
    CREATE TABLE "object" (
      "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
      "cache_id" bigint NOT NULL,
      "nar_id" bigint NOT NULL,
      "store_path_hash" varchar(32) NOT NULL,
      "store_path" varchar NOT NULL,
      "references" varchar NOT NULL,
      "system" varchar,
      "deriver" varchar,
      "sigs" varchar NOT NULL,
      "ca" varchar,
      "created_at" timestamp_with_timezone_text NOT NULL,
      "last_accessed_at" timestamp_with_timezone_text NULL,
      "created_by" varchar NULL
    );
    CREATE TABLE "chunk" (
      "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
      "state" char(1) NOT NULL,
      "chunk_hash" varchar NOT NULL,
      "chunk_size" bigint NOT NULL,
      "file_hash" varchar NULL,
      "file_size" bigint NULL,
      "compression" varchar NOT NULL,
      "remote_file" varchar NOT NULL,
      "remote_file_id" varchar NOT NULL UNIQUE,
      "holders_count" integer NOT NULL DEFAULT 0,
      "created_at" timestamp_with_timezone_text NOT NULL
    );
  `);

  const rawKey = Buffer.concat([Buffer.alloc(32, 0x11), Buffer.alloc(32, 0x22)]).toString("base64");
  db.query(
    `INSERT INTO cache (id, name, keypair, is_public, store_dir, priority, upstream_cache_key_names, created_at)
     VALUES (1, 'bresilla', ?, 1, '/nix/store', 41, '["cache.nixos.org-1"]', '2026-12-01T00:00:00Z')`,
  ).run(`bresilla:${rawKey}`);

  db.exec(`
    INSERT INTO nar (id, state, nar_hash, nar_size, compression, created_at) VALUES
      (1, 'V', 'h1', 1024, 'zstd', '2026-12-07T10:00:00Z'),
      (2, 'V', 'h2', 512, 'zstd', '2026-12-07T10:00:00Z'),
      (3, 'V', 'h3', 2048, 'zstd', '2026-11-01T10:00:00Z');
    INSERT INTO object (id, cache_id, nar_id, store_path_hash, store_path, "references", system, sigs, created_at) VALUES
      (1, 1, 1, 'aaaa1111bbbb2222cccc3333dddd4444', '/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2', '["/nix/store/bbbb1111cccc2222dddd3333eeee4444-dep-1.0"]', NULL, '[]', '2026-12-07T10:00:00Z'),
      (2, 1, 2, 'bbbb1111cccc2222dddd3333eeee4444', '/nix/store/bbbb1111cccc2222dddd3333eeee4444-dep-1.0', '[]', NULL, '[]', '2026-12-07T10:00:00Z'),
      (3, 1, 3, '00001111222233334444555566667777', '/nix/store/00001111222233334444555566667777-old-pkg', '[]', 'x86_64-linux', '[]', '2026-11-01T10:00:00Z');
    INSERT INTO chunk (id, state, chunk_hash, chunk_size, file_size, compression, remote_file, remote_file_id, created_at) VALUES
      (1, 'V', 'c1', 1000, 800, 'zstd', '{}', 'rf1', '2026-12-07T10:00:00Z'),
      (2, 'D', 'c2', 1000, 400, 'zstd', '{}', 'rf2', '2026-11-01T10:00:00Z');
  `);
  db.close();
}

describe("apps/cache AtticServerBackend", () => {
  test("reads atticd SQLite schema, enforces pin closures, calls loopback API + atticadm + GC, and persists tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "attic-server-test-"));
    const dbPath = join(dir, "server.db");
    const uiDbPath = join(dir, "ui.db");
    const pinsFile = join(dir, "pins.json");
    const admLog = join(dir, "adm.log");
    const apiCalls: { method: string; path: string; body: string }[] = [];

    seedAtticDb(dbPath);

    const atticadmBin = join(dir, "atticadm");
    writeFileSync(atticadmBin, `#!/bin/sh\necho "$*" >> ${JSON.stringify(admLog)}\necho "jwt-test-token"\n`, "utf8");
    chmodSync(atticadmBin, 0o755);

    const gcBin = join(dir, "attic-gc");
    writeFileSync(
      gcBin,
      `#!/bin/sh\n${JSON.stringify(process.execPath)} -e 'const { Database } = require("bun:sqlite"); const db = new Database(${JSON.stringify(dbPath)}); db.exec("DELETE FROM chunk WHERE state = \\x27D\\x27"); db.close();'\n`,
      "utf8",
    );
    chmodSync(gcBin, 0o755);

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        const body = await req.text();
        apiCalls.push({ method: req.method, path: u.pathname, body });
        return new Response("{}", { status: 200 });
      },
    });

    try {
      const backend = new AtticServerBackend({
        dbPath,
        uiDbPath,
        pinsFile,
        apiUrl: `http://127.0.0.1:${server.port}`,
        atticadmCmd: `${atticadmBin} -f /etc/atticd.toml`,
        gcCmd: `${gcBin} -f /etc/atticd.toml --mode garbage-collector-once`,
        pinToken: "secret-pin",
        checkUpstream: false,
      });

      const pinnedPath = "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2";
      const depPath = "/nix/store/bbbb1111cccc2222dddd3333eeee4444-dep-1.0";
      const oldPath = "/nix/store/00001111222233334444555566667777-old-pkg";

      await backend.setPin("eva-x86_64-linux", pinnedPath, "bresilla");

      const { caches, storage } = await backend.overview(true);
      expect(caches.length).toBe(1);
      expect(caches[0].name).toBe("bresilla");
      expect(caches[0].publicKey).toBe(extractPublicKey(`bresilla:${Buffer.concat([Buffer.alloc(32, 0x11), Buffer.alloc(32, 0x22)]).toString("base64")}`));
      expect(caches[0].pinCount).toBe(1);
      expect(caches[0].unpinnedCount).toBe(1);
      expect(storage.storedBytes).toBe(800);
      expect(storage.validChunks).toBe(1);
      expect(storage.deletedChunks).toBe(1);

      const exported = await backend.exportCachixPins();
      expect(exported).toEqual([
        {
          name: "eva-x86_64-linux",
          lastRevision: { storePath: pinnedPath },
          caches: ["bresilla"],
        },
      ]);

      const paths = await backend.listPaths("bresilla", {});
      expect(paths.counts.pinned).toBe(1);
      expect(paths.counts.needed).toBe(1);
      expect(paths.counts.unpinned).toBe(1);
      expect(paths.items.find((i) => i.storePath === depPath)?.system).toBe("x86_64-linux");

      for (const protectedPath of [pinnedPath, depPath]) {
        try {
          await backend.deletePath("bresilla", protectedPath);
          throw new Error("expected CliError");
        } catch (err) {
          expect(err).toBeInstanceOf(CliError);
          expect((err as CliError).statusCode).toBe(409);
        }
      }

      try {
        await backend.destroyCache("bresilla");
        throw new Error("expected pinned destroy block");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(409);
      }

      const pruned = await backend.pruneUnpinned("bresilla");
      expect(pruned).toBe(1);
      expect(await backend.hasStorePath(oldPath, "bresilla")).toBe(false);
      expect(await backend.hasStorePath(depPath, "bresilla")).toBe(true);

      const gcMsg = await backend.runGc();
      expect(gcMsg).toContain("0 deleted chunks left");

      const tok = await backend.mintToken("bresilla", "ci-bot", "push", "1y", "bresilla");
      expect(tok).toBe("jwt-test-token");
      const listedTokens = await backend.listTokens("bresilla");
      expect(listedTokens.length).toBe(1);
      expect(listedTokens[0].sub).toBe("ci-bot");

      await backend.createCache("staging", false);
      await backend.setVisibility("staging", true);
      await backend.unpin("eva-x86_64-linux");
      await backend.destroyCache("bresilla");

      expect(apiCalls.some((c) => c.method === "POST" && c.path === "/_api/v1/cache-config/staging")).toBe(true);
      expect(apiCalls.some((c) => c.method === "PATCH" && c.path === "/_api/v1/cache-config/staging")).toBe(true);
      expect(apiCalls.some((c) => c.method === "DELETE" && c.path === "/_api/v1/cache-config/bresilla")).toBe(true);
      expect(readFileSync(admLog, "utf8")).toContain("make-token --sub ci-bot --validity 1y --pull=bresilla --push=bresilla");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("filters private caches from public pins, validates mirrorLegacyPins, and validates mintToken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "attic-sec-test-"));
    const dbPath = join(dir, "server.db");
    const uiDbPath = join(dir, "ui.db");
    const pinsFile = join(dir, "pins.json");

    seedAtticDb(dbPath);
    const db = new Database(dbPath, { readwrite: true });
    const privKey = Buffer.concat([Buffer.alloc(32, 0x33), Buffer.alloc(32, 0x44)]).toString("base64");
    db.query(
      `INSERT INTO cache (id, name, keypair, is_public, store_dir, priority, upstream_cache_key_names, created_at)
       VALUES (2, 'secret-cache', ?, 0, '/nix/store', 41, '["cache.nixos.org-1"]', '2026-12-01T00:00:00Z')`,
    ).run(`secret-cache:${privKey}`);
    db.exec(`
      INSERT INTO nar (id, state, nar_hash, nar_size, compression, created_at) VALUES
        (4, 'V', 'h4', 1024, 'zstd', '2026-12-07T10:00:00Z');
      INSERT INTO object (id, cache_id, nar_id, store_path_hash, store_path, "references", system, sigs, created_at) VALUES
        (4, 2, 4, 'ffff1111eeee2222dddd3333cccc4444', '/nix/store/ffff1111eeee2222dddd3333cccc4444-secret-pkg', '[]', 'x86_64-linux', '[]', '2026-12-07T10:00:00Z'),
        (5, 2, 1, 'aaaa1111bbbb2222cccc3333dddd4444', '/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2', '[]', 'x86_64-linux', '[]', '2026-12-07T10:00:00Z');
    `);
    db.close();

    const mirrorServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(
          JSON.stringify({
            kernels: {
              __proto__: "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2",
              "../bad": "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2",
              "bad-path": "not-a-nix-store-path",
              "missing-path": "/nix/store/99998888777766665555444433332222-missing",
              "valid-mirror": "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    try {
      const backend = new AtticServerBackend({
        dbPath,
        uiDbPath,
        pinsFile,
        apiUrl: "http://127.0.0.1:1",
        atticadmCmd: "/bin/true",
        gcCmd: "/bin/true",
        checkUpstream: false,
        legacyPinSources: [{ url: `http://127.0.0.1:${mirrorServer.port}/pins.json`, groups: ["kernels"], suffix: false }],
      });

      await backend.setPin("public-pin", "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2");
      await backend.setPin("private-only-pin", "/nix/store/ffff1111eeee2222dddd3333cccc4444-secret-pkg");

      const publicExport = await backend.exportCachixPins(false);
      expect(publicExport.map((p) => p.name)).toEqual(["public-pin"]);
      expect(publicExport[0].caches).toEqual(["bresilla"]);

      const publicList = await backend.listPins({ includePrivate: false });
      expect(publicList.map((p) => p.name)).toEqual(["public-pin"]);
      expect(publicList[0].caches).toEqual(["bresilla"]);

      const adminExport = await backend.exportCachixPins(true);
      expect(adminExport.map((p) => p.name)).toEqual(["private-only-pin", "public-pin"]);
      expect(adminExport.find((p) => p.name === "public-pin")?.caches).toEqual(["bresilla", "secret-cache"]);

      await backend.mirrorLegacyPins();
      const afterMirror = await backend.listPins({ includePrivate: true });
      expect(afterMirror.map((p) => p.name)).toContain("valid-mirror");
      expect(afterMirror.map((p) => p.name)).not.toContain("bad-path");
      expect(afterMirror.map((p) => p.name)).not.toContain("missing-path");
      expect(afterMirror.map((p) => p.name)).not.toContain("../bad");
      expect(({} as Record<string, unknown>).storePath).toBeUndefined();

      for (const [cache, sub] of [
        ["--evil", "alice"],
        ["UPPER", "alice"],
        ["bresilla", "-leading-dash"],
      ] as const) {
        try {
          await backend.mintToken(cache, sub, "pull", "1y", "admin");
          throw new Error(`expected CliError for ${cache}/${sub}`);
        } catch (err) {
          expect(err).toBeInstanceOf(CliError);
          expect((err as CliError).statusCode).toBe(400);
        }
      }
    } finally {
      mirrorServer.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
