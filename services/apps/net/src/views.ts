import { isIP } from "node:net";
import NET_CSS from "./net.css" with { type: "text" };
import {
  band,
  btn,
  dot,
  escapeHtml,
  icon,
  renderPage,
  reveal,
  type Crumb,
  type Identity,
  type NavLink,
  type SiteUiAssets,
} from "../../../lib";
import {
  EXPIRY_LABELS,
  checkPeerReachability,
  cidrCapacity,
  classifyPeer,
  compareIps,
  groupCidrs,
  nextFreeIpv4,
  type NetPeer,
  type NetSnapshot,
  type PeerFilter,
  type PeerStatusKind,
} from "./types";


export interface ViewContext {
  assets: SiteUiAssets;
  identity: Identity;
  csrfToken: string;
  nets: readonly string[];
  net: string;
  here: string;
  flash?: string;
}

function size(n: number): string {
  let value = n;
  for (const unit of ["B", "KiB", "MiB", "GiB"] as const) {
    if (value < 1024) return `${value.toFixed(0)} ${unit}`;
    value /= 1024;
  }
  return `${value.toFixed(1)} TiB`;
}

function ago(ts: number, nowSec: number): string {
  if (!ts) return "never";
  const s = Math.max(0, nowSec - ts);
  for (const [unit, length] of [
    ["d", 86400],
    ["h", 3600],
    ["m", 60],
  ] as const) {
    if (s >= length) return `${Math.floor(s / length)}${unit} ago`;
  }
  return `${s}s ago`;
}

