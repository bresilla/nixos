import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CliError } from "../../../lib";
import { CacheCliBackend } from "../src/backend";

const cliEntry = resolve(dirname(import.meta.path), "../src/cli.ts");

function makePinWrapper(dir: string): string {
  const bin = join(dir, "cache-pin");
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cliEntry)} "$@"\n`, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

function makeMockAttic(dir: string) {
  const bin = join(dir, "attic");
  const log = join(dir, "attic.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(log)}
if [ "$1" = "admin" ]; then shift; fi
while [ "$#" -gt 0 ]; do
  case "$1" in
    -f|--config) shift 2 ;;
    *) break ;;
  esac
done
case "$1 $2" in
  "cache list")
    printf '[{"name":"bresilla","public_key":"bresilla:PUBKEY","is_public":true,"path_count":2,"total_size_bytes":2048,"newest_push":"2026-12-07T10:00:00Z"}]'
    ;;
  "cache create")
    printf '{"name":"%s","public_key":"%s:PUBKEY","is_public":true,"priority":41,"store_dir":"/nix/store","path_count":0,"total_size_bytes":0,"newest_push":null}' "$3" "$3"
    ;;
  "cache configure")
    printf '{"name":"%s","public_key":"%s:PUBKEY","is_public":false,"priority":41,"store_dir":"/nix/store","path_count":0,"total_size_bytes":0,"newest_push":null}' "$3" "$3"
    ;;
  "cache destroy")
    printf '{"name":"%s","deleted":true,"soft_deleted":true}' "$3"
    ;;
  "object list")
    printf '[{"store_path":"/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2","store_path_hash":"aaaa1111bbbb2222cccc3333dddd4444","nar_size_bytes":1024,"system":"x86_64-linux","created_at":"2026-12-07T10:00:00Z","references":[]},{"store_path":"/nix/store/00001111222233334444555566667777-old-pkg","store_path_hash":"00001111222233334444555566667777","nar_size_bytes":1024,"system":"x86_64-linux","created_at":"2026-11-01T10:00:00Z","references":[]}]'
    ;;
  "object delete")
    printf '{"cache":"bresilla","store_path":"%s","deleted":1}' "$4"
    ;;
  "object prune")
    printf '{"cache":"%s","kept":1,"deleted":1,"dry_run":false,"deleted_paths":["/nix/store/00001111222233334444555566667777-old-pkg"]}' "$3"
    ;;
  stats*)
    printf '{"stored_bytes":4096,"valid_chunks":10,"deleted_chunks":2,"nar_count":2,"nar_size_bytes":2048}'
    ;;
  gc*)
    printf 'gc ok'
    ;;
  *)
    echo "unexpected: $*" >&2
    exit 2
    ;;
esac
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

describe("apps/cache cache-pin + attic CLI backend", () => {
  test("manages pins via cache-pin and inspects/deletes/prunes/gc via single attic binary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cache-pin-test-"));
    try {
      const pinBin = makePinWrapper(dir);
      const attic = makeMockAttic(dir);
      const pinsFile = join(dir, "pins.json");
      const backend = new CacheCliBackend({ pinBin, pinsFile, atticBin: attic.bin, pinToken: "secret" });

      const pinnedPath = "/nix/store/aaaa1111bbbb2222cccc3333dddd4444-eva-0.8.2";
      const oldPath = "/nix/store/00001111222233334444555566667777-old-pkg";
      await backend.setPin("eva-x86_64-linux", pinnedPath);

      const { caches, storage } = await backend.overview(true);
      expect(caches[0].name).toBe("bresilla");
      expect(storage.validChunks).toBe(10);

      const paths = await backend.listPaths("bresilla", {});
      expect(paths.counts.pinned).toBe(1);
      expect(paths.counts.unpinned).toBe(1);

      try {
        await backend.deletePath("bresilla", pinnedPath);
        throw new Error("expected CliError");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(409);
      }

      await backend.deletePath("bresilla", oldPath);
      const pruned = await backend.pruneUnpinned("bresilla");
      expect(pruned).toBe(1);

      const exported = await backend.exportCachixPins();
      expect(exported[0].lastRevision.storePath).toBe(pinnedPath);

      await backend.unpin("eva-x86_64-linux");
      expect((await backend.listPins()).length).toBe(0);

      await backend.createCache("staging", true);
      await backend.setVisibility("staging", false);
      await backend.destroyCache("staging");

      await backend.runGc();

      const calls = readFileSync(attic.log, "utf8");
      expect(calls).toContain("admin cache list --json");
      expect(calls).toContain(
        "admin cache create staging --public=true --store-dir /nix/store --priority 41 --upstream-cache-key-name cache.nixos.org-1 --json",
      );
      expect(calls).toContain("admin cache configure staging --public=false --json");
      expect(calls).toContain("admin cache destroy staging --json");
      expect(calls).toContain("admin stats --json");
      expect(calls).toContain(`admin object delete bresilla ${oldPath} --json`);
      expect(calls).toContain(`admin object prune bresilla --pins-file ${pinsFile} --json`);
      expect(calls).toContain("admin gc");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
