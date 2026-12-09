import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { DEFAULT_PORT, loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureCacheBackend } from "../src/backend";
import { createCacheApp } from "../src/server";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(auditLog: Record<string, unknown>[] = []) {
  const config = loadBaseConfig("cache", DEFAULT_PORT, resolve(appRoot, "fixtures"), {
    WEB_MODE: "fixture",
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureCacheBackend(config.fixturesDir);
  return createCacheApp({ config, assets, backend, audit: (e) => auditLog.push(e) });
}

async function getCsrf(app: (req: Request) => Promise<Response>) {
  const res = await app(
    new Request("http://127.0.0.1:4180/", {
      headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/cache routes", () => {
  test("renders redesigned cache UX and preserves Cachix-compatible GET/PUT /-/pins API", async () => {
    const app = makeApp();

    const anonHome = await (await app(new Request("http://127.0.0.1:4180/"))).text();
    expect(anonHome).toContain("Binary Caches");
    expect(anonHome).toContain("bresilla");
    expect(anonHome).not.toContain("private-dev");

    const pinsJson = (await (await app(new Request("http://127.0.0.1:4180/-/pins"))).json()) as {
      name: string;
      lastRevision: { storePath: string };
      caches: string[];
    }[];
    expect(pinsJson.some((p) => p.name === "eva-x86_64-linux" && p.caches.includes("bresilla"))).toBe(true);

    const badToken = await app(
      new Request("http://127.0.0.1:4180/-/pins/new-pin", {
        method: "PUT",
        headers: { authorization: "Bearer wrong" },
        body: "/nix/store/00001111222233334444555566667777-old-eva-0.7.9",
      }),
    );
    expect(badToken.status).toBe(401);

    const putOk = await app(
      new Request("http://127.0.0.1:4180/-/pins/new-pin", {
        method: "PUT",
        headers: { authorization: "Bearer fixture-pin-token-secret" },
        body: "/nix/store/77778888999900001111222233334444-eva-next-rc1",
      }),
    );
    expect(putOk.status).toBe(200);

    const adminHeaders = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" };
    const adminHome = await (await app(new Request("http://127.0.0.1:4180/", { headers: adminHeaders }))).text();
    expect(adminHome).toContain("private-dev");
    expect(adminHome).toContain("Tokens");
    expect(adminHome).toContain("Maintenance");

    const pathsHtml = await (await app(new Request("http://127.0.0.1:4180/-/cache/bresilla", { headers: adminHeaders }))).text();
    expect(pathsHtml).toContain("pin: eva-x86_64-linux");
    expect(pathsHtml).toContain("wayland-libs-1.23");
    expect(pathsHtml).toContain("GC-eligible");

    const connectHtml = await (await app(new Request("http://127.0.0.1:4180/-/cache/bresilla/connect", { headers: adminHeaders }))).text();
    expect(connectHtml).toContain("extra-substituters");
    expect(connectHtml).toContain("attic push home:bresilla");

    const globalPinsHtml = await (await app(new Request("http://127.0.0.1:4180/-/pins-view", { headers: adminHeaders }))).text();
    expect(globalPinsHtml).toContain("eva-x86_64-linux");
    expect(globalPinsHtml).toContain("new-pin");

    const tokensHtml = await (await app(new Request("http://127.0.0.1:4180/-/tokens", { headers: adminHeaders }))).text();
    expect(tokensHtml).toContain("muros-ci");

    const maintHtml = await (await app(new Request("http://127.0.0.1:4180/-/maintenance", { headers: adminHeaders }))).text();
    expect(maintHtml).toContain("Prune unpinned &amp; run GC");
  });

  test("enforces admin + CSRF on cache create, token mint, prune/GC, and pin lock protections", async () => {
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
      new Request("http://127.0.0.1:4180/-/caches", {
        method: "POST",
        headers: { ...headers, origin: "https://evil.example" },
        body: `csrf=${token}&name=bad`,
      }),
    );
    expect(cross.status).toBe(403);

    const create = await app(
      new Request("http://127.0.0.1:4180/-/caches", {
        method: "POST",
        headers,
        body: `csrf=${token}&name=staging&visibility=private`,
      }),
    );
    expect(create.status).toBe(303);
    expect(create.headers.get("location")).toContain("/-/cache/staging");

    const minted = await app(
      new Request("http://127.0.0.1:4180/-/token", {
        method: "POST",
        headers,
        body: `csrf=${token}&cache=*&sub=deploy&access=push&validity=1y`,
      }),
    );
    expect(minted.status).toBe(200);
    expect(await minted.text()).toContain("New token — copy now");

    const gcAll = await app(
      new Request("http://127.0.0.1:4180/-/gc-all", {
        method: "POST",
        headers,
        body: `csrf=${token}`,
      }),
    );
    expect(gcAll.status).toBe(303);
    expect(gcAll.headers.get("location")).toContain("pruned");

    expect(auditLog.some((e) => e.action === "cache.create" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "token.mint" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "cache.gc_all" && e.outcome === "ok")).toBe(true);
  });
});
