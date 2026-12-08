import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { RcCliBackend } from "../src/backend";

function makeMockRc() {
  const dir = mkdtempSync(join(tmpdir(), "storage-rc-mock-"));
  const bin = join(dir, "rc");
  const logFile = join(dir, "calls.log");
  const uploadedFile = join(dir, "uploaded.bin");
  const secretFile = join(dir, "secret.txt");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(logFile)}
case "$1 $2 $3" in
  "bucket version info")
    printf '{"status":"Enabled"}'
    ;;
  "bucket anonymous get")
    printf '{"permission":"download"}'
    ;;
  "bucket quota info")
    printf '{"quota":1073741824}'
    ;;
  "bucket version enable"|"bucket version suspend"|"bucket anonymous set"|"bucket quota set"|"bucket quota clear")
    printf '{"status":"success"}'
    ;;
  "admin user add")
    cat > ${JSON.stringify(secretFile)}
    printf '{"status":"success"}'
    ;;
  "admin user list")
    printf '[{"accessKey":"bresilla","status":"enabled","policyName":"consoleAdmin","memberOf":["s3_admins"]}]'
    ;;
  "admin user enable"|"admin user disable"|"admin user remove")
    printf '{"status":"success"}'
    ;;
  "admin policy list")
    printf '[{"name":"consoleAdmin","summary":"Full access"}]'
    ;;
  "admin group list")
    printf '[{"name":"s3_admins","status":"enabled","members":["bresilla"],"policy":"consoleAdmin"}]'
    ;;
  "admin access-key list")
    printf '[{"accessKey":"AKIA1","parentUser":"bresilla","status":"enabled"}]'
    ;;
  "admin info cluster")
    printf '{"mode":"online","status":"healthy","serversOnline":1,"serversOffline":0,"drivesOnline":4,"drivesOffline":0,"usedBytes":100,"totalBytes":1000,"buckets":2,"objects":5}'
    ;;
  "admin info server")
    printf '[{"endpoint":"hive:9000","state":"online","uptime":"2d","version":"1.0","drivesOnline":4,"drivesOffline":0}]'
    ;;
  "admin info disk")
    printf '[{"endpoint":"hive:9000","path":"/srv/s3","state":"ok","usedSpace":100,"totalSpace":1000}]'
    ;;
  *)
    case "$1 $2" in
      "bucket list")
        printf '{"name":"backups","lastModified":"2026-12-01T00:00:00Z"}\n{"name":"artifacts","lastModified":"2026-12-02T00:00:00Z"}\n'
        ;;
      "bucket create"|"bucket remove"|"object remove"|"object copy"|"object move"|"tag set"|"tag remove")
        printf '{"status":"success"}'
        ;;
      "du "*)
        printf '{"size":512,"objects":2}'
        ;;
      "ping "*)
        printf '{"latencyMs":1.5}'
        ;;
      "tag list")
        printf '{"tags":{"env":"prod"}}'
        ;;
      "object list")
        printf '[{"key":"hive/","type":"folder","size":0},{"key":"README.txt","size":12,"etag":"abc"}]'
        ;;
      "object stat")
        if echo "$3" | grep -q "missing"; then
          echo "404 Not Found" >&2
          exit 1
        fi
        printf '{"size":12,"contentType":"text/plain","etag":"abc"}'
        ;;
      "object show")
        printf 'streamed-object-bytes'
        ;;
      "object share")
        printf '{"url":"https://storage.bresilla.com/backups/README.txt?X-Amz-Signature=sig"}'
        ;;
      pipe*)
        cat > ${JSON.stringify(uploadedFile)}
        ;;
      *)
        echo "unexpected: $*" >&2
        exit 2
        ;;
    esac
    ;;
esac
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { dir, bin, logFile, uploadedFile, secretFile };
}

describe("apps/storage RcCliBackend", () => {
  test("executes canonical rc commands across buckets, objects, tags, IAM, and cluster", async () => {
    const mock = makeMockRc();
    try {
      const backend = new RcCliBackend({ bin: mock.bin, alias: "storage" });

      const buckets = await backend.listBuckets();
      expect(buckets.map((b) => b.name)).toEqual(["backups", "artifacts"]);

      const cfg = await backend.getBucketConfig("backups");
      expect(cfg.versioning).toBe("Enabled");
      expect(cfg.anonymous).toBe("download");
      expect(cfg.quotaBytes).toBe(1073741824);

      await backend.setVersioning("backups", true);
      await backend.setAnonymous("backups", "public");
      await backend.setQuota("backups", "5GiB");

      const objects = await backend.listObjects("backups", "", { versions: true });
      expect(objects.map((o) => [o.name, o.isDir])).toEqual([
        ["hive/", true],
        ["README.txt", false],
      ]);

      await backend.uploadObject("backups", "new.txt", new TextEncoder().encode("uploaded-payload"));
      expect(readFileSync(mock.uploadedFile, "utf8")).toBe("uploaded-payload");

      await backend.copyObject("backups", "new.txt", "backups", "copy.txt", false);
      await backend.copyObject("backups", "copy.txt", "backups", "moved.txt", true);
      await backend.setObjectTags("backups", "moved.txt", { env: "prod", tier: "hot" });

      const stat = await backend.statObject("backups", "README.txt");
      expect(stat.tags.env).toBe("prod");

      const downloaded = await new Response(backend.downloadObject("backups", "new.txt")).text();
      expect(downloaded).toBe("streamed-object-bytes");

      const sharePut = await backend.shareObject("backups", "README.txt", "1h", { upload: true });
      expect(sharePut.method).toBe("PUT");
      expect(sharePut.url).toContain("X-Amz-Signature=sig");

      const cluster = await backend.clusterInfo();
      expect(cluster.drivesOnline).toBe(4);
      expect(cluster.latencyMs).toBe(1.5);
      expect(cluster.servers[0].endpoint).toBe("hive:9000");
      expect(cluster.disks[0].path).toBe("/srv/s3");

      const users = await backend.listAccessUsers();
      expect(users[0].accessKey).toBe("bresilla");
      await backend.addAccessUser("ci-bot", "super-secret-value");
      expect(readFileSync(mock.secretFile, "utf8").trim()).toBe("super-secret-value");
      await backend.setAccessUserStatus("ci-bot", false);
      await backend.removeAccessUser("ci-bot");

      expect((await backend.listPolicies())[0].name).toBe("consoleAdmin");
      expect((await backend.listGroups())[0].name).toBe("s3_admins");
      expect((await backend.listAccessKeys())[0].accessKey).toBe("AKIA1");

      try {
        await backend.statObject("backups", "missing.txt");
        throw new Error("expected CliError");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(404);
      }

      const calls = readFileSync(mock.logFile, "utf8");
      expect(calls).not.toContain("super-secret-value");
      expect(calls).toContain("bucket list storage/ --json --no-color --no-progress");
      expect(calls).toContain("object list storage/backups/ --versions --json --no-color --no-progress");
      expect(calls).toContain("object copy storage/backups/new.txt storage/backups/copy.txt");
      expect(calls).toContain("object move storage/backups/copy.txt storage/backups/moved.txt");
      expect(calls).toContain("tag set storage/backups/moved.txt env=prod&tier=hot");
      expect(calls).toContain("object share storage/backups/README.txt --expire 1h --upload --json --no-color --no-progress");
    } finally {
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });
});
