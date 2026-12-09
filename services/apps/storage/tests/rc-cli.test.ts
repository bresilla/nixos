import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { McCliBackend, RcCliBackend } from "../src/backend";

function makeMockRc() {
  const dir = mkdtempSync(join(tmpdir(), "storage-rc-mock-"));
  const bin = join(dir, "rc");
  const logFile = join(dir, "calls.log");
  const uploadedFile = join(dir, "uploaded.bin");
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
  "bucket encryption info")
    printf '{"status":"AES256"}'
    ;;
  "bucket lock info")
    printf '{"data":{"items":[{"object_lock_enabled":false}]}}'
    ;;
  "bucket lifecycle rule")
    case "$4" in
      list) printf '{"rules":[{"id":"r1","prefix":"tmp/","status":"Enabled","expiry_days":30}]}' ;;
      add|remove) printf '{"status":"success"}' ;;
    esac
    ;;
  "bucket cors list")
    printf '{"rules":[]}'
    ;;
  "bucket event list")
    printf '{"notifications":[]}'
    ;;
  "bucket version enable"|"bucket version suspend"|"bucket anonymous set"|"bucket quota set"|"bucket quota clear")
    printf '{"status":"success"}'
    ;;
  "admin user add"|"admin user enable"|"admin user disable"|"admin user remove")
    printf '{"success":true}'
    ;;
  "admin user list")
    printf '{"users":[{"accessKey":"bresilla","status":"enabled","policies":["consoleAdmin"],"memberOf":["s3_admins"]}]}'
    ;;
  "admin policy list")
    printf '{"policies":["consoleAdmin","readwrite"]}'
    ;;
  "admin policy info")
    printf '{"name":"consoleAdmin","policy":{"policy":{"Statement":[]}}}'
    ;;
  "admin policy create"|"admin policy remove"|"admin policy attach"|"admin policy detach")
    printf '{"success":true}'
    ;;
  "admin group list")
    printf '{"groups":["s3_admins"]}'
    ;;
  "admin group info")
    printf '{"name":"s3_admins","status":"enabled","policies":["consoleAdmin"],"members":["bresilla"]}'
    ;;
  "admin group add"|"admin group enable"|"admin group disable"|"admin group rm"|"admin group add-members"|"admin group rm-members")
    printf '{"success":true}'
    ;;
  "admin access-key list")
    printf '{"data":{"keys":[{"access_key":"AKIA1","parent_user":"bresilla","kind":"service_account","name":"backup","account_status":"on"}]}}'
    ;;
  "admin service-account create"|"admin service-account rm")
    printf '{"success":true}'
    ;;
  "admin info cluster")
    printf '{"mode":"online","deploymentId":"dep-1","rustfsVersion":"@1.0.7","servers":1,"onlineDisks":4,"offlineDisks":0,"usedCapacity":100,"totalCapacity":1000,"buckets":2,"objects":5}'
    ;;
  "admin info server")
    printf '{"servers":[{"endpoint":"hive:9000","state":"online","uptime":172800,"version":"@1.0.7","onlineDisks":4,"offlineDisks":0}]}'
    ;;
  "admin info disk")
    printf '{"disks":[{"endpoint":"hive:9000","path":"/srv/s3","state":"ok","usedSpace":100,"totalSpace":1000}]}'
    ;;
  "admin pool list")
    printf '{"pools":[{"id":0,"cmdline":"/srv/s3","status":"active","availability":"online","usedSize":100,"totalSize":1000,"decommissionStatus":"none","rebalanceStatus":"none"}]}'
    ;;
  "admin scanner status")
    printf '{"data":{"health":"healthy","enabled":true,"freshness":{"state":"fresh"},"metrics":{"current_cycle":3,"pacing_pressure":{"current_active_scans":0,"current_queued_scans":0}}}}'
    ;;
  "admin heal status")
    printf '{"state":"idle","healing":false,"itemsScanned":0,"itemsHealed":0,"itemsFailed":0}'
    ;;
  "admin heal start"|"admin heal stop")
    printf '{"status":"success"}'
    ;;
  "admin idp openid")
    printf '{"data":{"providers":[]}}'
    ;;
  *)
    case "$1 $2" in
      "bucket list")
        printf '{"items":[{"key":"backups","last_modified":"2026-12-01T00:00:00Z","is_dir":true},{"key":"artifacts","last_modified":"2026-12-02T00:00:00Z","is_dir":true}]}'
        ;;
      "bucket create"|"bucket remove"|"object remove"|"object copy"|"object move"|"tag set"|"tag remove")
        printf '{"status":"success"}'
        ;;
      "du "*)
        printf '{"data":{"total_bytes":512,"object_count":2}}'
        ;;
      "ready "*)
        printf '{"data":{"latency_ms":1.5,"healthy":true}}'
        ;;
      "tag list")
        printf '{"tags":{"env":"prod"}}'
        ;;
      "object list")
        printf '{"items":[{"key":"hive/","is_dir":true},{"key":"README.txt","size_bytes":12,"etag":"abc","is_dir":false}]}'
        ;;
      "object stat")
        if echo "$3" | grep -q "missing"; then
          echo "404 Not Found" >&2
          exit 1
        fi
        printf '{"size_bytes":12,"content_type":"text/plain","etag":"abc"}'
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
  return { dir, bin, logFile, uploadedFile };
}

