import { isIP } from "node:net";
import gateCss from "./gate.css" with { type: "text" };
import {
  band,
  box,
  btn,
  dot,
  escapeHtml,
  icon,
  pill,
  renderPage,
  reveal,
  section,
  table,
  type Identity,
  type NavLink,
  type SiteUiAssets,
  type State,
  type TabItem,
} from "../../../lib";
import {
  cidrUsableHosts,
  fmtBytes,
  shortId,
  simulatePolicy,
  type DeviceFilter,
  type DirectMesh,
  type IssuedSecretResult,
  type WarpDevice,
  type WarpEdge,
  type WarpNetwork,
  type WarpSnapshot,
} from "./types";

export interface ViewContext {
  assets: SiteUiAssets;
  identity: Identity;
  csrfToken: string;
  here: string;
  flash?: string;
  issued?: IssuedSecretResult | null;
}

export interface PolicySimQuery {
  src: string;
  dst: string;
  protocol: string;
  port: number;
}

const NAV: readonly NavLink[] = [
  ["meshes", "/", "Meshes"],
  ["devices", "/devices", "Devices"],
  ["expose", "/expose", "Expose"],
  ["edges", "/edges", "Edges"],
  ["security", "/security", "Security"],
  ["topology", "/topology", "Topology"],
];

function csrfField(token: string): string {
  return `<input type=hidden name=csrf value="${escapeHtml(token)}">`;
}

function copyBlock(assets: SiteUiAssets, id: string, code: string): string {
  return `<div class=cmd><button type=button class=iconbtn title=copy data-copy="${escapeHtml(id)}">${icon(assets, "copy")}</button><pre id="${escapeHtml(id)}">${escapeHtml(code)}</pre></div>`;
}

function menu(...items: string[]): string {
  return `<details class=menu><summary>Manage</summary><div>${items.join("")}</div></details>`;
}

function fmtWhen(iso: string | null): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "—";
}

function layout(
  ctx: ViewContext,
  opts: {
    title: string;
    active: string;
    bandHtml: string;
    body: string;
  },
): string {
  const flashHtml = ctx.flash ? `<div class=flash>${escapeHtml(ctx.flash)}</div>` : "";
  const issuedHtml = renderIssuedBanner(ctx.assets, ctx.issued);
  return renderPage(ctx.assets, {
    site: "warp",
    title: opts.title,
    body: `${opts.bandHtml}${flashHtml}${issuedHtml}${opts.body}`,
    links: NAV,
    active: opts.active,
    user: ctx.identity.user,
    here: ctx.here,
    extraCss: gateCss,
    accountMenuItems: ctx.identity.user ? [["/ops", "Admin", "settings"]] : undefined,
    signIn: !ctx.identity.user,
  });
}

