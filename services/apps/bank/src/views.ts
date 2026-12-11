import cacheCss from "./cache.css" with { type: "text" };
import type { NavLink, SiteUiAssets, State, TabItem } from "../../../lib";
import { band, bar, btn, escapeHtml, icon, pill, renderPage, reveal, section, table } from "../../../lib";
import type { CacheStorageOverview, CacheSummary, IssuedToken, PathListResult, PathRetentionState, PinEntry } from "./types";
import { SYSTEMS } from "./types";

function fmtBytes(n: number): string {
  let v = Math.max(0, n);
  for (const unit of ["B", "KiB", "MiB", "GiB", "TiB"] as const) {
    if (v < 1024 || unit === "TiB") return unit === "B" ? `${v.toFixed(0)} ${unit}` : `${v.toFixed(1)} ${unit}`;
    v /= 1024;
  }
  return "0 B";
}

function fmtWhen(stamp: string | null): string {
  return stamp ? stamp.slice(0, 16).replace("T", " ") : "—";
}

function visPill(isPublic: boolean): string {
  return isPublic ? pill("ok", "public") : pill("none", "private");
}

function statePill(state: PathRetentionState): string {
  if (state === "pinned") return pill("ok", "pinned");
  if (state === "needed") return pill("ok", "needed");
  if (state === "unpinned") return pill("warn", "unpinned");
  if (state === "new") return pill("none", "new");
  return pill("none", "kept");
}

function copyBlock(assets: SiteUiAssets, id: string, code: string): string {
  return `<div class=cmd><button type=button class=iconbtn title=copy data-copy="${escapeHtml(id)}">${icon(assets, "copy")}</button><pre id="${escapeHtml(id)}">${escapeHtml(code)}</pre></div>`;
}

function navLinks(): NavLink[] {
  return [
    ["caches", "/", "Caches"],
    ["pins", "/-/pins-view", "Pins"],
  ];
}

function renderCacheShell(
  assets: SiteUiAssets,
  opts: {
    title: string;
    body: string;
    active: string;
    user: string | null;
    isAdmin: boolean;
    here: string;
    flash?: string;
  },
): string {
  return renderPage(assets, {
    site: "bank",
    title: opts.title,
    body: opts.body,
    links: navLinks(),
    active: opts.active,
    user: opts.user,
    here: opts.here,
    flash: opts.flash,
    extraCss: cacheCss,
    accountMenuItems: opts.isAdmin
      ? [
          ["/-/tokens", "Tokens", "key"],
          ["/-/maintenance", "Admin & Maintenance", "settings"],
        ]
      : undefined,
  });
}

function newCacheForm(): string {
  return (
    `<form class=stack method=post action="/-/caches">` +
    `<div class=fields><label>name</label><input name=name required pattern="[a-z0-9][a-z0-9-]{0,49}" placeholder="my-cache"></div>` +
    `<div class=options>` +
    `<label class=choice><input type=radio name=visibility value=public checked> <b>Public</b><span>anyone can pull; pushing requires a token</span></label>` +
    `<label class=choice><input type=radio name=visibility value=private> <b>Private</b><span>pulling requires a token; hidden when signed out</span></label>` +
    `</div>` +
    `<div class=actions><button>Create cache</button></div></form>`
  );
}

function tokenForm(action: string, example: string, cacheSelect = false, cacheNames: string[] = []): string {
  const e = escapeHtml;
  const scopeField = cacheSelect
    ? `<label>scope</label><select name=cache><option value="*">All caches (*)</option>${cacheNames.map((n) => `<option value="${e(n)}">${e(n)}</option>`).join("")}</select>`
    : "";
  return (
    `<form class=stack method=post action="${e(action)}">` +
    `<div class=fields>` +
    scopeField +
    `<label>subject</label><input name=sub required pattern="[a-z0-9][a-z0-9_-]{0,31}" placeholder="e.g. ${e(example)}">` +
    `<label>access</label><select name=access><option value=pull>pull only</option><option value=push>pull and push</option></select>` +
    `<label>validity</label><select name=validity><option value=30d>30 days</option><option value=1y selected>1 year</option><option value=5y>5 years</option></select>` +
    `</div><div class=actions><button>Mint token</button></div></form>`
  );
}

