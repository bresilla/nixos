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

async function getCsrf(app: (req: Request) => Promise<Response>, user: string, groups: string, path = "/") {
  const res = await app(
    new Request(`http://127.0.0.1:8092${path}`, {
      headers: { "x-forwarded-preferred-username": user, "x-forwarded-groups": groups },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/storage routes", () => {
  test("lists buckets, browses prefixes, stats and downloads objects for authorized readers and blocks anonymous GETs", async () => {
    const app = makeApp();
    /* Public health/icon endpoints remain open; all storage reads require identity + storage role. */
    expect((await app(new Request("http://127.0.0.1:8092/healthz"))).status).toBe(200);
    expect((await app(new Request("http://127.0.0.1:8092/favicon.svg"))).status).toBe(200);
    expect((await app(new Request("http://127.0.0.1:8092/"))).status).toBe(403);
    expect((await app(new Request("http://127.0.0.1:8092/-/api/buckets"))).status).toBe(403);
    expect((await app(new Request("http://127.0.0.1:8092/-/api/objects?bucket=backups"))).status).toBe(403);
    expect((await app(new Request("http://127.0.0.1:8092/-/buckets/backups/download/README.txt"))).status).toBe(403);
    expect(
      (
        await app(
          new Request("http://127.0.0.1:8092/", {
            headers: { "x-forwarded-preferred-username": "stranger", "x-forwarded-groups": "unrelated" },
          }),
        )
      ).status,
    ).toBe(403);

    const readerHeaders = { "x-forwarded-preferred-username": "reader", "x-forwarded-groups": "readonly" };
    const bucketsJson = (await (await app(new Request("http://127.0.0.1:8092/-/api/buckets", { headers: readerHeaders }))).json()) as {
      name: string;
    }[];
    expect(bucketsJson.map((b) => b.name)).toEqual(["backups", "artifacts"]);

    const rootRes = await app(new Request("http://127.0.0.1:8092/", { headers: readerHeaders }));
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
    const rootHtml = await rootRes.text();
    expect(rootHtml).toContain("backups");
    expect(rootHtml).toContain("artifacts");
    expect(rootHtml).not.toContain("/-/cluster");

    const bucketHtml = await (await app(new Request("http://127.0.0.1:8092/-/buckets/backups", { headers: readerHeaders }))).text();
    expect(bucketHtml).toContain("hive/");
    expect(bucketHtml).toContain("README.txt");

    const prefixHtml = await (
      await app(new Request("http://127.0.0.1:8092/-/buckets/backups?prefix=hive/2026-12-06/", { headers: readerHeaders }))
    ).text();
    expect(prefixHtml).toContain("manifest.json");

    const statHtml = await (
      await app(new Request("http://127.0.0.1:8092/-/buckets/backups/object/README.txt", { headers: readerHeaders }))
    ).text();
    expect(statHtml).toContain("deadbeef");

    const dlRes = await app(new Request("http://127.0.0.1:8092/-/buckets/backups/download/README.txt", { headers: readerHeaders }));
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
    expect(groupsHtml).toContain("silo_admins");

    const keysHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/keys", { headers: adminHeaders }))).text();
    expect(keysHtml).toContain("AKIA-BACKUP-01");

    const policyDetailHtml = await (await app(new Request("http://127.0.0.1:8092/-/access/policies/consoleAdmin", { headers: adminHeaders }))).text();
    expect(policyDetailHtml).toContain("Statement");

    const opsHtml = await (await app(new Request("http://127.0.0.1:8092/-/cluster/ops", { headers: adminHeaders }))).text();
    expect(opsHtml).toContain("Scanner");
    expect(opsHtml).toContain("Cluster Healing");
  });

  test("creates bucket, uploads and downloads identical bytes, generates share URL, and enforces admin/CSRF", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp(auditLog);
    const { cookie, token } = await getCsrf(app, "bresilla", "consoleAdmin");
    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "consoleAdmin",
      origin: "http://127.0.0.1:8092",
      cookie,
    };

    const cross = await app(
      new Request("http://127.0.0.1:8092/-/buckets/create", {
        method: "POST",
        headers: { ...adminHeaders, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&bucket=test-bucket`,
      }),
    );
    expect(cross.status).toBe(403);

    const createRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/create", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&bucket=portal-test-bucket&versioning=on`,
      }),
    );
    expect(createRes.status).toBe(303);

    /* Non-admin readwrite user can upload and tag objects, but gets 403 on admin-only bucket/share operations. */
    const rw = await getCsrf(app, "writer", "readwrite", "/-/buckets/portal-test-bucket");
    const rwHeaders = {
      "x-forwarded-preferred-username": "writer",
      "x-forwarded-groups": "readwrite",
      origin: "http://127.0.0.1:8092",
      cookie: rw.cookie,
    };

    const form = new FormData();
    form.set("csrf", rw.token);
    form.set("prefix", "smoke/");
    form.set("file", new File(["hello-rustfs-bytes\n"], "fixture.txt", { type: "text/plain" }));
    const upRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/upload", {
        method: "POST",
        headers: rwHeaders,
        body: form,
      }),
    );
    expect(upRes.status).toBe(303);

    const dl = await app(new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/download/smoke/fixture.txt", { headers: rwHeaders }));
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe("hello-rustfs-bytes\n");

    expect((await app(new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/settings", { headers: rwHeaders }))).status).toBe(403);
    for (const [url, body] of [
      ["http://127.0.0.1:8092/-/buckets/create", `csrf=${rw.token}&bucket=denied-bucket`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/versioning", `csrf=${rw.token}&enabled=off`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/anonymous", `csrf=${rw.token}&policy=public`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/quota", `csrf=${rw.token}&quota=5GiB`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/lifecycle/add", `csrf=${rw.token}&expiry_days=30`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/lifecycle/remove", `csrf=${rw.token}&id=r1`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/remove", `csrf=${rw.token}&force=on`],
      ["http://127.0.0.1:8092/-/buckets/portal-test-bucket/share/smoke/fixture.txt", `csrf=${rw.token}&expire=1h`],
    ]) {
      const denied = await app(
        new Request(url, {
          method: "POST",
          headers: { ...rwHeaders, "content-type": "application/x-www-form-urlencoded" },
          body,
        }),
      );
      expect(denied.status).toBe(403);
    }

    const settingsHtml = await (
      await app(new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/settings", { headers: adminHeaders }))
    ).text();
    expect(settingsHtml).toContain("Versioning");
    expect(settingsHtml).toContain("Anonymous access");
    expect(settingsHtml).toContain("Bucket quota");
    expect(settingsHtml).toContain('data-confirm="Delete bucket portal-test-bucket?"');
    expect(settingsHtml).not.toContain("onsubmit=");

    const anonRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/anonymous", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&policy=download`,
      }),
    );
    expect(anonRes.status).toBe(303);

    const quotaRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/quota", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&quota=10GiB`,
      }),
    );
    expect(quotaRes.status).toBe(303);

    const tagsRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/tags/smoke/fixture.txt", {
        method: "POST",
        headers: { ...rwHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${rw.token}&tags=env%3Dstaging`,
      }),
    );
    expect(tagsRes.status).toBe(303);

    const shareRes = await app(
      new Request("http://127.0.0.1:8092/-/buckets/portal-test-bucket/share/smoke/fixture.txt", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&expire=1h&mode=upload`,
      }),
    );
    expect(shareRes.status).toBe(200);
    const shareHtml = await shareRes.text();
    expect(shareHtml).toContain("X-Amz-Expires=1h");
    expect(shareHtml).toContain("PUT");

    expect(auditLog.some((e) => e.action === "post" && e.outcome === "csrf_origin_rejected")).toBe(true);
    expect(auditLog.some((e) => e.action === "bucket.create" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "object.upload" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "bucket.anonymous" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "bucket.quota" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "object.tags" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "object.share" && e.outcome === "ok")).toBe(true);
  });

  test("eliminates inline confirm XSS, sanitizes Content-Disposition, encodes share redirect key, and bounds form POSTs", async () => {
    const app = makeApp();
    const { cookie, token } = await getCsrf(app, "bresilla", "consoleAdmin");
    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "consoleAdmin",
      origin: "http://127.0.0.1:8092",
      cookie,
    };

    /* Upload object with quotes/XSS characters and space in key. */
    const trickyKey = `dir/a');alert(1);" file.txt`;
    const form = new FormData();
    form.set("csrf", token);
    form.set("key", trickyKey);
    form.set("file", new File(["payload"], "x.txt", { type: "text/plain" }));
    const up = await app(
      new Request("http://127.0.0.1:8092/-/buckets/backups/upload", {
        method: "POST",
        headers: adminHeaders,
        body: form,
      }),
    );
    expect(up.status).toBe(303);

    const listHtml = await (
      await app(new Request("http://127.0.0.1:8092/-/buckets/backups?prefix=dir/", { headers: adminHeaders }))
    ).text();
    expect(listHtml).toContain("data-confirm=");
    expect(listHtml).not.toContain("onsubmit=");

    for (const accessPath of ["/-/access", "/-/access/groups", "/-/access/keys", "/-/access/policies"]) {
      const html = await (await app(new Request(`http://127.0.0.1:8092${accessPath}`, { headers: adminHeaders }))).text();
      expect(html).not.toContain("onsubmit=");
    }

    const encKey = trickyKey.split("/").map(encodeURIComponent).join("/");
    const dl = await app(new Request(`http://127.0.0.1:8092/-/buckets/backups/download/${encKey}`, { headers: adminHeaders }));
    expect(dl.status).toBe(200);
    const disp = dl.headers.get("content-disposition") || "";
    expect(disp).not.toMatch(/[\r\n]/);

    const badExpire = await app(
      new Request(`http://127.0.0.1:8092/-/buckets/backups/share/${encKey}`, {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&expire=invalid`,
      }),
    );
    expect(badExpire.status).toBe(303);
    expect(badExpire.headers.get("location")).toContain(`/-/buckets/backups/object/${encKey}`);

    const tooBig = await app(
      new Request("http://127.0.0.1:8092/-/buckets/create", {
        method: "POST",
        headers: { ...adminHeaders, "content-type": "application/x-www-form-urlencoded" },
        body: `csrf=${token}&bucket=${"a".repeat(70_000)}`,
      }),
    );
    expect(tooBig.status).toBe(413);
  });
});
