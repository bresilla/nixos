import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { DEFAULT_PORT, loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureSearchBackend } from "../src/backend";
import { createSearchApp } from "../src/server";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(auditLog: Record<string, unknown>[] = [], backendOverride?: FixtureSearchBackend) {
  const config = loadBaseConfig("search", DEFAULT_PORT, resolve(appRoot, "fixtures"), {
    WEB_MODE: "fixture",
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = backendOverride ?? new FixtureSearchBackend(config.fixturesDir);
  return createSearchApp({ config, assets, backend, audit: (e) => auditLog.push(e) });
}

async function getCsrf(app: (req: Request) => Promise<Response>) {
  const res = await app(
    new Request("http://127.0.0.1:4180/", {
      headers: { "x-forwarded-preferred-username": "bresilla" },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/<meta name="csrf-token" content="([a-f0-9]+)">/)?.[1] || "";
  return { cookie, token, res };
}

describe("apps/search routes", () => {
  test("renders exact search.bresilla.com pages, bangs, local answers, tabs, reader, and SSE quick answer", async () => {
    const app = makeApp();
    const headers = { "x-forwarded-preferred-username": "bresilla" };

    const homeHtml = await (await app(new Request("http://127.0.0.1:4180/", { headers }))).text();
    expect(homeHtml).toContain("Search the web");
    expect(homeHtml).toContain("nixos flakes");
    expect(homeHtml).toContain("opensearch.xml");

    const bang = await app(new Request("http://127.0.0.1:4180/search?q=!nix+ripgrep", { headers }));
    expect(bang.status).toBe(302);
    expect(bang.headers.get("location")).toBe("https://search.nixos.org/packages?channel=unstable&query=ripgrep");

    const webHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=nixos", { headers }))).text();
    expect(webHtml).toContain("NixOS &amp; Flakes Book");
    expect(webHtml).toContain("★ raised");
    expect(webHtml).not.toContain("spam.example/seo-junk");
    expect(webHtml).toContain("1 result from blocked sites left out");
    expect(webHtml).toContain("Yours");
    expect(webHtml).toContain("bresilla/nixos");
    expect(webHtml).toContain("✦ Quick answer");

    const calcHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=2+%2B+3+*+4", { headers }))).text();
    expect(calcHtml).toContain("2 + 3 * 4 = 14");

    const unitHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=10+km+to+mi", { headers }))).text();
    expect(unitHtml).toContain("10 km = 6.21371 mi");

    const colorHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=%233b82f6", { headers }))).text();
    expect(colorHtml).toContain("rgb(59, 130, 246)");

    const hashHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=sha256+hello", { headers }))).text();
    expect(hashHtml).toContain("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");

    const papersHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=nix&c=science", { headers }))).text();
    expect(papersHtml).toContain("Eelco Dolstra");

    const modelsHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=mech&c=models", { headers }))).text();
    expect(modelsHtml).toContain("Low-poly Mech Chassis");

    const sitesHtml = await (await app(new Request("http://127.0.0.1:4180/sites", { headers }))).text();
    expect(sitesHtml).toContain("nixos.org");

    const settingsHtml = await (await app(new Request("http://127.0.0.1:4180/settings", { headers }))).text();
    expect(settingsHtml).toContain("Quick answer model");

    const enginesHtml = await (await app(new Request("http://127.0.0.1:4180/engines", { headers }))).text();
    expect(enginesHtml).toContain("duckduckgo");
    expect(enginesHtml).toContain("Not run by searx");

    const ac = (await (await app(new Request("http://127.0.0.1:4180/ac?q=nix", { headers }))).json()) as [string, string[]];
    expect(ac[0]).toBe("nix");
    expect(ac[1].length).toBeGreaterThan(0);

    const readJson = (await (await app(new Request("http://127.0.0.1:4180/read.json?url=https://nixos.org", { headers }))).json()) as { title: string };
    expect(readJson.title).toContain("NixOS");

    const answerRes = await app(new Request("http://127.0.0.1:4180/answer?q=nixos", { headers }));
    expect(answerRes.headers.get("content-type")).toContain("text/event-stream");
    const sse = await answerRes.text();
    expect(sse).toContain("event: sources");
    expect(sse).toContain("event: text");
    expect(sse).toContain("event: done");

    expect((await app(new Request("http://127.0.0.1:4180/opensearch.xml"))).status).toBe(200);
    expect((await app(new Request("http://127.0.0.1:4180/healthz"))).status).toBe(200);
  });

  test("handles POST /sites, /settings, and /history with same-origin, JSON, and CSRF enforcement", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp(auditLog);
    const { cookie, token, res: homeRes } = await getCsrf(app);
    expect(token.length).toBeGreaterThan(10);
    expect(homeRes.headers.get("content-security-policy")).toContain("'nonce-");

    const headers = {
      "x-forwarded-preferred-username": "bresilla",
      origin: "http://127.0.0.1:4180",
      cookie,
      "x-csrf-token": token,
      "content-type": "application/json",
    };

    const cross = await app(
      new Request("http://127.0.0.1:4180/sites", {
        method: "POST",
        headers: { ...headers, origin: "https://evil.example" },
        body: JSON.stringify({ site: "bad.org", act: "block" }),
      }),
    );
    expect(cross.status).toBe(403);

    const noCsrf = await app(
      new Request("http://127.0.0.1:4180/sites", {
        method: "POST",
        headers: { ...headers, "x-csrf-token": "" },
        body: JSON.stringify({ site: "bad.org", act: "block" }),
      }),
    );
    expect(noCsrf.status).toBe(403);

    const wrongCt = await app(
      new Request("http://127.0.0.1:4180/sites", {
        method: "POST",
        headers: { ...headers, "content-type": "text/plain" },
        body: JSON.stringify({ site: "bad.org", act: "block" }),
      }),
    );
    expect(wrongCt.status).toBe(415);

    const setSite = await app(
      new Request("http://127.0.0.1:4180/sites", {
        method: "POST",
        headers,
        body: JSON.stringify({ site: "bun.sh", act: "raise" }),
      }),
    );
    expect(setSite.status).toBe(200);
    expect(((await setSite.json()) as { act: string }).act).toBe("raise");

    const savePref = await app(
      new Request("http://127.0.0.1:4180/settings", {
        method: "POST",
        headers,
        body: JSON.stringify({ strips: false, engine: "bing", on: false }),
      }),
    );
    expect(savePref.status).toBe(200);
    const prefJson = (await savePref.json()) as { strips: boolean; off: string[] };
    expect(prefJson.strips).toBe(false);
    expect(prefJson.off).toContain("bing");

    const hist = await app(
      new Request("http://127.0.0.1:4180/history", {
        method: "POST",
        headers,
        body: JSON.stringify({ act: "clear" }),
      }),
    );
    expect(hist.status).toBe(200);
    expect(((await hist.json()) as { items: string[] }).items).toEqual([]);
  });

  test("neutralizes javascript: URLs in reader errors, results, and payload redirects", async () => {
    const base = new FixtureSearchBackend(resolve(appRoot, "fixtures"));
    base.readUrl = async (url) => ({ error: "not a web address", url });
    const origQuery = base.query.bind(base);
    base.query = async (opts) => {
      if (opts.q === "redir-xss") {
        const p = await origQuery(opts);
        return { ...p, redirect: "javascript:alert(1)" };
      }
      const p = await origQuery(opts);
      return {
        ...p,
        results: [{ title: "Evil", url: "javascript:alert(1)", content: "bad" }],
        infoboxes: [{ title: "Box", urls: [{ title: "Bad", url: "javascript:alert(2)" }] }],
      };
    };
    const app = makeApp([], base);
    const headers = { "x-forwarded-preferred-username": "bresilla" };

    const readErr = await (await app(new Request("http://127.0.0.1:4180/read?url=javascript:alert(1)", { headers }))).text();
    expect(readErr).not.toContain('href="javascript:');

    const searchRes = await app(new Request("http://127.0.0.1:4180/search?q=redir-xss", { headers }));
    expect(searchRes.status).toBe(200);
    expect(searchRes.headers.get("location")).toBeNull();

    const hitsHtml = await (await app(new Request("http://127.0.0.1:4180/search?q=test", { headers }))).text();
    expect(hitsHtml).not.toContain('href="javascript:');
  });
});