function formatExpiry(ts: number | null): string {
  const d = new Date((ts || 0) * 1000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mon = months[d.getMonth()] ?? "Jan";
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${mon} ${day} ${hh}:${mm}`;
}

function statusBadge(peer: NetPeer, nowSec: number): { html: string; sub: string; kind: PeerStatusKind } {
  const kind = classifyPeer(peer, nowSec);
  if (kind === "disabled") return { html: `${dot("fail")}disabled`, sub: "", kind };
  if (kind === "expired") {
    return { html: `${dot("fail")}expired`, sub: `expired ${formatExpiry(peer.inviteExpires)}`, kind };
  }
  if (kind === "invited") {
    return { html: `${dot("warn")}invited`, sub: `until ${formatExpiry(peer.inviteExpires)}`, kind };
  }
  if (kind === "online") {
    return { html: `${dot("ok")}online`, sub: `handshake ${ago(peer.handshake, nowSec)}`, kind };
  }
  return {
    html: `${dot("none")}offline`,
    sub: peer.handshake ? `last seen ${ago(peer.handshake, nowSec)}` : "not seen yet",
    kind,
  };
}

function statusRank(kind: PeerStatusKind): number {
  return { online: 0, invited: 1, expired: 2, offline: 3, disabled: 4 }[kind];
}

function menu(...items: string[]): string {
  return `<details class=menu><summary>Manage</summary><div>${items.join("")}</div></details>`;
}

function step(number: number, title: string): string {
  return `<div class=step><span>STEP ${number}</span>${escapeHtml(title)}</div>`;
}

function csrfField(token: string): string {
  return `<input type=hidden name=csrf value="${escapeHtml(token)}">`;
}

export function renderLayout(ctx: ViewContext, title: string, body: string, active: string): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const links: NavLink[] = [
    ["peers", `${base}/`, "Peers"],
    ["groups", `${base}/-/groups`, "Groups"],
    ["access", `${base}/-/access`, "Access"],
    ["topology", `${base}/-/topology`, "Topology"],
  ];
  return renderPage(ctx.assets, {
    site: "net",
    title,
    body,
    links,
    active,
    user: ctx.identity.user,
    here: ctx.here,
    flash: ctx.flash,
    extraCss: NET_CSS,
    accountMenuItems: ctx.identity.user ? [[`${base}/-/ops`, "Admin & Ops", "settings"]] : undefined,
  });
}

function renderHead(
  ctx: ViewContext,
  snap: NetSnapshot,
  title: string,
  action = "",
  crumbs: readonly Crumb[] = [],
): string {
  const netsHtml = ctx.nets
    .map((n) => `<a href="/${encodeURIComponent(n)}/" class="${n === ctx.net ? "on" : ""}">${escapeHtml(n)}</a>`)
    .join("");
  const parts = [netsHtml, `<span>${escapeHtml(snap.range)}</span>`];
  if (snap.endpoint) parts.push(`<span>${escapeHtml(snap.endpoint)}</span>`);
  const summary = `<div class=facts>${parts.join(" <span>·</span> ")}</div>${action}`;
  return band(ctx.assets, title, "globe", { crumbs, summary });
}

const SAFE_HOST_RE = /^[A-Za-z0-9._-]+$/;

function isSafeHost(raw: string): boolean {
  return SAFE_HOST_RE.test(raw) && !raw.startsWith("-");
}

export function buildHostsExport(snap: NetSnapshot): string {
  const safeNet = isSafeHost(snap.net) ? snap.net : "net";
  const safeRange = snap.range.replace(/[\r\n]/g, "");
  const lines = [`# ${safeNet} (${safeRange}) overlay hosts`];
  if (snap.serverIp && isIP(snap.serverIp) !== 0) {
    lines.push(`${snap.serverIp}\tinnernet-server.${safeNet} innernet-server`);
  }
  for (const p of [...snap.peers].sort((a, b) => compareIps(a.ip, b.ip))) {
    if (p.disabled) continue;
    if (!isSafeHost(p.name) || isIP(p.ip) === 0) continue;
    lines.push(`${p.ip}\t${p.name}.${safeNet} ${p.name}`);
  }
  return `${lines.join("\n")}\n`;
}

export function buildSshExport(snap: NetSnapshot): string {
  const safeNet = isSafeHost(snap.net) ? snap.net : "net";
  const safeRange = snap.range.replace(/[\r\n]/g, "");
  const blocks = [`# ${safeNet} (${safeRange}) SSH overlay hosts`];
  for (const p of [...snap.peers].sort((a, b) => compareIps(a.ip, b.ip))) {
    if (p.disabled) continue;
    if (!isSafeHost(p.name) || isIP(p.ip) === 0) continue;
    blocks.push(`Host ${p.name} ${p.name}.${safeNet}\n  HostName ${p.ip}`);
  }
  return `${blocks.join("\n\n")}\n`;
}

export function renderPeersPage(
  ctx: ViewContext,
  snap: NetSnapshot,
  filter: PeerFilter = {},
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const groups = groupCidrs(snap.cidrs);
  const groupNames = new Map(snap.cidrs.map((c) => [c.id, c.name]));

  let online = 0;
  let offline = 0;
  let invited = 0;
  let expired = 0;
  let disabled = 0;
  let admins = 0;
  let totalRx = 0;
  let totalTx = 0;

  const classified = snap.peers.map((p) => {
    const st = statusBadge(p, nowSec);
    if (st.kind === "online") online++;
    else if (st.kind === "offline") offline++;
    else if (st.kind === "invited") invited++;
    else if (st.kind === "expired") expired++;
    else if (st.kind === "disabled") disabled++;
    if (p.admin) admins++;
    totalRx += p.rx;
    totalTx += p.tx;
    return { peer: p, st, groupName: groupNames.get(p.cidrId) ?? "?" };
  });

  const activeTotal = Math.max(1, snap.peers.length - disabled);
  const onlinePct = Math.round((online / activeTotal) * 100);
  const pendingInvites = invited + expired;
  const kpis =
    `<div class=kpis>` +
    `<div class=kpi><span class=label>Online</span><span class=val>${online}<span class=sub>/ ${snap.peers.length} peers</span></span>` +
    `<div class="meter ok"><i style="width:${onlinePct}%"></i></div><span class=sub>${onlinePct}% of active peers reachable</span></div>` +
    `<div class=kpi><span class=label>Overlay Traffic</span><span class=val>${size(totalRx + totalTx)}</span>` +
    `<span class=sub>↓ ${size(totalRx)} · ↑ ${size(totalTx)}</span></div>` +
    `<div class=kpi><span class=label>Invitations</span><span class=val>${pendingInvites}${expired ? ` <span class="pill fail">${expired} expired</span>` : ""}</span>` +
    `<span class=sub>${invited} valid · ${disabled} disabled</span></div>` +
    `<div class=kpi><span class=label>Groups &amp; Access</span><span class=val>${groups.length}<span class=sub>groups</span></span>` +
    `<span class=sub>${snap.associations.length} active access rules · ${admins} admins</span></div>` +
    `</div>`;

  const expiredBanner = expired
    ? `<div class=alert-banner><span>${dot("warn")}<b>${expired} expired invitation${expired === 1 ? "" : "s"}</b> still unredeemed. Review and disable or re-invite.</span>` +
      `<a class="btn sm" href="${base}/?state=invited">Show invitations</a></div>`
    : "";

  const q = (filter.q || "").trim().toLowerCase();
  const stateFilter = filter.state || "all";
  const groupFilter = filter.group || "";
  const sort = filter.sort || "ip";

  const filtered = classified
    .filter(({ peer, st, groupName }) => {
      if (stateFilter === "online" && st.kind !== "online") return false;
      if (stateFilter === "offline" && st.kind !== "offline") return false;
      if (stateFilter === "invited" && st.kind !== "invited" && st.kind !== "expired") return false;
      if (stateFilter === "disabled" && st.kind !== "disabled") return false;
      if (stateFilter === "admin" && !peer.admin) return false;
      if (groupFilter && groupName !== groupFilter) return false;
      if (q) {
        const hay = `${peer.name} ${peer.ip} ${peer.endpoint} ${peer.publicKey} ${groupName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sort === "name") return a.peer.name.localeCompare(b.peer.name);
      if (sort === "status") return statusRank(a.st.kind) - statusRank(b.st.kind) || compareIps(a.peer.ip, b.peer.ip);
      if (sort === "traffic") return b.peer.rx + b.peer.tx - (a.peer.rx + a.peer.tx) || compareIps(a.peer.ip, b.peer.ip);
      if (sort === "handshake") return b.peer.handshake - a.peer.handshake || compareIps(a.peer.ip, b.peer.ip);
      return compareIps(a.peer.ip, b.peer.ip);
    });

  const pillUrl = (state: string) => {
    const params = new URLSearchParams();
    if (filter.q) params.set("q", filter.q);
    if (state !== "all") params.set("state", state);
    if (groupFilter) params.set("group", groupFilter);
    if (sort !== "ip") params.set("sort", sort);
    const qs = params.toString();
    return qs ? `${base}/?${qs}` : `${base}/`;
  };

  const pills = (
    [
      ["all", "All", snap.peers.length],
      ["online", "Online", online],
      ["offline", "Offline", offline],
      ["invited", "Invited", pendingInvites],
      ["disabled", "Disabled", disabled],
      ["admin", "Admins", admins],
    ] as const
  )
    .map(
      ([key, label, count]) =>
        `<a class="fpill${stateFilter === key ? " on" : ""}" href="${pillUrl(key)}">${label} <b>${count}</b></a>`,
    )
    .join("");

  const groupOpts =
    `<option value="">All groups</option>` +
    groups
      .map((g) => `<option value="${escapeHtml(g.name)}"${groupFilter === g.name ? " selected" : ""}>${escapeHtml(g.name)}</option>`)
      .join("");
  const sortOpts = (
    [
      ["ip", "Sort: IP"],
      ["status", "Sort: Status"],
      ["traffic", "Sort: Traffic"],
      ["handshake", "Sort: Handshake"],
      ["name", "Sort: Name"],
    ] as const
  )
    .map(([k, label]) => `<option value="${k}"${sort === k ? " selected" : ""}>${label}</option>`)
    .join("");

  const toolbar =
    `<div class=toolbar>` +
    `<form class=search method=get action="${base}/">` +
    (stateFilter !== "all" ? `<input type=hidden name=state value="${escapeHtml(stateFilter)}">` : "") +
    `<input type=search name=q value="${escapeHtml(filter.q || "")}" placeholder="Filter peers by name, IP, endpoint, key…">` +
    `<select name=group>${groupOpts}</select>` +
    `<select name=sort>${sortOpts}</select>` +
    `<button class=small>Filter</button>` +
    `</form>` +
    btn(ctx.assets, `${base}/-/export/hosts`, "/etc/hosts", "download", { ghost: true }) +
    btn(ctx.assets, `${base}/-/new`, "New peer", "plus", { primary: true }) +
    `</div>` +
    `<div class=filter-pills>${pills}</div>`;

  const rows = filtered
    .map(({ peer: p, st, groupName }) => {
      const toggle = p.disabled ? "enable" : "disable";
      const encodedName = encodeURIComponent(p.name);
      const actions = menu(
        `<a class=item href="${base}/-/peer/${encodedName}">Inspect peer</a>`,
        `<form method=post action="${base}/-/peer/${encodedName}/rename">${csrfField(ctx.csrfToken)}` +
          `<input name=new required placeholder="new name" pattern="[a-z0-9][a-z0-9-]*"><button class=small>Rename</button></form>`,
        `<form method=post action="${base}/-/peer/${encodedName}/${toggle}">${csrfField(ctx.csrfToken)}` +
          `<button class="small ${p.disabled ? "" : "danger"}">${toggle[0].toUpperCase()}${toggle.slice(1)} ${escapeHtml(p.name)}</button></form>`,
      );
      const traffic = p.rx || p.tx ? `↓ ${size(p.rx)} · ↑ ${size(p.tx)}` : "";
      const adminPill = p.admin ? " <span class=pill>admin</span>" : "";
      return (
        `<tr><td><a class=peer-link href="${base}/-/peer/${encodedName}">${escapeHtml(p.name)}</a>${adminPill}` +
        `<span class=sub>${escapeHtml(groupName)}</span></td>` +
        `<td><code>${escapeHtml(p.ip)}</code></td>` +
        `<td class=nowrap>${st.html}<span class=sub>${escapeHtml(st.sub)}</span></td>` +
        `<td class="mute nowrap hide-narrow">${escapeHtml(p.endpoint)}</td>` +
        `<td class="num mute nowrap hide-narrow">${traffic}</td>` +
        `<td class=num>${actions}</td></tr>`
      );
    })
    .join("");

  const emptyMsg = snap.peers.length
    ? "No peers match the current filter."
    : "No peers yet. Invite the first one.";
  const table = rows
    ? `<div class=scroll><table><tr><th>Peer</th><th>Address</th><th>Status</th><th class=hide-narrow>Endpoint</th>` +
      `<th class="num hide-narrow">Traffic</th><th></th></tr>${rows}</table></div>`
    : `<div class="card empty">${emptyMsg}</div>`;

  return renderLayout(ctx, "peers", renderHead(ctx, snap, "Peers") + kpis + expiredBanner + toolbar + table, "peers");
}

export function renderPeerDetailPage(
  ctx: ViewContext,
  snap: NetSnapshot,
  peer: NetPeer,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const encodedName = encodeURIComponent(peer.name);
  const byId = new Map(snap.cidrs.map((c) => [c.id, c]));
  const group = byId.get(peer.cidrId);
  const st = statusBadge(peer, nowSec);
  const copyIcon = icon(ctx.assets, "copy");
  const toggle = peer.disabled ? "enable" : "disable";

  const reachablePeers = snap.peers
    .filter((other) => other.name !== peer.name && checkPeerReachability(snap, peer, other).allowed)
    .sort((a, b) => compareIps(a.ip, b.ip));

  const associatedGroups = snap.associations
    .filter((a) => a.cidrId1 === peer.cidrId || a.cidrId2 === peer.cidrId)
    .map((a) => byId.get(a.cidrId1 === peer.cidrId ? a.cidrId2 : a.cidrId1))
    .filter((g): g is NonNullable<typeof g> => Boolean(g));

  const peerChipsHtml = reachablePeers.length
    ? `<div class=peer-chips>` +
      reachablePeers
        .map((other) => {
          const ost = statusBadge(other, nowSec);
          const dotKind = ost.kind === "online" ? "ok" : ost.kind === "invited" ? "warn" : ost.kind === "disabled" || ost.kind === "expired" ? "fail" : "none";
          return `<a class=peer-chip href="${base}/-/peer/${encodeURIComponent(other.name)}">${dot(dotKind)}${escapeHtml(other.name)} <code>${escapeHtml(other.ip)}</code></a>`;
        })
        .join("") +
      `</div>`
    : `<p class=mute>Only reaches coordinator (${escapeHtml(snap.serverIp || "innernet-server")}).</p>`;

  const candidatesHtml = peer.candidates.length
    ? peer.candidates.map((c) => `<code>${escapeHtml(c)}</code>`).join(" ")
    : '<span class=mute>none reported</span>';

  const leftCol =
    `<div class=card-stack>` +
    `<div class=panel-card><h3>Identity &amp; WireGuard</h3><dl class=kv>` +
    `<dt>Status</dt><dd>${st.html}${st.sub ? ` <span class=mute>· ${escapeHtml(st.sub)}</span>` : ""}</dd>` +
    `<dt>Overlay IP</dt><dd><code id=peer-ip>${escapeHtml(peer.ip)}</code> <button class=iconbtn title=copy data-copy=peer-ip>${copyIcon}</button></dd>` +
    `<dt>Group</dt><dd><a href="${base}/-/groups"><b>${escapeHtml(group?.name ?? "?")}</b></a> <span class=mute>${group ? `${escapeHtml(group.ip)}/${group.prefix}` : ""}</span></dd>` +
    `<dt>Role</dt><dd>${peer.admin ? '<span class="pill ok">innernet admin</span>' : '<span class=mute>standard peer</span>'}</dd>` +
    `<dt>Public key</dt><dd><code id=peer-key>${escapeHtml(peer.publicKey)}</code> <button class=iconbtn title=copy data-copy=peer-key>${copyIcon}</button></dd>` +
    `<dt>Endpoint</dt><dd>${peer.endpoint ? `<code>${escapeHtml(peer.endpoint)}</code>` : '<span class=mute>none</span>'}</dd>` +
    `<dt>Candidates</dt><dd>${candidatesHtml}</dd>` +
    `<dt>Keepalive</dt><dd>${peer.keepalive ? `${peer.keepalive}s` : '<span class=mute>off</span>'}</dd>` +
    `<dt>Traffic</dt><dd>↓ ${size(peer.rx)} · ↑ ${size(peer.tx)}</dd>` +
    `</dl></div>` +
    `<div class=panel-card><h3>Reachability (${reachablePeers.length} peer${reachablePeers.length === 1 ? "" : "s"})</h3>` +
    `<p class=mute>Reaches coordinator, all peers in <b>${escapeHtml(group?.name ?? "?")}</b>${associatedGroups.length ? `, plus ${associatedGroups.map((g) => `<b>${escapeHtml(g.name)}</b>`).join(", ")}` : ""}.</p>` +
    peerChipsHtml +
    `</div>` +
    `</div>`;

  const rightCol =
    `<div class=card-stack>` +
    `<div class=panel-card><h3>Quick Commands</h3>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=cmd-ssh>${copyIcon}</button><pre id=cmd-ssh>ssh ${escapeHtml(peer.ip)}</pre></div>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=cmd-fetch>${copyIcon}</button><pre id=cmd-fetch>sudo innernet fetch ${escapeHtml(ctx.net)}</pre></div>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=cmd-gopass>${copyIcon}</button><pre id=cmd-gopass>sudo cat /etc/innernet/${escapeHtml(ctx.net)}.conf | gopass insert -m services/${escapeHtml(peer.name)}/innernet/${escapeHtml(ctx.net)}</pre></div>` +
    `</div>` +
    `<div class=panel-card><h3>Manage Peer</h3>` +
    `<form method=post action="${base}/-/peer/${encodedName}/rename">${csrfField(ctx.csrfToken)}` +
    `<div class=fields><label class=wide>Rename peer<input name=new required value="${escapeHtml(peer.name)}" pattern="[a-z0-9][a-z0-9-]*"></label></div>` +
    `<p><button class=small>Rename</button></p></form>` +
    `<div class=action-row>` +
    `<form method=post action="${base}/-/peer/${encodedName}/${toggle}">${csrfField(ctx.csrfToken)}` +
    `<button class="small ${peer.disabled ? "" : "danger"}">${toggle[0].toUpperCase()}${toggle.slice(1)} peer</button></form>` +
    `</div></div>` +
    `</div>`;

  const body =
    renderHead(ctx, snap, peer.name, "", [[`${base}/`, "Peers"]]) +
    `<div class=split>${leftCol}${rightCol}</div>`;
  return renderLayout(ctx, peer.name, body, "peers");
}

export function renderNewPeerPage(ctx: ViewContext, snap: NetSnapshot, invite = "", peer = ""): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const crumbs: Crumb[] = [[`${base}/`, "Peers"]];
  if (invite) {
    const copyIcon = icon(ctx.assets, "copy");
    const body =
      renderHead(ctx, snap, `Invitation for ${peer}`, "", crumbs) +
      '<div class=flash>Save it now: it holds the peer\'s first key and is not shown again.</div>' +
      step(1, "Download the invitation") +
      `<p><button data-save=invite data-type="application/toml" data-name="${escapeHtml(peer)}.toml">Download ${escapeHtml(peer)}.toml</button></p>` +
      step(2, "Install it on the machine") +
      `<div class=cmd><button class=iconbtn title=copy data-copy=install>${copyIcon}</button>` +
      `<pre id=install>sudo innernet install --default-name --no-write-hosts ${escapeHtml(peer)}.toml\n` +
      `sudo systemctl start innernet-${escapeHtml(ctx.net)}</pre></div>` +
      step(3, "Keep its identity in gopass") +
      `<div class=cmd><button class=iconbtn title=copy data-copy=keep>${copyIcon}</button>` +
      `<pre id=keep>sudo cat /etc/innernet/${escapeHtml(ctx.net)}.conf | gopass insert -m services/${escapeHtml(peer)}/innernet/${escapeHtml(ctx.net)}</pre></div>` +
      `<pre id=invite hidden>${escapeHtml(invite)}</pre><p><a href="${base}/">Back to peers</a> · <a href="${base}/-/peer/${encodeURIComponent(peer)}">Inspect ${escapeHtml(peer)}</a></p>`;
    return renderLayout(ctx, "new peer", body, "peers");
  }

  const used = new Set(snap.peers.map((p) => p.ip));
  const options = groupCidrs(snap.cidrs)
    .map((c) => {
      const next = nextFreeIpv4(c, used);
      return `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)} · ${escapeHtml(c.ip)}/${c.prefix}${next ? ` (next: ${next})` : ""}</option>`;
    })
    .join("");
  const expiry = Object.entries(EXPIRY_LABELS)
    .map(([k, v]) => `<option value="${k}"${k === "7d" ? " selected" : ""}>${escapeHtml(v)}</option>`)
    .join("");
  const body =
    renderHead(ctx, snap, "New peer", "", crumbs) +
    `<form method=post action="${base}/-/new" class=card style="max-width:740px;margin-top:var(--s5)">${csrfField(ctx.csrfToken)}<div class=fields>` +
    `<label class=wide>Name, as the machine's hostname<input name=name required placeholder="fair" pattern="[a-z0-9][a-z0-9-]*" autofocus></label>` +
    `<label>Group<select name=group required>${options}</select></label>` +
    `<label>Static IP (optional; blank = auto-assign)<input name=ip placeholder="auto (next free in group)"></label>` +
    `<label>Invitation valid for<select name=expires>${expiry}</select></label>` +
    `<label class="choice wide"><input type=checkbox name=admin value=1> Admin: may add peers and groups from it</label>` +
    `</div><p><button>Make invitation</button></p></form>` +
    `<p class=mute>Leave Static IP blank to auto-assign the next free address in the group, or enter a fixed address inside the group's CIDR. The invitation holds a first key that the machine replaces as it joins.</p>`;
  return renderLayout(ctx, "new peer", body, "peers");
}

export function renderGroupsPage(ctx: ViewContext, snap: NetSnapshot, nowSec = Math.floor(Date.now() / 1000)): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const groups = groupCidrs(snap.cidrs);
  const used = new Set(snap.peers.map((p) => p.ip));
  const names = new Map(snap.cidrs.map((c) => [c.id, c.name]));

  const reaches = new Map<number, string[]>();
  for (const a of snap.associations) {
    reaches.set(a.cidrId1, [...(reaches.get(a.cidrId1) ?? []), names.get(a.cidrId2) ?? "?"]);
    reaches.set(a.cidrId2, [...(reaches.get(a.cidrId2) ?? []), names.get(a.cidrId1) ?? "?"]);
  }

  const parents = snap.cidrs
    .filter((c) => c.name !== "innernet-server")
    .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)} · ${escapeHtml(c.ip)}/${c.prefix}</option>`)
    .join("");

  const newGroupForm =
    `<form method=post action="${base}/-/groups">${csrfField(ctx.csrfToken)}<div class=fields>` +
    `<label>Name<input name=name required placeholder="lab" pattern="[a-z0-9][a-z0-9-]*"></label>` +
    `<label>Range<input name=cidr required placeholder="10.20.5.0/24"></label>` +
    `<label class=wide>Inside<select name=parent>${parents}</select></label>` +
    `</div><p><button>Add group</button></p></form>`;

  const toolbar =
    `<div class=toolbar>` +
    `<p class=mute style="margin:0;flex:1 1 300px">A group is an IPAM address range; peers receive addresses inside their group and inherit its access rules.</p>` +
    reveal(ctx.assets, "New group", newGroupForm, { ico: "plus" }) +
    `</div>`;

  const cards = groups
    .map((g) => {
      const peers = snap.peers.filter((p) => p.cidrId === g.id);
      const onlineCount = peers.filter((p) => classifyPeer(p, nowSec) === "online").length;
      const cap = cidrCapacity(g);
      const pct = Math.min(100, Math.round((peers.length / Math.max(1, cap)) * 100));
      const next = nextFreeIpv4(g, used);
      const linked = [...(reaches.get(g.id) ?? [])].sort();
      const encodedName = encodeURIComponent(g.name);
      const deleteBlocked = peers.length
        ? ' disabled title="it still has peers"'
        : linked.length
          ? ' disabled title="remove its access rules first"'
          : "";

      const actions = menu(
        `<form method=post action="${base}/-/group/${encodedName}/rename">${csrfField(ctx.csrfToken)}` +
          `<input name=new required placeholder="new name" pattern="[a-z0-9][a-z0-9-]*"><button class=small>Rename</button></form>`,
        `<form method=post action="${base}/-/group/${encodedName}/delete">${csrfField(ctx.csrfToken)}` +
          `<button class="small danger"${deleteBlocked}>Delete ${escapeHtml(g.name)}</button></form>`,
      );

      const peerPills = peers.length
        ? `<div class=peer-chips>` +
          peers
            .map((p) => {
              const kind = classifyPeer(p, nowSec);
              const d = kind === "online" ? "ok" : kind === "invited" ? "warn" : kind === "disabled" || kind === "expired" ? "fail" : "none";
              return `<a class=peer-chip href="${base}/-/peer/${encodeURIComponent(p.name)}">${dot(d)}${escapeHtml(p.name)}</a>`;
            })
            .join("") +
          `</div>`
        : `<span class=mute style="font-size:var(--site-font-small)">No peers assigned yet.</span>`;

      return (
        `<div class=group-card>` +
        `<div class=group-head><div><h3>${escapeHtml(g.name)}</h3><code>${escapeHtml(g.ip)}/${g.prefix}</code></div>${actions}</div>` +
        `<div><div class=ipam-bar><i style="width:${Math.max(peers.length ? 3 : 0, pct)}%"></i></div>` +
        `<div class=ipam-meta><span>${peers.length} / ${cap} used · ${onlineCount} online</span><span>${next ? `next ${next}` : ""}</span></div></div>` +
        `<div style="font-size:var(--site-font-small)"><span class=mute>Reaches:</span> ${linked.length ? escapeHtml(linked.join(", ")) : '<span class=mute>only itself</span>'}</div>` +
        peerPills +
        `</div>`
      );
    })
    .join("");

  const grid = cards ? `<div class=group-grid>${cards}</div>` : '<div class="card empty">No groups yet.</div>';
  return renderLayout(ctx, "groups", renderHead(ctx, snap, "Groups") + toolbar + grid, "groups");
}

export function renderAccessPage(
  ctx: ViewContext,
  snap: NetSnapshot,
  testQuery: { from?: string; to?: string } = {},
): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const groups = groupCidrs(snap.cidrs);
  const pairs = new Map<string, number>();
  for (const a of snap.associations) {
    pairs.set(`${a.cidrId1}:${a.cidrId2}`, a.id);
    pairs.set(`${a.cidrId2}:${a.cidrId1}`, a.id);
  }

  const totalPairs = (groups.length * (groups.length - 1)) / 2;

  const cell = (row: number, col: number): string => {
    if (row === col) return "<td class=mute>always</td>";
    const existing = pairs.get(`${row}:${col}`);
    if (existing !== undefined) {
      return (
        `<td><form method=post action="${base}/-/access/${existing}/delete">${csrfField(ctx.csrfToken)}` +
        `<button class=small title="click to remove">✓ reaches</button></form></td>`
      );
    }
    const [a, b] = row < col ? [row, col] : [col, row];
    return (
      `<td><form method=post action="${base}/-/access">${csrfField(ctx.csrfToken)}` +
      `<input type=hidden name=a value=${a}><input type=hidden name=b value=${b}>` +
      `<button class="small ghost">allow</button></form></td>`
    );
  };

  const headRow = groups.map((g) => `<th>${escapeHtml(g.name)}</th>`).join("");
  const rows = groups
    .map((row) => `<tr><td><b>${escapeHtml(row.name)}</b></td>${groups.map((col) => cell(row.id, col.id)).join("")}</tr>`)
    .join("");
  const table = groups.length
    ? `<div class=scroll><table class=matrix><tr><th></th>${headRow}</tr>${rows}</table></div>`
    : '<div class="card empty">No groups yet.</div>';

  const peerOpts = (selected?: string) =>
    `<option value="">Select peer…</option>` +
    snap.peers
      .map((p) => `<option value="${escapeHtml(p.name)}"${selected === p.name ? " selected" : ""}>${escapeHtml(p.name)} (${escapeHtml(p.ip)})</option>`)
      .join("");

  let testerResultHtml = "";
  if (testQuery.from && testQuery.to) {
    const peerA = snap.peers.find((p) => p.name === testQuery.from);
    const peerB = snap.peers.find((p) => p.name === testQuery.to);
    if (peerA && peerB) {
      const res = checkPeerReachability(snap, peerA, peerB);
      let quickAction = "";
      if (!res.allowed && !peerA.disabled && !peerB.disabled && res.groupA && res.groupB && res.groupA.id !== res.groupB.id) {
        const [a, b] = res.groupA.id < res.groupB.id ? [res.groupA.id, res.groupB.id] : [res.groupB.id, res.groupA.id];
        quickAction =
          `<form method=post action="${base}/-/access">${csrfField(ctx.csrfToken)}` +
          `<input type=hidden name=a value=${a}><input type=hidden name=b value=${b}>` +
          `<button class=small>Allow ${escapeHtml(res.groupA.name)} ↔ ${escapeHtml(res.groupB.name)}</button></form>`;
      }
      testerResultHtml =
        `<div class="tester-result ${res.allowed ? "ok" : "fail"}">` +
        `<span>${dot(res.allowed ? "ok" : "fail")}<b>${escapeHtml(peerA.name)} → ${escapeHtml(peerB.name)}</b>: ${res.allowed ? "Allowed" : "Blocked"} — ${escapeHtml(res.reason)}</span>` +
        quickAction +
        `</div>`;
    }
  }

  const testerCard =
    `<div class=panel-card style="margin-top:var(--s5)"><h3>Test Peer Reachability</h3>` +
    `<form method=get action="${base}/-/access" class=tester-bar>` +
    `<label>From peer<select name=from>${peerOpts(testQuery.from)}</select></label>` +
    `<label>To peer<select name=to>${peerOpts(testQuery.to)}</select></label>` +
    `<button class=small>Check path</button></form>` +
    testerResultHtml +
    `</div>`;

  const body =
    renderHead(ctx, snap, "Access") +
    `<p class=mute>${snap.associations.length} of ${totalPairs} group pairs allowed. Peers in the same group always reach each other, and every peer reaches the coordinator. Click any cell to toggle.</p>` +
    table +
    testerCard;
  return renderLayout(ctx, "access", body, "access");
}

export function renderTopologyPage(ctx: ViewContext, snap: NetSnapshot, nowSec = Math.floor(Date.now() / 1000)): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const groups = groupCidrs(snap.cidrs);
  const w = 880;
  const h = 520;
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(w, h) * 0.34;

  const pos = new Map<number, { x: number; y: number }>();
  groups.forEach((g, idx) => {
    const angle = (2 * Math.PI * idx) / Math.max(1, groups.length) - Math.PI / 2;
    pos.set(g.id, {
      x: Math.round(cx + radius * Math.cos(angle)),
      y: Math.round(cy + radius * Math.sin(angle)),
    });
  });

  const spokes = groups
    .map((g) => {
      const p = pos.get(g.id)!;
      return `<line class=topo-spoke x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}"/>`;
    })
    .join("");

  const edges = snap.associations
    .map((a) => {
      const p1 = pos.get(a.cidrId1);
      const p2 = pos.get(a.cidrId2);
      if (!p1 || !p2) return "";
      const mx = Math.round((p1.x + p2.x) / 2 + (cx - (p1.x + p2.x) / 2) * 0.12);
      const my = Math.round((p1.y + p2.y) / 2 + (cy - (p1.y + p2.y) / 2) * 0.12);
      return `<path class=topo-edge d="M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}"/>`;
    })
    .join("");

  const groupNodes = groups
    .map((g) => {
      const p = pos.get(g.id)!;
      const peers = snap.peers.filter((peer) => peer.cidrId === g.id);
      const onlineCount = peers.filter((peer) => classifyPeer(peer, nowSec) === "online").length;
      const boxW = 164;
      const boxH = 74;
      const x = p.x - boxW / 2;
      const y = p.y - boxH / 2;
      const dots = peers
        .slice(0, 10)
        .map((peer, i) => {
          const kind = classifyPeer(peer, nowSec);
          const cls =
            kind === "online"
              ? "topo-dot-ok"
              : kind === "invited"
                ? "topo-dot-warn"
                : kind === "disabled" || kind === "expired"
                  ? "topo-dot-fail"
                  : "topo-dot-none";
          const dx = x + 14 + i * 14;
          const dy = y + 58;
          return `<a href="${base}/-/peer/${encodeURIComponent(peer.name)}"><circle class="${cls}" cx="${dx}" cy="${dy}" r="4.5"><title>${escapeHtml(peer.name)} (${escapeHtml(peer.ip)}) · ${kind}</title></circle></a>`;
        })
        .join("");
      return (
        `<g><a href="${base}/-/groups">` +
        `<rect class=topo-node x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="10"/>` +
        `<text class=topo-label x="${x + 12}" y="${y + 22}">${escapeHtml(g.name)}</text>` +
        `<text class=topo-sub x="${x + 12}" y="${y + 39}">${escapeHtml(g.ip)}/${g.prefix} · ${onlineCount}/${peers.length}</text>` +
        `</a>${dots}</g>`
      );
    })
    .join("");

  const hub =
    `<g><a href="${base}/-/ops">` +
    `<rect class="topo-node hub" x="${cx - 78}" y="${cy - 30}" width="156" height="60" rx="12"/>` +
    `<text class=topo-label x="${cx}" y="${cy - 4}" text-anchor="middle">${escapeHtml(snap.net)}</text>` +
    `<text class=topo-sub x="${cx}" y="${cy + 14}" text-anchor="middle">${escapeHtml(snap.serverIp || snap.range)}</text>` +
    `</a></g>`;

  const svg =
    `<div class=topo-wrap>` +
    `<svg class=topo-svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(snap.net)} network topology">` +
    `${spokes}${edges}${groupNodes}${hub}` +
    `</svg>` +
    `<div class=topo-legend>` +
    `<span>${dot("ok")}Online peer</span>` +
    `<span>${dot("none")}Offline peer</span>` +
    `<span>${dot("warn")}Invited</span>` +
    `<span>${dot("fail")}Disabled / Expired</span>` +
    `<span>Solid line = bidirectional group access</span>` +
    `</div></div>`;

  return renderLayout(ctx, "topology", renderHead(ctx, snap, "Topology") + svg, "topology");
}