function tokensTable(tokens: IssuedToken[], showScope: boolean): string {
  const e = escapeHtml;
  if (!tokens.length) return '<p class=mute>No tokens minted yet.</p>';
  const head = showScope ? ["scope", "subject", "access", "validity", "issued", "by"] : ["subject", "access", "validity", "issued", "by"];
  const rows = tokens.map((t) => {
    const base = [
      `<b>${e(t.sub)}</b>`,
      pill(t.access === "pull and push" ? "ok" : "none", t.access),
      e(t.validity),
      `<span class=mute>${e(fmtWhen(t.created))}</span>`,
      `<span class=mute>${e(t.by)}</span>`,
    ];
    return showScope ? [`<code>${e(t.cache)}</code>`, ...base] : base;
  });
  return table(head, rows);
}

/* Redesigned Home (/): KPI summary strip, search/visibility filters, rich cache cards. */
export function renderCachesHome(
  assets: SiteUiAssets,
  data: { caches: CacheSummary[]; storage: CacheStorageOverview; totalPins: number; publicUrl: string },
  filter: { q: string; vis: string },
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const totalBytes = data.caches.reduce((a, c) => a + c.totalSizeBytes, 0);
  const totalPaths = data.caches.reduce((a, c) => a + c.pathCount, 0);
  const totalUnpinned = data.caches.reduce((a, c) => a + c.unpinnedCount, 0);

  const kpis =
    `<div class=kpis>` +
    `<div class=kpi><span class=label>Stored on disk</span><span class=val>${e(fmtBytes(data.storage.storedBytes || totalBytes))}</span><span class=sub>${data.storage.validChunks.toLocaleString()} valid chunks</span></div>` +
    `<div class=kpi><span class=label>Caches</span><span class=val>${data.caches.length}</span><span class=sub>${totalPaths.toLocaleString()} store paths</span></div>` +
    `<div class=kpi><span class=label>Active pins</span><span class=val>${data.totalPins}</span><span class=sub>${totalUnpinned} unpinned &gt;24h</span></div>` +
    `<div class=kpi><span class=label>Cleanup</span><span class=val>${data.storage.deletedChunks > 0 ? pill("warn", `${data.storage.deletedChunks} pending`) : pill("ok", "clean")}</span><span class=sub>${e(data.storage.gcLast)}</span></div>` +
    `</div>`;

  const q = filter.q.trim().toLowerCase();
  const shown = data.caches.filter(
    (c) =>
      (!q || c.name.toLowerCase().includes(q)) &&
      (filter.vis === "public" ? c.isPublic : filter.vis === "private" ? !c.isPublic : true),
  );

  const pills =
    `<div class=filter-pills>` +
    (["all", "public", "private"] as const)
      .map((v) => {
        const href = v === "all" ? (filter.q ? `/?q=${encodeURIComponent(filter.q)}` : "/") : `/?vis=${v}${filter.q ? `&q=${encodeURIComponent(filter.q)}` : ""}`;
        const label = v === "all" ? `All (${data.caches.length})` : v === "public" ? `Public (${data.caches.filter((c) => c.isPublic).length})` : `Private (${data.caches.filter((c) => !c.isPublic).length})`;
        return `<a class="fpill${(filter.vis || "all") === v ? " on" : ""}" href="${href}">${e(label)}</a>`;
      })
      .join("") +
    `</div>`;

  const toolbar =
    `<div class=toolbar>` +
    `<form method=get action="/" class=joined><input name=q value="${e(filter.q)}" placeholder="Filter caches…">${filter.vis ? `<input type=hidden name=vis value="${e(filter.vis)}">` : ""}<button class=ghost>${icon(assets, "search")}</button></form>` +
    (ctx.isAdmin ? reveal(assets, "New cache", newCacheForm(), { ico: "plus" }) : "") +
    `</div>`;

  const cards = shown.map((c) => {
    const sharePct = totalBytes > 0 ? Math.max(3, Math.round((c.totalSizeBytes / totalBytes) * 100)) : 0;
    const subUrl = `${data.publicUrl}/${c.name}`;
    const urlId = `url-${c.name}`;
    const href = `/-/cache/${encodeURIComponent(c.name)}`;
    return (
      `<article class=cache-card>` +
      `<div class=head><a class=name href="${href}">${e(c.name)}</a><div class=badges>${visPill(c.isPublic)}${c.pruned ? pill("none", "pruned") : pill("ok", "permanent")}</div></div>` +
      `<div class=meter title="${sharePct}% of cached NARs"><i style="width:${sharePct}%"></i></div>` +
      `<div class=stats>` +
      `<span><small>Size</small><b>${e(fmtBytes(c.totalSizeBytes))}</b></span>` +
      `<span><small>Paths</small><b>${c.pathCount.toLocaleString()}</b></span>` +
      `<span><small>Pins</small><b>${c.pinCount}</b></span>` +
      `</div>` +
      `<div class=url-row><code id="${e(urlId)}">${e(subUrl)}</code><button type=button class=iconbtn title="copy URL" data-copy="${e(urlId)}">${icon(assets, "copy")}</button></div>` +
      `<div class=card-actions><span>Last push ${e(fmtWhen(c.newestPush))}</span><div>${btn(assets, href, "Paths", "paths", { small: true })} ${btn(assets, `${href}/connect`, "Connect", "push", { small: true, ghost: true })}</div></div>` +
      `</article>`
    );
  });

  const grid = cards.length ? `<div class=cache-grid>${cards.join("")}</div>` : '<div class="card empty">No caches match this filter.</div>';
  const bandHtml = band(assets, "Binary Caches", "database", {
    summary: `<span>${data.caches.length} caches · ${e(fmtBytes(totalBytes))}</span>`,
  });
  return renderCacheShell(assets, { ...ctx, title: "caches", active: "caches", body: bandHtml + kpis + toolbar + pills + grid });
}