function renderIssuedBanner(assets: SiteUiAssets, issued?: IssuedSecretResult | null): string {
  if (!issued) return "";
  const expiry = issued.expires_at ? `<span class=mute>expires ${escapeHtml(fmtWhen(issued.expires_at))}</span>` : "";
  const details = issued.details
    ? `<dl class=kv>${Object.entries(issued.details)
        .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd><code>${escapeHtml(v)}</code></dd>`)
        .join("")}</dl>`
    : "";
  return (
    `<div class=token-banner>` +
    `<div class=tb-head><b>${dot("ok")}${escapeHtml(issued.label)}</b>${expiry}</div>` +
    details +
    copyBlock(assets, "issued-cmd", issued.command) +
    `</div>`
  );
}

function edgePill(status: WarpEdge["status"]): string {
  if (status === "healthy") return pill("ok", "healthy");
  if (status === "pending" || status === "degraded") return pill("warn", status);
  return pill("fail", status);
}

function devicePill(d: WarpDevice): string {
  if (d.membership_status === "pending") return pill("warn", "pending");
  if (d.membership_status === "suspended") return pill("fail", "suspended");
  if (d.agent_connected) return pill("ok", "online");
  return pill("none", "offline");
}

function pathPill(path?: string, latencyMs?: number | null): string {
  const lat = typeof latencyMs === "number" ? ` ${latencyMs.toFixed(1)}ms` : "";
  if (path === "direct") return pill("ok", `direct${lat}`);
  if (path === "relay") return pill("warn", `relay${lat}`);
  return '<span class=mute>—</span>';
}

function kpiStrip(snap: WarpSnapshot): string {
  const p2pPeers = snap.direct_meshes.reduce((acc, m) => acc + m.peers.length, 0);
  const p2pOnline = snap.direct_meshes.reduce((acc, m) => acc + m.peers.filter((p) => p.online).length, 0);
  const p2pPending = snap.direct_meshes.reduce((acc, m) => acc + m.pending_requests.length, 0);
  const devPct = snap.stats.devices_total ? Math.round((snap.stats.devices_online / snap.stats.devices_total) * 100) : 0;
  const p2pPct = p2pPeers ? Math.round((p2pOnline / p2pPeers) * 100) : 0;
  const activeServes = snap.serves.filter((s) => s.status === "active").length;
  const activeSsh = snap.ssh_sessions.filter((s) => s.status === "active").length;
  const compliantDevs = snap.posture_evaluations.filter((p) => p.compliant).length;
  const evalTotal = snap.posture_evaluations.length;
  const compPct = evalTotal ? Math.round((compliantDevs / evalTotal) * 100) : 100;

  return (
    `<div class=kpis>` +
    `<div class=kpi><span class=label>Central Managed</span><span class=val>${snap.stats.networks} ${pill("none", "central")}</span>` +
    `<div class="meter ok"><i style="width:${devPct}%"></i></div>` +
    `<span class=sub>${snap.stats.devices_online}/${snap.stats.devices_total} devices online · ${snap.subnet_routes.length + snap.hostname_routes.length} routes</span></div>` +
    `<div class=kpi><span class=label>Direct P2P</span><span class=val>${snap.direct_meshes.length} ${pill("ok", "p2p")}</span>` +
    `<div class="meter ok"><i style="width:${p2pPct}%"></i></div>` +
    `<span class=sub>${p2pOnline}/${p2pPeers} peers online${p2pPending ? ` · ${p2pPending} pending` : ""}</span></div>` +
    `<div class=kpi><span class=label>Expose &amp; Edges</span><span class=val>${snap.stats.tunnels_active} <span class=sub>tunnels · ${activeServes} serves</span></span>` +
    `<span class=sub>${snap.stats.edges_healthy}/${snap.stats.edges_total} edges · ${snap.domains.length} domains · ${activeSsh} SSH</span></div>` +
    `<div class=kpi><span class=label>Security &amp; Posture</span><span class=val>${compPct}% <span class=sub>compliant</span></span>` +
    `<div class="meter ${compPct === 100 ? "ok" : "warn"}"><i style="width:${compPct}%"></i></div>` +
    `<span class=sub>${snap.stats.policies} ACL · ${snap.posture_definitions.length} checks · ${snap.ops.posture_enforcement}</span></div>` +
    `</div>`
  );
}

export function renderMessagePage(ctx: ViewContext, title: string, message: string): string {
  const bandHtml = band(ctx.assets, title, "globe");
  return layout(ctx, {
    title,
    active: "meshes",
    bandHtml,
    body: `<div class=card><p>${escapeHtml(message)}</p></div>`,
  });
}

function newManagedMeshForm(ctx: ViewContext, snap: WarpSnapshot): string {
  const orgOpts = snap.organizations
    .map((o) => `<option value="${escapeHtml(o.slug)}">${escapeHtml(o.name)} (${escapeHtml(o.slug)})</option>`)
    .join("");
  return (
    `<form class=stack method=post action="/networks/create">${csrfField(ctx.csrfToken)}` +
    `<div class=fields>` +
    `<label>organization</label><select name=org required>${orgOpts}</select>` +
    `<label>name</label><input name=name required pattern="[a-z0-9][a-z0-9_-]{0,47}" placeholder="prod">` +
    `<label>IPv4 CIDR</label><input name=cidr required value="10.72.0.0/24" placeholder="10.72.0.0/24">` +
    `<label>MTU</label><input type=number name=mtu value="1280" min="576" max="9000">` +
    `</div>` +
    `<div class=options>` +
    `<label class=choice><input type=radio name=default_action value=allow checked> <b>Open mesh (allow)</b><span>enrolled devices can reach each other unless denied by policy</span></label>` +
    `<label class=choice><input type=radio name=default_action value=deny> <b>Zero-trust (deny)</b><span>traffic blocked by default until allowed by ACL rule</span></label>` +
    `</div>` +
    `<div class=actions><button>Create managed mesh</button></div></form>`
  );
}

function newP2pMeshForm(ctx: ViewContext): string {
  return (
    `<form class=stack method=post action="/p2p/create">${csrfField(ctx.csrfToken)}` +
    `<div class=fields>` +
    `<label>mesh name</label><input name=name required pattern="[a-z0-9][a-z0-9_-]{0,47}" placeholder="field-p2p">` +
    `<label>IPv4 CIDR</label><input name=cidr required value="10.88.1.0/24" placeholder="10.88.1.0/24">` +
    `<label>hostname</label><input name=hostname placeholder="hive">` +
    `</div>` +
    `<div class=options>` +
    `<label class=choice><input type=radio name=open value=0 checked> <b>Coordinator approval</b><span>invited peers wait in the approval queue before joining</span></label>` +
    `<label class=choice><input type=radio name=open value=1> <b>Open join</b><span>anyone with a valid invite code joins automatically</span></label>` +
    `</div>` +
    `<div class=actions><button>Create P2P mesh</button></div></form>`
  );
}

function joinP2pMeshForm(ctx: ViewContext): string {
  return (
    `<form class=stack method=post action="/p2p/join">${csrfField(ctx.csrfToken)}` +
    `<div class=fields>` +
    `<label>invite code</label><input name=invite_code required placeholder="warp-inv1-...">` +
    `<label>hostname</label><input name=hostname placeholder="optional local name">` +
    `</div>` +
    `<div class=actions><button>Join P2P mesh</button></div></form>`
  );
}

/* Home (/): unified Central Managed + Direct P2P Meshes dashboard. */
export function renderOverviewPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  filter: { q: string; mode: "all" | "central" | "p2p" } = { q: "", mode: "all" },
): string {
  const e = escapeHtml;
  const q = filter.q.trim().toLowerCase();
  const orgById = new Map(snap.organizations.map((o) => [o.id, o]));

  const pendingManaged = snap.devices.filter((d) => d.membership_status === "pending").length;
  const pendingP2p = snap.direct_meshes.reduce((n, m) => n + m.pending_requests.length, 0);
  const pendingTransfers = snap.transfers.filter((t) => t.status === "pending").length;
  const pendingTotal = pendingManaged + pendingP2p;
  const alertHtml =
    pendingTotal > 0 || pendingTransfers > 0
      ? `<div class=alert-banner><span>${dot("warn")}<b>${pendingTotal} pending approval(s)</b> (${pendingManaged} managed device, ${pendingP2p} P2P join request${pendingTransfers ? `, ${pendingTransfers} pending file transfer` : ""})</span>` +
        `<div class=inline-actions>` +
        (pendingManaged ? btn(ctx.assets, "/devices?status=pending", "Review devices", "", { small: true }) : "") +
        (pendingP2p ? btn(ctx.assets, "/p2p", "Review P2P", "", { small: true, ghost: true }) : "") +
        (pendingTransfers ? btn(ctx.assets, "/expose/transfers", "Review transfers", "", { small: true, ghost: true }) : "") +
        `</div></div>`
      : "";

  const managedShown =
    filter.mode === "p2p"
      ? []
      : snap.networks.filter(
          (n) => !q || `${n.name} ${n.cidr} ${orgById.get(n.organization_id)?.slug ?? ""}`.toLowerCase().includes(q),
        );
  const p2pShown =
    filter.mode === "central"
      ? []
      : snap.direct_meshes.filter((m) => !q || `${m.name} ${m.cidr} ${m.role}`.toLowerCase().includes(q));

  const toolbar =
    `<div class=toolbar>` +
    `<form method=get action="/" class=joined>` +
    `<input name=q value="${e(filter.q)}" placeholder="Filter meshes by name or CIDR…">` +
    (filter.mode !== "all" ? `<input type=hidden name=mode value="${e(filter.mode)}">` : "") +
    `<button class=ghost>${icon(ctx.assets, "search")}</button></form>` +
    reveal(ctx.assets, "New managed mesh", newManagedMeshForm(ctx, snap), { ico: "plus" }) +
    reveal(ctx.assets, "New P2P mesh", newP2pMeshForm(ctx), { ico: "plus", kind: "ghost" }) +
    reveal(ctx.assets, "Join P2P", joinP2pMeshForm(ctx), { ico: "pull", kind: "ghost" }) +
    `</div>`;

  const totalCount = snap.networks.length + snap.direct_meshes.length;
  const pills =
    `<div class=filter-pills>` +
    (
      [
        ["all", "All meshes", totalCount],
        ["central", "Central managed", snap.networks.length],
        ["p2p", "Direct P2P", snap.direct_meshes.length],
      ] as const
    )
      .map(([key, label, count]) => {
        const qs = new URLSearchParams();
        if (key !== "all") qs.set("mode", key);
        if (filter.q) qs.set("q", filter.q);
        const href = qs.toString() ? `/?${qs.toString()}` : "/";
        return `<a class="fpill${filter.mode === key ? " on" : ""}" href="${href}">${label} <b>${count}</b></a>`;
      })
      .join("") +
    `</div>`;

  const managedCards = managedShown.map((net) =>
    renderManagedCard(ctx, snap, net, orgById.get(net.organization_id)?.slug ?? net.organization_id),
  );
  const p2pCards = p2pShown.map((mesh) => renderP2pCard(ctx, mesh));
  const allCards = [...managedCards, ...p2pCards];
  const grid = allCards.length
    ? `<div class=mesh-grid>${allCards.join("")}</div>`
    : '<div class="card empty">No meshes match this filter.</div>';

  const bandHtml = band(ctx.assets, "Meshes", "globe", {
    summary: `<span>${snap.networks.length} central · ${snap.direct_meshes.length} P2P · ${e(snap.ops.control_url)}</span>`,
  });

  return layout(ctx, {
    title: "meshes",
    active: "meshes",
    bandHtml,
    body: alertHtml + kpiStrip(snap) + toolbar + pills + grid,
  });
}

function renderManagedCard(ctx: ViewContext, snap: WarpSnapshot, net: WarpNetwork, orgSlug: string): string {
  const e = escapeHtml;
  const devs = snap.devices.filter((d) => d.network_id === net.id);
  const online = devs.filter((d) => d.agent_connected).length;
  const tunnels = snap.tunnels.filter((t) => t.network_id === net.id && t.status === "active").length;
  const routes =
    snap.subnet_routes.filter((r) => r.network_id === net.id).length +
    snap.hostname_routes.filter((r) => r.network_id === net.id).length;
  const cap = cidrUsableHosts(net.cidr);
  const pct = cap ? Math.max(devs.length ? 3 : 0, Math.min(100, Math.round((devs.length / cap) * 100))) : 0;
  const href = `/-/mesh/${encodeURIComponent(net.id)}`;

  return (
    `<article class=mesh-card>` +
    `<div class=head><a class=name href="${href}">${e(net.name)}</a><div class=badges>${pill("none", "central")}${pill(net.default_action === "allow" ? "ok" : "warn", net.default_action)}</div></div>` +
    `<div class=meter title="${pct}% IPv4 used"><i style="width:${pct}%"></i></div>` +
    `<div class=stats>` +
    `<span><small>Devices</small><b>${online}/${devs.length}</b></span>` +
    `<span><small>Tunnels</small><b>${tunnels}</b></span>` +
    `<span><small>Routes</small><b>${routes}</b></span>` +
    `</div>` +
    `<div class=cidr-row><code>${e(net.cidr)}</code><span>MTU ${net.mtu} · ${e(orgSlug)} · v${net.version}</span></div>` +
    `<div class=card-actions><span>${devs.length}/${cap} IPv4 allocated</span><div>` +
    btn(ctx.assets, href, "Inspect", "overview", { small: true }) +
    btn(ctx.assets, `${href}/connect`, "Enroll", "key", { small: true, ghost: true }) +
    `</div></div>` +
    `</article>`
  );
}

function renderP2pCard(ctx: ViewContext, mesh: DirectMesh): string {
  const e = escapeHtml;
  const online = mesh.peers.filter((p) => p.online).length;
  const cap = cidrUsableHosts(mesh.cidr);
  const pct = cap ? Math.max(mesh.peers.length ? 3 : 0, Math.min(100, Math.round((mesh.peers.length / cap) * 100))) : 0;
  const href = `/-/p2p/${encodeURIComponent(mesh.name)}`;
  const pendingPill = mesh.pending_requests.length ? pill("warn", `${mesh.pending_requests.length} pending`) : "";

  return (
    `<article class=mesh-card>` +
    `<div class=head><a class=name href="${href}">${e(mesh.name)}</a><div class=badges>${pill("ok", `p2p · ${mesh.role}`)}${pendingPill}</div></div>` +
    `<div class="meter p2p" title="${pct}% IPv4 used"><i style="width:${pct}%"></i></div>` +
    `<div class=stats>` +
    `<span><small>Peers</small><b>${online}/${mesh.peers.length}</b></span>` +
    `<span><small>Invites</small><b>${mesh.invites.length}</b></span>` +
    `<span><small>Firewall</small><b>${mesh.firewall_rules.length}</b></span>` +
    `</div>` +
    `<div class=cidr-row><code>${e(mesh.cidr)}</code><span>local ${e(mesh.local_ip || "—")}</span></div>` +
    `<div class=card-actions><span>${mesh.open_join ? "open join" : "coordinator approval"}</span><div>` +
    btn(ctx.assets, href, "Manage", "overview", { small: true }) +
    btn(ctx.assets, `${href}/invites`, "Invite", "key", { small: true, ghost: true }) +
    `</div></div>` +
    `</article>`
  );
}

/* Central Managed Mesh Workspace (/-/mesh/:id[/:tab]) */
function managedWorkspaceBand(
  ctx: ViewContext,
  snap: WarpSnapshot,
  net: WarpNetwork,
  activeTab: "devices" | "routes" | "connect" | "policies" | "settings",
): string {
  const base = `/-/mesh/${encodeURIComponent(net.id)}`;
  const devs = snap.devices.filter((d) => d.network_id === net.id);
  const routeCount =
    snap.subnet_routes.filter((r) => r.network_id === net.id).length +
    snap.hostname_routes.filter((r) => r.network_id === net.id).length;
  const pols = snap.policies.filter((p) => p.network_id === net.id || p.network_id === null);
  const org = snap.organizations.find((o) => o.id === net.organization_id);
  const items: TabItem[] = [
    [base, "Devices", "server", devs.length, "", activeTab === "devices"],
    [`${base}/routes`, "Routes", "paths", routeCount, "", activeTab === "routes"],
    [`${base}/policies`, "Access", "private", pols.length, "", activeTab === "policies"],
    [`${base}/connect`, "Enroll", "key", "", "", activeTab === "connect"],
    [`${base}/settings`, "Settings", "settings", "", "", activeTab === "settings"],
  ];
  const summary =
    `${pill("none", "central")} ${pill(net.default_action === "allow" ? "ok" : "warn", net.default_action)} ` +
    `<span>${escapeHtml(net.cidr)} · MTU ${net.mtu} · org ${escapeHtml(org?.slug ?? net.organization_id)} · v${net.version}</span>`;
  return band(ctx.assets, net.name, "globe", {
    crumbs: [["/", "Meshes"]],
    summary,
    items,
  });
}

export function renderManagedMeshPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  net: WarpNetwork,
  activeTab: "devices" | "routes" | "connect" | "policies" | "settings",
): string {
  const e = escapeHtml;
  const bandHtml = managedWorkspaceBand(ctx, snap, net, activeTab);
  const devs = snap.devices.filter((d) => d.network_id === net.id);
  const devById = new Map(snap.devices.map((d) => [d.endpoint_id, d]));
  const tokens = snap.enrollment_tokens.filter((t) => t.network_id === net.id);
  const tunnels = snap.tunnels.filter((t) => t.network_id === net.id);
  const serves = snap.serves.filter((s) => s.network_id === net.id);
  const subRoutes = snap.subnet_routes.filter((r) => r.network_id === net.id);
  const hostRoutes = snap.hostname_routes.filter((r) => r.network_id === net.id);
  const pols = snap.policies.filter((p) => p.network_id === net.id || p.network_id === null);
  const base = `/-/mesh/${encodeURIComponent(net.id)}`;

  let body = "";
  if (activeTab === "devices") {
    const devRows = devs.map((d) => [
      `<a class=peer-link href="/devices/${encodeURIComponent(d.endpoint_id)}">${e(d.name || shortId(d.endpoint_id))}</a>` +
        (d.exit_node ? ` ${pill("ok", "exit")}` : "") +
        `<span class=sub><code>${e(shortId(d.endpoint_id, 16))}</code></span>`,
      `<code>${e(d.assigned_ip ?? "—")}</code><span class=sub><code>${e(d.tenant_ipv6)}</code></span>`,
      devicePill(d),
      pathPill(d.path, d.latency_ms),
      `<span class=tag-list>${(d.tags ?? []).map((t) => pill("none", t)).join("") || '<span class=mute>—</span>'}</span>`,
      menu(
        `<a class=item href="/devices/${encodeURIComponent(d.endpoint_id)}">Inspect</a>`,
        d.membership_status !== "active"
          ? `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/approve">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}"><button class=small>Approve</button></form>`
          : `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/suspend">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}"><button class=small>Suspend</button></form>`,
        `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}"><button class="small danger">Delete</button></form>`,
      ),
    ]);
    const tunRows = tunnels.map((t) => [
      `<a class=peer-link href="https://${e(t.public_hostname)}" target=_blank rel=noreferrer>${e(t.public_hostname)}</a>`,
      `<code>:${t.local_port}</code>`,
      pill("none", t.protocol),
      pill(t.status === "active" ? "ok" : t.status === "error" ? "fail" : "warn", t.status),
      `<form class=inline method=post action="/tunnels/${encodeURIComponent(t.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}"><button class="small danger">Stop</button></form>`,
    ]);
    const srvRows = serves.map((s) => [
      `<code>${e(s.internal_hostname)}</code>`,
      `<code>:${s.local_port}</code>`,
      pill("none", s.protocol),
      `${pill("none", s.access_mode)} ${s.allowed_tags.map((t) => pill("none", t)).join(" ")}`,
      `<form class=inline method=post action="/serves/${encodeURIComponent(s.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}"><button class="small danger">Stop</button></form>`,
    ]);
    body =
      section(`Enrolled Devices (${devs.length})`, table(["device", "addresses", "status", "path", "tags", ""], devRows)) +
      (tunnels.length ? section(`Public Tunnels (${tunnels.length})`, table(["hostname", "port", "protocol", "status", ""], tunRows)) : "") +
      (serves.length ? section(`Private Mesh Serves (${serves.length})`, table(["internal host", "port", "protocol", "access", ""], srvRows)) : "");
  } else if (activeTab === "routes") {
    const devOpts = (devs.length ? devs : snap.devices)
      .map((d) => `<option value="${e(d.endpoint_id)}">${e(d.name)} (${e(d.assigned_ip ?? shortId(d.endpoint_id, 8))})</option>`)
      .join("");

    const subForm =
      `<form class=stack method=post action="/routes/subnet/add">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=network_id value="${e(net.id)}">` +
      `<input type=hidden name=back value="${base}/routes">` +
      `<div class=fields>` +
      `<label>router device</label><select name=endpoint_id required>${devOpts}</select>` +
      `<label>subnet CIDR</label><input name=cidr required placeholder="192.168.10.0/24">` +
      `<label>description</label><input name=description placeholder="Office LAN">` +
      `</div><div class=actions><button>Advertise subnet route</button></div></form>`;

    const hostForm =
      `<form class=stack method=post action="/routes/hostname/add">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=network_id value="${e(net.id)}">` +
      `<input type=hidden name=back value="${base}/routes">` +
      `<div class=fields>` +
      `<label>target device</label><select name=endpoint_id required>${devOpts}</select>` +
      `<label>DNS hostname</label><input name=hostname required placeholder="db.internal.warp">` +
      `<label>target IP</label><input name=target_ip required placeholder="10.70.0.2">` +
      `</div><div class=actions><button>Add hostname route</button></div></form>`;

    const subRows = subRoutes.map((r) => [
      `<code>${e(r.cidr)}</code>`,
      e(devById.get(r.endpoint_id)?.name ?? shortId(r.endpoint_id)),
      e(r.description || "—"),
      r.enabled ? pill("ok", "enabled") : pill("none", "disabled"),
      `<form class=inline method=post action="/routes/subnet/${encodeURIComponent(r.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}/routes"><button class="small danger">Delete</button></form>`,
    ]);

    const hostRows = hostRoutes.map((r) => [
      `<code>${e(r.hostname)}</code>`,
      `<code>${e(r.target_ip)}</code>`,
      e(devById.get(r.endpoint_id)?.name ?? shortId(r.endpoint_id)),
      r.enabled ? pill("ok", "enabled") : pill("none", "disabled"),
      `<form class=inline method=post action="/routes/hostname/${encodeURIComponent(r.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}/routes"><button class="small danger">Delete</button></form>`,
    ]);

    const exitRows = devs.map((d) => [
      `<a class=peer-link href="/devices/${encodeURIComponent(d.endpoint_id)}">${e(d.name)}</a>`,
      `<code>${e(d.assigned_ip ?? "—")}</code>`,
      d.exit_node ? pill("ok", "exit node") : pill("none", "standard"),
      `<form class=inline method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/exit-node">${csrfField(ctx.csrfToken)}<input type=hidden name=enabled value="${d.exit_node ? "0" : "1"}"><input type=hidden name=back value="${base}/routes"><button class="small ${d.exit_node ? "ghost" : ""}">${d.exit_node ? "Disable" : "Enable exit node"}</button></form>`,
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add subnet route", subForm, { ico: "plus" }) +
      reveal(ctx.assets, "Add hostname route", hostForm, { ico: "plus", kind: "ghost" }) +
      `</div>` +
      section(`Subnet Routes (${subRoutes.length})`, table(["cidr", "router", "description", "state", ""], subRows)) +
      section(`Hostname / DNS Routes (${hostRoutes.length})`, table(["hostname", "target ip", "device", "state", ""], hostRows)) +
      section(`Exit Nodes (${devs.filter((d) => d.exit_node).length}/${devs.length})`, table(["device", "mesh ip", "role", ""], exitRows));
  } else if (activeTab === "connect") {
    const mintForm =
      `<form class=stack method=post action="/tokens/create">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=network_id value="${e(net.id)}">` +
      `<input type=hidden name=back value="${base}/connect">` +
      `<div class=fields>` +
      `<label>TTL (minutes)</label><input type=number name=ttl_minutes value="60" min="5" max="10080">` +
      `<label>auto tags</label><input name=tags placeholder="server,builder">` +
      `</div><div class=actions><button>Mint enrollment token</button></div></form>`;

    const tokRows = tokens.map((t) => [
      `<code>${e(shortId(t.token_hash, 16))}</code>`,
      t.tags.length ? t.tags.map((x) => pill("none", x)).join(" ") : '<span class=mute>—</span>',
      `<span class=mute>${e(fmtWhen(t.expires_at))}</span>`,
      t.used_at ? pill("none", "used") : pill("ok", "active"),
      `<form class=inline method=post action="/tokens/${encodeURIComponent(t.token_hash)}/revoke">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}/connect"><button class="small danger">Revoke</button></form>`,
    ]);

    const cliCards =
      `<div class=connect-grid>` +
      `<div class=cmd-card><div class=ch><b>1. Enroll a machine</b><span class=mute>managed agent</span></div><div class=cb>` +
      copyBlock(ctx.assets, "enroll-ex", `sudo warp enroll --control-url ${snap.ops.control_url} --token <TOKEN>\nsudo warp service install && sudo warp service start`) +
      `</div></div>` +
      `<div class=cmd-card><div class=ch><b>2. Expose, SSH &amp; Send</b><span class=mute>mesh workflows</span></div><div class=cb>` +
      copyBlock(ctx.assets, "expose-ex", `# Private mesh serve\nwarp share 3000 --allow tag:admin\n\n# Public HTTPS via *.${snap.ops.edge_domain}\nwarp tunnel 8080 --subdomain app\n\n# Zero-trust SSH & file send\nwarp ssh hive\nwarp send ./archive.tar.zst nas`) +
      `</div></div></div>`;

    body =
      section("Mint Enrollment Token", mintForm) +
      section(`Issued Tokens (${tokens.length})`, table(["hash", "tags", "expires", "state", ""], tokRows)) +
      section("Client Setup", cliCards);
  } else if (activeTab === "policies") {
    const addForm =
      `<form class=stack method=post action="/policies/add">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=org value="${e(net.organization_id)}">` +
      `<input type=hidden name=network_id value="${e(net.id)}">` +
      `<input type=hidden name=back value="${base}/policies">` +
      `<div class=fields>` +
      `<label>name</label><input name=name required placeholder="allow-web-to-db">` +
      `<label>action</label><select name=action><option value=allow>allow</option><option value=deny>deny</option></select>` +
      `<label>source</label><input name=src required placeholder="tag:server or group:infra or *">` +
      `<label>destination</label><input name=dst required placeholder="tag:storage or *">` +
      `<label>protocol</label><select name=protocol><option value=any>any</option><option value=tcp>tcp</option><option value=udp>udp</option><option value=icmp>icmp</option></select>` +
      `<label>ports</label><input name=ports value="*" placeholder="443,5432 or *">` +
      `<label>priority</label><input type=number name=priority value="200" min="1" max="9999">` +
      `</div><div class=actions><button>Add policy rule</button></div></form>`;
    const polRows = pols.map((p) => [
      String(p.priority),
      `<b>${e(p.name)}</b><span class=sub>${p.network_id ? "network" : "org-wide"}</span>`,
      pill(p.action === "allow" ? "ok" : "fail", p.action),
      `<code>${e(p.src)}</code> → <code>${e(p.dst)}</code>`,
      `<code>${e(p.protocol)}</code> : <code>${e(p.ports)}</code>`,
      `<form class=inline method=post action="/policies/${encodeURIComponent(p.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${base}/policies"><button class="small danger">Delete</button></form>`,
    ]);
    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add policy rule", addForm, { ico: "plus" }) +
      btn(ctx.assets, "/security", "Open Policy Simulator", "play", { ghost: true }) +
      `</div>` +
      section(`Policy Rules (${pols.length})`, table(["prio", "rule", "action", "match", "traffic", ""], polRows, [0]));
  } else {
    body =
      section(
        "Network Configuration",
        `<dl class=kv><dt>Network ID</dt><dd><code>${e(net.id)}</code></dd><dt>CIDR</dt><dd><code>${e(net.cidr)}</code></dd><dt>MTU</dt><dd>${net.mtu}</dd><dt>Default ACL</dt><dd>${e(net.default_action)}</dd><dt>ICMP Policy</dt><dd>${e(net.icmp_policy ?? "allow")}</dd><dt>Created</dt><dd>${e(fmtWhen(net.created_at))}</dd></dl>`,
      ) +
      section(
        "Danger Zone",
        `<p class=mute>Deleting this managed network revokes its enrollment tokens and removes active tunnels, serves, and routes.</p>` +
          `<form method=post action="/networks/${encodeURIComponent(net.id)}/delete">${csrfField(ctx.csrfToken)}<button class=danger>Delete ${e(net.name)}</button></form>`,
        "fail",
        "",
        "danger",
      );
  }

  return layout(ctx, { title: net.name, active: "meshes", bandHtml, body });
}

/* Direct P2P Mesh Workspace (/-/p2p/:name[/:tab]) */
function p2pWorkspaceBand(
  ctx: ViewContext,
  mesh: DirectMesh,
  activeTab: "peers" | "invites" | "firewall" | "upgrade",
): string {
  const base = `/-/p2p/${encodeURIComponent(mesh.name)}`;
  const pendingState: State | "" = mesh.pending_requests.length ? "warn" : "";
  const items: TabItem[] = [
    [base, "Peers", "server", mesh.peers.length, pendingState, activeTab === "peers"],
    [`${base}/invites`, "Invites", "key", mesh.invites.length, "", activeTab === "invites"],
    [`${base}/firewall`, "Firewall", "private", mesh.firewall_rules.length, "", activeTab === "firewall"],
    [`${base}/upgrade`, "Graduate", "push", "", "", activeTab === "upgrade"],
  ];
  const summary =
    `${pill("ok", `p2p · ${mesh.role}`)} ` +
    `${mesh.data_plane_up ? pill("ok", "up") : pill("none", "down")} ` +
    `<span>${escapeHtml(mesh.cidr)} · local ${escapeHtml(mesh.local_ip || "—")} · ${mesh.open_join ? "open join" : "coordinator approval"}</span>`;
  return band(ctx.assets, mesh.name, "globe", {
    crumbs: [["/", "Meshes"]],
    summary,
    items,
  });
}

export function renderP2pMeshPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  mesh: DirectMesh,
  activeTab: "peers" | "invites" | "firewall" | "upgrade",
): string {
  const e = escapeHtml;
  const bandHtml = p2pWorkspaceBand(ctx, mesh, activeTab);
  const enc = encodeURIComponent(mesh.name);

  let body = "";
  if (activeTab === "peers") {
    const peerRows = mesh.peers.map((p) => [
      `<b>${e(p.hostname)}</b> ${pill(p.role === "coordinator" ? "ok" : "none", p.role)}<span class=sub><code>${e(shortId(p.endpoint_id, 16))}</code></span>`,
      `<code>${e(p.ip)}</code>`,
      p.online ? pill("ok", "online") : pill("none", "offline"),
      pathPill(p.path, p.latency_ms),
      p.keep_alive ? pill("ok", "keep-alive") : '<span class=mute>auto</span>',
      p.role !== "coordinator"
        ? `<form class=inline method=post action="/p2p/${enc}/kick">${csrfField(ctx.csrfToken)}<input type=hidden name=peer_id value="${e(p.endpoint_id)}"><button class="small danger">Kick</button></form>`
        : '<span class=mute>local</span>',
    ]);

    const reqRows = mesh.pending_requests.map((r) => [
      `<b>${e(r.hostname)}</b>`,
      `<code>${e(shortId(r.peer_id, 16))}</code>`,
      `<span class=mute>${e(fmtWhen(r.requested_at))}</span>`,
      `<div class=inline-actions>` +
        `<form class=inline method=post action="/p2p/${enc}/accept">${csrfField(ctx.csrfToken)}<input type=hidden name=peer_id value="${e(r.peer_id)}"><button class=small>Accept</button></form>` +
        `<form class=inline method=post action="/p2p/${enc}/deny">${csrfField(ctx.csrfToken)}<input type=hidden name=peer_id value="${e(r.peer_id)}"><button class="small danger">Deny</button></form>` +
        `</div>`,
    ]);

    const metaBox = box(
      ctx.assets,
      "Local Node",
      `<dl class=kv>` +
        `<dt>Role</dt><dd>${e(mesh.role)}</dd>` +
        `<dt>CIDR</dt><dd><code>${e(mesh.cidr)}</code></dd>` +
        `<dt>Local IP</dt><dd><code>${e(mesh.local_ip || "—")}</code></dd>` +
        `<dt>Endpoint</dt><dd><code>${e(shortId(mesh.local_endpoint_id || "local", 16))}</code></dd>` +
        `<dt>Join policy</dt><dd>${mesh.open_join ? "open" : "approval"}</dd>` +
        `</dl>`,
      "server",
    );

    const reqSection = mesh.pending_requests.length
      ? section(`Pending Join Requests (${mesh.pending_requests.length})`, table(["hostname", "peer id", "requested", "decision"], reqRows), "warn")
      : "";

    body =
      `<div class=cols><div>` +
      reqSection +
      section(`P2P Peers (${mesh.peers.length})`, table(["peer", "mesh ip", "state", "path", "keep-alive", ""], peerRows)) +
      `</div><div class=side>${metaBox}</div></div>`;
  } else if (activeTab === "invites") {
    const mintForm =
      `<form class=stack method=post action="/p2p/${enc}/invite">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>validity</label><select name=expires><option value="1h">1 hour</option><option value="24h" selected>24 hours</option><option value="7d">7 days</option></select>` +
      `</div>` +
      `<div class=options>` +
      `<label class=choice><input type=checkbox name=reusable value=1 checked> <b>Reusable</b><span>multiple peers can use this invite code</span></label>` +
      `<label class=choice><input type=checkbox name=require_approval value=1 checked> <b>Require approval</b><span>coordinator must accept each join request</span></label>` +
      `</div>` +
      `<div class=actions><button>Generate P2P invite</button></div></form>`;

    const cards = mesh.invites.length
      ? `<div class=connect-grid>${mesh.invites
          .map(
            (inv, idx) =>
              `<div class=cmd-card><div class=ch><b>${inv.reusable ? "Reusable invite" : "One-shot invite"}</b><span class=mute>expires ${e(fmtWhen(inv.expires_at))}</span></div><div class=cb>` +
              `<div>${inv.require_approval ? pill("warn", "approval required") : pill("ok", "instant join")}</div>` +
              copyBlock(ctx.assets, `p2p-inv-${idx}`, `sudo warp join ${inv.code}`) +
              `</div></div>`,
          )
          .join("")}</div>`
      : '<div class="card empty">No active invite codes yet.</div>';

    body = section("Generate P2P Invite", mintForm) + section(`Active Invites (${mesh.invites.length})`, cards);
  } else if (activeTab === "firewall") {
    const addForm =
      `<form class=stack method=post action="/p2p/${enc}/firewall/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>direction</label><select name=direction><option value=inbound>inbound</option><option value=outbound>outbound</option></select>` +
      `<label>action</label><select name=action><option value=allow>allow</option><option value=deny>deny</option></select>` +
      `<label>protocol</label><select name=protocol><option value=tcp>tcp</option><option value=udp>udp</option><option value=icmp>icmp</option><option value=any>any</option></select>` +
      `<label>ports</label><input name=ports value="*" placeholder="22,443 or *">` +
      `<label>peer</label><input name=peer value="*" placeholder="* or hostname">` +
      `</div><div class=actions><button>Add firewall rule</button></div></form>`;

    const fwRows = mesh.firewall_rules.map((r) => [
      String(r.index),
      e(r.direction),
      pill(r.action === "allow" ? "ok" : "fail", r.action),
      `<code>${e(r.protocol)}</code>`,
      `<code>${e(r.ports)}</code>`,
      `<code>${e(r.peer)}</code>`,
      `<form class=inline method=post action="/p2p/${enc}/firewall/remove">${csrfField(ctx.csrfToken)}<input type=hidden name=index value="${r.index}"><button class="small danger">Remove</button></form>`,
    ]);

    body =
      reveal(ctx.assets, "Add firewall rule", addForm, { ico: "plus" }) +
      section(`P2P Firewall Rules (${mesh.firewall_rules.length})`, table(["#", "direction", "action", "protocol", "ports", "peer", ""], fwRows, [0]));
  } else {
    const targetOpts = [
      `<option value="">Auto-create matching managed network (${e(mesh.name)} · ${e(mesh.cidr)})</option>`,
      ...snap.networks.map((n) => `<option value="${e(n.id)}">${e(n.name)} (${e(n.cidr)})</option>`),
    ].join("");
    const upgradeForm =
      `<p class=mute>Convert this zero-server P2P mesh into a centrally managed Warp network on <code>${e(snap.ops.control_url)}</code> (<code>warp upgrade-to-managed</code>).</p>` +
      `<form class=stack method=post action="/p2p/${enc}/upgrade">${csrfField(ctx.csrfToken)}` +
      `<div class=fields><label>target network</label><select name=target_network_id>${targetOpts}</select></div>` +
      `<div class=actions><button>Upgrade to Central Control Plane</button></div></form>`;
    const leaveForm =
      `<p class=mute>Leave <b>${e(mesh.name)}</b> and tear down its local P2P state.</p>` +
      `<form method=post action="/p2p/${enc}/leave">${csrfField(ctx.csrfToken)}<button class=danger>Leave ${e(mesh.name)}</button></form>`;
    body = section("Graduate to Central Control Plane", upgradeForm) + section("Danger Zone", leaveForm, "fail", "", "danger");
  }

  return layout(ctx, { title: mesh.name, active: "meshes", bandHtml, body });
}