export function renderOpsPage(ctx: ViewContext, snap: NetSnapshot): string {
  const base = `/${encodeURIComponent(ctx.net)}`;
  const copyIcon = icon(ctx.assets, "copy");
  const hostsPreview = buildHostsExport(snap);
  const sshPreview = buildSshExport(snap);

  const backupsHtml = snap.backups.length
    ? `<table><tr><th>Artifact</th><th class=num>Size</th><th>Last encrypted</th></tr>` +
      snap.backups
        .map(
          (b) =>
            `<tr><td><code>${escapeHtml(b.name)}</code></td><td class=num>${size(b.sizeBytes)}</td>` +
            `<td class=mute>${escapeHtml(b.updatedAt.slice(0, 19).replace("T", " "))} UTC</td></tr>`,
        )
        .join("") +
      `</table>`
    : `<p class=mute>No local encrypted backup files found under <code>/var/lib/net-backup/${escapeHtml(snap.net)}</code>.</p>`;

  const left =
    `<div class=card-stack>` +
    `<div class=panel-card><h3>Coordinator</h3><dl class=kv>` +
    `<dt>Interface</dt><dd><code>${escapeHtml(snap.net)}</code></dd>` +
    `<dt>Overlay CIDR</dt><dd><code>${escapeHtml(snap.range)}</code></dd>` +
    `<dt>Server IP</dt><dd><code>${escapeHtml(snap.serverIp || "—")}</code></dd>` +
    `<dt>Endpoint</dt><dd><code>${escapeHtml(snap.endpoint || "—")}</code></dd>` +
    `<dt>Listen port</dt><dd><code>${snap.listenPort ? `${snap.listenPort}/udp` : "—"}</code></dd>` +
    `<dt>Public key</dt><dd>${snap.serverPublicKey ? `<code id=srv-key>${escapeHtml(snap.serverPublicKey)}</code> <button class=iconbtn title=copy data-copy=srv-key>${copyIcon}</button>` : '<span class=mute>unavailable</span>'}</dd>` +
    `</dl></div>` +
    `<div class=panel-card><h3>Encrypted Backups</h3>${backupsHtml}` +
    `<p class=mute style="margin-top:var(--s3)">Copy Gate's latest encrypted backup into gopass:</p>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=cmd-backup>${copyIcon}</button><pre id=cmd-backup>bash services/net/to-gopass.sh ${escapeHtml(snap.net)}</pre></div>` +
    `</div></div>`;

  const right =
    `<div class=card-stack>` +
    `<div class=panel-card><h3>Exports &amp; API</h3>` +
    `<div class=action-row>` +
    btn(ctx.assets, `${base}/-/export/hosts`, "Download hosts", "download", { primary: true }) +
    btn(ctx.assets, `${base}/-/export/ssh`, "Download SSH config", "download", { ghost: true }) +
    btn(ctx.assets, `${base}/-/api/snapshot`, "JSON snapshot", "code", { ghost: true }) +
    `</div>` +
    `<p class=mute style="margin-top:var(--s3)">/etc/hosts preview</p>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=exp-hosts>${copyIcon}</button><pre id=exp-hosts>${escapeHtml(hostsPreview.trim())}</pre></div>` +
    `<p class=mute style="margin-top:var(--s3)">SSH config preview</p>` +
    `<div class=cmd><button class=iconbtn title=copy data-copy=exp-ssh>${copyIcon}</button><pre id=exp-ssh>${escapeHtml(sshPreview.trim())}</pre></div>` +
    `</div></div>`;

  return renderLayout(ctx, "ops", renderHead(ctx, snap, "Operations") + `<div class=split>${left}${right}</div>`, "ops");
}

export function renderMessagePage(ctx: ViewContext, title: string, message: string): string {
  return renderLayout(ctx, title, `<div class="card empty">${escapeHtml(message)}</div>`, "peers");
}
