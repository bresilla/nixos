import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  DEFAULT_PORT,
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  serveWebApp,
} from "../../../lib";
import { FixtureNetBackend, InnernetServerBackend, NetCliBackend, type NetBackend } from "./backend";
import { ADMINS_ONLY, type PeerFilter } from "./types";
import {
  buildHostsExport,
  buildSshExport,
  renderAccessPage,
  renderGroupsPage,
  renderMessagePage,
  renderNewPeerPage,
  renderOpsPage,
  renderPeerDetailPage,
  renderPeersPage,
  renderTopologyPage,
  type ViewContext,
} from "./views";

export interface NetAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: NetBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function htmlReply(body: string, status = 200, setCookie: string | null = null): Response {
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
  if (setCookie) headers["set-cookie"] = setCookie;
  return new Response(body, { status, headers });
}

function textDownload(content: string, filename: string): Response {
  return new Response(content, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

function redirectNet(net: string, to: string, flash = ""): Response {
  const qs = flash ? `?msg=${encodeURIComponent(flash)}` : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: `/${encodeURIComponent(net)}${to}${qs}`,
      "x-frame-options": "DENY",
      "cache-control": "no-store",
    },
  });
}

function parseNetPath(pathname: string, nets: readonly string[]): { known: boolean; net: string; subPath: string } {
  const trimmed = pathname.replace(/^\/+/, "");
  const slash = trimmed.indexOf("/");
  const first = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const rest = slash === -1 ? "" : trimmed.slice(slash + 1);
  const known = nets.includes(first);
  const net = known ? first : nets[0] || "skynet0";
  return { known, net, subPath: `/${rest}` };
}

async function readForm(req: Request): Promise<Record<string, string>> {
  const text = (await req.text()).slice(0, 16_384);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v.trim();
  return out;
}