function cacheWorkspaceBand(assets: SiteUiAssets, cache: CacheSummary, activeTab: "paths" | "pins" | "connect" | "settings", isAdmin: boolean): string {
  const base = `/-/cache/${encodeURIComponent(cache.name)}`;
  const items: TabItem[] = [
    [base, "Paths", "paths", cache.pathCount, "", activeTab === "paths"],
    [`${base}/pins`, "Pins", "pin", cache.pinCount, "", activeTab === "pins"],
    [`${base}/connect`, "Connect", "push", "", "", activeTab === "connect"],
  ];
  if (isAdmin) items.push([`${base}/settings`, "Settings", "settings", "", "", activeTab === "settings"]);
  const summary =
    visPill(cache.isPublic) +
    ` <span>${escapeHtml(fmtBytes(cache.totalSizeBytes))} · ${cache.pathCount} paths · ${cache.pinCount} pins · last push ${escapeHtml(fmtWhen(cache.newestPush))}</span>`;
  return band(assets, cache.name, cache.isPublic ? "public" : "private", {
    crumbs: [["/", "Caches"]],
    summary,
    items,
  });
}

/* Redesigned Cache Workspace — Paths tab (default): retention filters, arch filter, pin-holder tags. */
export function renderCachePathsPage(
  assets: SiteUiAssets,
  cache: CacheSummary,
  list: PathListResult,
  filter: { q: string; state: string; system: string },
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/cache/${encodeURIComponent(cache.name)}`;
  const buildHref = (next: Partial<typeof filter> & { page?: number }) => {
    const p = new URLSearchParams();
    const q = next.q ?? filter.q;
    const st = next.state ?? filter.state;
    const sys = next.system ?? filter.system;
    const pg = next.page ?? 0;
    if (q) p.set("q", q);
    if (st && st !== "all") p.set("state", st);
    if (sys) p.set("system", sys);
    if (pg > 0) p.set("page", String(pg));
    const qs = p.toString();
    return qs ? `${base}?${qs}` : base;
  };

  const stateChoices: [string, string, number][] = cache.pruned
    ? [
        ["all", "All", list.counts.all],
        ["pinned", "Pinned", list.counts.pinned],
        ["needed", "Needed by pin", list.counts.needed],
        ["unpinned", "GC-eligible", list.counts.unpinned],
        ["new", "Fresh <24h", list.counts.new],
      ]
    : [
        ["all", "All", list.counts.all],
        ["pinned", "Pinned", list.counts.pinned],
        ["needed", "Needed by pin", list.counts.needed],
        ["kept", "Kept", list.counts.kept],
      ];

  const pills =
    `<div class=filter-pills><div class=filter-group>` +
    stateChoices
      .map(([k, label, count]) => `<a class="fpill${(filter.state || "all") === k ? " on" : ""}" href="${e(buildHref({ state: k }))}">${e(label)} <b>${count}</b></a>`)
      .join("") +
    `</div><div class="filter-group end">` +
    ["", ...SYSTEMS]
      .filter((s) => !s || list.systems.includes(s))
      .map((s) => `<a class="fpill${filter.system === s ? " on" : ""}" href="${e(buildHref({ system: s }))}">${e(s || "All systems")}</a>`)
      .join("") +
    `</div></div>`;

  const toolbar =
    `<div class=toolbar><form method=get action="${base}" class=joined>` +
    `<input name=q value="${e(filter.q)}" placeholder="Search store paths or pin names…">` +
    (filter.state && filter.state !== "all" ? `<input type=hidden name=state value="${e(filter.state)}">` : "") +
    (filter.system ? `<input type=hidden name=system value="${e(filter.system)}">` : "") +
    `<button class=ghost>${icon(assets, "search")}</button></form></div>`;

  const rows = list.items.map((item) => {
    const holders = item.heldByPins.length
      ? `<div class=holders>${item.heldByPins.map((h) => `<span class=holder>pin: ${e(h)}</span>`).join("")}</div>`
      : "";
    const pathHtml = `<div class=path-cell title="${e(item.storePath)}"><span class=pname>${e(item.name)}</span><small>${e(item.hash.slice(0, 14))}</small>${holders}</div>`;
    const row = [
      pathHtml,
      statePill(item.state),
      item.system ? `<span class=chip>${e(item.system)}</span>` : '<span class=mute>—</span>',
      e(fmtBytes(item.narSizeBytes)),
      `<span class=mute>${e(fmtWhen(item.createdAt))}</span>`,
    ];
    if (ctx.isAdmin) {
      if (item.state === "pinned" || item.state === "needed") {
        row.push('<span class=mute title="Protected by a pin">locked</span>');
      } else {
        row.push(
          `<form class=inline method=post action="${base}/delete-path"><input type=hidden name=path value="${e(item.storePath)}"><button class="danger small">Delete</button></form>`,
        );
      }
    }
    return row;
  });

  const head = ["Store path", "Retention", "System", "NAR size", "Pushed", ...(ctx.isAdmin ? [""] : [])];
  const listing = rows.length ? table(head, rows, [3]) : '<div class=empty>No store paths match this filter.</div>';
  const curPage = list.page ?? 0;
  const totalPages = list.totalPages ?? 1;
  const pager =
    totalPages > 1
      ? `<div class=pager>${curPage > 0 ? `<a href="${e(buildHref({ page: curPage - 1 }))}">← Newer</a>` : "<span></span>"}<span class=mute>page ${curPage + 1} of ${totalPages}</span>${curPage + 1 < totalPages ? `<a href="${e(buildHref({ page: curPage + 1 }))}">Older →</a>` : "<span></span>"}</div>`
      : "";
  const note = totalPages > 1 ? `${list.total} found · page ${curPage + 1} of ${totalPages}` : `${list.total} shown`;
  const body = cacheWorkspaceBand(assets, cache, "paths", ctx.isAdmin) + toolbar + pills + section("Store paths", listing, undefined, note) + pager;
  return renderCacheShell(assets, { ...ctx, title: `${cache.name} · paths`, active: "caches", body });
}

/* Redesigned Cache Workspace — Pins tab. */
export function renderCachePinsPage(
  assets: SiteUiAssets,
  cache: CacheSummary,
  pins: PinEntry[],
  publicUrl: string,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/cache/${encodeURIComponent(cache.name)}`;
  const addForm =
    `<form class=stack method=post action="${base}/pin">` +
    `<div class=split-2><div class=fields><label>pin name</label><input name=pin required placeholder="e.g. eva-x86_64-linux"></div>` +
    `<div class=fields><label>store path</label><input name=path required placeholder="/nix/store/..."></div></div>` +
    `<div class=actions><button>Set pin</button></div></form>`;

  const rows = pins.map((p) => {
    const row = [
      `<b>${e(p.name)}</b>`,
      `<div class=path-cell title="${e(p.storePath)}"><span class=pname>${e(p.storePath.replace(/^\/nix\/store\/[^-]+-/, ""))}</span><small>${e(p.storePath.slice(11, 25))}</small></div>`,
      pill(p.source === "github" ? "none" : "ok", p.source === "github" ? "GitHub mirror" : "CI"),
      `${p.closureCount} paths`,
      `<span class=mute>${e(fmtWhen(p.updated))}</span>`,
    ];
    if (ctx.isAdmin) {
      row.push(`<form class=inline method=post action="${base}/unpin"><input type=hidden name=pin value="${e(p.name)}"><button class="danger small">Unpin</button></form>`);
    }
    return row;
  });

  const toolbar = ctx.isAdmin ? `<div class=toolbar>${reveal(assets, "Set a pin", addForm, { ico: "pin" })}</div>` : "";
  const intro = `<p class=mute>Pins protect a build and its full closure from nightly cleanup. Machines read the Cachix-compatible feed at <code>${e(publicUrl)}/-/pins</code>.</p>`;
  const body =
    cacheWorkspaceBand(assets, cache, "pins", ctx.isAdmin) +
    intro +
    toolbar +
    section("Pins in this cache", rows.length ? table(["Pin", "Target", "Source", "Closure", "Updated", ...(ctx.isAdmin ? [""] : [])], rows, [3]) : '<div class=empty>No pins target this cache yet.</div>');
  return renderCacheShell(assets, { ...ctx, title: `${cache.name} · pins`, active: "caches", body });
}

