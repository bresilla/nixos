import { timingSafeEqual } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  DEFAULT_PORT,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import type { CacheBackend } from "./backend";
import { AtticServerBackend, FixtureCacheBackend } from "./backend";
import type { PathRetentionState } from "./types";
import { CACHE_NAME_RE, PIN_NAME_RE, STORE_PATH_RE } from "./types";
import {
  renderCacheConnectPage,
  renderCachePathsPage,
  renderCachePinsPage,
  renderCacheSettingsPage,
  renderCachesHome,
  renderGlobalPinsPage,
  renderGlobalTokensPage,
  renderMaintenancePage,
} from "./views";

const ADMINS_ONLY = "only cache admins on gate.bresilla.com may do that";

export interface CacheAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: CacheBackend;
  publicUrl?: string;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function redirect(to: string, flash = ""): Response {
  const safeTo = safeRedirectPath(to, "/");
  const sep = safeTo.includes("?") ? "&" : "?";
  const location = flash ? `${safeTo}${sep}msg=${encodeURIComponent(flash)}` : safeTo;
  return new Response(null, { status: 303, headers: { location } });
}

function maskSecret(secret: string): string {
  if (!secret) return "";
  return secret.length <= 4 ? "••••" : `••••••••${secret.slice(-4)}`;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/* Creates the HTTP handler for the standalone cache.bresilla.com web app. */
export function createCacheApp(deps: CacheAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("cache-ui");
  const publicUrl = (deps.publicUrl || "https://bank.bresilla.com").replace(/\/+$/, "");

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "bank_admin") || isAdmin(identity, "cache_admin");
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("msg") || url.searchParams.get("m") || "";
      const path = url.pathname;
      const parts = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean).map((p) => safeDecodeSegment(p));

      const replyPage = (html: string, status = 200): Response => {
        const state = admin ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
        return secureHtmlResponse(csrf.injectForms(html, state.token), status, state.setCookie);
      };

      const needAdmin = () =>
        identity.user ? redirect("/", ADMINS_ONLY) : redirect(`/oauth2/start?rd=${encodeURIComponent(path)}`);

      /* Machine & CI pin API contract (preserved verbatim for NixOS hosts & CI). */
      if (req.method === "GET" && path === "/-/pins") {
        return jsonResponse(await deps.backend.exportCachixPins(false, req.signal));
      }

      if (req.method === "PUT" && parts.length === 3 && parts[0] === "-" && parts[1] === "pins") {
        const pinName = parts[2];
        if (!PIN_NAME_RE.test(pinName)) return new Response("not found\n", { status: 404 });
        const expected = deps.backend.getPinToken();
        const authMatch = /^Bearer\s+(.+)$/.exec(req.headers.get("authorization") || "");
        const given = authMatch ? authMatch[1] : "";
        if (!expected || !given || !safeEqual(given, expected)) return new Response("bad pin token\n", { status: 401 });
        const storePath = (await readBoundedText(req, 4096)).slice(0, 512).trim();
        if (!STORE_PATH_RE.test(storePath)) return new Response("body must be one store path\n", { status: 400 });
        if (!(await deps.backend.hasStorePath(storePath, undefined, req.signal))) {
          return new Response("path is not in the cache; push it first\n", { status: 409 });
        }
        await deps.backend.setPin(pinName, storePath, undefined, req.signal);
        audit({ action: "pin.put", pin: pinName, path: storePath, actor: "ci-token", outcome: "ok" });
        return new Response(`${pinName} -> ${storePath}\n`, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
      }

      if (req.method === "GET") {
        if (path === "/" || path === "/-/") {
          const [{ caches, storage }, pins] = await Promise.all([
            deps.backend.overview(admin, req.signal),
            deps.backend.listPins({ includePrivate: admin }, req.signal),
          ]);
          return replyPage(
            renderCachesHome(
              deps.assets,
              { caches, storage, totalPins: pins.length, publicUrl },
              { q: url.searchParams.get("q") || "", vis: url.searchParams.get("vis") || "" },
              { user: identity.user, isAdmin: admin, here: path + url.search, flash },
            ),
          );
        }

        if (path === "/-/pins-view") {
          const [{ caches }, pins] = await Promise.all([
            deps.backend.overview(admin, req.signal),
            deps.backend.listPins(
              {
                cache: url.searchParams.get("cache") || undefined,
                source: url.searchParams.get("source") || undefined,
                includePrivate: admin,
              },
              req.signal,
            ),
          ]);
          return replyPage(
            renderGlobalPinsPage(
              deps.assets,
              pins,
              caches.map((c) => c.name),
              { cache: url.searchParams.get("cache") || "", source: url.searchParams.get("source") || "" },
              publicUrl,
              { user: identity.user, isAdmin: admin, here: path + url.search, flash },
            ),
          );
        }

        if (path === "/-/tokens") {
          if (!admin) return needAdmin();
          const [{ caches }, tokens] = await Promise.all([
            deps.backend.overview(true, req.signal),
            deps.backend.listTokens(undefined, req.signal),
          ]);
          return replyPage(
            renderGlobalTokensPage(
              deps.assets,
              { tokens, cacheNames: caches.map((c) => c.name), freshToken: "", pinTokenMasked: maskSecret(deps.backend.getPinToken()) },
              { user: identity.user, isAdmin: admin, here: path, flash },
            ),
          );
        }

        if (path === "/-/maintenance" || path === "/-/settings") {
          if (!admin) return needAdmin();
          const { caches, storage } = await deps.backend.overview(true, req.signal);
          return replyPage(renderMaintenancePage(deps.assets, storage, caches, { user: identity.user, isAdmin: admin, here: path, flash }));
        }

        if (path === "/-/new") {
          return admin ? redirect("/") : needAdmin();
        }

        if (parts[0] === "-" && parts[1] === "cache" && parts.length >= 3 && CACHE_NAME_RE.test(parts[2])) {
          const name = parts[2];
          const tab = parts[3] || "paths";
          const cache = await deps.backend.getCache(name, admin, req.signal);
          if (!cache) return secureHtmlResponse('<div class="card empty">Cache not found.</div>', 404);

          if (tab === "paths" || parts.length === 3) {
            const stateParam = (url.searchParams.get("state") || "all") as PathRetentionState | "all";
            const rawPage = Number(url.searchParams.get("page") || "0");
            const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 0;
            const filter = { q: url.searchParams.get("q") || "", state: stateParam, system: url.searchParams.get("system") || "", page };
            const list = await deps.backend.listPaths(name, filter, req.signal);
            return replyPage(renderCachePathsPage(deps.assets, cache, list, filter, { user: identity.user, isAdmin: admin, here: path + url.search, flash }));
          }
          if (tab === "pins") {
            const pins = await deps.backend.listPins({ cache: name, includePrivate: admin }, req.signal);
            return replyPage(renderCachePinsPage(deps.assets, cache, pins, publicUrl, { user: identity.user, isAdmin: admin, here: path, flash }));
          }
          if (tab === "connect" || tab === "push") {
            return replyPage(renderCacheConnectPage(deps.assets, cache, publicUrl, { user: identity.user, isAdmin: admin, here: path, flash }));
          }
          if (tab === "settings") {
            if (!admin) return needAdmin();
            const tokens = await deps.backend.listTokens(name, req.signal);
            return replyPage(renderCacheSettingsPage(deps.assets, cache, tokens, "", { user: identity.user, isAdmin: admin, here: path, flash }));
          }
        }
      }

      if (req.method === "POST") {
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_origin_rejected" });
          return new Response("cross-site request refused", { status: 403 });
        }
        if (!admin) {
          audit({ action: "post", path, actor: identity.user, outcome: "denied" });
          return redirect("/", ADMINS_ONLY);
        }
        const params = new URLSearchParams(await readBoundedText(req, 65_536));
        const form: Record<string, string> = {};
        for (const [k, v] of params.entries()) form[k] = v.trim();

        if (!csrf.verify(req, identity.user, form.csrf || "", secure)) {
          audit({ action: "post", path, actor: identity.user, outcome: "denied" });
          return redirect("/", ADMINS_ONLY);
        }

        const errorBack =
          parts[0] === "-" && parts[1] === "cache" && parts[2] && CACHE_NAME_RE.test(parts[2])
            ? `/-/cache/${encodeURIComponent(parts[2])}${parts[3] === "pin" || parts[3] === "unpin" ? "/pins" : parts[3] === "delete-path" ? "" : "/settings"}`
            : path === "/-/pins-unpin"
              ? "/-/pins-view"
              : path === "/-/token" || path === "/-/tokens/reveal-pin"
                ? "/-/tokens"
                : path === "/-/clean" || path === "/-/gc" || path === "/-/gc-all"
                  ? "/-/maintenance"
                  : "/";

        try {
          if (path === "/-/caches") {
            await deps.backend.createCache(form.name || "", form.visibility !== "private", req.signal);
            audit({ action: "cache.create", cache: form.name, actor: identity.user, outcome: "ok" });
            return redirect(`/-/cache/${encodeURIComponent(form.name || "")}`, `created ${form.name}`);
          }

          if (path === "/-/pins-unpin") {
            await deps.backend.unpin(form.pin || "", req.signal);
            audit({ action: "pin.delete", pin: form.pin, actor: identity.user, outcome: "ok" });
            return redirect("/-/pins-view", `unpinned ${form.pin}`);
          }

          if (path === "/-/tokens/reveal-pin") {
            const pinToken = deps.backend.getPinToken();
            audit({ action: "token.reveal_pin", actor: identity.user, outcome: "ok" });
            const [{ caches }, tokens] = await Promise.all([
              deps.backend.overview(true, req.signal),
              deps.backend.listTokens(undefined, req.signal),
            ]);
            return replyPage(
              renderGlobalTokensPage(
                deps.assets,
                { tokens, cacheNames: caches.map((c) => c.name), freshToken: "", pinTokenMasked: maskSecret(pinToken), revealedPinToken: pinToken },
                { user: identity.user, isAdmin: admin, here: "/-/tokens" },
              ),
            );
          }

          if (path === "/-/token") {
            const scope = form.cache || "*";
            const access = form.access === "push" ? "push" : "pull";
            const fresh = await deps.backend.mintToken(scope, form.sub || "", access, form.validity || "1y", identity.user!, req.signal);
            audit({ action: "token.mint", cache: scope, sub: form.sub, access, actor: identity.user, outcome: "ok" });
            const [{ caches }, tokens] = await Promise.all([
              deps.backend.overview(true, req.signal),
              deps.backend.listTokens(undefined, req.signal),
            ]);
            return replyPage(
              renderGlobalTokensPage(
                deps.assets,
                { tokens, cacheNames: caches.map((c) => c.name), freshToken: fresh, pinTokenMasked: maskSecret(deps.backend.getPinToken()) },
                { user: identity.user, isAdmin: admin, here: "/-/tokens", flash: `minted token for ${form.sub}` },
              ),
            );
          }

          if (path === "/-/clean") {
            const n = await deps.backend.pruneUnpinned(undefined, req.signal);
            audit({ action: "cache.prune", deleted: n, actor: identity.user, outcome: "ok" });
            return redirect("/-/maintenance", `pruned ${n} unpinned build(s)`);
          }

          if (path === "/-/gc") {
            const msg = await deps.backend.runGc(req.signal);
            audit({ action: "cache.gc", actor: identity.user, outcome: "ok" });
            return redirect("/-/maintenance", msg);
          }

          if (path === "/-/gc-all") {
            const n = await deps.backend.pruneUnpinned(undefined, req.signal);
            const msg = await deps.backend.runGc(req.signal);
            audit({ action: "cache.gc_all", deleted: n, actor: identity.user, outcome: "ok" });
            return redirect("/-/maintenance", `pruned ${n} build(s) · ${msg}`);
          }

          if (parts[0] === "-" && parts[1] === "cache" && parts.length === 4 && CACHE_NAME_RE.test(parts[2])) {
            const name = parts[2];
            const action = parts[3];
            const base = `/-/cache/${encodeURIComponent(name)}`;

            if (action === "delete-path") {
              await deps.backend.deletePath(name, form.path || "", req.signal);
              audit({ action: "path.delete", cache: name, path: form.path, actor: identity.user, outcome: "ok" });
              return redirect(base, "deleted store path");
            }
            if (action === "pin") {
              await deps.backend.setPin(form.pin || "", form.path || "", name, req.signal);
              audit({ action: "pin.set", cache: name, pin: form.pin, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/pins`, `pinned ${form.pin}`);
            }
            if (action === "unpin") {
              await deps.backend.unpin(form.pin || "", req.signal);
              audit({ action: "pin.delete", cache: name, pin: form.pin, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/pins`, `unpinned ${form.pin}`);
            }
            if (action === "visibility") {
              await deps.backend.setVisibility(name, form.public === "1", req.signal);
              audit({ action: "cache.visibility", cache: name, isPublic: form.public === "1", actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, "visibility updated");
            }
            if (action === "cleanup") {
              const n = await deps.backend.pruneUnpinned(name, req.signal);
              audit({ action: "cache.prune", cache: name, deleted: n, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, `pruned ${n} unpinned build(s)`);
            }
            if (action === "token") {
              const access = form.access === "push" ? "push" : "pull";
              const fresh = await deps.backend.mintToken(name, form.sub || "", access, form.validity || "1y", identity.user!, req.signal);
              audit({ action: "token.mint", cache: name, sub: form.sub, access, actor: identity.user, outcome: "ok" });
              const [cache, tokens] = await Promise.all([
                deps.backend.getCache(name, true, req.signal),
                deps.backend.listTokens(name, req.signal),
              ]);
              return replyPage(
                renderCacheSettingsPage(deps.assets, cache!, tokens, fresh, {
                  user: identity.user,
                  isAdmin: admin,
                  here: `${base}/settings`,
                  flash: `minted token for ${form.sub}`,
                }),
              );
            }
            if (action === "destroy") {
              if (form.confirm !== name) return redirect(`${base}/settings`, "type the cache name exactly to delete it");
              await deps.backend.destroyCache(name, req.signal);
              audit({ action: "cache.destroy", cache: name, actor: identity.user, outcome: "ok" });
              return redirect("/", `deleted cache ${name}`);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit({ action: "post", path, actor: identity.user, outcome: "error", error: msg });
          return redirect(errorBack, `Error: ${msg}`);
        }
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("cache", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  let backend: CacheBackend;
  if (config.mode === "live") {
    const live = new AtticServerBackend({
      dbPath: process.env.CACHE_DB || "/var/lib/atticd/server.db",
      uiDbPath: process.env.CACHE_UI_DB || "/var/lib/atticd/ui.db",
      pinsFile: process.env.CACHE_PINS_FILE || "/var/lib/atticd/pins.json",
      apiUrl: process.env.CACHE_API || "http://127.0.0.1:8081",
      atticadmCmd: process.env.CACHE_ATTICADM || "",
      gcCmd: process.env.CACHE_GC || "",
      pinToken: process.env.CACHE_PIN_TOKEN || "",
    });
    live.startPinMirror();
    backend = live;
  } else {
    backend = new FixtureCacheBackend(config.fixturesDir);
  }
  const publicUrl = process.env.CACHE_URL || "https://bank.bresilla.com";
  serveWebApp(
    config,
    createCacheApp({
      config,
      assets,
      backend,
      publicUrl,
      origin: process.env.CACHE_ORIGIN || publicUrl,
    }),
  );
}
