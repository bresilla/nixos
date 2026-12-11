import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { DEFAULT_PORT, loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureStatusBackend } from "../src/backend";
import { createStatusApp } from "../src/server";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(auditLog: Record<string, unknown>[] = []) {
  const config = loadBaseConfig("status", DEFAULT_PORT, resolve(appRoot, "fixtures"), {
    WEB_MODE: "fixture",
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureStatusBackend(config.fixturesDir);
  return createStatusApp({ config, assets, backend, audit: (e) => auditLog.push(e) });
}

async function getCsrf(app: (req: Request) => Promise<Response>) {
  const res = await app(
    new Request("http://127.0.0.1:4180/dump/overview", {
      headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/status routes", () => {
  test("renders both by-machine and by-function layouts across all tabs", async () => {
    const app = makeApp();
    const anon = await app(new Request("http://127.0.0.1:4180/hive/overview"));
    expect(anon.status).toBe(403);

    const headers = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" };
    const root = await app(new Request("http://127.0.0.1:4180/", { headers }));
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/hive/overview");

    const switchView = await app(new Request("http://127.0.0.1:4180/-/view/function", { headers }));
    expect(switchView.status).toBe(302);
    expect(switchView.headers.get("location")).toBe("/servers/overview");
    expect(switchView.headers.get("set-cookie")).toContain("status_view=function");

    const pages = [
      ["/hive/overview", "hive at a glance"],
      ["/hive/containers", "Containers on hive"],
      ["/hive/timers", "attic-gc"],
      ["/hive/sites", "build.bresilla.com"],
      ["/hive/cache", "Cleanup runs (attic-gc)"],
      ["/hive/nix", "What nix-gc freed"],
      ["/hive/disks", "Samsung 990 PRO"],
      ["/nest/overview", "nest at a glance"],
      ["/nest/shares", "Shares on nest"],
      ["/nest/backups", "Snapshots on nest"],
      ["/dump/overview", "Add a target"],
      ["/dump/tron", "Copies on tron"],
      ["/dump/cloud", "Last backup"],
      ["/dump/spare", "Pick its disk"],
      ["/servers/overview", "Problems"],
      ["/servers/nest", "Storage services"],
      ["/storage/dump", "Getting a machine ready"],
    ] as const;

    for (const [path, expected] of pages) {
      const res = await app(new Request(`http://127.0.0.1:4180${path}`, { headers }));
      expect(res.status).toBe(200);
      expect(await res.text()).toContain(expected);
    }
  });

  test("validates and applies dump add, disk confirm, remove, forget with admin + CSRF", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp(auditLog);
    const { cookie, token } = await getCsrf(app);
    const headers = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      origin: "http://127.0.0.1:4180",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const cross = await app(
      new Request("http://127.0.0.1:4180/-/dump/add", {
        method: "POST",
        headers: { ...headers, origin: "https://evil.example" },
        body: `csrf=${token}&kind=btrbk&name=pc2&host=pc2.netbird`,
      }),
    );
    expect(cross.status).toBe(403);

    const addRes = await app(
      new Request("http://127.0.0.1:4180/-/dump/add", {
        method: "POST",
        headers,
        body: `csrf=${token}&kind=btrbk&name=pc2&host=pc2.netbird&user=dump&keep=14d+8w`,
      }),
    );
    expect(addRes.status).toBe(302);
    expect(addRes.headers.get("location")).toContain("/dump/pc2");

    const diskBad = await app(
      new Request("http://127.0.0.1:4180/-/dump/disk/spare", {
        method: "POST",
        headers,
        body: `csrf=${token}&disk=disk-blank-1&confirm=WRONG`,
      }),
    );
    expect(diskBad.headers.get("location")).toContain("does%20not%20match");

    const diskOk = await app(
      new Request("http://127.0.0.1:4180/-/dump/disk/spare", {
        method: "POST",
        headers,
        body: `csrf=${token}&disk=disk-blank-1&confirm=ST4000-BLANK`,
      }),
    );
    expect(diskOk.headers.get("location")).toContain("confirmed");

    const remRes = await app(
      new Request("http://127.0.0.1:4180/-/dump/remove/pc2", {
        method: "POST",
        headers,
        body: `csrf=${token}`,
      }),
    );
    expect(remRes.status).toBe(302);

    const forgetRes = await app(
      new Request("http://127.0.0.1:4180/-/dump/forget/pc2", {
        method: "POST",
        headers,
        body: `csrf=${token}`,
      }),
    );
    expect(forgetRes.headers.get("location")).toContain("/dump/overview");
    expect(auditLog.some((e) => e.action === "dump.add" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "dump.forget" && e.outcome === "ok")).toBe(true);
  });

  test("rejects unsafe restic repositories, emits CSP nonce, and bounds POST bodies", async () => {
    const app = makeApp();
    const res = await app(
      new Request("http://127.0.0.1:4180/dump/overview", {
        headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
      }),
    );
    expect(res.headers.get("content-security-policy")).toContain("'nonce-");
    const html = await res.text();
    const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
    const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
    const headers = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      origin: "http://127.0.0.1:4180",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    for (const badRepo of ["sftp:root@host:/tmp", "rest:http://127.0.0.1:8000/repo", "/var/lib/local", "rclone:b2:../etc"]) {
      const bad = await app(
        new Request("http://127.0.0.1:4180/-/dump/add", {
          method: "POST",
          headers,
          body: `csrf=${token}&kind=restic&name=badrepo&repository=${encodeURIComponent(badRepo)}`,
        }),
      );
      expect(bad.status).toBe(302);
      expect(bad.headers.get("location")).toContain("/dump/overview?msg=");
    }

    const okS3 = await app(
      new Request("http://127.0.0.1:4180/-/dump/add", {
        method: "POST",
        headers,
        body: `csrf=${token}&kind=restic&name=s3ok&repository=${encodeURIComponent("s3:https://s3.example.com/backups/hive")}`,
      }),
    );
    expect(okS3.status).toBe(302);
    expect(okS3.headers.get("location")).toContain("/dump/s3ok");

    const huge = await app(
      new Request("http://127.0.0.1:4180/-/dump/add", {
        method: "POST",
        headers,
        body: `csrf=${token}&kind=restic&name=big&repository=${"a".repeat(80_000)}`,
      }),
    );
    expect(huge.status).toBe(413);
  });
});