/* Redesigned Cache Workspace — Connect tab (unified Pull + Push setup with copyable cards). */
export function renderCacheConnectPage(
  assets: SiteUiAssets,
  cache: CacheSummary,
  publicUrl: string,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const subUrl = `${publicUrl}/${cache.name}`;
  const nixosSnippet = `nix.settings = {\n  extra-substituters = [ "${subUrl}" ];\n  extra-trusted-public-keys = [ "${cache.publicKey}" ];\n};`;
  const nixConfSnippet = `extra-substituters = ${subUrl}\nextra-trusted-public-keys = ${cache.publicKey}`;
  const flakeSnippet = `nixConfig = {\n  extra-substituters = [ "${subUrl}" ];\n  extra-trusted-public-keys = [ "${cache.publicKey}" ];\n};`;
  const pushSnippet = `bank login home ${publicUrl} <token>\nbank push home:${cache.name} ./result`;

  const keyCapsule = `<div class=key><span class=mute>Public signing key</span><code id=pubkey>${e(cache.publicKey)}</code><button type=button class=iconbtn title=copy data-copy=pubkey>${icon(assets, "copy")}</button></div>`;

  const grid =
    `<div class=connect-grid>` +
    `<div class=cmd-card><div class=ch><b>NixOS module</b><span class=mute>configuration.nix</span></div><div class=cb>${copyBlock(assets, "sn-nixos", nixosSnippet)}</div></div>` +
    `<div class=cmd-card><div class=ch><b>nix.conf</b><span class=mute>/etc/nix/nix.conf</span></div><div class=cb>${copyBlock(assets, "sn-conf", nixConfSnippet)}</div></div>` +
    `<div class=cmd-card><div class=ch><b>Flake nixConfig</b><span class=mute>flake.nix</span></div><div class=cb>${copyBlock(assets, "sn-flake", flakeSnippet)}</div></div>` +
    `<div class=cmd-card><div class=ch><b>Push builds</b><span class=mute>bank CLI</span></div><div class=cb>${copyBlock(assets, "sn-push", pushSnippet)}<p class=mute style="margin:0">Served over NetBird on ${e(publicUrl)} (or directly at <code>http://hive.netbird:8080</code>).</p></div></div>` +
    `</div>`;

  const body = cacheWorkspaceBand(assets, cache, "connect", ctx.isAdmin) + keyCapsule + grid;
  return renderCacheShell(assets, { ...ctx, title: `${cache.name} · connect`, active: "caches", body });
}