describe("apps/storage RcCliBackend", () => {
  test("executes canonical rc commands across buckets, objects, tags, IAM, and cluster", async () => {
    const mock = makeMockRc();
    try {
      const backend = new RcCliBackend({ bin: mock.bin, alias: "storage" });

      const buckets = await backend.listBuckets();
      expect(buckets.map((b) => b.name)).toEqual(["backups", "artifacts"]);
      expect(buckets[0].objects).toBe(2);
      expect(buckets[0].sizeBytes).toBe(512);

      const cfg = await backend.getBucketConfig("backups");
      expect(cfg.versioning).toBe("Enabled");
      expect(cfg.anonymous).toBe("download");
      expect(cfg.quotaBytes).toBe(1073741824);
      expect(cfg.lifecycleRules).toHaveLength(1);

      await backend.setVersioning("backups", true);
      await backend.setAnonymous("backups", "public");
      await backend.setQuota("backups", "5GiB");
      await backend.addLifecycleRule("backups", { prefix: "logs/", expiryDays: 14 });
      await backend.removeLifecycleRule("backups", "r1");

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
      expect(cluster.pools).toHaveLength(1);
      expect(cluster.scanner?.health).toBe("healthy");
      expect(cluster.heal?.state).toBe("idle");

      const users = await backend.listAccessUsers();
      expect(users[0].accessKey).toBe("bresilla");
      expect(users[0].policies).toEqual(["consoleAdmin"]);
      await backend.addAccessUser("ci-bot", "super-secret-value");
      await backend.setAccessUserStatus("ci-bot", false);
      await backend.attachPolicy("readwrite", { user: "ci-bot" });
      await backend.detachPolicy("readwrite", { user: "ci-bot" });
      await backend.removeAccessUser("ci-bot");

      expect((await backend.listPolicies()).map((p) => p.name)).toEqual(["consoleAdmin", "readwrite"]);
      expect((await backend.getPolicy("consoleAdmin")).document).toContain("Statement");
      await backend.createPolicy("custom-ro", '{"Version":"2012-10-17","Statement":[]}');
      await backend.removePolicy("custom-ro");

      const groups = await backend.listGroups();
      expect(groups[0].name).toBe("s3_admins");
      expect(groups[0].members).toEqual(["bresilla"]);
      await backend.addGroup("devs", ["bresilla"]);
      await backend.removeGroup("devs");

      const keys = await backend.listAccessKeys();
      expect(keys[0].accessKey).toBe("AKIA1");
      const createdKey = await backend.createAccessKey({ name: "ci-key" });
      expect(createdKey.accessKey.length).toBeGreaterThanOrEqual(8);
      await backend.removeAccessKey(createdKey.accessKey);

      try {
        await backend.statObject("backups", "missing.txt");
        throw new Error("expected CliError");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(404);
      }

      const calls = readFileSync(mock.logFile, "utf8");
      expect(calls).toContain("bucket list storage/ --json --no-color --no-progress");
      expect(calls).toContain("object list storage/backups/ --versions --json --no-color --no-progress");
      expect(calls).toContain("object copy storage/backups/new.txt storage/backups/copy.txt");
      expect(calls).toContain("object move storage/backups/copy.txt storage/backups/moved.txt");
      expect(calls).toContain("tag set storage/backups/moved.txt env=prod&tier=hot");
      expect(calls).toContain("object share storage/backups/README.txt --expire 1h --upload --json --no-color --no-progress");
      expect(calls).toContain("admin user add --json --no-color --no-progress -- storage ci-bot super-secret-value");
      expect(calls).toContain("admin policy create --json --no-color --no-progress -- storage custom-ro");
    } finally {
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });

  test("rejects CLI flag injection, invalid IAM names, and path traversal in RcCliBackend and McCliBackend", async () => {
    const rc = new RcCliBackend({ bin: "/bin/true", alias: "storage" });
    const mc = new McCliBackend({ bin: "/bin/true", alias: "storage" });

    const expectBad = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        throw new Error("expected CliError 400");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(400);
      }
    };

    for (const backend of [rc, mc]) {
      await expectBad(() => backend.removeGroupMembers("devs", ["--force"]));
      await expectBad(() => backend.addLifecycleRule("backups", { prefix: "--evil", expiryDays: 7 }));
      await expectBad(() => backend.addLifecycleRule("backups", { prefix: "bad\nprefix", expiryDays: 7 }));
      await expectBad(() => backend.setObjectTags("backups", "README.txt", { "-flag": "ok" }));
      await expectBad(() => backend.setObjectTags("backups", "README.txt", { env: "-flag" }));
      await expectBad(() => backend.addAccessUser("ci-bot", "-leading-dash-secret"));
      await expectBad(() => backend.createAccessKey({ accessKey: "ci-key-1", secretKey: "-leading-dash-secret" }));
      await expectBad(() => backend.createPolicy("../escape", '{"Version":"2012-10-17","Statement":[]}'));
      await expectBad(() => backend.createPolicy("good-name", "not-json"));
      await expectBad(() => backend.setAccessUserStatus("--evil", false));
      await expectBad(() => backend.removeAccessUser("--evil"));
      await expectBad(() => backend.attachPolicy("--evil", { user: "alice" }));
      await expectBad(() => backend.detachPolicy("readwrite", { user: "--evil" }));
      await expectBad(() => backend.getPolicy("../etc/passwd"));
      await expectBad(() => backend.removePolicy("--evil"));
      await expectBad(() => backend.addGroup("--evil", []));
      await expectBad(() => backend.setGroupStatus("--evil", true));
      await expectBad(() => backend.removeGroup("--evil"));
      await expectBad(() => backend.addGroupMembers("devs", ["--evil"]));
      await expectBad(() => backend.removeAccessKey("--evil"));
    }
  });
});