export function createNetApp(deps: NetAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("net-ui");

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "net_admin");
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const nets = deps.backend.networks();
      const { known, net, subPath } = parseNetPath(url.pathname, nets);
      const flash = url.searchParams.get("msg") ?? "";
      const csrfState = admin ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
      const ctx: ViewContext = {
        assets: deps.assets,
        identity,
        csrfToken: csrfState.token,
        nets,
        net,
        here: url.pathname + url.search,
        flash,
      };

      if (req.method === "GET") {
        if (!admin) {
          return htmlReply(renderMessagePage(ctx, "sign in", ADMINS_ONLY), 403);
        }
        if (!known) {
          if (url.pathname === "/") return redirectNet(net, "/", flash);
          return htmlReply(renderMessagePage(ctx, "not found", "not found"), 404, csrfState.setCookie);
        }
        try {
          const snap = await deps.backend.snapshot(net, req.signal);

          if (subPath === "/-/api/snapshot") return jsonResponse(snap);
          if (subPath === "/-/export/hosts") return textDownload(buildHostsExport(snap), `${net}-hosts.txt`);
          if (subPath === "/-/export/ssh") return textDownload(buildSshExport(snap), `${net}-ssh-config`);

          if (subPath === "/") {
            const filter: PeerFilter = {
              q: url.searchParams.get("q") || undefined,
              state: (url.searchParams.get("state") as PeerFilter["state"]) || "all",
              group: url.searchParams.get("group") || undefined,
              sort: (url.searchParams.get("sort") as PeerFilter["sort"]) || "ip",
            };
            return htmlReply(renderPeersPage(ctx, snap, filter), 200, csrfState.setCookie);
          }
          if (subPath === "/-/new") return htmlReply(renderNewPeerPage(ctx, snap), 200, csrfState.setCookie);
          if (subPath === "/-/groups") return htmlReply(renderGroupsPage(ctx, snap), 200, csrfState.setCookie);
          if (subPath === "/-/access") {
            return htmlReply(
              renderAccessPage(ctx, snap, {
                from: url.searchParams.get("from") || undefined,
                to: url.searchParams.get("to") || undefined,
              }),
              200,
              csrfState.setCookie,
            );
          }
          if (subPath === "/-/topology") return htmlReply(renderTopologyPage(ctx, snap), 200, csrfState.setCookie);
          if (subPath === "/-/ops") return htmlReply(renderOpsPage(ctx, snap), 200, csrfState.setCookie);

          const peerMatch = subPath.match(/^\/-\/peer\/([^/]+)$/);
          if (peerMatch) {
            const name = decodeURIComponent(peerMatch[1]);
            const peer = snap.peers.find((p) => p.name === name);
            if (!peer) return htmlReply(renderMessagePage(ctx, "not found", `no peer named ${name}`), 404, csrfState.setCookie);
            return htmlReply(renderPeerDetailPage(ctx, snap, peer), 200, csrfState.setCookie);
          }

          return htmlReply(renderMessagePage(ctx, "not found", "not found"), 404, csrfState.setCookie);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return htmlReply(renderMessagePage(ctx, "not ready", `innernet is not ready: ${msg}`), 503, csrfState.setCookie);
        }
      }

      if (req.method === "POST") {
        const expectedHost = deps.origin ? new URL(deps.origin).host : url.host;
        if (!checkSameOrigin(req, expectedHost)) {
          return redirectNet(net, "/", "cross-origin request rejected");
        }

        const form = await readForm(req);
        if (!known || !admin || !csrf.verify(req, identity.user, form.csrf || "")) {
          return redirectNet(net, "/", ADMINS_ONLY);
        }

        const segments = subPath.split("/").slice(2);
        const back =
          segments[0] === "group" || segments[0] === "groups"
            ? "/-/groups"
            : segments[0] === "access"
              ? "/-/access"
              : "/";

        try {
          if (segments.length === 1 && segments[0] === "new") {
            const name = form.name || "";
            const group = form.group || "";
            const ip = form.ip || undefined;
            const expires = form.expires || "7d";
            const isPeerAdmin = Boolean(form.admin);
            const invite = await deps.backend.addPeer(net, { name, group, ip, expires, admin: isPeerAdmin }, req.signal);
            audit({ action: "peer.add", resource: `${net}/${name}`, actor: identity.user, group, ip, admin: isPeerAdmin, outcome: "ok" });
            const snap = await deps.backend.snapshot(net, req.signal);
            return htmlReply(renderNewPeerPage({ ...ctx, flash: `invited ${name}` }, snap, invite, name), 200, csrfState.setCookie);
          }

          if (segments.length === 3 && segments[0] === "peer") {
            const peerName = decodeURIComponent(segments[1]);
            const op = segments[2];
            if (op === "rename") {
              const nextName = form.new || "";
              await deps.backend.renamePeer(net, peerName, nextName, req.signal);
              audit({ action: "peer.rename", resource: `${net}/${peerName}`, actor: identity.user, nextName, outcome: "ok" });
              return redirectNet(net, "/", `renamed ${peerName} to ${nextName}`);
            }
            if (op === "enable" || op === "disable") {
              await deps.backend.setPeerEnabled(net, peerName, op === "enable", req.signal);
              audit({ action: `peer.${op}`, resource: `${net}/${peerName}`, actor: identity.user, outcome: "ok" });
              return redirectNet(net, "/", `${op}d ${peerName}`);
            }
          }

          if (segments.length === 1 && segments[0] === "groups") {
            const name = form.name || "";
            const cidr = form.cidr || "";
            const parent = form.parent || "";
            await deps.backend.addGroup(net, { name, cidr, parent }, req.signal);
            audit({ action: "group.add", resource: `${net}/${name}`, actor: identity.user, cidr, parent, outcome: "ok" });
            return redirectNet(net, "/-/groups", `added group ${name}`);
          }

          if (segments.length === 3 && segments[0] === "group") {
            const groupName = decodeURIComponent(segments[1]);
            const op = segments[2];
            if (op === "rename") {
              const nextName = form.new || "";
              await deps.backend.renameGroup(net, groupName, nextName, req.signal);
              audit({ action: "group.rename", resource: `${net}/${groupName}`, actor: identity.user, nextName, outcome: "ok" });
              return redirectNet(net, "/-/groups", `renamed ${groupName} to ${nextName}`);
            }
            if (op === "delete") {
              await deps.backend.deleteGroup(net, groupName, req.signal);
              audit({ action: "group.delete", resource: `${net}/${groupName}`, actor: identity.user, outcome: "ok" });
              return redirectNet(net, "/-/groups", `deleted group ${groupName}`);
            }
          }

          if (segments.length === 1 && segments[0] === "access") {
            const a = /^\d+$/.test(form.a || "") ? Number(form.a) : 0;
            const b = /^\d+$/.test(form.b || "") ? Number(form.b) : 0;
            await deps.backend.allowAccess(net, a, b, req.signal);
            audit({ action: "access.allow", resource: `${net}/${a}-${b}`, actor: identity.user, outcome: "ok" });
            return redirectNet(net, "/-/access", "allowed");
          }

          if (segments.length === 3 && segments[0] === "access" && /^\d+$/.test(segments[1]) && segments[2] === "delete") {
            const id = Number(segments[1]);
            await deps.backend.deleteAccess(net, id, req.signal);
            audit({ action: "access.delete", resource: `${net}/${id}`, actor: identity.user, outcome: "ok" });
            return redirectNet(net, "/-/access", "removed");
          }

          return redirectNet(net, back, "failed: unknown action");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit({ action: "net.mutate", resource: `${net}${subPath}`, actor: identity.user, outcome: "error", detail: msg });
          return redirectNet(net, back, `failed: ${msg}`);
        }
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("net", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const nets = (process.env.NET_NAMES || "skynet0").split(/\s+/).filter(Boolean);
  const backend: NetBackend =
    config.mode === "live"
      ? process.env.NET_SERVER
        ? new InnernetServerBackend({
            serverBin: process.env.NET_SERVER,
            wgBin: process.env.NET_WG || undefined,
            nets,
            configDir: process.env.NET_CONFIG_DIR || undefined,
            dataDir: process.env.NET_DATA || "/var/lib/innernet-server",
            backupDir: process.env.NET_BACKUP_DIR || "/var/lib/net-backup",
          })
        : new NetCliBackend({
            innernetBin: process.env.NET_BIN || undefined,
            wgBin: process.env.NET_WG || undefined,
            nets,
            configDir: process.env.NET_CONFIG_DIR || undefined,
            dataDir: process.env.NET_DATA || undefined,
            backupDir: process.env.NET_BACKUP_DIR || "/var/lib/net-backup",
          })
      : new FixtureNetBackend(config.fixturesDir);

  serveWebApp(
    config,
    createNetApp({
      config,
      assets,
      backend,
      origin: process.env.NET_ORIGIN || undefined,
    }),
  );
}