/* Redesigned Cache Workspace — Settings tab (admin). */
export function renderCacheSettingsPage(
  assets: SiteUiAssets,
  cache: CacheSummary,
  tokens: IssuedToken[],
  freshToken: string,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/cache/${encodeURIComponent(cache.name)}`;
  const banner = freshToken
    ? `<div class=token-banner><b>New token — copy now, it is never shown again</b>${copyBlock(assets, "fresh-tok", freshToken)}</div>`
    : "";

  const tokSection = section(
    "Scoped tokens",
    banner +
      `<div class=toolbar>${reveal(assets, "Mint cache token", tokenForm(`${base}/token`, "ci-push"), { ico: "key" })}</div>` +
      tokensTable(tokens, false),
    undefined,
    `${tokens.length} issued`,
  );

  const other = cache.isPublic ? "private" : "public";
  const visSection = section(
    "Visibility",
    `<p>Currently ${visPill(cache.isPublic)}. ${cache.isPublic ? "Anyone can pull store paths without a token." : "Pulling requires a valid pull token."}</p>` +
      reveal(
        assets,
        `Switch to ${other}`,
        `<form class=stack method=post action="${base}/visibility"><input type=hidden name=public value="${cache.isPublic ? "0" : "1"}"><div class=actions><button class=ghost>Make ${other}</button></div></form>`,
        { ico: other, kind: "ghost" },
      ),
  );

  const pruneSection = section(
    "Retention",
    cache.pruned
      ? `<p class=mute>Pruned nightly: unpinned builds older than 24h (${cache.unpinnedCount} right now) are removed while pinned closures stay.</p>` +
          `<form class=inline method=post action="${base}/cleanup"><button class="danger small">Prune unpinned builds now</button></form>`
      : '<p class=mute>Permanent cache: nothing is ever pruned automatically.</p>',
  );

  const dangerSection = section(
    "Danger zone",
    `<p>Deleting <b>${e(cache.name)}</b> destroys its signing key and all store paths. Caches holding active pins cannot be deleted.</p>` +
      reveal(
        assets,
        "Delete cache",
        `<form class=stack method=post action="${base}/destroy"><div class=fields><label>confirm cache name</label><input name=confirm required placeholder="type ${e(cache.name)}"></div><div class=actions><button class=danger>Delete ${e(cache.name)}</button></div></form>`,
        { ico: "trash", kind: "danger" },
      ),
    undefined,
    "",
    "danger",
  );

  const body = cacheWorkspaceBand(assets, cache, "settings", ctx.isAdmin) + tokSection + visSection + pruneSection + dangerSection;
  return renderCacheShell(assets, { ...ctx, title: `${cache.name} · settings`, active: "caches", body });
}

/* Global Pins Explorer (/-/pins-view). */
export function renderGlobalPinsPage(
  assets: SiteUiAssets,
  pins: PinEntry[],
  cacheNames: string[],
  filter: { cache: string; source: string },
  publicUrl: string,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const pills =
    `<div class=filter-pills><div class=filter-group>` +
    ["", ...cacheNames]
      .map((c) => {
        const href = c ? `/-/pins-view?cache=${encodeURIComponent(c)}` : "/-/pins-view";
        return `<a class="fpill${filter.cache === c ? " on" : ""}" href="${href}">${e(c || "All caches")}</a>`;
      })
      .join("") +
    `</div><div class="filter-group end">` +
    (["", "api", "github"] as const)
      .map((s) => {
        const p = new URLSearchParams();
        if (filter.cache) p.set("cache", filter.cache);
        if (s) p.set("source", s);
        const qs = p.toString();
        return `<a class="fpill${filter.source === s ? " on" : ""}" href="/-/pins-view${qs ? `?${qs}` : ""}">${s === "api" ? "CI API" : s === "github" ? "GitHub mirror" : "All sources"}</a>`;
      })
      .join("") +
    `</div></div>`;

  const rows = pins.map((p) => {
    const cacheChips = p.caches.map((c) => `<a class=chip href="/-/cache/${encodeURIComponent(c)}/pins">${e(c)}</a>`).join(" ");
    const row = [
      `<b>${e(p.name)}</b>`,
      `<div class=path-cell title="${e(p.storePath)}"><span class=pname>${e(p.storePath.replace(/^\/nix\/store\/[^-]+-/, ""))}</span><small>${e(p.storePath.slice(11, 25))}</small></div>`,
      cacheChips || '<span class=mute>none</span>',
      pill(p.source === "github" ? "none" : "ok", p.source === "github" ? "GitHub" : "CI"),
      `${p.closureCount} paths`,
      `<span class=mute>${e(fmtWhen(p.updated))}</span>`,
    ];
    if (ctx.isAdmin) {
      row.push(`<form class=inline method=post action="/-/pins-unpin"><input type=hidden name=pin value="${e(p.name)}"><button class="danger small">Unpin</button></form>`);
    }
    return row;
  });

  const bandHtml = band(assets, "Pins", "pin", {
    summary: `<span>${pins.length} pins · JSON feed at <code>${e(publicUrl)}/-/pins</code></span>`,
  });
  const listing = rows.length ? table(["Pin", "Target", "Caches", "Source", "Closure", "Updated", ...(ctx.isAdmin ? [""] : [])], rows, [4]) : '<div class=empty>No pins match this filter.</div>';
  return renderCacheShell(assets, { ...ctx, title: "pins", active: "pins", body: bandHtml + pills + section("All pins", listing) });
}

/* Global Tokens page (/-/tokens, admin). */
export function renderGlobalTokensPage(
  assets: SiteUiAssets,
  data: { tokens: IssuedToken[]; cacheNames: string[]; freshToken: string; pinTokenMasked: string; revealedPinToken?: string },
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const banner = data.freshToken
    ? `<div class=token-banner><b>New token — copy now, it is never shown again</b>${copyBlock(assets, "global-fresh", data.freshToken)}</div>`
    : "";
  const pinBox = data.revealedPinToken
    ? copyBlock(assets, "pin-tok", data.revealedPinToken)
    : data.pinTokenMasked
      ? `<div class=toolbar><code>${e(data.pinTokenMasked)}</code><form class=inline method=post action="/-/tokens/reveal-pin"><button class="ghost small">Reveal CI pin token</button></form></div>`
      : '<p class=mute>CACHE_PIN_TOKEN is not set on this server.</p>';

  const bandHtml = band(assets, "Tokens", "key", { summary: `<span>${data.tokens.length} issued tokens</span>` });
  const body =
    bandHtml +
    banner +
    section(
      "Bank auth tokens",
      `<div class=toolbar>${reveal(assets, "Mint token", tokenForm("/-/token", "ci", true, data.cacheNames), { ico: "key" })}</div>` +
        tokensTable(data.tokens, true),
    ) +
    section("CI pin API token", `<p class=mute>Sent by cast.bresilla.com as <code>Authorization: Bearer …</code> on <code>PUT /-/pins/&lt;name&gt;</code>.</p>${pinBox}`);
  return renderCacheShell(assets, { ...ctx, title: "tokens", active: "tokens", body });
}

/* Global Maintenance & GC page (/-/maintenance, admin). */
export function renderMaintenancePage(
  assets: SiteUiAssets,
  storage: CacheStorageOverview,
  caches: CacheSummary[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const totalChunks = Math.max(1, storage.validChunks + storage.deletedChunks);
  const [delBar, delState] = bar(storage.deletedChunks / totalChunks);
  const unpinnedTotal = caches.reduce((a, c) => a + c.unpinnedCount, 0);

  const kpis =
    `<div class=kpis>` +
    `<div class=kpi><span class=label>Valid chunks</span><span class=val>${storage.validChunks.toLocaleString()}</span><span class=sub>${e(fmtBytes(storage.storedBytes))} stored</span></div>` +
    `<div class=kpi><span class=label>Pending deletion</span><span class=val>${storage.deletedChunks.toLocaleString()}</span><span class=sub>${delBar}</span></div>` +
    `<div class=kpi><span class=label>Unpinned &gt;24h</span><span class=val>${unpinnedTotal}</span><span class=sub>in pruned caches</span></div>` +
    `<div class=kpi><span class=label>Database disk free</span><span class=val>${e(fmtBytes(storage.freeDiskBytes))}</span><span class=sub>${e(storage.gcLast)}</span></div>` +
    `</div>`;

  const actions =
    `<div class=toolbar>` +
    `<form class=inline method=post action="/-/gc-all"><button>Prune unpinned &amp; run GC</button></form>` +
    `<form class=inline method=post action="/-/clean"><button class=ghost>Prune unpinned only</button></form>` +
    `<form class=inline method=post action="/-/gc"><button class=ghost>Free deleted chunks only</button></form>` +
    `</div>`;

  const bandHtml = band(assets, "Maintenance", "settings", {
    summary: pill(storage.gcRunning ? "warn" : delState, storage.gcRunning ? "GC running" : storage.deletedChunks ? "chunks pending" : "healthy"),
  });
  const body =
    bandHtml +
    kpis +
    section("Garbage collection", `<p class=mute>Nightly cleanup deletes unpinned builds older than 24h from pruned caches (<code>/bresilla</code>, <code>/packages</code>) while keeping every pinned closure intact.</p>${actions}`, storage.deletedChunks ? "warn" : "ok");
  return renderCacheShell(assets, { ...ctx, title: "maintenance", active: "maintenance", body });
}
