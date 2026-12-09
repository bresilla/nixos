import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureStorageBackend } from "../src/backend";
import { createStorageApp } from "../src/server";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(auditLog: Record<string, unknown>[] = []) {
  const config = loadBaseConfig("storage", 8092, resolve(appRoot, "fixtures"), {
    WEB_MODE: "fixture",
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureStorageBackend(config.fixturesDir);
  return createStorageApp({ config, assets, backend, audit: (e) => auditLog.push(e) });
}

async function getCsrf(app: (req: Request) => Promise<Response>, user: string, groups: string) {
  const res = await app(
    new Request("http://127.0.0.1:8092/", {
      headers: { "x-forwarded-preferred-username": user, "x-forwarded-groups": groups },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/storage routes", () => {
  test("lists buckets, browses prefixes, stats and downloads objects", async () => {
    const app = makeApp();
    const bucketsJson = await (await app(new Request("http://127.0.0.1:8092/-/api/buckets"))).json() as { name: string }[];
    expect(bucketsJson.map((b) => b.name)).toEqual(["backups", "artifacts"]);

    const rootHtml = await (await app(new Request("http://127.0.0.1:8092/"))).text();
    expect(rootHtml).toContain("backups");
    expect(rootHtml).toContain("artifacts");
    expect(rootHtml).not.toContain("/-/cluster");

    const bucketHtml = await (await app(new Request("http://127.0.0.1:8092/-/buckets/backups"))).text();
    expect(bucketHtml).toContain("hive/");
    expect(bucketHtml).toContain("README.txt");

    const prefixHtml = await (await app(new Request("http://127.0.0.1:8092/-/buckets/backups?prefix=hive/2026-12-06/"))).text();
    expect(prefixHtml).toContain("manifest.json");

    const statHtml = await (await app(new Request("http://127.0.0.1:8092/-/buckets/backups/object/README.txt"))).text();
    expect(statHtml).toContain("deadbeef");

    const dlRes = await app(new Request("http://127.0.0.1:8092/-/buckets/backups/download/README.txt"));
    expect(dlRes.status).toBe(200);
    expect(await dlRes.text()).toContain("Encrypted nightly backups");
  });

  test("gates cluster and access pages to admins", async () => {
    const app = makeApp();
    const readerCluster = await app(
      new Request("http://127.0.0.1:8092/-/api/cluster", {
        headers: { "x-forwarded-preferred-username": "reader", "x-forwarded-groups": "readonly" },
      }),
    );
    expect(readerCluster.status).toBe(403);

    const adminHeaders = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "consoleAdmin" };
    const clusterHtml = await (await app(new Request("http://127.0.0.1:8092/-/cluster", { headers: adminHeaders }))).text();
    expect(clusterHtml).toContain("healthy");
    expect(clusterHtml).toContain("Capacity");

    const serversHtml = await (await app(new Request("http://127.0.0.1:8092/-/cluster/servers", { headers: adminHeaders }))).text();
    expect(serversHtml).toContain("hive:9000");

    const disksHtml = await (await app(new Request("http://127.0.0.1:8092/-/cluster/disks", { headers: adminHeaders }))).text();
    expect(disksHtml).toContain("/srv/s3");

    const accessHtml = await (await app(new Request("http://127.0.0.1:8092/-/access", { headers: adminHeaders }))).text();
    expect(accessHtml).toContain("backup-reader");

    const policiesHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/policies", { headers: adminHeaders }))).text();
    expect(policiesHtml).toContain("consoleAdmin");

    const groupsHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/groups", { headers: adminHeaders }))).text();
    expect(groupsHtml).toContain("s3_admins");

    const keysHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/keys", { headers: adminHeaders }))).text();
    expect(keysHtml).toContain("AKIA-BACKUP-01");

    const policyDetailHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/policies/consoleAdmin", { headers: adminHeaders }))).text();
    expect(policyDetailHtml).toContain("Statement");

    const opsHtml = await (await app(new Request("http://127.0.0.1:8092/-/cluster/ops", { headers: adminHeaders }))).text();
    expect(opsHtml).toContain("Scanner");
    expect(opsHtml).toContain("Cluster Healing");
  });

  test("creates bucket, uploads and downloads identical bytes, generates share URL, and enforces CSRF", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp(auditLog);
    const { cookie, token } = await getCsrf(app, "bresilla", "readwrite");
    const baseHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "readwrite",
      origin: "http://127.0.0.1:8092",
      cookie,
    };

    const cross = await app(
      new Request("http://127.0.0.1:8092/-/buckets/create", {
        method: "POST",
        headers: { ...baseHeaders, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&bucket=test-bucket`,
      }),
    );
    expect(cross.status).toBe(403);

    const createRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/create", {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&bucket=portal-test-bucket&versioning=on`,
      }),
    );
    expect(createRes.status).toBe(303);

    const form = new FormData();
    form.set("csrf", token);
    form.set("prefix", "smoke/");
    form.set("file", new File(["hello-rustfs-bytes\n"], "fixture.txt", { type: "text/plain" }));
    const upRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/upload", {
        method: "POST",
        headers: baseHeaders,
        body: form,
      }),
    );
    expect(upRes.status).toBe(303);

    const dl = await app(new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/download/smoke/fixture.txt"));
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe("hello-rustfs-bytes\n");

    const settingsHtml = await (
      await app(new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/settings", { headers: baseHeaders }))
    ).text();
    expect(settingsHtml).toContain("Versioning");
    expect(settingsHtml).toContain("Anonymous access");
    expect(settingsHtml).toContain("Bucket quota");

    const anonRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/anonymous", {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&policy=download`,
      }),
    );
    expect(anonRes.status).toBe(303);

    const quotaRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/quota", {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&quota=10GiB`,
      }),
    );
    expect(quotaRes.status).toBe(303);

    const tagsRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/tags/smoke/fixture.txt", {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&tags=env%3Dstaging`,
      }),
    );
    expect(tagsRes.status).toBe(303);

    const shareRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/share/smoke/fixture.txt", {
        method: "POST",
        headers: { ...baseHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&expire=1h&mode=upload`,
      }),
    );
    expect(shareRes.status).toBe(200);
    const shareHtml = await shareRes.text();
    expect(shareHtml).toContain("X-Amz-Expires=1h");
    expect(shareHtml).toContain("PUT");

    expect(auditLog.map((e) => `${e.action}:${e.outcome}`)).toEqual([
      "post:csrf_origin_rejected",
      "bucket.create:ok",
      "object.upload:ok",
      "bucket.anonymous:ok",
      "bucket.quota:ok",
      "object.tags:ok",
      "object.share:ok",
    ]);
  });
});