export function renderP2pIndexPage(ctx: ViewContext, snap: WarpSnapshot): string {
  const toolbar =
    `<div class=toolbar>` +
    reveal(ctx.assets, "New P2P mesh", newP2pMeshForm(ctx), { ico: "plus" }) +
    reveal(ctx.assets, "Join with invite", joinP2pMeshForm(ctx), { ico: "pull", kind: "ghost" }) +
    `</div>`;
  const cards = snap.direct_meshes.length
    ? `<div class=mesh-grid>${snap.direct_meshes.map((m) => renderP2pCard(ctx, m)).join("")}</div>`
    : '<div class="card empty">No active Direct P2P meshes. Create a coordinator mesh or join with an invite code above.</div>';
  const bandHtml = band(ctx.assets, "Direct P2P Meshes", "globe", {
    crumbs: [["/", "Meshes"]],
    summary: `<span>${snap.direct_meshes.length} local zero-server mesh(es)</span>`,
  });
  return layout(ctx, { title: "P2P Direct", active: "meshes", bandHtml, body: toolbar + cards });
}

/* Devices (/devices) */
export function renderDevicesPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  opts: { q: string; status: DeviceFilter; network: string },
): string {
  const e = escapeHtml;
  const netById = new Map(snap.networks.map((n) => [n.id, n]));
  const evalById = new Map(snap.posture_evaluations.map((p) => [p.endpoint_id, p]));
  const counts = {
    all: snap.devices.length,
    online: snap.devices.filter((d) => d.agent_connected && d.membership_status !== "suspended").length,
    pending: snap.devices.filter((d) => d.membership_status === "pending").length,
    offline: snap.devices.filter((d) => !d.agent_connected && d.membership_status !== "pending" && d.membership_status !== "suspended").length,
    suspended: snap.devices.filter((d) => d.membership_status === "suspended").length,
  };

  const filtered = snap.devices.filter((d) => {
    if (opts.network && d.network_id !== opts.network) return false;
    if (opts.status === "online" && (!d.agent_connected || d.membership_status === "suspended")) return false;
    if (opts.status === "pending" && d.membership_status !== "pending") return false;
    if (opts.status === "suspended" && d.membership_status !== "suspended") return false;
    if (opts.status === "offline" && (d.agent_connected || d.membership_status === "pending" || d.membership_status === "suspended")) return false;
    if (opts.q) {
      const hay = `${d.name} ${d.endpoint_id} ${d.assigned_ip ?? ""} ${d.tenant_ipv6} ${(d.tags ?? []).join(" ")}`.toLowerCase();
      if (!hay.includes(opts.q.toLowerCase())) return false;
    }
    return true;
  });

  const netOpts = [
    `<option value="">All networks</option>`,
    ...snap.networks.map((n) => `<option value="${e(n.id)}"${opts.network === n.id ? " selected" : ""}>${e(n.name)}</option>`),
  ].join("");
  const mintNetOpts = snap.networks.map((n) => `<option value="${e(n.id)}">${e(n.name)} (${e(n.cidr)})</option>`).join("");

  const mintForm =
    `<form class=stack method=post action="/tokens/create">${csrfField(ctx.csrfToken)}` +
    `<div class=fields>` +
    `<label>network</label><select name=network_id required>${mintNetOpts}</select>` +
    `<label>TTL (minutes)</label><input type=number name=ttl_minutes value="60" min="5" max="10080">` +
    `<label>tags</label><input name=tags placeholder="server,builder">` +
    `</div><div class=actions><button>Mint token</button></div></form>`;

  const toolbar =
    `<div class=toolbar>` +
    `<form method=get action="/devices" class=joined>` +
    `<input name=q value="${e(opts.q)}" placeholder="Filter hostname, IP, endpoint ID, tag…">` +
    `<select name=network>${netOpts}</select>` +
    (opts.status !== "all" ? `<input type=hidden name=status value="${e(opts.status)}">` : "") +
    `<button class=ghost>${icon(ctx.assets, "search")}</button></form>` +
    reveal(ctx.assets, "Mint enrollment token", mintForm, { ico: "key" }) +
    `</div>`;

  const pills =
    `<div class=filter-pills>` +
    (["all", "online", "pending", "offline", "suspended"] as const)
      .map((key) => {
        const qs = new URLSearchParams();
        if (key !== "all") qs.set("status", key);
        if (opts.network) qs.set("network", opts.network);
        if (opts.q) qs.set("q", opts.q);
        const href = qs.toString() ? `/devices?${qs.toString()}` : "/devices";
        return `<a class="fpill${opts.status === key ? " on" : ""}" href="${href}">${key} <b>${counts[key]}</b></a>`;
      })
      .join("") +
    `</div>`;

  const devRows = filtered.map((d) => {
    const net = d.network_id ? netById.get(d.network_id) : undefined;
    const ev = evalById.get(d.endpoint_id);
    return [
      `<a class=peer-link href="/devices/${encodeURIComponent(d.endpoint_id)}">${e(d.name || shortId(d.endpoint_id))}</a>` +
        (d.exit_node ? ` ${pill("ok", "exit")}` : "") +
        `<span class=sub><code>${e(shortId(d.endpoint_id, 16))}</code></span>`,
      net ? `<a href="/-/mesh/${encodeURIComponent(net.id)}"><code>${e(net.name)}</code></a>` : '<span class=mute>—</span>',
      `<code>${e(d.assigned_ip ?? "—")}</code><span class=sub><code>${e(d.tenant_ipv6)}</code></span>`,
      devicePill(d),
      pathPill(d.path, d.latency_ms),
      ev ? pill(ev.compliant ? "ok" : "warn", `${ev.score}%`) : '<span class=mute>—</span>',
      `<span class=tag-list>${(d.tags ?? []).map((t) => pill("none", t)).join("") || '<span class=mute>—</span>'}</span>`,
      menu(
        `<a class=item href="/devices/${encodeURIComponent(d.endpoint_id)}">Inspect device</a>`,
        d.membership_status !== "active"
          ? `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/approve">${csrfField(ctx.csrfToken)}<button class=small>Approve</button></form>`
          : `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/suspend">${csrfField(ctx.csrfToken)}<button class=small>Suspend</button></form>`,
        `<form method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
      ),
    ];
  });

  const tokRows = snap.enrollment_tokens.map((t) => {
    const net = netById.get(t.network_id);
    return [
      `<code>${e(shortId(t.token_hash, 16))}</code>`,
      `<code>${e(net?.name ?? shortId(t.network_id))}</code>`,
      t.tags.length ? t.tags.map((x) => pill("none", x)).join(" ") : '<span class=mute>—</span>',
      `<span class=mute>${e(fmtWhen(t.expires_at))}</span>`,
      t.used_at ? pill("none", "used") : pill("ok", "active"),
      `<form class=inline method=post action="/tokens/${encodeURIComponent(t.token_hash)}/revoke">${csrfField(ctx.csrfToken)}<button class="small danger">Revoke</button></form>`,
    ];
  });

  const bandHtml = band(ctx.assets, "Devices", "server", {
    summary: `<span>${counts.online} online · ${counts.all} total · ${snap.stats.enrollment_tokens_active} active tokens</span>`,
  });

  return layout(ctx, {
    title: "devices",
    active: "devices",
    bandHtml,
    body:
      toolbar +
      pills +
      section(`Enrolled Devices (${filtered.length})`, table(["device", "network", "addresses", "status", "path", "posture", "tags", ""], devRows)) +
      section(`Enrollment Tokens (${snap.enrollment_tokens.length})`, table(["hash", "network", "tags", "expires", "state", ""], tokRows)),
  });
}

/* Device Detail (/devices/:id): tags, labels, exit node, consent, posture, routes, tunnels, serves, CLI. */
export function renderDeviceDetailPage(ctx: ViewContext, snap: WarpSnapshot, device: WarpDevice): string {
  const e = escapeHtml;
  const enc = encodeURIComponent(device.endpoint_id);
  const back = `/devices/${enc}`;
  const net = device.network_id ? snap.networks.find((n) => n.id === device.network_id) : undefined;
  const tunnels = snap.tunnels.filter((t) => t.endpoint_id === device.endpoint_id);
  const serves = snap.serves.filter((s) => s.endpoint_id === device.endpoint_id);
  const subRoutes = snap.subnet_routes.filter((r) => r.endpoint_id === device.endpoint_id);
  const hostRoutes = snap.hostname_routes.filter((r) => r.endpoint_id === device.endpoint_id);
  const posture = snap.posture_evaluations.find((p) => p.endpoint_id === device.endpoint_id);
  const name = device.name || shortId(device.endpoint_id);

  const actions =
    `<div class=inline-actions>` +
    (device.membership_status !== "active"
      ? `<form class=inline method=post action="/devices/${enc}/approve">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}"><button class=small>Approve</button></form>`
      : `<form class=inline method=post action="/devices/${enc}/suspend">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}"><button class="small ghost">Suspend</button></form>`) +
    `<form class=inline method=post action="/devices/${enc}/exit-node">${csrfField(ctx.csrfToken)}<input type=hidden name=enabled value="${device.exit_node ? "0" : "1"}"><input type=hidden name=back value="${back}"><button class="small ghost">${device.exit_node ? "Disable exit node" : "Enable exit node"}</button></form>` +
    `<form class=inline method=post action="/devices/${enc}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>` +
    `</div>`;

  const sideBox = box(
    ctx.assets,
    "Identity & Routing",
    `<dl class=kv>` +
      `<dt>Network</dt><dd>${net ? `<a href="/-/mesh/${encodeURIComponent(net.id)}">${e(net.name)}</a>` : "—"}</dd>` +
      `<dt>IPv4</dt><dd><code>${e(device.assigned_ip ?? "—")}</code></dd>` +
      `<dt>IPv6</dt><dd><code>${e(device.tenant_ipv6)}</code></dd>` +
      `<dt>Public IP</dt><dd><code>${e(device.public_ip ?? "—")}</code></dd>` +
      `<dt>OS</dt><dd>${e(device.os ?? "—")}</dd>` +
      `<dt>Exit Node</dt><dd>${device.exit_node ? pill("ok", "enabled") : pill("none", "disabled")}</dd>` +
      `<dt>Inactivity TTL</dt><dd>${e(device.inactivity_ttl ?? "never")}</dd>` +
      `<dt>Last seen</dt><dd>${e(fmtWhen(device.last_seen))}</dd>` +
      `</dl>` +
      `<form class=inline method=post action="/devices/${enc}/consent" style="margin-top:var(--s3)">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=back value="${back}">` +
      `<select name=mode>` +
      (["auto_accept", "prompt", "deny"] as const)
        .map((m) => `<option value="${m}"${(device.send_consent ?? "prompt") === m ? " selected" : ""}>send: ${m}</option>`)
        .join("") +
      `</select><button class="small ghost">Save</button></form>`,
    "server",
  );

  const postureBox = box(
    ctx.assets,
    "Posture Compliance",
    posture
      ? `<dl class=kv>` +
          `<dt>Status</dt><dd>${posture.compliant ? pill("ok", `compliant · ${posture.score}%`) : pill("warn", `non-compliant · ${posture.score}%`)}</dd>` +
          `<dt>Passed</dt><dd>${posture.passed.length ? posture.passed.map((c) => pill("ok", c)).join(" ") : "—"}</dd>` +
          `<dt>Failed</dt><dd>${posture.failed.length ? posture.failed.map((c) => pill("fail", c)).join(" ") : '<span class=mute>none</span>'}</dd>` +
          `<dt>Evaluated</dt><dd>${e(fmtWhen(posture.evaluated_at))}</dd>` +
          `</dl>`
      : '<p class=mute>No posture evaluation recorded yet.</p>',
    "check",
  );

  const tagChips =
    `<div class=tag-list style="margin-bottom:var(--s3)">` +
    ((device.tags ?? []).length
      ? (device.tags ?? [])
          .map(
            (t) =>
              `<span class=tag-chip><code>tag:${e(t)}</code>` +
              `<form class=inline method=post action="/devices/${enc}/tags/remove">${csrfField(ctx.csrfToken)}<input type=hidden name=tag value="${e(t)}"><input type=hidden name=back value="${back}"><button title="Remove">×</button></form></span>`,
          )
          .join("")
      : '<span class=mute>No tags assigned.</span>') +
    `</div>` +
    `<form class=inline method=post action="/devices/${enc}/tags/add">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}">` +
    `<input name=tag required pattern="[a-z0-9][a-z0-9_-]{0,47}" placeholder="add tag (e.g. prod)"><button class=small>Add tag</button></form>`;

  const labelEntries = Object.entries(device.labels ?? {});
  const labelRows = labelEntries.map(([k, v]) => [
    `<code>${e(k)}</code>`,
    `<code>${e(v)}</code>`,
    `<form class=inline method=post action="/devices/${enc}/labels/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=key value="${e(k)}"><input type=hidden name=back value="${back}"><button class="small danger">Delete</button></form>`,
  ]);
  const labelForm =
    `<form class=inline method=post action="/devices/${enc}/labels/set" style="margin-top:var(--s3)">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}">` +
    `<input name=key required placeholder="key"><input name=value required placeholder="value"><button class=small>Set label</button></form>`;

  const tunRows = tunnels.map((t) => [
    `<a class=peer-link href="https://${e(t.public_hostname)}" target=_blank rel=noreferrer>${e(t.public_hostname)}</a>`,
    `<code>:${t.local_port}</code>`,
    pill("none", t.protocol),
    pill(t.status === "active" ? "ok" : "warn", t.status),
    `<form class=inline method=post action="/tunnels/${encodeURIComponent(t.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}"><button class="small danger">Stop</button></form>`,
  ]);

  const srvRows = serves.map((s) => [
    `<code>${e(s.internal_hostname)}</code>`,
    `<code>:${s.local_port}</code>`,
    pill("none", s.protocol),
    `${pill("none", s.access_mode)} ${s.allowed_tags.map((t) => pill("none", t)).join(" ")}`,
    `<form class=inline method=post action="/serves/${encodeURIComponent(s.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="${back}"><button class="small danger">Stop</button></form>`,
  ]);

  const routeRows = [
    ...subRoutes.map((r) => [pill("none", "subnet"), `<code>${e(r.cidr)}</code>`, e(r.description || "—")]),
    ...hostRoutes.map((r) => [pill("none", "dns"), `<code>${e(r.hostname)}</code>`, `<code>${e(r.target_ip)}</code>`]),
  ];

  const cliCard =
    `<div class=cmd-card><div class=ch><b>Warp CLI</b><span class=mute>${e(name)}</span></div><div class=cb>` +
    copyBlock(
      ctx.assets,
      "dev-cli",
      `warp ping ${name}\nwarp ssh ${name}\nwarp tunnel 8080 --subdomain ${name}\nwarp share 3000 --allow tag:admin\nwarp send ./file.tar.zst ${name}`,
    ) +
    `</div></div>`;

  const bandHtml = band(ctx.assets, name, "server", {
    crumbs: [
      ["/", "Meshes"],
      ["/devices", "Devices"],
    ],
    summary: `${devicePill(device)} ${pathPill(device.path, device.latency_ms)} ${actions}`,
  });

  const body =
    `<div class=cols><div>` +
    section("Tags", tagChips) +
    section(`Labels (${labelEntries.length})`, table(["key", "value", ""], labelRows) + labelForm) +
    (routeRows.length ? section(`Routes on ${name} (${routeRows.length})`, table(["kind", "match", "target"], routeRows)) : "") +
    section(`Public Tunnels (${tunnels.length})`, table(["hostname", "port", "protocol", "status", ""], tunRows)) +
    section(`Private Serves (${serves.length})`, table(["internal host", "port", "protocol", "access", ""], srvRows)) +
    cliCard +
    `</div><div class=side>${sideBox}${postureBox}</div></div>`;

  return layout(ctx, { title: name, active: "devices", bandHtml, body });
}

/* Expose (/expose[/:tab]): Public Tunnels & Proxy Rules, Private Serves, SSH Sessions/Policies, File Transfers. */
export function renderExposePage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  tab: "tunnels" | "serves" | "ssh" | "transfers",
): string {
  const e = escapeHtml;
  const devById = new Map(snap.devices.map((d) => [d.endpoint_id, d]));
  const edgeById = new Map(snap.edges.map((ed) => [ed.id, ed]));
  const tunById = new Map(snap.tunnels.map((t) => [t.id, t]));
  const pendingXfer = snap.transfers.filter((t) => t.status === "pending").length;
  const activeSsh = snap.ssh_sessions.filter((s) => s.status === "active").length;

  const items: TabItem[] = [
    ["/expose", "Tunnels & Proxy", "public", snap.tunnels.length, "", tab === "tunnels"],
    ["/expose/serves", "Private Serves", "private", snap.serves.length, "", tab === "serves"],
    ["/expose/ssh", "SSH", "code", activeSsh, "", tab === "ssh"],
    ["/expose/transfers", "Transfers", "push", snap.transfers.length, pendingXfer ? "warn" : "", tab === "transfers"],
  ];

  const bandHtml = band(ctx.assets, "Expose", "public", {
    summary: `<span>${snap.stats.tunnels_active} public tunnels · ${snap.tunnel_rules.length} proxy rules · ${snap.serves.length} serves · ${activeSsh} SSH · ${snap.transfers.length} transfers</span>`,
    items,
  });

  const devOpts = snap.devices
    .filter((d) => d.network_id)
    .map((d) => `<option value="${e(d.endpoint_id)}">${e(d.name)} (${e(d.assigned_ip ?? shortId(d.endpoint_id, 8))})</option>`)
    .join("");
  const edgeOpts = [
    `<option value="">Auto-select healthy edge</option>`,
    ...snap.edges.map((ed) => `<option value="${e(ed.id)}">${e(ed.name)} (*.${e(ed.domain)})</option>`),
  ].join("");
  const orgOpts = snap.organizations.map((o) => `<option value="${e(o.slug)}">${e(o.name)} (${e(o.slug)})</option>`).join("");

  let body = "";
  if (tab === "tunnels") {
    const openTunnelForm =
      `<form class=stack method=post action="/tunnels/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>device</label><select name=endpoint_id required>${devOpts}</select>` +
      `<label>local port</label><input type=number name=local_port value="8080" min="1" max="65535" required>` +
      `<label>protocol</label><select name=protocol><option value=https>https</option><option value=tcp>tcp</option></select>` +
      `<label>subdomain</label><input name=subdomain required pattern="[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?" placeholder="staging">` +
      `<label>public edge</label><select name=edge_id>${edgeOpts}</select>` +
      `<label>basic auth user</label><input name=basic_auth_user placeholder="optional (e.g. dev)">` +
      `</div><div class=actions><button>Open public tunnel</button></div></form>`;

    const tunOpts = snap.tunnels
      .map((t) => `<option value="${e(t.id)}">${e(t.public_hostname)} (:${t.local_port})</option>`)
      .join("");
    const addRuleForm =
      `<form class=stack method=post action="/tunnels/rules/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>tunnel</label><select name=tunnel_id required>${tunOpts}</select>` +
      `<label>match kind</label><select name=kind><option value=path>path prefix</option><option value=port>port</option></select>` +
      `<label>pattern</label><input name=match_pattern required placeholder="/api/* or :8443">` +
      `<label>target port</label><input type=number name=target_port value="8081" min="1" max="65535" required>` +
      `</div>` +
      `<div class=options><label class=choice><input type=checkbox name=strip_prefix value=1> <b>Strip matched prefix</b><span>forward path without the matched prefix to backend port</span></label></div>` +
      `<div class=actions><button>Add proxy routing rule</button></div></form>`;

    const tunnelRows = snap.tunnels.map((t) => {
      const dev = devById.get(t.endpoint_id);
      const edge = t.edge_id ? edgeById.get(t.edge_id) : undefined;
      return [
        `<a class=peer-link href="https://${e(t.public_hostname)}" target=_blank rel=noreferrer>${e(t.public_hostname)}</a>` +
          (t.basic_auth_user ? `<span class=sub>basic auth: <code>${e(t.basic_auth_user)}</code></span>` : ""),
        dev
          ? `<a class=peer-link href="/devices/${encodeURIComponent(dev.endpoint_id)}">${e(dev.name)}</a><code>:${t.local_port}</code>`
          : `<code>${e(shortId(t.endpoint_id))}:${t.local_port}</code>`,
        pill("none", t.protocol),
        pill(t.status === "active" ? "ok" : t.status === "error" ? "fail" : "warn", t.status),
        edge ? e(edge.name) : '<span class=mute>—</span>',
        `<form class=inline method=post action="/tunnels/${encodeURIComponent(t.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="/expose"><button class="small danger">Stop</button></form>`,
      ];
    });

    const ruleRows = snap.tunnel_rules.map((r) => {
      const tun = tunById.get(r.tunnel_id);
      return [
        String(r.priority),
        tun ? `<code>${e(tun.public_hostname)}</code>` : `<code>${e(shortId(r.tunnel_id))}</code>`,
        pill("none", r.kind),
        `<code>${e(r.match_pattern)}</code> → <code>:${r.target_port}</code>`,
        r.strip_prefix ? pill("warn", "strip prefix") : '<span class=mute>keep path</span>',
        `<form class=inline method=post action="/tunnels/rules/${encodeURIComponent(r.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
      ];
    });

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Open public tunnel", openTunnelForm, { ico: "plus" }) +
      (snap.tunnels.length ? reveal(ctx.assets, "Add proxy rule", addRuleForm, { ico: "paths", kind: "ghost" }) : "") +
      `</div>` +
      section(`Public Tunnels (${snap.tunnels.length})`, table(["public url", "target", "protocol", "status", "edge", ""], tunnelRows)) +
      section(`Proxy Routing Rules (${snap.tunnel_rules.length})`, table(["prio", "tunnel", "kind", "route", "rewrite", ""], ruleRows, [0]));
  } else if (tab === "serves") {
    const serveForm =
      `<form class=stack method=post action="/serves/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>device</label><select name=endpoint_id required>${devOpts}</select>` +
      `<label>local port</label><input type=number name=local_port value="3000" min="1" max="65535" required>` +
      `<label>protocol</label><select name=protocol><option value=https>https</option><option value=tcp>tcp</option></select>` +
      `<label>internal hostname</label><input name=internal_hostname placeholder="grafana.core.warp">` +
      `<label>access mode</label><select name=access_mode><option value=all_peers>all peers in mesh</option><option value=tags selected>restricted by tags</option><option value=machines>specific machines</option></select>` +
      `<label>allowed tags</label><input name=allowed_tags placeholder="admin,server">` +
      `</div><div class=actions><button>Share private service</button></div></form>`;

    const serveRows = snap.serves.map((s) => {
      const dev = devById.get(s.endpoint_id);
      return [
        `<code>${e(s.internal_hostname)}</code>`,
        dev
          ? `<a class=peer-link href="/devices/${encodeURIComponent(dev.endpoint_id)}">${e(dev.name)}</a><code>:${s.local_port}</code>`
          : `<code>:${s.local_port}</code>`,
        pill("none", s.protocol),
        `${pill("none", s.access_mode)} ${s.allowed_tags.map((t) => pill("none", t)).join(" ")}`,
        String(s.active_sessions),
        pill(s.status === "active" ? "ok" : "none", s.status),
        `<form class=inline method=post action="/serves/${encodeURIComponent(s.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Stop</button></form>`,
      ];
    });

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Share private service", serveForm, { ico: "plus" }) +
      `</div>` +
      section(`Private Mesh Serves (${snap.serves.length})`, table(["internal hostname", "target", "protocol", "access control", "sessions", "status", ""], serveRows, [4]));
  } else if (tab === "ssh") {
    const sshPolForm =
      `<form class=stack method=post action="/ssh/policies/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>rule name</label><input name=name required placeholder="devs-ssh-staging">` +
      `<label>source</label><input name=src required value="tag:admin">` +
      `<label>destination</label><input name=dst required value="tag:server">` +
      `<label>allowed OS users</label><input name=allowed_users value="root,bresilla">` +
      `<label>action</label><select name=action><option value=allow>allow</option><option value=deny>deny</option></select>` +
      `</div>` +
      `<div class=options><label class=choice><input type=checkbox name=record_session value=1 checked> <b>Record SSH session</b><span>capture asciinema/audit transcript for sessions matching this policy</span></label></div>` +
      `<div class=actions><button>Add SSH policy</button></div></form>`;

    const sessRows = snap.ssh_sessions.map((s) => {
      const src = devById.get(s.source_endpoint_id)?.name ?? shortId(s.source_endpoint_id);
      const dst = devById.get(s.target_endpoint_id)?.name ?? shortId(s.target_endpoint_id);
      return [
        `<code>${e(src)}</code> → <b>${e(s.target_user)}@${e(dst)}</b>`,
        s.recorded ? pill("ok", "recorded") : '<span class=mute>unrecorded</span>',
        pill(s.status === "active" ? "ok" : s.status === "terminated" ? "fail" : "none", s.status),
        `<span class=mute>${e(fmtWhen(s.started_at))}</span>`,
        s.status === "active"
          ? `<form class=inline method=post action="/ssh/sessions/${encodeURIComponent(s.id)}/kill">${csrfField(ctx.csrfToken)}<button class="small danger">Kill</button></form>`
          : `<span class=mute>${e(fmtWhen(s.ended_at))}</span>`,
      ];
    });

    const sshPolRows = snap.ssh_policies.map((p) => [
      String(p.priority),
      `<b>${e(p.name)}</b>`,
      pill(p.action === "allow" ? "ok" : "fail", p.action),
      `<code>${e(p.src)}</code> → <code>${e(p.dst)}</code>`,
      p.allowed_users.map((u) => `<code>${e(u)}</code>`).join(", "),
      p.record_session ? pill("ok", "recorded") : '<span class=mute>no</span>',
      `<form class=inline method=post action="/ssh/policies/${encodeURIComponent(p.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add SSH policy", sshPolForm, { ico: "plus" }) +
      `</div>` +
      section(`SSH Sessions (${snap.ssh_sessions.length})`, table(["session", "recording", "status", "started", ""], sessRows)) +
      section(`SSH Access Policies (${snap.ssh_policies.length})`, table(["prio", "policy", "action", "match", "users", "recording", ""], sshPolRows, [0]));
  } else {
    const xferRows = snap.transfers.map((x) => {
      const from = devById.get(x.sender_endpoint_id)?.name ?? shortId(x.sender_endpoint_id);
      const to = devById.get(x.receiver_endpoint_id)?.name ?? shortId(x.receiver_endpoint_id);
      const st =
        x.status === "completed"
          ? pill("ok", "completed")
          : x.status === "pending" || x.status === "transferring"
            ? pill("warn", x.status)
            : pill("fail", x.status);
      return [
        `<b>${e(x.filename)}</b>`,
        fmtBytes(x.size_bytes),
        `<code>${e(from)}</code> → <code>${e(to)}</code>`,
        st,
        `<span class=mute>${e(fmtWhen(x.created_at))}</span>`,
        x.status === "pending"
          ? `<div class=inline-actions>` +
              `<form class=inline method=post action="/transfers/${encodeURIComponent(x.id)}/accept">${csrfField(ctx.csrfToken)}<button class=small>Accept</button></form>` +
              `<form class=inline method=post action="/transfers/${encodeURIComponent(x.id)}/reject">${csrfField(ctx.csrfToken)}<button class="small danger">Reject</button></form>` +
              `</div>`
          : '<span class=mute>—</span>',
      ];
    });

    const consentRows = snap.devices.map((d) => [
      `<a class=peer-link href="/devices/${encodeURIComponent(d.endpoint_id)}">${e(d.name)}</a>`,
      `<code>${e(d.assigned_ip ?? "—")}</code>`,
      pill(d.send_consent === "auto_accept" ? "ok" : d.send_consent === "deny" ? "fail" : "warn", d.send_consent ?? "prompt"),
      `<form class=inline method=post action="/devices/${encodeURIComponent(d.endpoint_id)}/consent">${csrfField(ctx.csrfToken)}` +
        `<input type=hidden name=back value="/expose/transfers">` +
        `<select name=mode>` +
        (["auto_accept", "prompt", "deny"] as const)
          .map((m) => `<option value="${m}"${(d.send_consent ?? "prompt") === m ? " selected" : ""}>${m}</option>`)
          .join("") +
        `</select><button class="small ghost">Save</button></form>`,
    ]);

    body =
      section(`Peer-to-Peer File Transfers (${snap.transfers.length})`, table(["file", "size", "route", "status", "created", "decision"], xferRows, [1])) +
      section("Device Send Consent Policies", table(["device", "mesh ip", "current policy", "update"], consentRows));
  }

  return layout(ctx, { title: "expose", active: "expose", bandHtml, body });
}

/* Edges, Custom Domains, Internal CA & Relays (/edges[/:tab]) */
export function renderEdgesPage(ctx: ViewContext, snap: WarpSnapshot, tab: "edges" | "domains" | "relays" = "edges"): string {
  const e = escapeHtml;
  const orgOpts = snap.organizations.map((o) => `<option value="${e(o.slug)}">${e(o.name)} (${e(o.slug)})</option>`).join("");
  const edgeById = new Map(snap.edges.map((ed) => [ed.id, ed]));
  const edgeOpts = [
    `<option value="">Internal mesh CA (no public edge)</option>`,
    ...snap.edges.map((ed) => `<option value="${e(ed.id)}">${e(ed.name)} (${e(ed.region)})</option>`),
  ].join("");

  const items: TabItem[] = [
    ["/edges", "Public Edges", "globe", snap.edges.length, "", tab === "edges"],
    ["/edges/domains", "Domains & CA", "key", snap.domains.length, "", tab === "domains"],
    ["/edges/relays", "Relays", "server", snap.relays.length, "", tab === "relays"],
  ];

  const bandHtml = band(ctx.assets, "Edges & Domains", "globe", {
    summary: `<span>${snap.stats.edges_healthy}/${snap.stats.edges_total} edges · ${snap.domains.length} domains · ${snap.internal_cas.length} internal CA · ${snap.stats.relays_healthy}/${snap.stats.relays_total} relays</span>`,
    items,
  });

  let body = "";
  if (tab === "edges") {
    const edgeForm =
      `<form class=stack method=post action="/edges/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>edge name</label><input name=name required placeholder="gate-eu-2">` +
      `<label>wildcard domain</label><input name=domain required placeholder="apps.bresilla.com">` +
      `<label>region</label><input name=region value="eu-central">` +
      `<label>capacity</label><input type=number name=capacity_limit value="200" min="1">` +
      `<label>token TTL (min)</label><input type=number name=ttl_minutes value="60" min="5">` +
      `</div><div class=actions><button>Create edge &amp; mint token</button></div></form>`;

    const edgeRows = snap.edges.map((ed) => [
      `<b>${e(ed.name)}</b><span class=sub>${e(ed.region)} · ${e(ed.public_ip ?? "unregistered")}</span>`,
      `<code>*.${e(ed.domain)}</code>`,
      edgePill(ed.status),
      `${ed.active_tunnels} / ${ed.capacity_limit}`,
      `<span class=mute>${e(fmtWhen(ed.last_heartbeat_at))}</span>`,
      menu(
        `<form method=post action="/edges/${encodeURIComponent(ed.id)}/token">${csrfField(ctx.csrfToken)}<button class=small>Mint registration token</button></form>`,
        `<form method=post action="/edges/${encodeURIComponent(ed.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete edge</button></form>`,
      ),
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Register public edge", edgeForm, { ico: "plus" }) +
      `</div>` +
      section(`Public HTTPS Edges (${snap.edges.length})`, table(["edge", "domain", "status", "capacity", "heartbeat", ""], edgeRows));
  } else if (tab === "domains") {
    const domainForm =
      `<form class=stack method=post action="/domains/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>domain</label><input name=domain required placeholder="apps.bresilla.com">` +
      `<label>target edge</label><select name=edge_id>${edgeOpts}</select>` +
      `<label>TLS mode</label><select name=tls_mode><option value=wildcard_cert>wildcard TLS cert</option><option value=acme_http01>ACME HTTP-01</option><option value=internal_ca>Internal Mesh CA</option></select>` +
      `</div><div class=actions><button>Add custom domain</button></div></form>`;

    const domRows = snap.domains.map((d) => {
      const ed = d.edge_id ? edgeById.get(d.edge_id) : undefined;
      return [
        `<b>${e(d.domain)}</b>`,
        ed ? e(ed.name) : '<span class=mute>internal mesh</span>',
        pill("none", d.tls_mode),
        d.verified ? pill("ok", "verified") : pill("warn", "pending DNS"),
        `<span class=mute>${e(fmtWhen(d.cert_valid_until))}</span>`,
        `<form class=inline method=post action="/domains/${encodeURIComponent(d.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
      ];
    });

    const caRows = snap.internal_cas.map((ca) => [
      `<b>${e(ca.common_name)}</b><span class=sub><code>${e(ca.fingerprint)}</code></span>`,
      pill(ca.status === "active" ? "ok" : ca.status === "rotated" ? "warn" : "fail", ca.status),
      String(ca.issued_certs),
      `<span class=mute>${e(fmtWhen(ca.not_after))}</span>`,
    ]);

    const rotateForm =
      `<form class=inline method=post action="/ca/rotate" style="margin-top:var(--s3)">${csrfField(ctx.csrfToken)}` +
      `<select name=org>${orgOpts}</select><button class="small ghost">Rotate Internal CA</button></form>`;

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add custom domain", domainForm, { ico: "plus" }) +
      `</div>` +
      section(`Custom & Wildcard Domains (${snap.domains.length})`, table(["domain", "edge", "TLS mode", "verification", "cert expires", ""], domRows)) +
      section(`Internal Mesh Certificate Authority (${snap.internal_cas.length})`, table(["common name", "status", "issued certs", "valid until"], caRows, [2]) + rotateForm);
  } else {
    const relayForm =
      `<form class=stack method=post action="/relays/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org><option value="">Deployment-wide</option>${orgOpts}</select>` +
      `<label>relay name</label><input name=name required placeholder="relay-nbg">` +
      `<label>relay URL</label><input name=url required placeholder="https://relay2.bresilla.com">` +
      `<label>region</label><input name=region value="eu-central">` +
      `</div><div class=actions><button>Create relay &amp; mint token</button></div></form>`;

    const relayRows = snap.relays.map((r) => [
      `<b>${e(r.name)}</b><span class=sub>${e(r.region)}</span>`,
      `<code>${e(r.url)}</code>`,
      edgePill(r.status === "suspended" ? "disabled" : r.status),
      `${r.qad_enabled ? pill("ok", "QAD") : pill("none", "no-QAD")} ${pill("none", r.access_mode)}`,
      menu(
        `<form method=post action="/relays/${encodeURIComponent(r.id)}/token">${csrfField(ctx.csrfToken)}<button class=small>Mint relay token</button></form>`,
        `<form method=post action="/relays/${encodeURIComponent(r.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete relay</button></form>`,
      ),
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Register connectivity relay", relayForm, { ico: "plus" }) +
      `</div>` +
      section(`Connectivity Relays (${snap.relays.length})`, table(["relay", "url", "status", "mode", ""], relayRows));
  }

  return layout(ctx, { title: "edges", active: "edges", bandHtml, body });
}

/* Security (/security[/:tab]): Access & Policy Simulator, Device Posture & Compliance, Tags & Node Groups. */
export function renderSecurityPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  tab: "access" | "posture" | "tags",
  sim?: PolicySimQuery | null,
): string {
  const e = escapeHtml;
  const orgOpts = snap.organizations.map((o) => `<option value="${e(o.slug)}">${e(o.name)} (${e(o.slug)})</option>`).join("");
  const netById = new Map(snap.networks.map((n) => [n.id, n]));
  const devById = new Map(snap.devices.map((d) => [d.endpoint_id, d]));
  const netOpts = [
    `<option value="">Organization-wide</option>`,
    ...snap.networks.map((n) => `<option value="${e(n.id)}">${e(n.name)}</option>`),
  ].join("");
  const nonCompliant = snap.posture_evaluations.filter((p) => !p.compliant).length;

  const items: TabItem[] = [
    ["/security", "Access & Simulator", "private", snap.policies.length, "", tab === "access"],
    ["/security/posture", "Posture", "check", snap.posture_definitions.length, nonCompliant ? "warn" : "", tab === "posture"],
    ["/security/tags", "Tags & Groups", "attrs", snap.tags.length + snap.node_groups.length, "", tab === "tags"],
  ];

  const bandHtml = band(ctx.assets, "Security", "private", {
    summary: `<span>${snap.policies.length} ACL rules · ${snap.posture_definitions.length} posture checks (${e(snap.ops.posture_enforcement)}) · ${snap.tags.length} tags · ${snap.node_groups.length} groups</span>`,
    items,
  });

  let body = "";
  if (tab === "access") {
    const devOpts = (selected: string) =>
      snap.devices
        .map((d) => `<option value="${e(d.endpoint_id)}"${selected === d.endpoint_id ? " selected" : ""}>${e(d.name)} (${e((d.tags ?? []).join(",") || "no tags")})</option>`)
        .join("");
    const simSrc = sim?.src || snap.devices[0]?.endpoint_id || "";
    const simDst = sim?.dst || snap.devices[2]?.endpoint_id || snap.devices[0]?.endpoint_id || "";
    const simProto = sim?.protocol || "tcp";
    const simPort = sim?.port || 443;
    const simOut = sim ? simulatePolicy(snap, sim.src, sim.dst, sim.protocol, sim.port) : null;

    const simForm =
      `<form class=stack method=get action="/security">` +
      `<div class=fields>` +
      `<label>source device</label><select name=sim_src>${devOpts(simSrc)}</select>` +
      `<label>destination device</label><select name=sim_dst>${devOpts(simDst)}</select>` +
      `<label>protocol</label><select name=sim_proto>` +
      (["tcp", "udp", "icmp"] as const).map((p) => `<option value="${p}"${simProto === p ? " selected" : ""}>${p}</option>`).join("") +
      `</select>` +
      `<label>port</label><input type=number name=sim_port value="${simPort}" min="1" max="65535">` +
      `</div><div class=actions><button>Simulate traffic</button></div></form>` +
      (simOut
        ? `<div class="sim-result ${simOut.allowed ? "ok" : "fail"}">` +
          `${pill(simOut.allowed ? "ok" : "fail", simOut.allowed ? "ALLOW" : "DENY")}` +
          `<span>${e(simOut.reason)}</span></div>`
        : "");

    const polForm =
      `<form class=stack method=post action="/policies/add">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=back value="/security">` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>scope</label><select name=network_id>${netOpts}</select>` +
      `<label>name</label><input name=name required placeholder="allow-web-to-db">` +
      `<label>action</label><select name=action><option value=allow>allow</option><option value=deny>deny</option></select>` +
      `<label>source</label><input name=src required placeholder="tag:server or group:infra or *">` +
      `<label>destination</label><input name=dst required placeholder="tag:storage or *">` +
      `<label>protocol</label><select name=protocol><option value=any>any</option><option value=tcp>tcp</option><option value=udp>udp</option><option value=icmp>icmp</option></select>` +
      `<label>ports</label><input name=ports value="*">` +
      `<label>priority</label><input type=number name=priority value="200" min="1" max="9999">` +
      `</div><div class=actions><button>Add policy rule</button></div></form>`;

    const polRows = snap.policies.map((p) => [
      String(p.priority),
      `<b>${e(p.name)}</b><span class=sub>${p.network_id ? e(netById.get(p.network_id)?.name ?? shortId(p.network_id)) : "org-wide"}</span>`,
      pill(p.action === "allow" ? "ok" : "fail", p.action),
      `<code>${e(p.src)}</code> → <code>${e(p.dst)}</code>`,
      `<code>${e(p.protocol)}</code> : <code>${e(p.ports)}</code>`,
      `<form class=inline method=post action="/policies/${encodeURIComponent(p.id)}/delete">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="/security"><button class="small danger">Delete</button></form>`,
    ]);

    body =
      section("Policy Simulator", simForm) +
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add policy rule", polForm, { ico: "plus" }) +
      `</div>` +
      section(`ACL Policy Rules (${snap.policies.length})`, table(["prio", "rule", "action", "match", "traffic", ""], polRows, [0]));
  } else if (tab === "posture") {
    const enfForm =
      `<form class=inline method=post action="/posture/enforcement">${csrfField(ctx.csrfToken)}` +
      `<label class=mute>Global enforcement:</label>` +
      `<select name=mode>` +
      (["monitor", "warn", "enforce"] as const)
        .map((m) => `<option value="${m}"${snap.ops.posture_enforcement === m ? " selected" : ""}>${m}</option>`)
        .join("") +
      `</select><button class=small>Update</button></form>`;

    const addDefForm =
      `<form class=stack method=post action="/posture/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>scope</label><select name=network_id>${netOpts}</select>` +
      `<label>check name</label><input name=name required placeholder="kernel-up-to-date">` +
      `<label>expression</label><input name=expression required placeholder="os_version >= 6.6">` +
      `<label>enforcement</label><select name=enforcement><option value=monitor>monitor</option><option value=warn selected>warn</option><option value=enforce>enforce</option></select>` +
      `<label>remediation</label><input name=remediation placeholder="Upgrade host kernel">` +
      `</div><div class=actions><button>Add posture check</button></div></form>`;

    const evalRows = snap.posture_evaluations.map((ev) => {
      const dev = devById.get(ev.endpoint_id);
      return [
        dev ? `<a class=peer-link href="/devices/${encodeURIComponent(dev.endpoint_id)}">${e(dev.name)}</a>` : `<code>${e(shortId(ev.endpoint_id))}</code>`,
        `${ev.score}%`,
        ev.compliant ? pill("ok", "compliant") : pill("warn", "non-compliant"),
        ev.passed.map((c) => pill("ok", c)).join(" ") || '<span class=mute>—</span>',
        ev.failed.map((c) => pill("fail", c)).join(" ") || '<span class=mute>none</span>',
        `<span class=mute>${e(fmtWhen(ev.evaluated_at))}</span>`,
      ];
    });

    const defRows = snap.posture_definitions.map((d) => [
      `<b>${e(d.name)}</b><span class=sub>${d.network_id ? e(netById.get(d.network_id)?.name ?? shortId(d.network_id)) : "org-wide"}</span>`,
      `<code>${e(d.expression)}</code>`,
      pill(d.enforcement === "enforce" ? "fail" : d.enforcement === "warn" ? "warn" : "none", d.enforcement),
      e(d.remediation || "—"),
      `<form class=inline method=post action="/posture/${encodeURIComponent(d.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add posture check", addDefForm, { ico: "plus" }) +
      enfForm +
      `</div>` +
      section(`Fleet Compliance (${snap.posture_evaluations.length})`, table(["device", "score", "status", "passed", "failed", "evaluated"], evalRows, [1])) +
      section(`Posture Definitions (${snap.posture_definitions.length})`, table(["check", "expression", "enforcement", "remediation", ""], defRows));
  } else {
    const tagForm =
      `<form class=stack method=post action="/tags/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>tag name</label><input name=name required pattern="[a-z0-9][a-z0-9_-]{0,47}" placeholder="database">` +
      `<label>description</label><input name=description placeholder="PostgreSQL and Redis nodes">` +
      `</div>` +
      `<div class=options><label class=choice><input type=checkbox name=auto_approve value=1> <b>Auto-approve enrollment</b><span>automatically approve devices enrolling with this tag</span></label></div>` +
      `<div class=actions><button>Create tag</button></div></form>`;

    const groupForm =
      `<form class=stack method=post action="/groups/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>group name</label><input name=name required pattern="[a-z0-9][a-z0-9_-]{0,47}" placeholder="edge-nodes">` +
      `<label>description</label><input name=description placeholder="Public ingress fleet">` +
      `<label>member devices</label><input name=members placeholder="hive,nas (comma-separated hostnames or IDs)">` +
      `</div><div class=actions><button>Create node group</button></div></form>`;

    const tagRows = snap.tags.map((t) => {
      const count = snap.devices.filter((d) => (d.tags ?? []).includes(t.name)).length;
      return [
        `<code>tag:${e(t.name)}</code>`,
        e(t.description || "—"),
        t.auto_approve ? pill("ok", "auto-approve") : pill("none", "manual"),
        String(count),
        `<form class=inline method=post action="/tags/${encodeURIComponent(t.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
      ];
    });

    const groupRows = snap.node_groups.map((g) => [
      `<code>group:${e(g.name)}</code>`,
      e(g.description || "—"),
      g.endpoint_ids
        .map((id) => {
          const d = devById.get(id);
          return d ? pill("none", d.name) : pill("none", shortId(id, 8));
        })
        .join(" ") || '<span class=mute>empty</span>',
      `<form class=inline method=post action="/groups/${encodeURIComponent(g.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Add tag definition", tagForm, { ico: "plus" }) +
      reveal(ctx.assets, "Add node group", groupForm, { ico: "plus", kind: "ghost" }) +
      `</div>` +
      section(`Tag Definitions (${snap.tags.length})`, table(["tag", "description", "enrollment", "devices", ""], tagRows, [3])) +
      section(`Node Groups (${snap.node_groups.length})`, table(["group", "description", "members", ""], groupRows));
  }

  return layout(ctx, { title: "security", active: "security", bandHtml, body });
}

/* Dual-Plane Topology (/topology) */
export function renderTopologyPage(ctx: ViewContext, snap: WarpSnapshot): string {
  const e = escapeHtml;
  const width = 940;
  const managedRows = Math.max(1, snap.networks.length);
  const p2pRows = snap.direct_meshes.length;
  const height = Math.max(420, 170 + managedRows * 125 + p2pRows * 135);

  const lines: string[] = [];
  const nodes: string[] = [];

  const hubX = 115;
  const hubY = 95;
  nodes.push(
    `<g><rect class="topo-node hub" x="${hubX - 95}" y="${hubY - 30}" width="190" height="60" rx="10"/>` +
      `<circle class="topo-dot-ok" cx="${hubX - 78}" cy="${hubY - 8}" r="5"/>` +
      `<text class=topo-label x="${hubX - 66}" y="${hubY - 3}">Control Plane</text>` +
      `<text class=topo-sub x="${hubX - 78}" y="${hubY + 15}">${e(snap.ops.control_url.replace(/^https?:\/\//, ""))}</text></g>`,
  );

  snap.networks.forEach((net, i) => {
    const ny = 100 + i * 125;
    const nx = 365;
    lines.push(`<path class=topo-edge d="M ${hubX + 95} ${hubY} C 245 ${hubY}, 245 ${ny}, ${nx - 80} ${ny}"/>`);
    nodes.push(
      `<g><rect class="topo-node hub" x="${nx - 80}" y="${ny - 26}" width="160" height="52" rx="8"/>` +
        `<text class=topo-label x="${nx - 66}" y="${ny - 4}">${e(net.name)}</text>` +
        `<text class=topo-sub x="${nx - 66}" y="${ny + 14}">${e(net.cidr)} · ${e(net.default_action)}</text></g>`,
    );

    const devs = snap.devices.filter((d) => d.network_id === net.id).slice(0, 4);
    devs.forEach((dev, j) => {
      const dx = 610;
      const dy = ny - 32 + j * 30;
      const cls = dev.path === "relay" ? "topo-relay" : "topo-edge";
      const dotCls = dev.membership_status === "pending" ? "topo-dot-warn" : dev.agent_connected ? "topo-dot-ok" : "topo-dot-none";
      lines.push(`<path class="${cls}" d="M ${nx + 80} ${ny} C 500 ${ny}, 500 ${dy}, ${dx - 65} ${dy}"/>`);
      nodes.push(
        `<g><rect class=topo-node x="${dx - 65}" y="${dy - 12}" width="135" height="24" rx="6"/>` +
          `<circle class="${dotCls}" cx="${dx - 53}" cy="${dy}" r="4"/>` +
          `<text class=topo-sub x="${dx - 43}" y="${dy + 4}">${e((dev.name || shortId(dev.endpoint_id, 8)).slice(0, 13))} · ${e((dev.assigned_ip ?? "").split(".").slice(-1)[0] ?? "")}</text></g>`,
      );
    });
  });

  snap.edges.forEach((edge, idx) => {
    const ex = 835;
    const ey = 95 + idx * 80;
    const dotCls = edge.status === "healthy" ? "topo-dot-ok" : edge.status === "pending" ? "topo-dot-warn" : "topo-dot-fail";
    lines.push(`<path class=topo-edge d="M 680 ${Math.min(ey, 100 + Math.max(0, snap.networks.length - 1) * 125)} C 725 ${ey}, 725 ${ey}, ${ex - 85} ${ey}"/>`);
    nodes.push(
      `<g><rect class=topo-node x="${ex - 85}" y="${ey - 24}" width="170" height="48" rx="8"/>` +
        `<circle class="${dotCls}" cx="${ex - 71}" cy="${ey - 5}" r="4.5"/>` +
        `<text class=topo-label x="${ex - 60}" y="${ey - 1}">${e(edge.name)}</text>` +
        `<text class=topo-sub x="${ex - 71}" y="${ey + 15}">*.${e(edge.domain)} (${edge.active_tunnels})</text></g>`,
    );
  });

  const p2pBaseY = 140 + managedRows * 125;
  snap.direct_meshes.forEach((mesh, idx) => {
    const my = p2pBaseY + idx * 130;
    const mx = 160;
    nodes.push(
      `<g><rect class="topo-node p2p-hub" x="${mx - 95}" y="${my - 28}" width="190" height="56" rx="10"/>` +
        `<circle class="topo-dot-ok" cx="${mx - 78}" cy="${my - 6}" r="5"/>` +
        `<text class=topo-label x="${mx - 66}" y="${my - 2}">P2P: ${e(mesh.name)}</text>` +
        `<text class=topo-sub x="${mx - 78}" y="${my + 15}">${e(mesh.cidr)} · ${e(mesh.role)}</text></g>`,
    );
    mesh.peers.slice(0, 5).forEach((peer, pi) => {
      const px = 420 + (pi % 3) * 185;
      const py = my - 22 + Math.floor(pi / 3) * 48;
      const cls = peer.path === "relay" ? "topo-relay" : "topo-p2p";
      const dotCls = peer.online ? "topo-dot-ok" : "topo-dot-none";
      lines.push(`<path class="${cls}" d="M ${mx + 95} ${my} C 300 ${my}, 300 ${py}, ${px - 75} ${py}"/>`);
      nodes.push(
        `<g><rect class=topo-node x="${px - 75}" y="${py - 15}" width="150" height="30" rx="6"/>` +
          `<circle class="${dotCls}" cx="${px - 62}" cy="${py}" r="4"/>` +
          `<text class=topo-sub x="${px - 52}" y="${py + 4}">${e(peer.hostname.slice(0, 12))} (${e(peer.ip.split(".").slice(-1)[0] ?? "")})</text></g>`,
      );
    });
  });

  const svg =
    `<div class=topo-wrap><svg class=topo-svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Warp Topology">` +
    lines.join("\n") +
    nodes.join("\n") +
    `</svg><div class=topo-legend>` +
    `<span>${dot("ok")}Online / Direct QUIC</span>` +
    `<span>${dot("warn")}Pending / Relay Fallback</span>` +
    `<span>${dot("none")}Offline</span>` +
    `</div></div>`;

  const bandHtml = band(ctx.assets, "Topology", "globe", {
    summary: `<span>${snap.networks.length} managed · ${snap.direct_meshes.length} direct P2P · ${snap.edges.length} edges</span>`,
  });

  return layout(ctx, {
    title: "topology",
    active: "topology",
    bandHtml,
    body: kpiStrip(snap) + section("Managed Control Plane & Direct P2P Topology", svg),
  });
}

/* Admin (/ops[/:tab]): System & Orgs, Users & Roles, API Keys, Audit Logs. */
export function renderOpsPage(
  ctx: ViewContext,
  snap: WarpSnapshot,
  tab: "system" | "users" | "keys" | "logs" = "system",
  logQuery = "",
): string {
  const e = escapeHtml;
  const orgOpts = snap.organizations.map((o) => `<option value="${e(o.slug)}">${e(o.name)} (${e(o.slug)})</option>`).join("");
  const activeKeys = snap.api_keys.filter((k) => !k.revoked_at).length;

  const items: TabItem[] = [
    ["/ops", "System", "settings", snap.organizations.length, "", tab === "system"],
    ["/ops/users", "Users & Roles", "user", snap.users.length, "", tab === "users"],
    ["/ops/keys", "API Keys", "key", activeKeys, "", tab === "keys"],
    ["/ops/logs", "Audit Logs", "history", snap.audit_logs.length, snap.ops.last_audit_ok ? "" : "fail", tab === "logs"],
  ];

  const bandHtml = band(ctx.assets, "Admin", "settings", {
    summary: `<span>${snap.organizations.length} org(s) · ${snap.users.length} users · ${activeKeys} API keys · ${snap.ops.migrations_applied}/${snap.ops.migrations_total} migrations</span>`,
    items,
  });

  let body = "";
  if (tab === "system") {
    const dbSection = section(
      "Control Plane & Database",
      `<dl class=kv>` +
        `<dt>Control URL</dt><dd><code>${e(snap.ops.control_url)}</code></dd>` +
        `<dt>Edge Domain</dt><dd><code>*.${e(snap.ops.edge_domain)}</code></dd>` +
        `<dt>Migrations</dt><dd>${pill("ok", `${snap.ops.migrations_applied}/${snap.ops.migrations_total} applied`)}</dd>` +
        `<dt>Posture Mode</dt><dd>${pill(snap.ops.posture_enforcement === "enforce" ? "fail" : "warn", snap.ops.posture_enforcement)}</dd>` +
        `<dt>Audit Chain</dt><dd>${snap.ops.last_audit_ok ? pill("ok", `intact (${snap.ops.last_audit_events} events)`) : pill("fail", "broken")}</dd>` +
        `</dl>` +
        `<div class=inline-actions style="margin-top:var(--s4)">` +
        `<form class=inline method=post action="/ops/migrate">${csrfField(ctx.csrfToken)}<button class=small>Run DB migrations</button></form>` +
        `<form class=inline method=post action="/ops/gen-key">${csrfField(ctx.csrfToken)}<button class="small ghost">Generate deployment secrets</button></form>` +
        `<form class=inline method=post action="/ops/audit-verify">${csrfField(ctx.csrfToken)}<select name=org>${orgOpts}</select><button class="small ghost">Verify audit chain</button></form>` +
        `</div>`,
    );

    const exportBox = box(
      ctx.assets,
      "Exports",
      `<p class=mute>Download generated inventory and config files from both managed and P2P meshes.</p>` +
        `<div class=inline-actions>` +
        btn(ctx.assets, "/export/snapshot.json", "Snapshot JSON", "download", { small: true }) +
        btn(ctx.assets, "/export/hosts", "/etc/hosts", "download", { small: true, ghost: true }) +
        btn(ctx.assets, "/export/ssh-config", "SSH Config", "download", { small: true, ghost: true }) +
        `</div>`,
      "download",
    );

    const orgForm =
      `<form class=stack method=post action="/orgs/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>name</label><input name=name required placeholder="Studio">` +
      `<label>slug</label><input name=slug required pattern="[a-z0-9][a-z0-9-]{0,47}" placeholder="studio">` +
      `</div>` +
      `<div class=options><label class=choice><input type=checkbox name=quick_enroll value=1 checked> <b>Quick enroll</b><span>allow devices to join into the pending approval queue</span></label></div>` +
      `<div class=actions><button>Create organization</button></div></form>`;

    const orgRows = snap.organizations.map((o) => [
      `<b>${e(o.name)}</b><span class=sub><code>${e(o.slug)}</code></span>`,
      o.quick_enroll_enabled ? pill("ok", "enabled") : pill("none", "disabled"),
      String(snap.networks.filter((n) => n.organization_id === o.id).length),
      String(snap.devices.filter((d) => d.organization_id === o.id).length),
      `v${o.snapshot_version}`,
      `<form class=inline method=post action="/orgs/${encodeURIComponent(o.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    body =
      `<div class=cols><div>${dbSection}</div><div class=side>${exportBox}</div></div>` +
      section(
        `Organizations (${snap.organizations.length})`,
        reveal(ctx.assets, "New organization", orgForm, { ico: "plus" }) +
          table(["organization", "quick enroll", "networks", "devices", "snapshot", ""], orgRows, [2, 3]),
      );
  } else if (tab === "users") {
    const roleNames = snap.roles.map((r) => r.name);
    const roleOpts = (current: string) =>
      (roleNames.length ? roleNames : ["owner", "operator", "viewer"])
        .map((r) => `<option value="${e(r)}"${current === r ? " selected" : ""}>${e(r)}</option>`)
        .join("");

    const inviteForm =
      `<form class=stack method=post action="/users/invite">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>name</label><input name=name required placeholder="Alice">` +
      `<label>email</label><input type=email name=email required placeholder="alice@bresilla.com">` +
      `<label>role</label><select name=role>${roleOpts("operator")}</select>` +
      `</div><div class=actions><button>Invite user</button></div></form>`;

    const roleForm =
      `<form class=stack method=post action="/roles/add">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>role name</label><input name=name required placeholder="auditor">` +
      `<label>position</label><input type=number name=position value="250" min="1" max="999">` +
      `<label>permissions</label><input name=permissions value="device:read,audit:read" placeholder="device:read,tunnel:create">` +
      `</div><div class=actions><button>Create custom role</button></div></form>`;

    const userRows = snap.users.map((u) => [
      `<b>${e(u.name)}</b><span class=sub><code>${e(u.email)}</code></span>`,
      `<form class=inline method=post action="/users/${encodeURIComponent(u.id)}/role">${csrfField(ctx.csrfToken)}<select name=role>${roleOpts(u.role)}</select><button class="small ghost">Set</button></form>`,
      pill(u.status === "active" ? "ok" : u.status === "invited" ? "warn" : "fail", u.status),
      `<span class=mute>${e(fmtWhen(u.last_active_at))}</span>`,
      `<form class=inline method=post action="/users/${encodeURIComponent(u.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Remove</button></form>`,
    ]);

    const roleRows = snap.roles.map((r) => [
      String(r.position),
      `<b>${e(r.name)}</b>`,
      `<span class=tag-list>${r.permissions.map((p) => pill("none", p)).join("")}</span>`,
      r.name !== "owner"
        ? `<form class=inline method=post action="/roles/${encodeURIComponent(r.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`
        : '<span class=mute>built-in</span>',
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Invite user", inviteForm, { ico: "plus" }) +
      reveal(ctx.assets, "Add custom role", roleForm, { ico: "plus", kind: "ghost" }) +
      `</div>` +
      section(`Users (${snap.users.length})`, table(["user", "role", "status", "last active", ""], userRows)) +
      section(`Roles & Permissions (${snap.roles.length})`, table(["pos", "role", "permissions", ""], roleRows, [0]));
  } else if (tab === "keys") {
    const keyForm =
      `<form class=stack method=post action="/keys/create">${csrfField(ctx.csrfToken)}` +
      `<div class=fields>` +
      `<label>organization</label><select name=org required>${orgOpts}</select>` +
      `<label>name</label><input name=name required placeholder="ci-runner">` +
      `<label>scopes</label><input name=scopes value="network:read,token:create" placeholder="network:read,tunnel:write">` +
      `<label>TTL (days)</label><input type=number name=ttl_days value="90" min="1" max="3650">` +
      `</div><div class=actions><button>Create API key</button></div></form>`;

    const keyRows = snap.api_keys.map((k) => [
      `<b>${e(k.name)}</b><span class=sub><code>${e(k.prefix)}…</code></span>`,
      `<span class=tag-list>${k.scopes.map((s) => pill("none", s)).join("")}</span>`,
      `<span class=mute>${e(fmtWhen(k.expires_at))}</span>`,
      k.revoked_at ? pill("fail", "revoked") : pill("ok", "active"),
      !k.revoked_at
        ? `<form class=inline method=post action="/keys/${encodeURIComponent(k.id)}/revoke">${csrfField(ctx.csrfToken)}<button class="small danger">Revoke</button></form>`
        : `<span class=mute>${e(fmtWhen(k.revoked_at))}</span>`,
    ]);

    body =
      `<div class=toolbar>` +
      reveal(ctx.assets, "Create API key", keyForm, { ico: "key" }) +
      `</div>` +
      section(`API Keys (${snap.api_keys.length})`, table(["key", "scopes", "expires", "state", ""], keyRows));
  } else {
    const q = logQuery.trim().toLowerCase();
    const filtered = snap.audit_logs.filter(
      (l) => !q || `${l.actor} ${l.action} ${l.resource} ${l.detail} ${l.outcome}`.toLowerCase().includes(q),
    );
    const logRows = filtered.map((l) => [
      String(l.sequence),
      `<span class=mute>${e(fmtWhen(l.time))}</span>`,
      `<code>${e(l.actor)}</code>`,
      `<code>${e(l.action)}</code>`,
      e(l.resource),
      pill(l.outcome === "ok" ? "ok" : l.outcome === "denied" ? "warn" : "fail", l.outcome),
      `<span class=mute>${e(l.detail || "—")}</span>`,
    ]);

    body =
      `<div class=toolbar>` +
      `<form method=get action="/ops/logs" class=joined>` +
      `<input name=q value="${e(logQuery)}" placeholder="Filter actor, action, resource…">` +
      `<button class=ghost>${icon(ctx.assets, "search")}</button></form>` +
      `<form class=inline method=post action="/ops/audit-verify">${csrfField(ctx.csrfToken)}<input type=hidden name=back value="/ops/logs"><select name=org>${orgOpts}</select><button class="small ghost">Verify HMAC chain</button></form>` +
      `</div>` +
      section(`Audit Log Stream (${filtered.length})`, table(["seq", "time", "actor", "action", "resource", "outcome", "detail"], logRows, [0]));
  }

  return layout(ctx, { title: "admin", active: "ops", bandHtml, body });
}

const SAFE_EXPORT_HOST_RE = /^[A-Za-z0-9._-]+$/;

function isSafeExportHost(raw: string): boolean {
  return SAFE_EXPORT_HOST_RE.test(raw) && !raw.startsWith("-");
}

export function buildHostsExport(snap: WarpSnapshot): string {
  const lines = ["# Generated by warp.bresilla.com (Warp)"];
  for (const d of snap.devices) {
    if (d.assigned_ip && d.name && isIP(d.assigned_ip) !== 0 && isSafeExportHost(d.name)) {
      lines.push(`${d.assigned_ip}\t${d.name}.warp`);
    }
  }
  for (const hr of snap.hostname_routes) {
    if (hr.enabled && hr.target_ip && hr.hostname && isIP(hr.target_ip) !== 0 && isSafeExportHost(hr.hostname)) {
      lines.push(`${hr.target_ip}\t${hr.hostname}`);
    }
  }
  for (const m of snap.direct_meshes) {
    if (!isSafeExportHost(m.name)) continue;
    for (const p of m.peers) {
      if (p.ip && p.hostname && isIP(p.ip) !== 0 && isSafeExportHost(p.hostname)) {
        lines.push(`${p.ip}\t${p.hostname}.${m.name}.p2p.warp`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function buildSshExport(snap: WarpSnapshot): string {
  const blocks = ["# Generated by warp.bresilla.com (Warp)"];
  for (const d of snap.devices) {
    if (!d.assigned_ip || !d.name || isIP(d.assigned_ip) === 0 || !isSafeExportHost(d.name)) continue;
    blocks.push(`Host ${d.name}.warp\n  HostName ${d.assigned_ip}\n  User root\n`);
  }
  for (const m of snap.direct_meshes) {
    if (!isSafeExportHost(m.name)) continue;
    for (const p of m.peers) {
      if (!p.ip || !p.hostname || isIP(p.ip) === 0 || !isSafeExportHost(p.hostname)) continue;
      blocks.push(`Host ${p.hostname}.${m.name}\n  HostName ${p.ip}\n  User root\n`);
    }
  }
  return `${blocks.join("\n")}\n`;
}
