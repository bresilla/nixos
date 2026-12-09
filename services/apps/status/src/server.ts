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
  serveWebApp,
} from "../../../lib";
import type { StatusBackend } from "./backend";
import { FixtureStatusBackend, HiveStatusCliBackend } from "./backend";
import type { ViewLayout } from "./types";
import { buildViews } from "./types";
import { firstPath, renderStatusErrorPage, renderStatusPage } from "./views";

const VIEW_COOKIE = "status_view";
const ADMINS_ONLY = "only status admins on id.bresilla.com may change targets";

export interface StatusAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: StatusBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function redirect(to: string, flash = "", setCookie?: string): Response {
  const location = flash ? `${to}?msg=${encodeURIComponent(flash)}` : to;
  const headers: Record<string, string> = { location };
  if (setCookie) headers["set-cookie"] = setCookie;
  return new Response(null, { status: 302, headers });
}

function htmlReply(html: string, status = 200, setCookie: string | null = null): Response {
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  };
  if (setCookie) headers["set-cookie"] = setCookie;
  return new Response(html, { status, headers });
}

function readViewCookie(req: Request): ViewLayout {
  const cookie = req.headers.get("cookie") || "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${VIEW_COOKIE}=(\\w+)`));
  return m?.[1] === "function" ? "function" : "machine";
}

/* Creates the HTTP handler for the standalone status.bresilla.com web app. */
export function createStatusApp(deps: StatusAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("status-ui");

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "status_admin");
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const path = url.pathname;
      const parts = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);

      if (req.method === "GET" && path === "/-/api/snapshot") {
        if (!identity.user) return jsonResponse({ error: "sign in required" }, 403);
        return jsonResponse(await deps.backend.snapshot(req.signal));
      }
      if (req.method === "GET" && path === "/-/api/problems") {
        if (!identity.user) return jsonResponse({ error: "sign in required" }, 403);
        return jsonResponse(
          await deps.backend.problems(
            { host: url.searchParams.get("host") || undefined, topic: url.searchParams.get("topic") || undefined },
            req.signal,
          ),
        );
      }

      if (req.method === "GET") {
        const snap = await deps.backend.snapshot(req.signal);
        const chosen = readViewCookie(req);
        const flash = url.searchParams.get("msg") || url.searchParams.get("m") || "";
        const replyPage = (html: string, status = 200): Response => {
          const state = admin ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
          return htmlReply(csrf.injectForms(html, state.token), status, state.setCookie);
        };

        if (!identity.user) {
          return replyPage(
            renderStatusErrorPage(deps.assets, snap, {
              title: "sign in",
              message: "sign in on id.bresilla.com first",
              view: chosen,
              user: null,
              here: path,
            }),
            403,
          );
        }

        if (parts.length === 3 && parts[0] === "-" && parts[1] === "view" && (parts[2] === "machine" || parts[2] === "function")) {
          const nextView = parts[2] as ViewLayout;
          const cookie = `${VIEW_COOKIE}=${nextView}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? "; Secure" : ""}`;
          return redirect(firstPath(snap, nextView), "", cookie);
        }

        if (parts.length === 0) return redirect(firstPath(snap, chosen));

        const views = buildViews(snap.targets);
        const allSections = [...views.machine.sections, ...views.function.sections];
        const sec = allSections.find((s) => s.key === parts[0]);
        if (!sec || parts.length > 2) {
          return replyPage(
            renderStatusErrorPage(deps.assets, snap, {
              title: "not found",
              message: "not found",
              view: chosen,
              user: identity.user,
              here: path,
            }),
            404,
          );
        }

        if (parts.length === 1) return redirect(`/${sec.key}/${sec.tabs[0].key}`);

        const rendered = renderStatusPage(deps.assets, snap, {
          sectionKey: sec.key,
          tabKey: parts[1],
          user: identity.user,
          admin,
          here: path + url.search,
          flash,
        });
        if (!rendered) {
          return replyPage(
            renderStatusErrorPage(deps.assets, snap, {
              title: "not found",
              message: "not found",
              view: sec.view,
              active: sec.key,
              user: identity.user,
              here: path,
            }),
            404,
          );
        }
        return replyPage(rendered.html);
      }

      if (req.method === "POST") {
        const expectedHost = deps.origin ? new URL(deps.origin).host : url.host;
        if (!checkSameOrigin(req, expectedHost)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_origin_rejected" });
          return new Response("cross-site request refused", { status: 403 });
        }
        const params = new URLSearchParams(await req.text());
        const form: Record<string, string> = {};
        for (const [k, v] of params.entries()) form[k] = v.trim();

        if (!admin || !csrf.verify(req, identity.user, form.csrf || "")) {
          audit({ action: "post", path, actor: identity.user, outcome: "denied" });
          return redirect("/dump/overview", ADMINS_ONLY);
        }

        if (parts.length === 3 && parts[0] === "-" && parts[1] === "dump" && parts[2] === "add") {
          const res = await deps.backend.dumpChange("add", form, req.signal);
          audit({ action: "dump.add", target: form.name, actor: identity.user, outcome: res.ok ? "ok" : "rejected" });
          return redirect(res.redirect, res.message);
        }

        if (parts.length === 4 && parts[0] === "-" && parts[1] === "dump" && (parts[2] === "disk" || parts[2] === "remove" || parts[2] === "forget")) {
          const action = parts[2] as "disk" | "remove" | "forget";
          const res = await deps.backend.dumpChange(action, { ...form, name: parts[3] }, req.signal);
          audit({ action: `dump.${action}`, target: parts[3], actor: identity.user, outcome: res.ok ? "ok" : "rejected" });
          return redirect(res.redirect, res.message);
        }

        return redirect("/dump/overview", "not possible");
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("status", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: StatusBackend =
    config.mode === "live"
      ? new HiveStatusCliBackend({
          bin: process.env.HIVE_STATUS_BIN || "",
          dataDir: process.env.STATUS_DATA || "/var/lib/status",
          dumpDir: process.env.STATUS_DUMP || "/var/lib/dump",
        })
      : new FixtureStatusBackend(config.fixturesDir);
  serveWebApp(config, createStatusApp({ config, assets, backend, origin: process.env.STATUS_ORIGIN || undefined }));
}
