import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, SiteUiAssets } from "../../../lib";
import {
  checkSameOrigin,
  createWebHandler,
  DEFAULT_PORT,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  serveWebApp,
} from "../../../lib";
import { ownBangRedirect } from "./answers";
import type { SearchBackend } from "./backend";
import { FixtureSearchBackend, HiveSearchCliBackend } from "./backend";
import type { SiteVerdict } from "./types";
import { KNOWN_CATEGORIES, TIMES } from "./types";
import {
  renderEnginesPage,
  renderHomePage,
  renderOpenSearchXml,
  renderReaderPage,
  renderResultsPage,
  renderSearchShell,
  renderSettingsPage,
  renderSitesPage,
} from "./views";

const VALID_TIMES = new Set<string>(TIMES.map((t) => t[0]));
const VERDICTS = new Set<string>(["raise", "lower", "block", "clear"]);

export interface SearchAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: SearchBackend;
  domain?: string;
  proxySecret?: string;
  origin?: string;
  audit?: AuditFn;
}

function htmlReply(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

/* Creates the HTTP handler for the standalone search.bresilla.com web app. */
export function createSearchApp(deps: SearchAppDeps): (req: Request) => Promise<Response> {
  const domain = deps.domain ?? "search.bresilla.com";
  const secret = deps.proxySecret ?? "";

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const path = url.pathname;
      const user = identity.user;

      if (req.method === "GET" || req.method === "HEAD") {
        if (path === "/healthz") return new Response("ok", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        if (path === "/opensearch.xml") {
          return new Response(renderOpenSearchXml(domain), {
            status: 200,
            headers: { "content-type": "application/opensearchdescription+xml; charset=utf-8" },
          });
        }
        if (path === "/favicon.svg") {
          return new Response(deps.assets.logo, { status: 200, headers: { "content-type": "image/svg+xml" } });
        }

        if (path === "/") {
          if (url.searchParams.get("q")) {
            return new Response(null, { status: 302, headers: { location: `/search${url.search}` } });
          }
          const history = await deps.backend.getHistory(user, req.signal);
          return htmlReply(renderHomePage(deps.assets, user, history));
        }

        if (path === "/search") {
          const q = (url.searchParams.get("q") || "").trim();
          if (!q) return new Response(null, { status: 302, headers: { location: "/" } });
          const bang = ownBangRedirect(q);
          if (bang) return new Response(null, { status: 302, headers: { location: bang } });

          const rawCat = url.searchParams.get("c") || "general";
          const category = KNOWN_CATEGORIES.has(rawCat) ? rawCat : "general";
          const rawTime = url.searchParams.get("t") || "";
          const when = VALID_TIMES.has(rawTime) ? rawTime : "";
          const page = Math.max(1, Math.min(20, Number(url.searchParams.get("p") || "1") || 1));

          const [payload, prefs, sites] = await Promise.all([
            deps.backend.query({ q, category, time: when, page, user }, req.signal),
            deps.backend.getPrefs(user, req.signal),
            deps.backend.getSites(user, req.signal),
          ]);
          if (payload.redirect) return new Response(null, { status: 302, headers: { location: payload.redirect } });
          if (user && page === 1) {
            await deps.backend.updateHistory(user, "add", q, req.signal).catch(() => null);
          }
          return htmlReply(renderResultsPage(deps.assets, payload, { q, category, when, page, user, prefs, sites, secret }));
        }

        if (path === "/ac") {
          const q = url.searchParams.get("q") || "";
          const data = await deps.backend.autocomplete(q, req.signal);
          return new Response(JSON.stringify(data), {
            status: 200,
            headers: { "content-type": "application/x-suggestions+json; charset=utf-8" },
          });
        }

        if (path === "/sites") {
          const sites = await deps.backend.getSites(user, req.signal);
          return htmlReply(renderSitesPage(deps.assets, user, sites, secret));
        }

        if (path === "/settings") {
          const prefs = await deps.backend.getPrefs(user, req.signal);
          return htmlReply(renderSettingsPage(deps.assets, user, prefs));
        }

        if (path === "/settings/models") {
          const address = url.searchParams.get("address") || "";
          return jsonResponse(await deps.backend.listOllamaModels(address, req.signal));
        }

        if (path === "/engines") {
          const [engines, prefs] = await Promise.all([
            deps.backend.listEngines(req.signal),
            deps.backend.getPrefs(user, req.signal),
          ]);
          return htmlReply(renderEnginesPage(deps.assets, user, engines, prefs));
        }

        if (path === "/read" || path === "/read.json") {
          const target = url.searchParams.get("url") || "";
          const got = await deps.backend.readUrl(target, req.signal);
          if (path === "/read.json") return jsonResponse(got);
          return htmlReply(renderReaderPage(deps.assets, got, user));
        }

        if (path === "/answer") {
          const q = (url.searchParams.get("q") || "").trim();
          const prefs = await deps.backend.getPrefs(user, req.signal);
          if (!prefs.ai || !prefs.ollama || !q) return new Response("no model", { status: 404 });
          return new Response(deps.backend.streamQuickAnswer(q, prefs.ollama, prefs.model, req.signal), {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-store",
              "x-accel-buffering": "no",
            },
          });
        }

        return htmlReply(renderSearchShell(deps.assets, { title: "not found", body: '<div class=empty>Nothing here.</div>', user, here: path }), 404);
      }

      if (req.method === "POST") {
        const expectedHost = deps.origin ? new URL(deps.origin).host : url.host;
        const secFetch = req.headers.get("sec-fetch-site") === "same-origin";
        if ((!secFetch && !checkSameOrigin(req, expectedHost)) || !user) {
          audit({ action: "post", path, actor: user, outcome: "denied" });
          return jsonResponse({ error: "not allowed" }, 403);
        }
        if (path !== "/sites" && path !== "/history" && path !== "/settings") {
          return jsonResponse({ error: "not allowed" }, 403);
        }

        let body: Record<string, unknown>;
        try {
          body = JSON.parse((await req.text()).slice(0, 4096) || "{}") as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "bad request" }, 400);
        }

        if (path === "/settings") {
          const saved = await deps.backend.savePrefs(user, body, req.signal);
          audit({ action: "search.settings", actor: user, outcome: "ok" });
          return jsonResponse(saved);
        }

        if (path === "/history") {
          const act = String(body.act || "");
          if (act !== "on" && act !== "off" && act !== "clear" && act !== "forget") {
            return jsonResponse({ error: "bad request" }, 400);
          }
          const h = await deps.backend.updateHistory(user, act, String(body.q || "").slice(0, 300), req.signal);
          audit({ action: `search.history_${act}`, actor: user, outcome: "ok" });
          return jsonResponse(h);
        }

        const site = String(body.site || "").toLowerCase().trim();
        const act = String(body.act || "");
        if (!site || site.length > 253 || !/^[a-z0-9.-]+$/.test(site) || !VERDICTS.has(act)) {
          return jsonResponse({ error: "bad request" }, 400);
        }
        const res = await deps.backend.setSite(user, site, act as SiteVerdict | "clear", req.signal);
        audit({ action: "search.site", site, act, actor: user, outcome: "ok" });
        return jsonResponse(res);
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("search", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const secretPath = process.env.SEARCH_SECRET || "/var/lib/search/secret";
  const proxySecret = existsSync(secretPath) ? readFileSync(secretPath, "utf8").trim() : "";
  const backend: SearchBackend =
    config.mode === "live"
      ? new HiveSearchCliBackend({
          bin: process.env.HIVE_SEARCH_BIN || "",
          stateDir: process.env.SEARCH_STATE_DIR || "/var/lib/search",
          engineHost: process.env.SEARCH_ENGINE || "127.0.0.1:8095",
        })
      : new FixtureSearchBackend(config.fixturesDir);
  serveWebApp(
    config,
    createSearchApp({
      config,
      assets,
      backend,
      domain: process.env.SEARCH_DOMAIN || "search.bresilla.com",
      proxySecret,
      origin: process.env.SEARCH_ORIGIN || undefined,
    }),
  );
}
