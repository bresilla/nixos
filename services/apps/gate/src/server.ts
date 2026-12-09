import { randomBytes } from "node:crypto";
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
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  sanitizeDispositionFilename,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import { FixtureGateBackend, LiveGateBackend, type GateBackend } from "./backend";
import { ADMINS_ONLY, type ConsentMode, type DeviceFilter, type IssuedSecretResult, type PostureEnforcement } from "./types";
import {
  buildHostsExport,
  buildSshExport,
  renderDeviceDetailPage,
  renderDevicesPage,
  renderEdgesPage,
  renderExposePage,
  renderManagedMeshPage,
  renderMessagePage,
  renderOpsPage,
  renderOverviewPage,
  renderP2pIndexPage,
  renderP2pMeshPage,
  renderSecurityPage,
  renderTopologyPage,
  type ViewContext,
} from "./views";

export interface GateAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: GateBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function textDownload(content: string, filename: string, contentType = "text/plain; charset=utf-8"): Response {
  return new Response(content, {
    status: 200,
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${sanitizeDispositionFilename(filename, "download.txt")}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

function safeBack(raw: string | undefined, fallback: string): string {
  return safeRedirectPath(raw, fallback);
}

function redirectTo(path: string, flash = "", issuedId = ""): Response {
  const target = safeRedirectPath(path, "/");
  const qs = new URLSearchParams();
  if (flash) qs.set("msg", flash);
  if (issuedId) qs.set("issued", issuedId);
  const sep = target.includes("?") ? "&" : "?";
  const location = qs.toString() ? `${target}${sep}${qs.toString()}` : target;
  return new Response(null, {
    status: 303,
    headers: {
      location,
      "x-frame-options": "DENY",
      "cache-control": "no-store",
    },
  });
}

async function readForm(req: Request): Promise<Record<string, string>> {
  const text = await readBoundedText(req, 16_384);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v.trim();
  return out;
}

function splitCsv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseDeviceFilter(raw: string | null): DeviceFilter {
  if (raw === "online" || raw === "offline" || raw === "pending" || raw === "suspended") return raw;
  return "all";
}

function parseModeFilter(raw: string | null): "all" | "central" | "p2p" {
  if (raw === "central" || raw === "p2p") return raw;
  return "all";
}

function parseConsent(raw: string | undefined): ConsentMode {
  if (raw === "auto_accept" || raw === "deny") return raw;
  return "prompt";
}

function parseEnforcement(raw: string | undefined): PostureEnforcement {
  if (raw === "monitor" || raw === "enforce") return raw;
  return "warn";
}

export function createGateApp(deps: GateAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("gate-ui");
  const issuedStore = new Map<string, { value: IssuedSecretResult; user: string; expiresAt: number }>();

  function storeIssued(value: IssuedSecretResult, user: string): string {
    const now = Date.now();
    for (const [k, entry] of issuedStore) {
      if (entry.expiresAt < now) issuedStore.delete(k);
    }
    const id = randomBytes(12).toString("hex");
    issuedStore.set(id, { value, user, expiresAt: now + 120_000 });
    return id;
  }

  function consumeIssued(id: string | null, user: string | null): IssuedSecretResult | null {
    if (!id || !user) return null;
    const entry = issuedStore.get(id);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      issuedStore.delete(id);
      return null;
    }
    if (entry.user !== user) return null;
    issuedStore.delete(id);
    return entry.value;
  }

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "gate_admin");
      const expectedOrigin = deps.origin ?? url.origin;
      const secure = expectedOrigin.startsWith("https:");
      const flash = url.searchParams.get("msg") ?? "";
      const csrfState = admin ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
      const stashIssued = (value: IssuedSecretResult): string => storeIssued(value, identity.user || "");
      const ctx: ViewContext = {
        assets: deps.assets,
        identity,
        csrfToken: csrfState.token,
        here: url.pathname + url.search,
        flash,
        issued: admin ? consumeIssued(url.searchParams.get("issued"), identity.user) : null,
      };

      if (req.method === "GET") {
        if (!admin) {
          return secureHtmlResponse(renderMessagePage(ctx, "sign in", ADMINS_ONLY), 403);
        }

        const path = url.pathname.replace(/\/+$/, "") || "/";
        const snap = await deps.backend.snapshot(req.signal);

        if (path === "/") {
          const q = (url.searchParams.get("q") ?? "").trim();
          const mode = parseModeFilter(url.searchParams.get("mode"));
          return secureHtmlResponse(renderOverviewPage(ctx, snap, { q, mode }), 200, csrfState.setCookie);
        }

        const managedMatch = /^\/-\/mesh\/([^/]+)(?:\/(routes|connect|policies|settings))?$/.exec(path);
        if (managedMatch) {
          const id = safeDecodeSegment(managedMatch[1]!);
          const tab = (managedMatch[2] as "routes" | "connect" | "policies" | "settings" | undefined) ?? "devices";
          const net = snap.networks.find((n) => n.id === id || n.name === id);
          if (!net) return secureHtmlResponse(renderMessagePage(ctx, "not found", "Managed network not found."), 404, csrfState.setCookie);
          return secureHtmlResponse(renderManagedMeshPage(ctx, snap, net, tab), 200, csrfState.setCookie);
        }

        const p2pMatch = /^\/-\/p2p\/([^/]+)(?:\/(invites|firewall|upgrade))?$/.exec(path);
        if (p2pMatch) {
          const name = safeDecodeSegment(p2pMatch[1]!);
          const tab = (p2pMatch[2] as "invites" | "firewall" | "upgrade" | undefined) ?? "peers";
          const mesh = snap.direct_meshes.find((m) => m.name === name || m.id === name);
          if (!mesh) return secureHtmlResponse(renderMessagePage(ctx, "not found", "Direct P2P mesh not found."), 404, csrfState.setCookie);
          return secureHtmlResponse(renderP2pMeshPage(ctx, snap, mesh, tab), 200, csrfState.setCookie);
        }

        if (path === "/p2p") {
          return secureHtmlResponse(renderP2pIndexPage(ctx, snap), 200, csrfState.setCookie);
        }

        if (path === "/devices") {
          const q = (url.searchParams.get("q") ?? "").trim();
          const status = parseDeviceFilter(url.searchParams.get("status"));
          const network = (url.searchParams.get("network") ?? "").trim();
          return secureHtmlResponse(renderDevicesPage(ctx, snap, { q, status, network }), 200, csrfState.setCookie);
        }
        if (path.startsWith("/devices/")) {
          const id = safeDecodeSegment(path.slice("/devices/".length));
          const dev = snap.devices.find((d) => d.endpoint_id === id);
          if (!dev) return secureHtmlResponse(renderMessagePage(ctx, "not found", "Device not found."), 404, csrfState.setCookie);
          return secureHtmlResponse(renderDeviceDetailPage(ctx, snap, dev), 200, csrfState.setCookie);
        }

        const exposeMatch = /^\/expose(?:\/(serves|ssh|transfers))?$/.exec(path);
        if (exposeMatch) {
          const tab = (exposeMatch[1] as "serves" | "ssh" | "transfers" | undefined) ?? "tunnels";
          return secureHtmlResponse(renderExposePage(ctx, snap, tab), 200, csrfState.setCookie);
        }

        const edgesMatch = /^\/edges(?:\/(domains|relays))?$/.exec(path);
        if (edgesMatch) {
          const tab = (edgesMatch[1] as "domains" | "relays" | undefined) ?? "edges";
          return secureHtmlResponse(renderEdgesPage(ctx, snap, tab), 200, csrfState.setCookie);
        }

        const secMatch = /^\/security(?:\/(posture|tags))?$/.exec(path);
        if (secMatch) {
          const tab = (secMatch[1] as "posture" | "tags" | undefined) ?? "access";
          const simSrc = url.searchParams.get("sim_src");
          const simDst = url.searchParams.get("sim_dst");
          const sim =
            simSrc && simDst
              ? {
                  src: simSrc,
                  dst: simDst,
                  protocol: url.searchParams.get("sim_proto") || "tcp",
                  port: Number(url.searchParams.get("sim_port") || 443),
                }
              : null;
          return secureHtmlResponse(renderSecurityPage(ctx, snap, tab, sim), 200, csrfState.setCookie);
        }

        if (path === "/topology") {
          return secureHtmlResponse(renderTopologyPage(ctx, snap), 200, csrfState.setCookie);
        }

        const opsMatch = /^\/ops(?:\/(users|keys|logs))?$/.exec(path);
        if (opsMatch) {
          const tab = (opsMatch[1] as "users" | "keys" | "logs" | undefined) ?? "system";
          const logQuery = (url.searchParams.get("q") ?? "").trim();
          return secureHtmlResponse(renderOpsPage(ctx, snap, tab, logQuery), 200, csrfState.setCookie);
        }

        if (path === "/policies") {
          return redirectTo("/security");
        }
        if (path === "/api/snapshot") {
          return jsonResponse(snap);
        }
        if (path === "/export/snapshot.json") {
          return textDownload(JSON.stringify(snap, null, 2), "warp-snapshot.json", "application/json; charset=utf-8");
        }
        if (path === "/export/hosts") {
          return textDownload(buildHostsExport(snap), "warp-hosts.txt");
        }
        if (path === "/export/ssh-config") {
          return textDownload(buildSshExport(snap), "warp-ssh-config");
        }
        return secureHtmlResponse(renderMessagePage(ctx, "not found", "Page not found."), 404, csrfState.setCookie);
      }

      if (req.method === "POST") {
        if (!admin) return secureHtmlResponse(renderMessagePage(ctx, "forbidden", ADMINS_ONLY), 403);
        if (!checkSameOrigin(req, expectedOrigin)) {
          return secureHtmlResponse(renderMessagePage(ctx, "forbidden", "Cross-origin POST rejected."), 403);
        }
        const form = await readForm(req);
        if (!csrf.verify(req, identity.user, form.csrf ?? "", secure)) {
          return secureHtmlResponse(renderMessagePage(ctx, "forbidden", "Invalid CSRF token."), 403);
        }

        const logAudit = (action: string, extra: Record<string, unknown> = {}) =>
          audit({ service: "gate", user: identity.user ?? "anon", action, ...extra });

        const path = url.pathname.replace(/\/+$/, "") || "/";
        try {
          // Organizations & Networks
          if (path === "/orgs/create") {
            const org = await deps.backend.createOrg(form.name ?? "", form.slug ?? "", form.quick_enroll === "1", req.signal);
            logAudit("org.create", { slug: org.slug });
            return redirectTo("/ops", `Created organization ${org.slug}`);
          }
          const orgDel = /^\/orgs\/([^/]+)\/delete$/.exec(path);
          if (orgDel) {
            const id = safeDecodeSegment(orgDel[1]!);
            await deps.backend.deleteOrg(id, req.signal);
            logAudit("org.delete", { id });
            return redirectTo("/ops", `Deleted organization ${id}`);
          }

          if (path === "/networks/create") {
            const net = await deps.backend.createManagedNetwork(
              form.org ?? "",
              form.name ?? "",
              form.cidr ?? "",
              Number(form.mtu || 1280),
              form.default_action === "deny" ? "deny" : "allow",
              req.signal,
            );
            logAudit("network.create", { name: net.name, cidr: net.cidr });
            return redirectTo(`/-/mesh/${encodeURIComponent(net.id)}`, `Created managed mesh ${net.name} (${net.cidr})`);
          }
          const netDel = /^\/networks\/([^/]+)\/delete$/.exec(path);
          if (netDel) {
            const id = safeDecodeSegment(netDel[1]!);
            await deps.backend.deleteManagedNetwork(id, req.signal);
            logAudit("network.delete", { id });
            return redirectTo("/", "Deleted managed network");
          }

          // Enrollment Tokens
          if (path === "/tokens/create") {
            const issued = await deps.backend.createEnrollmentToken(
              form.network_id ?? "",
              Number(form.ttl_minutes || 60),
              splitCsv(form.tags),
              req.signal,
            );
            logAudit("token.create", { network_id: form.network_id });
            return redirectTo(safeBack(form.back, "/devices"), "Enrollment token minted", stashIssued(issued));
          }
          const tokRev = /^\/tokens\/([^/]+)\/revoke$/.exec(path);
          if (tokRev) {
            const hash = safeDecodeSegment(tokRev[1]!);
            await deps.backend.revokeEnrollmentToken(hash, req.signal);
            logAudit("token.revoke", { hash: hash.slice(0, 12) });
            return redirectTo(safeBack(form.back, "/devices"), "Revoked enrollment token");
          }

          // Devices: status, tags, labels, exit node, send consent
          const devAct = /^\/devices\/([^/]+)\/(approve|suspend|delete)$/.exec(path);
          if (devAct) {
            const id = safeDecodeSegment(devAct[1]!);
            const action = devAct[2]!;
            if (action === "approve") await deps.backend.approveDevice(id, req.signal);
            else if (action === "suspend") await deps.backend.suspendDevice(id, req.signal);
            else await deps.backend.deleteDevice(id, req.signal);
            logAudit(`device.${action}`, { endpoint_id: id.slice(0, 12) });
            return redirectTo(action === "delete" ? "/devices" : safeBack(form.back, "/devices"), `Device ${action}d`);
          }
          const devTag = /^\/devices\/([^/]+)\/tags\/(add|remove)$/.exec(path);
          if (devTag) {
            const id = safeDecodeSegment(devTag[1]!);
            if (devTag[2] === "add") await deps.backend.addDeviceTag(id, form.tag ?? "", req.signal);
            else await deps.backend.removeDeviceTag(id, form.tag ?? "", req.signal);
            logAudit(`device.tag.${devTag[2]}`, { endpoint_id: id.slice(0, 12), tag: form.tag });
            return redirectTo(safeBack(form.back, `/devices/${encodeURIComponent(id)}`), `Updated device tags`);
          }
          const devLabel = /^\/devices\/([^/]+)\/labels\/(set|delete)$/.exec(path);
          if (devLabel) {
            const id = safeDecodeSegment(devLabel[1]!);
            if (devLabel[2] === "set") await deps.backend.setDeviceLabel(id, form.key ?? "", form.value ?? "", req.signal);
            else await deps.backend.deleteDeviceLabel(id, form.key ?? "", req.signal);
            logAudit(`device.label.${devLabel[2]}`, { endpoint_id: id.slice(0, 12), key: form.key });
            return redirectTo(safeBack(form.back, `/devices/${encodeURIComponent(id)}`), `Updated device labels`);
          }
          const devExit = /^\/devices\/([^/]+)\/exit-node$/.exec(path);
          if (devExit) {
            const id = safeDecodeSegment(devExit[1]!);
            const enabled = form.enabled === "1";
            await deps.backend.setExitNode(id, enabled, req.signal);
            logAudit("device.exit_node", { endpoint_id: id.slice(0, 12), enabled });
            return redirectTo(safeBack(form.back, `/devices/${encodeURIComponent(id)}`), `Exit node ${enabled ? "enabled" : "disabled"}`);
          }
          const devConsent = /^\/devices\/([^/]+)\/consent$/.exec(path);
          if (devConsent) {
            const id = safeDecodeSegment(devConsent[1]!);
            const mode = parseConsent(form.mode);
            await deps.backend.setSendConsent(id, mode, req.signal);
            logAudit("device.send_consent", { endpoint_id: id.slice(0, 12), mode });
            return redirectTo(safeBack(form.back, `/devices/${encodeURIComponent(id)}`), `Send consent set to ${mode}`);
          }

          // Routes (Subnet & Hostname/DNS)
          if (path === "/routes/subnet/add") {
            const r = await deps.backend.addSubnetRoute(
              form.network_id ?? "",
              form.endpoint_id ?? "",
              form.cidr ?? "",
              form.description ?? "",
              req.signal,
            );
            logAudit("route.subnet.add", { cidr: r.cidr });
            return redirectTo(safeBack(form.back, "/"), `Added subnet route ${r.cidr}`);
          }
          const subDel = /^\/routes\/subnet\/([^/]+)\/delete$/.exec(path);
          if (subDel) {
            const id = safeDecodeSegment(subDel[1]!);
            await deps.backend.deleteSubnetRoute(id, req.signal);
            logAudit("route.subnet.delete", { id });
            return redirectTo(safeBack(form.back, "/"), "Deleted subnet route");
          }
          if (path === "/routes/hostname/add") {
            const r = await deps.backend.addHostnameRoute(
              form.network_id ?? "",
              form.endpoint_id ?? "",
              form.hostname ?? "",
              form.target_ip ?? "",
              req.signal,
            );
            logAudit("route.hostname.add", { hostname: r.hostname });
            return redirectTo(safeBack(form.back, "/"), `Added hostname route ${r.hostname}`);
          }
          const hostDel = /^\/routes\/hostname\/([^/]+)\/delete$/.exec(path);
          if (hostDel) {
            const id = safeDecodeSegment(hostDel[1]!);
            await deps.backend.deleteHostnameRoute(id, req.signal);
            logAudit("route.hostname.delete", { id });
            return redirectTo(safeBack(form.back, "/"), "Deleted hostname route");
          }

          // Expose: Tunnels, Proxy Rules, Serves, SSH, Transfers
          if (path === "/tunnels/create") {
            const tun = await deps.backend.createTunnel(
              form.endpoint_id ?? "",
              Number(form.local_port || 8080),
              form.protocol === "tcp" ? "tcp" : "https",
              form.subdomain ?? "",
              form.edge_id || null,
              form.basic_auth_user || undefined,
              req.signal,
            );
            logAudit("tunnel.create", { host: tun.public_hostname });
            return redirectTo("/expose", `Opened tunnel ${tun.public_hostname}`);
          }
          const tunDel = /^\/tunnels\/([^/]+)\/delete$/.exec(path);
          if (tunDel) {
            const id = safeDecodeSegment(tunDel[1]!);
            await deps.backend.deleteTunnel(id, req.signal);
            logAudit("tunnel.delete", { id });
            return redirectTo(safeBack(form.back, "/expose"), "Stopped public tunnel");
          }
          if (path === "/tunnels/rules/add") {
            const r = await deps.backend.addTunnelRule(
              form.tunnel_id ?? "",
              form.kind === "port" ? "port" : "path",
              form.match_pattern ?? "",
              Number(form.target_port || 8080),
              form.strip_prefix === "1",
              req.signal,
            );
            logAudit("tunnel.rule.add", { pattern: r.match_pattern, target_port: r.target_port });
            return redirectTo("/expose", `Added proxy rule ${r.match_pattern}`);
          }
          const tunRuleDel = /^\/tunnels\/rules\/([^/]+)\/delete$/.exec(path);
          if (tunRuleDel) {
            const id = safeDecodeSegment(tunRuleDel[1]!);
            await deps.backend.deleteTunnelRule(id, req.signal);
            logAudit("tunnel.rule.delete", { id });
            return redirectTo("/expose", "Deleted proxy routing rule");
          }
          if (path === "/serves/create") {
            const access =
              form.access_mode === "all_peers" || form.access_mode === "machines" ? form.access_mode : "tags";
            const srv = await deps.backend.createServe(
              form.endpoint_id ?? "",
              Number(form.local_port || 3000),
              form.protocol === "tcp" ? "tcp" : "https",
              form.internal_hostname ?? "",
              access,
              splitCsv(form.allowed_tags),
              req.signal,
            );
            logAudit("serve.create", { host: srv.internal_hostname });
            return redirectTo("/expose/serves", `Shared private service ${srv.internal_hostname}`);
          }
          const srvDel = /^\/serves\/([^/]+)\/delete$/.exec(path);
          if (srvDel) {
            const id = safeDecodeSegment(srvDel[1]!);
            await deps.backend.deleteServe(id, req.signal);
            logAudit("serve.delete", { id });
            return redirectTo(safeBack(form.back, "/expose/serves"), "Stopped private serve");
          }
          const sshKill = /^\/ssh\/sessions\/([^/]+)\/kill$/.exec(path);
          if (sshKill) {
            const id = safeDecodeSegment(sshKill[1]!);
            await deps.backend.killSshSession(id, req.signal);
            logAudit("ssh.session.kill", { id });
            return redirectTo("/expose/ssh", "Terminated SSH session");
          }
          if (path === "/ssh/policies/add") {
            const pol = await deps.backend.addSshPolicy(
              form.org ?? "",
              form.name ?? "",
              form.src ?? "*",
              form.dst ?? "*",
              splitCsv(form.allowed_users),
              form.record_session === "1",
              form.action === "deny" ? "deny" : "allow",
              req.signal,
            );
            logAudit("ssh.policy.add", { name: pol.name });
            return redirectTo("/expose/ssh", `Added SSH policy ${pol.name}`);
          }
          const sshPolDel = /^\/ssh\/policies\/([^/]+)\/delete$/.exec(path);
          if (sshPolDel) {
            const id = safeDecodeSegment(sshPolDel[1]!);
            await deps.backend.deleteSshPolicy(id, req.signal);
            logAudit("ssh.policy.delete", { id });
            return redirectTo("/expose/ssh", "Deleted SSH policy");
          }
          const xferAct = /^\/transfers\/([^/]+)\/(accept|reject)$/.exec(path);
          if (xferAct) {
            const id = safeDecodeSegment(xferAct[1]!);
            const decision = xferAct[2] === "accept" ? "accept" : "reject";
            await deps.backend.decideTransfer(id, decision, req.signal);
            logAudit(`transfer.${decision}`, { id });
            return redirectTo("/expose/transfers", `File transfer ${decision}ed`);
          }

          // Edges, Domains, Internal CA & Relays
          if (path === "/edges/create") {
            const issued = await deps.backend.createEdge(
              form.org ?? "",
              form.name ?? "",
              form.domain ?? "",
              form.region ?? "unknown",
              Number(form.capacity_limit || 100),
              Number(form.ttl_minutes || 60),
              req.signal,
            );
            logAudit("edge.create", { name: form.name, domain: form.domain });
            return redirectTo("/edges", `Created edge ${form.name}`, stashIssued(issued));
          }
          const edgeTok = /^\/edges\/([^/]+)\/token$/.exec(path);
          if (edgeTok) {
            const id = safeDecodeSegment(edgeTok[1]!);
            const issued = await deps.backend.mintEdgeToken(id, Number(form.ttl_minutes || 60), req.signal);
            logAudit("edge.token", { id });
            return redirectTo("/edges", "Minted edge registration token", stashIssued(issued));
          }
          const edgeDel = /^\/edges\/([^/]+)\/delete$/.exec(path);
          if (edgeDel) {
            const id = safeDecodeSegment(edgeDel[1]!);
            await deps.backend.deleteEdge(id, req.signal);
            logAudit("edge.delete", { id });
            return redirectTo("/edges", "Deleted edge");
          }
          if (path === "/domains/add") {
            const tlsMode =
              form.tls_mode === "acme_http01" || form.tls_mode === "internal_ca" ? form.tls_mode : "wildcard_cert";
            const dom = await deps.backend.addDomain(form.org ?? "", form.domain ?? "", form.edge_id || null, tlsMode, req.signal);
            logAudit("domain.add", { domain: dom.domain });
            return redirectTo("/edges/domains", `Added custom domain ${dom.domain}`);
          }
          const domDel = /^\/domains\/([^/]+)\/delete$/.exec(path);
          if (domDel) {
            const id = safeDecodeSegment(domDel[1]!);
            await deps.backend.deleteDomain(id, req.signal);
            logAudit("domain.delete", { id });
            return redirectTo("/edges/domains", "Deleted domain");
          }
          if (path === "/ca/rotate") {
            const ca = await deps.backend.rotateInternalCa(form.org ?? "", req.signal);
            logAudit("ca.rotate", { fingerprint: ca.fingerprint });
            return redirectTo("/edges/domains", `Rotated Internal CA (${ca.fingerprint})`);
          }
          if (path === "/relays/create") {
            const issued = await deps.backend.createRelay(
              form.org || null,
              form.name ?? "",
              form.url ?? "",
              form.region ?? "unknown",
              Number(form.ttl_minutes || 60),
              req.signal,
            );
            logAudit("relay.create", { name: form.name });
            return redirectTo("/edges/relays", `Created relay ${form.name}`, stashIssued(issued));
          }
          const relayTok = /^\/relays\/([^/]+)\/token$/.exec(path);
          if (relayTok) {
            const id = safeDecodeSegment(relayTok[1]!);
            const issued = await deps.backend.mintRelayToken(id, Number(form.ttl_minutes || 60), req.signal);
            logAudit("relay.token", { id });
            return redirectTo("/edges/relays", "Minted relay registration token", stashIssued(issued));
          }
          const relayDel = /^\/relays\/([^/]+)\/delete$/.exec(path);
          if (relayDel) {
            const id = safeDecodeSegment(relayDel[1]!);
            await deps.backend.deleteRelay(id, req.signal);
            logAudit("relay.delete", { id });
            return redirectTo("/edges/relays", "Deleted relay");
          }

          // Security: Policies, Posture, Tags, Node Groups
          if (path === "/policies/add") {
            const rule = await deps.backend.addPolicyRule(
              form.org ?? "",
              form.network_id || null,
              form.name ?? "",
              form.action === "deny" ? "deny" : "allow",
              form.src ?? "*",
              form.dst ?? "*",
              form.protocol ?? "any",
              form.ports ?? "*",
              Number(form.priority || 200),
              req.signal,
            );
            logAudit("policy.add", { name: rule.name });
            return redirectTo(safeBack(form.back, "/security"), `Added policy rule ${rule.name}`);
          }
          const polDel = /^\/policies\/([^/]+)\/delete$/.exec(path);
          if (polDel) {
            const id = safeDecodeSegment(polDel[1]!);
            await deps.backend.deletePolicyRule(id, req.signal);
            logAudit("policy.delete", { id });
            return redirectTo(safeBack(form.back, "/security"), "Deleted policy rule");
          }
          if (path === "/posture/add") {
            const def = await deps.backend.addPostureDefinition(
              form.org ?? "",
              form.network_id || null,
              form.name ?? "",
              form.expression ?? "",
              parseEnforcement(form.enforcement),
              form.remediation ?? "",
              req.signal,
            );
            logAudit("posture.add", { name: def.name });
            return redirectTo("/security/posture", `Added posture check ${def.name}`);
          }
          const posDel = /^\/posture\/([^/]+)\/delete$/.exec(path);
          if (posDel) {
            const id = safeDecodeSegment(posDel[1]!);
            await deps.backend.deletePostureDefinition(id, req.signal);
            logAudit("posture.delete", { id });
            return redirectTo("/security/posture", "Deleted posture check");
          }
          if (path === "/posture/enforcement") {
            const mode = parseEnforcement(form.mode);
            await deps.backend.setPostureEnforcement(mode, req.signal);
            logAudit("posture.enforcement", { mode });
            return redirectTo("/security/posture", `Posture enforcement set to ${mode}`);
          }
          if (path === "/tags/add") {
            const tag = await deps.backend.addTagDefinition(
              form.org ?? "",
              form.name ?? "",
              form.description ?? "",
              form.auto_approve === "1",
              req.signal,
            );
            logAudit("tag.add", { name: tag.name });
            return redirectTo("/security/tags", `Created tag tag:${tag.name}`);
          }
          const tagDel = /^\/tags\/([^/]+)\/delete$/.exec(path);
          if (tagDel) {
            const id = safeDecodeSegment(tagDel[1]!);
            await deps.backend.deleteTagDefinition(id, req.signal);
            logAudit("tag.delete", { id });
            return redirectTo("/security/tags", "Deleted tag definition");
          }
          if (path === "/groups/add") {
            const snap = await deps.backend.snapshot(req.signal);
            const rawMembers = splitCsv(form.members);
            const endpointIds = rawMembers
              .map((ref) => {
                const match = snap.devices.find(
                  (d) => d.endpoint_id === ref || d.name.toLowerCase() === ref.toLowerCase(),
                );
                return match?.endpoint_id ?? ref;
              })
              .filter(Boolean);
            const grp = await deps.backend.addNodeGroup(
              form.org ?? "",
              form.name ?? "",
              form.description ?? "",
              endpointIds,
              req.signal,
            );
            logAudit("group.add", { name: grp.name });
            return redirectTo("/security/tags", `Created node group group:${grp.name}`);
          }
          const grpDel = /^\/groups\/([^/]+)\/delete$/.exec(path);
          if (grpDel) {
            const id = safeDecodeSegment(grpDel[1]!);
            await deps.backend.deleteNodeGroup(id, req.signal);
            logAudit("group.delete", { id });
            return redirectTo("/security/tags", "Deleted node group");
          }

          // Admin: Users, Roles, API Keys, Ops
          if (path === "/users/invite") {
            const u = await deps.backend.inviteUser(form.name ?? "", form.email ?? "", form.role || "operator", req.signal);
            logAudit("user.invite", { email: u.email, role: u.role });
            return redirectTo("/ops/users", `Invited ${u.email} as ${u.role}`);
          }
          const usrRole = /^\/users\/([^/]+)\/role$/.exec(path);
          if (usrRole) {
            const id = safeDecodeSegment(usrRole[1]!);
            await deps.backend.setUserRole(id, form.role || "viewer", req.signal);
            logAudit("user.role", { id, role: form.role });
            return redirectTo("/ops/users", `Updated user role to ${form.role}`);
          }
          const usrDel = /^\/users\/([^/]+)\/delete$/.exec(path);
          if (usrDel) {
            const id = safeDecodeSegment(usrDel[1]!);
            await deps.backend.deleteUser(id, req.signal);
            logAudit("user.delete", { id });
            return redirectTo("/ops/users", "Removed user");
          }
          if (path === "/roles/add") {
            const role = await deps.backend.addRole(
              form.org ?? "",
              form.name ?? "",
              Number(form.position || 250),
              splitCsv(form.permissions),
              req.signal,
            );
            logAudit("role.add", { name: role.name });
            return redirectTo("/ops/users", `Created role ${role.name}`);
          }
          const roleDel = /^\/roles\/([^/]+)\/delete$/.exec(path);
          if (roleDel) {
            const id = safeDecodeSegment(roleDel[1]!);
            await deps.backend.deleteRole(id, req.signal);
            logAudit("role.delete", { id });
            return redirectTo("/ops/users", "Deleted role");
          }
          if (path === "/keys/create") {
            const issued = await deps.backend.createApiKey(
              form.org ?? "",
              form.name ?? "",
              splitCsv(form.scopes),
              Number(form.ttl_days || 90),
              req.signal,
            );
            logAudit("apikey.create", { name: form.name });
            return redirectTo("/ops/keys", `Created API key ${form.name}`, stashIssued(issued));
          }
          const keyRev = /^\/keys\/([^/]+)\/revoke$/.exec(path);
          if (keyRev) {
            const id = safeDecodeSegment(keyRev[1]!);
            await deps.backend.revokeApiKey(id, req.signal);
            logAudit("apikey.revoke", { id });
            return redirectTo("/ops/keys", "Revoked API key");
          }
          if (path === "/ops/migrate") {
            const res = await deps.backend.runMigrations(req.signal);
            logAudit("ops.migrate", { applied: res.applied.length, total: res.total });
            return redirectTo("/ops", `Migrations complete: ${res.applied.length} applied, ${res.skipped.length} skipped`);
          }
          if (path === "/ops/gen-key") {
            const issued = await deps.backend.generateKeys(req.signal);
            logAudit("ops.gen-key");
            return redirectTo("/ops", "Generated new deployment secrets", stashIssued(issued));
          }
          if (path === "/ops/audit-verify") {
            const res = await deps.backend.verifyAudit(form.org ?? "", req.signal);
            logAudit("ops.audit-verify", { org: res.org, ok: res.ok });
            return redirectTo(
              safeBack(form.back, "/ops"),
              res.ok ? `Audit chain verified for ${res.org} (${res.events_verified} events)` : `Audit chain failed: ${res.error ?? "broken"}`,
            );
          }

          // Direct P2P Mesh
          if (path === "/p2p/create") {
            const mesh = await deps.backend.createP2pMesh(
              form.name ?? "",
              form.cidr ?? "",
              form.open === "1",
              form.hostname || undefined,
              req.signal,
            );
            logAudit("p2p.create", { name: mesh.name, cidr: mesh.cidr });
            const firstInvite = mesh.invites[0];
            const issuedId = firstInvite
              ? stashIssued({
                  kind: "p2p_invite",
                  label: `Direct P2P mesh ${mesh.name} created (${mesh.cidr})`,
                  token: firstInvite.code,
                  command: `sudo warp join ${firstInvite.code}`,
                  expires_at: firstInvite.expires_at,
                })
              : "";
            return redirectTo(`/-/p2p/${encodeURIComponent(mesh.name)}`, `Created Direct P2P mesh ${mesh.name}`, issuedId);
          }
          if (path === "/p2p/join") {
            const mesh = await deps.backend.joinP2pMesh(form.invite_code ?? "", form.hostname || undefined, req.signal);
            logAudit("p2p.join", { name: mesh.name });
            return redirectTo(`/-/p2p/${encodeURIComponent(mesh.name)}`, `Joined Direct P2P mesh ${mesh.name}`);
          }
          const p2pInvite = /^\/p2p\/([^/]+)\/invite$/.exec(path);
          if (p2pInvite) {
            const name = safeDecodeSegment(p2pInvite[1]!);
            const issued = await deps.backend.mintP2pInvite(
              name,
              form.expires || "24h",
              form.reusable === "1",
              form.require_approval === "1",
              req.signal,
            );
            logAudit("p2p.invite", { network: name });
            return redirectTo(`/-/p2p/${encodeURIComponent(name)}/invites`, `Generated invite for ${name}`, stashIssued(issued));
          }
          const p2pDecision = /^\/p2p\/([^/]+)\/(accept|deny|kick)$/.exec(path);
          if (p2pDecision) {
            const name = safeDecodeSegment(p2pDecision[1]!);
            const action = p2pDecision[2]!;
            const peerId = form.peer_id ?? "";
            if (action === "accept") await deps.backend.acceptP2pRequest(name, peerId, req.signal);
            else if (action === "deny") await deps.backend.denyP2pRequest(name, peerId, req.signal);
            else await deps.backend.kickP2pPeer(name, peerId, req.signal);
            logAudit(`p2p.${action}`, { network: name, peer_id: peerId.slice(0, 12) });
            return redirectTo(`/-/p2p/${encodeURIComponent(name)}`, `P2P peer ${action}ed on ${name}`);
          }
          const p2pFwAdd = /^\/p2p\/([^/]+)\/firewall\/add$/.exec(path);
          if (p2pFwAdd) {
            const name = safeDecodeSegment(p2pFwAdd[1]!);
            const dir = form.direction === "outbound" ? "outbound" : "inbound";
            const action = form.action === "deny" ? "deny" : "allow";
            const proto =
              form.protocol === "udp" || form.protocol === "icmp" || form.protocol === "any" ? form.protocol : "tcp";
            await deps.backend.addP2pFirewallRule(name, dir, action, proto, form.ports ?? "*", form.peer ?? "*", req.signal);
            logAudit("p2p.firewall.add", { network: name, dir, ruleAction: action, proto });
            return redirectTo(`/-/p2p/${encodeURIComponent(name)}/firewall`, `Added P2P firewall rule on ${name}`);
          }
          const p2pFwRm = /^\/p2p\/([^/]+)\/firewall\/remove$/.exec(path);
          if (p2pFwRm) {
            const name = safeDecodeSegment(p2pFwRm[1]!);
            await deps.backend.removeP2pFirewallRule(name, Number(form.index ?? 0), req.signal);
            logAudit("p2p.firewall.remove", { network: name });
            return redirectTo(`/-/p2p/${encodeURIComponent(name)}/firewall`, `Removed P2P firewall rule on ${name}`);
          }
          const p2pUpgrade = /^\/p2p\/([^/]+)\/upgrade$/.exec(path);
          if (p2pUpgrade) {
            const name = safeDecodeSegment(p2pUpgrade[1]!);
            const issued = await deps.backend.upgradeP2pToManaged(name, form.target_network_id ?? "", req.signal);
            logAudit("p2p.upgrade", { network: name });
            return redirectTo("/", `Upgraded ${name} to Central Managed Mesh`, stashIssued(issued));
          }
          const p2pLeave = /^\/p2p\/([^/]+)\/leave$/.exec(path);
          if (p2pLeave) {
            const name = safeDecodeSegment(p2pLeave[1]!);
            await deps.backend.leaveP2pMesh(name, req.signal);
            logAudit("p2p.leave", { network: name });
            return redirectTo("/", `Left P2P mesh ${name}`);
          }

          return secureHtmlResponse(renderMessagePage(ctx, "not found", "Unknown action."), 404);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const back = safeBack(
            form.back,
            path.startsWith("/p2p")
              ? "/p2p"
              : path.startsWith("/tunnels") || path.startsWith("/serves") || path.startsWith("/ssh") || path.startsWith("/transfers")
                ? "/expose"
                : path.startsWith("/edges") || path.startsWith("/domains") || path.startsWith("/ca") || path.startsWith("/relays")
                  ? "/edges"
                  : path.startsWith("/policies") || path.startsWith("/posture") || path.startsWith("/tags") || path.startsWith("/groups")
                    ? "/security"
                    : path.startsWith("/devices") || path.startsWith("/tokens")
                      ? "/devices"
                      : path.startsWith("/ops") || path.startsWith("/orgs") || path.startsWith("/users") || path.startsWith("/roles") || path.startsWith("/keys")
                        ? "/ops"
                        : "/",
          );
          return redirectTo(back, `Error: ${msg}`);
        }
      }

      return secureHtmlResponse(renderMessagePage(ctx, "method not allowed", "Method not allowed."), 405);
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
  const config = loadBaseConfig("gate", DEFAULT_PORT, fixturesDir);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: GateBackend =
    config.mode === "live" ? new LiveGateBackend() : new FixtureGateBackend(config.fixturesDir);
  const handler = createGateApp({
    config,
    assets,
    backend,
    origin: process.env.CONTROL_PLANE_URL || process.env.GATE_ORIGIN || undefined,
  });
  serveWebApp(config, handler);
}
