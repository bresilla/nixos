import type { Crumb, NavLink, SiteUiAssets, State, TabItem } from "../../../lib";
import { band, bar, box, dot, escapeHtml, pill, renderPage, reveal, section, segmented, table, tile } from "../../../lib";
import type {
  AccessGroup,
  AccessKeyEntry,
  AccessPolicy,
  AccessUser,
  AnonymousPolicy,
  BucketConfig,
  BucketSummary,
  ClusterInfo,
  CreatedAccessKey,
  ObjectEntry,
  ObjectStat,
  PolicyDocument,
  ShareLink,
} from "./types";

const EXTRA_CSS = `
main > .actions { margin: 0 0 var(--s4); }
.fields > button { justify-self: start; }
td .actions { justify-content: flex-end; flex-wrap: nowrap; gap: var(--s2); display: inline-flex; align-items: center; }
.share-box { display: flex; gap: var(--s2); align-items: center; flex-wrap: wrap; }
.share-box pre { flex: 1; margin: 0; overflow-x: auto; }
.preview-box pre, .policy-json { max-height: 460px; overflow: auto; margin: 0; font-size: var(--site-font-small); }
.preview-box img { max-width: 100%; display: block; margin: 0 auto; }
.inline-chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.chip-form { display: inline-flex; align-items: center; gap: 4px; margin: 0; }
.chip-form button { padding: 0 5px; min-height: 0; line-height: 1.3; font-size: 11px; }
.mini-form { display: inline-flex; gap: 6px; align-items: center; margin: 0; }
.mini-form select, .mini-form input { width: auto; min-width: 110px; padding: 3px 6px; font-size: var(--site-font-small); }
.cred-banner { border: 1px solid var(--ok); background: color-mix(in srgb, var(--ok) 8%, var(--surface)); border-radius: var(--site-radius); padding: var(--s4); margin-bottom: var(--s4); }
.cred-banner h4 { margin: 0 0 var(--s2); }
.cred-row { display: flex; gap: var(--s2); align-items: center; margin-top: var(--s2); flex-wrap: wrap; }
.cred-row code { padding: 4px 8px; background: var(--bg); border-radius: var(--site-radius-small); user-select: all; }
.endpoint-strip { display: flex; gap: var(--s3); flex-wrap: wrap; align-items: center; font-size: var(--site-font-small); color: var(--mute); margin: 0 0 var(--s4); }
.endpoint-strip code { color: var(--fg); }
.warn-note { border: 1px solid var(--warn); background: color-mix(in srgb, var(--warn) 10%, var(--surface)); border-radius: var(--site-radius); padding: var(--s3) var(--s4); margin-bottom: var(--s4); font-size: var(--site-font-small); }
`;

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function storageNavLinks(isAdmin = false): NavLink[] {
  const links: NavLink[] = [["buckets", "/", "Buckets"]];
  if (isAdmin) {
    links.push(["access", "/-/access", "Access"]);
    links.push(["cluster", "/-/cluster", "Cluster"]);
  }
  return links;
}

export function layout(
  assets: SiteUiAssets,
  opts: {
    title: string;
    body: string;
    user: string | null;
    isAdmin: boolean;
    here: string;
    flash?: string;
    nav?: string;
    bandHtml?: string;
  },
): string {
  const e = escapeHtml;
  let body = opts.body;
  let flash = opts.flash || "";
  if (opts.bandHtml) {
    body = opts.bandHtml + (flash ? `<div class=flash>${e(flash)}</div>` : "") + body;
    flash = "";
  }
  return renderPage(assets, {
    site: "storage",
    title: opts.title,
    body,
    links: storageNavLinks(opts.isAdmin),
    active: opts.nav || "buckets",
    user: opts.user,
    here: opts.here,
    flash,
    extraCss: EXTRA_CSS,
    accountMenuItems: opts.isAdmin
      ? [
          ["/-/access/keys", "Access Keys", "key"],
          ["/-/cluster/ops", "Cluster Ops", "settings"],
        ]
      : undefined,
  });
}

/* Renders / — bucket tiles + S3 endpoint info + search + Create bucket reveal. */
export function renderBucketsPage(
  assets: SiteUiAssets,
  buckets: BucketSummary[],
  query: string,
  ctx: { user: string | null; isAdmin: boolean; canWrite: boolean; here: string; flash?: string; origin?: string },
): string {
  const e = escapeHtml;
  const shown = query ? buckets.filter((b) => b.name.toLowerCase().includes(query.toLowerCase())) : buckets;
  const totalBytes = buckets.reduce((acc, b) => acc + (b.sizeBytes ?? 0), 0);
  const totalObjects = buckets.reduce((acc, b) => acc + (b.objects ?? 0), 0);
  const summary =
    pill("none", `${buckets.length} buckets`) +
    ` ${pill("none", `${totalObjects} objects`)} ${pill("none", formatBytes(totalBytes))}`;

  const bandHtml = band(assets, "Buckets", "box", { summary });
  const endpointUrl = ctx.origin || "https://storage.bresilla.com";
  const endpointStrip = `<div class=endpoint-strip><span>S3 API:</span> <code>${e(endpointUrl)}</code> <span>·</span> <span>NetBird (no 100 MB cap):</span> <code>http://hive.netbird:9000</code></div>`;
  const toolbar = `<div class=tb><form method=get action="/" class=joined><input name=q value="${e(query)}" placeholder="Filter buckets…"><button class=ghost>Filter</button></form></div>`;
  const createForm = ctx.canWrite
    ? reveal(
        assets,
        "Create bucket",
        `<form method=post action="/-/buckets/create" class=fields>
          <label for=bucket-name>bucket name</label>
          <input id=bucket-name name=bucket required placeholder="lowercase, numbers, hyphens">
          <label>versioning</label>
          <label class=check><input type=checkbox name=versioning value=on> enable versioning</label>
          <label>object lock</label>
          <label class=check><input type=checkbox name=object_lock value=on> enable WORM object lock (implies versioning)</label>
          <span></span><button>Create bucket</button>
        </form>`,
      )
    : "";

  const emptyMessage = buckets.length === 0
    ? `<div class="card empty">No buckets yet. Create one above or connect an S3 client to <code>${e(endpointUrl)}</code>.</div>`
    : '<div class="card empty">No buckets match that filter.</div>';

  const tiles = shown.length
    ? `<div class=grid>${shown
        .map((b) =>
          tile(
            b.name,
            [
              ["objects", b.objects !== null ? e(String(b.objects)) : "—"],
              ["size", e(formatBytes(b.sizeBytes))],
              ["access", b.anonymous ? pill(b.anonymous === "none" ? "none" : "warn", b.anonymous) : '<span class=mute>—</span>'],
              ["versioning", b.versioning ? pill(b.versioning === "Enabled" ? "ok" : "none", b.versioning) : '<span class=mute>—</span>'],
            ],
            "ok",
            { href: `/-/buckets/${encodeURIComponent(b.name)}` },
          ),
        )
        .join("")}</div>`
    : emptyMessage;

  return layout(assets, {
    ...ctx,
    title: "buckets",
    body: `${endpointStrip}${toolbar}${createForm}${tiles}`,
    nav: "buckets",
    bandHtml,
  });
}

/* Renders /-/buckets/<bucket> — object browser with search, versions toggle, folder create, and upload. */
export function renderBucketPage(
  assets: SiteUiAssets,
  bucket: string,
  prefix: string,
  entries: ObjectEntry[],
  opts: { versions: boolean; query: string },
  ctx: { user: string | null; isAdmin: boolean; canWrite: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/buckets/${encodeURIComponent(bucket)}`;
  const crumbs: Crumb[] = [["/", "Buckets"]];
  if (prefix) {
    crumbs.push([base, bucket]);
    const segs = prefix.replace(/\/+$/, "").split("/").filter(Boolean);
    let acc = "";
    for (let i = 0; i < segs.length - 1; i++) {
      acc += `${segs[i]}/`;
      crumbs.push([`${base}?prefix=${encodeURIComponent(acc)}`, segs[i]]);
    }
  }

  const shown = opts.query ? entries.filter((item) => item.name.toLowerCase().includes(opts.query.toLowerCase())) : entries;
  const title = prefix ? prefix.replace(/\/+$/, "").split("/").pop() || bucket : bucket;
  const items: TabItem[] = [
    [base, "Objects", "folder", entries.length, "", true],
    ...(ctx.canWrite ? [[`${base}/settings`, "Settings", "settings", "", "", false] as TabItem] : []),
  ];
  const bandHtml = band(assets, title, "box", {
    crumbs,
    small: prefix ? `/${prefix}` : undefined,
    summary: pill("none", `${shown.length} entries`),
    items,
  });

  const prefixQs = prefix ? `prefix=${encodeURIComponent(prefix)}&` : "";
  const versionSwitch = segmented(assets, [
    [`${base}${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""}`, "Latest", !opts.versions],
    [`${base}?${prefixQs}versions=1`, "Versions", opts.versions],
  ]);

  const toolbar = `<div class=tb>
    <form method=get action="${e(base)}" class=joined>
      ${prefix ? `<input type=hidden name=prefix value="${e(prefix)}">` : ""}
      ${opts.versions ? `<input type=hidden name=versions value=1>` : ""}
      <input name=q value="${e(opts.query)}" placeholder="Filter objects…">
      <button class=ghost>Filter</button>
    </form>
    ${versionSwitch}
  </div>`;

  const uploadForm = ctx.canWrite
    ? reveal(
        assets,
        "Upload object",
        `<form method=post action="${e(base)}/upload" enctype="multipart/form-data" class=fields>
          <input type=hidden name=prefix value="${e(prefix)}">
          <label for=obj-file>file</label><input id=obj-file type=file name=file required>
          <label for=obj-key>key override</label><input id=obj-key name=key placeholder="optional path under ${e(prefix || "/")}">
          <span></span><button>Upload</button>
        </form>`,
        { ico: "push" },
      ) +
      reveal(
        assets,
        "New folder",
        `<form method=post action="${e(base)}/folder" class=fields>
          <input type=hidden name=prefix value="${e(prefix)}">
          <label for=folder-name>folder name</label><input id=folder-name name=folder required placeholder="e.g. releases">
          <span></span><button>Create folder</button>
        </form>`,
        { ico: "folder", kind: "ghost" },
      )
    : "";

  const rows = shown.map((entry) => {
    if (entry.isDir) {
      const href = `${base}?prefix=${encodeURIComponent(entry.key)}`;
      const del = ctx.canWrite
        ? `<form class=inline method=post action="${e(base)}/delete" onsubmit="return confirm('Delete folder ${e(entry.key)}?')"><input type=hidden name=key value="${e(entry.key)}"><input type=hidden name=recursive value=1><button class="danger small">Delete</button></form>`
        : "";
      return [
        `<a href="${e(href)}"><code>${e(entry.name)}</code></a>`,
        '<span class=mute>folder</span>',
        '<span class=mute>—</span>',
        `<span class=actions>${del}</span>`,
      ];
    }
    const encKey = entry.key.split("/").map(encodeURIComponent).join("/");
    const statHref = `${base}/object/${encKey}`;
    const dlHref = `${base}/download/${encKey}`;
    const verBadge = opts.versions && entry.versionId ? ` <span class=chip>${e(entry.versionId.slice(0, 8))}</span>` : "";
    const del = ctx.canWrite
      ? `<form class=inline method=post action="${e(base)}/delete" onsubmit="return confirm('Delete ${e(entry.key)}?')"><input type=hidden name=key value="${e(entry.key)}"><input type=hidden name=prefix value="${e(prefix)}"><button class="danger small">Delete</button></form>`
      : "";
    return [
      `<a href="${e(statHref)}"><code>${e(entry.name)}</code></a>${verBadge}`,
      e(formatBytes(entry.sizeBytes)),
      `<span class=mute>${e(entry.lastModified || "—")}</span>`,
      `<span class=actions><a href="${e(dlHref)}">download</a>${del}</span>`,
    ];
  });

  const body =
    toolbar +
    uploadForm +
    section(
      "Objects",
      rows.length ? table(["name", "size", "modified", ""], rows, [1, 3]) : '<div class=empty>empty prefix</div>',
    );

  return layout(assets, { ...ctx, title: `${bucket} storage`, body, nav: "buckets", bandHtml });
}

/* Renders /-/buckets/<bucket>/object/<key> — stat, preview, tags, copy/move, presigned download/upload URL. */
export function renderObjectPage(
  assets: SiteUiAssets,
  stat: ObjectStat,
  preview: { kind: "text"; text: string } | { kind: "image"; src: string } | null,
  shareLink: ShareLink | null,
  ctx: { user: string | null; isAdmin: boolean; canWrite: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/buckets/${encodeURIComponent(stat.bucket)}`;
  const encodedKey = stat.key.split("/").map(encodeURIComponent).join("/");
  const dlHref = `${base}/download/${encodedKey}`;

  const bandHtml = band(assets, stat.key.split("/").pop() || stat.key, "box", {
    crumbs: [
      ["/", "Buckets"],
      [base, stat.bucket],
    ],
    small: stat.key,
    summary: `<a class="btn primary small" href="${e(dlHref)}">Download</a>`,
  });

  const infoBox = box(
    assets,
    "Metadata",
    `<dl class=kv>
      <dt>Bucket</dt><dd><code>${e(stat.bucket)}</code></dd>
      <dt>Key</dt><dd><code>${e(stat.key)}</code></dd>
      <dt>Size</dt><dd>${e(formatBytes(stat.sizeBytes))}</dd>
      <dt>Content-Type</dt><dd><code>${e(stat.contentType)}</code></dd>
      <dt>ETag</dt><dd><code>${e(stat.etag || "—")}</code></dd>
      <dt>Version</dt><dd><code>${e(stat.versionId || "—")}</code></dd>
      <dt>Modified</dt><dd>${e(stat.lastModified || "—")}</dd>
    </dl>`,
    "overview",
  );

  const previewBox = preview
    ? `<div style="margin-top:16px">${box(
        assets,
        "Preview",
        preview.kind === "text"
          ? `<div class=preview-box><pre>${e(preview.text)}</pre></div>`
          : `<div class=preview-box><img src="${e(preview.src)}" alt="${e(stat.key)}"></div>`,
        "code",
      )}</div>`
    : "";

  const shareResult = shareLink
    ? `<div class=share-box style="margin-top:12px"><span class=chip>${shareLink.method}</span><pre id="share-url">${e(shareLink.url)}</pre><button type=button class="ghost small" data-copy="share-url">Copy</button></div>`
    : "";

  const shareBox = box(
    assets,
    "Presigned URL",
    `<form method=post action="${e(base)}/share/${encodedKey}" class=fields>
      <label for=share-exp>expires in</label>
      <select id=share-exp name=expire>
        <option value="1h">1 hour</option>
        <option value="1d">1 day</option>
        <option value="7d">7 days</option>
      </select>
      <label>mode</label>
      <select name=mode>
        <option value="download">Download (GET)</option>
        <option value="upload">Upload (PUT)</option>
      </select>
      <span></span><button class=small>Generate link</button>
    </form>${shareResult}`,
    "key",
  );

  const tagsValue = Object.entries(stat.tags)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const tagsBox = ctx.canWrite
    ? `<div style="margin-top:16px">${box(
        assets,
        "Tags",
        `<form method=post action="${e(base)}/tags/${encodedKey}" class=fields>
          <label>key=value per line</label>
          <textarea name=tags rows=3 placeholder="env=prod">${e(tagsValue)}</textarea>
          <span></span><button class="ghost small">Save tags</button>
        </form>`,
        "pin",
      )}</div>`
    : "";

  const copyBox = ctx.canWrite
    ? `<div style="margin-top:16px">${box(
        assets,
        "Copy or move",
        `<form method=post action="${e(base)}/copy/${encodedKey}" class=fields>
          <label>destination bucket</label><input name=dest_bucket value="${e(stat.bucket)}" required>
          <label>destination key</label><input name=dest_key value="${e(stat.key)}" required>
          <label>move</label><label class=check><input type=checkbox name=move value=on> remove original after copy</label>
          <span></span><button class="ghost small">Copy / Move</button>
        </form>`,
        "copy",
      )}</div>`
    : "";

  const body = `<div class=cols><div>${infoBox}${previewBox}</div><div class=side>${shareBox}${tagsBox}${copyBox}</div></div>`;
  return layout(assets, { ...ctx, title: stat.key, body, nav: "buckets", bandHtml });
}

/* Renders /-/buckets/<bucket>/settings — versioning, anonymous, quota, encryption/lock, lifecycle, CORS, events, delete. */
export function renderBucketSettingsPage(
  assets: SiteUiAssets,
  cfg: BucketConfig,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = `/-/buckets/${encodeURIComponent(cfg.name)}`;
  const bandHtml = band(assets, cfg.name, "settings", {
    crumbs: [
      ["/", "Buckets"],
      [base, cfg.name],
    ],
    summary: `${pill("none", `${cfg.objects} objects`)} ${pill("none", formatBytes(cfg.usedBytes))}`,
    items: [
      [base, "Objects", "folder", "", "", false],
      [`${base}/settings`, "Settings", "settings", "", "", true],
    ],
  });

  const anonOpts = (["none", "download", "upload", "public"] as AnonymousPolicy[])
    .map((p) => `<option value="${p}"${cfg.anonymous === p ? " selected" : ""}>${p}</option>`)
    .join("");

  const versioningBox = section(
    "Versioning",
    `<form method=post action="${e(base)}/versioning" class=fields>
      <label>current state</label><div>${pill(cfg.versioning === "Enabled" ? "ok" : "none", cfg.versioning)}</div>
      <label>action</label>
      <select name=enabled>
        <option value=on${cfg.versioning === "Enabled" ? " selected" : ""}>Enabled</option>
        <option value=off${cfg.versioning !== "Enabled" ? " selected" : ""}>Suspended</option>
      </select>
      <span></span><button class=small>Save versioning</button>
    </form>`,
  );

  const accessBox = section(
    "Anonymous access",
    `<form method=post action="${e(base)}/anonymous" class=fields>
      <label>policy</label><select name=policy>${anonOpts}</select>
      <span></span><button class=small>Save policy</button>
    </form>`,
  );

  const quotaBox = section(
    "Bucket quota",
    `<form method=post action="${e(base)}/quota" class=fields>
      <label>current limit</label><div>${cfg.quotaBytes ? formatBytes(cfg.quotaBytes) : '<span class=mute>unlimited</span>'}</div>
      <label>size (blank clears)</label><input name=quota placeholder="e.g. 50GiB">
      <span></span><button class=small>Set quota</button>
    </form>`,
  );

  const protectionBox = section(
    "Encryption & Object Lock",
    `<dl class=kv>
      <dt>Default encryption</dt><dd>${pill(cfg.encryption !== "Not configured" ? "ok" : "none", cfg.encryption)}</dd>
      <dt>Object lock (WORM)</dt><dd>${pill(cfg.objectLockEnabled ? "ok" : "none", cfg.objectLockEnabled ? "Enabled" : "Disabled")}</dd>
      <dt>Default retention</dt><dd>${cfg.defaultRetention ? `<code>${e(cfg.defaultRetention)}</code>` : '<span class=mute>none</span>'}</dd>
    </dl>`,
  );

  const lcRows = cfg.lifecycleRules.map((r) => [
    `<code>${e(r.id || "—")}</code>`,
    r.prefix ? `<code>${e(r.prefix)}</code>` : '<span class=mute>* (all objects)</span>',
    r.expiryDays != null ? `${r.expiryDays} days` : "—",
    pill(r.status.toLowerCase() === "enabled" ? "ok" : "none", r.status),
    `<span class=actions><form class=inline method=post action="${e(base)}/lifecycle/remove"><input type=hidden name=id value="${e(r.id)}"><button class="danger small">Remove</button></form></span>`,
  ]);
  const addLcForm = reveal(
    assets,
    "Add expiration rule",
    `<form method=post action="${e(base)}/lifecycle/add" class=fields>
      <label>prefix (optional)</label><input name=prefix placeholder="e.g. tmp/ or logs/">
      <label>expire after days</label><input type=number name=expiry_days min=1 max=36500 required placeholder="30">
      <span></span><button class=small>Add lifecycle rule</button>
    </form>`,
  );
  const lifecycleBox = section(
    "Lifecycle (ILM) Rules",
    addLcForm + (lcRows.length ? table(["id", "prefix", "expiration", "status", ""], lcRows, [4]) : '<div class=empty>no lifecycle rules configured</div>'),
  );

  const corsRows = cfg.corsRules.map((r) => [
    e(r.origins.join(", ") || "*"),
    e(r.methods.join(", ") || "—"),
    e(r.headers.join(", ") || "—"),
    r.maxAgeSeconds != null ? `${r.maxAgeSeconds}s` : "—",
  ]);
  const evtRows = cfg.eventRules.map((r) => [
    `<code>${e(r.arn)}</code>`,
    e(r.events.join(", ")),
    r.prefix || r.suffix ? `<code>${e(r.prefix)}*${e(r.suffix)}</code>` : '<span class=mute>all</span>',
  ]);
  const extrasBox =
    section("CORS Rules", corsRows.length ? table(["origins", "methods", "headers", "max age"], corsRows) : '<div class=empty>no CORS rules configured</div>') +
    section("Event Notifications", evtRows.length ? table(["target ARN", "events", "filter"], evtRows) : '<div class=empty>no notification rules configured</div>');

  const danger = section(
    "Delete bucket",
    `<p class=mute>Remove this bucket from RustFS. Check force delete to empty remaining objects first.</p>
     <form method=post action="${e(base)}/remove" class=fields onsubmit="return confirm('Delete bucket ${e(cfg.name)}?')">
       <label>force</label><label class=check><input type=checkbox name=force value=on> delete objects inside bucket</label>
       <span></span><button class="danger small">Delete bucket</button>
     </form>`,
    "fail",
    "",
    "danger",
  );

  return layout(assets, {
    ...ctx,
    title: `${cfg.name} settings`,
    body: versioningBox + accessBox + quotaBox + protectionBox + lifecycleBox + extrasBox + danger,
    nav: "buckets",
    bandHtml,
  });
}

/* Renders /-/cluster (overview / servers / disks / ops sub-tabs). */
export function renderClusterPage(
  assets: SiteUiAssets,
  info: ClusterInfo,
  tab: "overview" | "servers" | "disks" | "ops",
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const share = info.totalBytes > 0 ? info.usedBytes / info.totalBytes : 0;
  const [usageBar, usageState] = bar(share);
  const healthState: State = info.serversOffline > 0 || info.drivesOffline > 0 ? "fail" : "ok";

  const bandHtml = band(assets, "Cluster", "server", {
    summary:
      `${pill(healthState, info.status)} ` +
      (info.version ? `${pill("none", `RustFS ${info.version}`)} ` : "") +
      `${pill("none", `${info.buckets} buckets · ${info.objects} objects`)}` +
      (info.latencyMs !== null ? ` ${pill("ok", `${info.latencyMs.toFixed(1)} ms`)}` : ""),
    items: [
      ["/-/cluster", "Overview", "overview", "", "", tab === "overview"],
      ["/-/cluster/servers", "Servers", "server", info.servers.length, "", tab === "servers"],
      ["/-/cluster/disks", "Disks & Pools", "disk", info.disks.length, "", tab === "disks"],
      ["/-/cluster/ops", "Health & Ops", "settings", "", "", tab === "ops"],
    ],
  });

  let body: string;
  if (tab === "servers") {
    const rows = info.servers.map((s) => [
      `${dot(s.state === "online" ? "ok" : "fail")}<code>${e(s.endpoint)}</code>`,
      pill(s.state === "online" ? "ok" : "fail", s.state),
      e(s.version),
      e(s.uptime),
      `${s.drivesOnline} online / ${s.drivesOffline} offline`,
    ]);
    body = section("Servers", table(["endpoint", "state", "version", "uptime", "drives"], rows));
  } else if (tab === "disks") {
    const poolRows = info.pools.map((p) => {
      const [pBar] = bar(p.totalBytes > 0 ? p.usedBytes / p.totalBytes : 0);
      return [
        `#${p.id}`,
        `<code>${e(p.cmdline)}</code>`,
        pill(p.status === "active" && p.availability === "online" ? "ok" : "warn", `${p.status} · ${p.availability}`),
        `${e(p.rebalanceStatus)} / ${e(p.decommissionStatus)}`,
        `${e(formatBytes(p.usedBytes))} / ${e(formatBytes(p.totalBytes))}`,
        pBar,
      ];
    });
    const diskRows = info.disks.map((d) => {
      const [dBar] = bar(d.totalBytes > 0 ? d.usedBytes / d.totalBytes : 0);
      return [
        `${dot(d.state === "ok" ? "ok" : "fail")}<code>${e(d.path)}</code>`,
        `<code>${e(d.endpoint)}</code>`,
        pill(d.state === "ok" ? "ok" : "fail", d.healing ? "healing" : d.state),
        `${e(formatBytes(d.usedBytes))} / ${e(formatBytes(d.totalBytes))}`,
        dBar,
      ];
    });
    body =
      (poolRows.length ? section("Storage Pools", table(["pool", "volume", "status", "rebalance / decomm", "used / total", "usage"], poolRows)) : "") +
      section("Drives", table(["path", "server", "state", "used / total", "usage"], diskRows));
  } else if (tab === "ops") {
    const scannerHtml = info.scanner
      ? `<dl class=kv>
          <dt>Health</dt><dd>${pill(info.scanner.health === "healthy" ? "ok" : "warn", info.scanner.health)}</dd>
          <dt>Freshness</dt><dd>${pill(info.scanner.freshness === "fresh" ? "ok" : "warn", info.scanner.freshness)}</dd>
          <dt>Current cycle</dt><dd>${info.scanner.currentCycle}</dd>
          <dt>Active / queued scans</dt><dd>${info.scanner.activeScans} active · ${info.scanner.queuedScans} queued</dd>
        </dl>`
      : '<div class=empty>scanner status unavailable</div>';

    const healHtml = info.heal
      ? `<dl class=kv>
          <dt>State</dt><dd>${pill(info.heal.healing ? "warn" : "ok", info.heal.state)}</dd>
          <dt>Items scanned</dt><dd>${info.heal.itemsScanned}</dd>
          <dt>Items healed / failed</dt><dd>${info.heal.itemsHealed} healed · ${info.heal.itemsFailed} failed</dd>
        </dl>
        <div class=actions style="margin-top:var(--s3)">
          <form class=inline method=post action="/-/cluster/heal/start"><input type=hidden name=scan_mode value=normal><button class=small>Start normal heal</button></form>
          <form class=inline method=post action="/-/cluster/heal/start"><input type=hidden name=scan_mode value=deep><button class="ghost small">Start deep heal</button></form>
          ${info.heal.healing ? '<form class=inline method=post action="/-/cluster/heal/stop"><button class="danger small">Stop heal</button></form>' : ""}
        </div>`
      : '<div class=empty>heal status unavailable</div>';

    const idpRows = info.idpProviders.map((p) => [
      `<code>${e(p.name)}</code>`,
      e(p.type),
      pill(p.enabled ? "ok" : "none", p.enabled ? "enabled" : "disabled"),
      `<code>${e(p.endpoint || "—")}</code>`,
    ]);
    const idpHtml = idpRows.length
      ? table(["provider", "type", "status", "endpoint"], idpRows)
      : '<div class=empty>UI authentication handled via oauth2-proxy → id.bresilla.com</div>';

    body =
      section("Scanner", scannerHtml) +
      section("Cluster Healing", healHtml) +
      section("Identity Providers (RustFS Native OIDC)", idpHtml) +
      section(
        "Deployment Info",
        `<dl class=kv>
          <dt>Deployment ID</dt><dd><code>${e(info.deploymentId || "—")}</code></dd>
          <dt>Region</dt><dd><code>${e(info.region || "us-east-1")}</code></dd>
          <dt>RustFS version</dt><dd><code>${e(info.version || "—")}</code></dd>
        </dl>`,
      );
  } else {
    body = `<div class=grid>
      ${tile("Servers", [["online", e(String(info.serversOnline))], ["offline", e(String(info.serversOffline))], ["mode", e(info.mode)]], healthState)}
      ${tile("Drives", [["online", e(String(info.drivesOnline))], ["offline", e(String(info.drivesOffline))], ["pools", e(String(info.pools.length || 1))]], info.drivesOffline > 0 ? "fail" : "ok")}
      ${tile("Capacity", [["used", e(formatBytes(info.usedBytes))], ["total", e(formatBytes(info.totalBytes))], ["usage", usageBar]], usageState)}
      ${info.scanner ? tile("Scanner", [["health", pill(info.scanner.health === "healthy" ? "ok" : "warn", info.scanner.health)], ["freshness", e(info.scanner.freshness)], ["cycle", e(String(info.scanner.currentCycle))]], info.scanner.health === "healthy" ? "ok" : "warn", { href: "/-/cluster/ops" }) : ""}
      ${info.heal ? tile("Heal", [["state", pill(info.heal.healing ? "warn" : "ok", info.heal.state)], ["scanned", e(String(info.heal.itemsScanned))], ["failed", e(String(info.heal.itemsFailed))]], info.heal.itemsFailed > 0 ? "fail" : "ok", { href: "/-/cluster/ops" }) : ""}
    </div>`;
  }

  return layout(assets, { ...ctx, title: "cluster", body, nav: "cluster", bandHtml });
}

/* Renders /-/access (users / keys / groups / policies sub-tabs). */
export function renderAccessPage(
  assets: SiteUiAssets,
  tab: "users" | "policies" | "groups" | "keys",
  data: {
    users: AccessUser[];
    policies: AccessPolicy[];
    groups: AccessGroup[];
    keys: AccessKeyEntry[];
    createdKey?: CreatedAccessKey | null;
    warning?: string | null;
  },
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const bandHtml = band(assets, "Access & IAM", "key", {
    items: [
      ["/-/access", "Users", "user", data.users.length, "", tab === "users"],
      ["/-/access/keys", "Access Keys", "key", data.keys.length, "", tab === "keys"],
      ["/-/access/groups", "Groups", "org", data.groups.length, "", tab === "groups"],
      ["/-/access/policies", "Policies", "check", data.policies.length, "", tab === "policies"],
    ],
  });

  const warnBanner = data.warning ? `<div class=warn-note>${e(data.warning)}</div>` : "";
  const policyOptions = data.policies.map((p) => `<option value="${e(p.name)}">${e(p.name)}</option>`).join("");

  let body: string;
  if (tab === "policies") {
    const defaultPolicy = JSON.stringify(
      {
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Action: ["s3:GetObject", "s3:ListBucket"], Resource: ["arn:aws:s3:::my-bucket", "arn:aws:s3:::my-bucket/*"] }],
      },
      null,
      2,
    );
    const addPolicy = reveal(
      assets,
      "Create policy",
      `<form method=post action="/-/access/policies/create" class=fields>
        <label>policy name</label><input name=name required placeholder="e.g. backups-ro">
        <label>JSON document</label><textarea name=document rows=8 required>${e(defaultPolicy)}</textarea>
        <span></span><button class=small>Create policy</button>
      </form>`,
    );
    const builtIn = new Set(["consoleAdmin", "readwrite", "readonly", "writeonly", "diagnostics", "KMSAuditor", "KMSKeyAdministrator", "KMSKeyUser"]);
    const rows = data.policies.map((p) => {
      const inspectHref = `/-/access/policies/${encodeURIComponent(p.name)}`;
      const del = builtIn.has(p.name)
        ? '<span class=mute>built-in</span>'
        : `<form class=inline method=post action="/-/access/policies/remove" onsubmit="return confirm('Delete policy ${e(p.name)}?')"><input type=hidden name=name value="${e(p.name)}"><button class="danger small">Remove</button></form>`;
      return [
        `<a href="${e(inspectHref)}"><code>${e(p.name)}</code></a>`,
        e(p.summary || (builtIn.has(p.name) ? "Built-in RustFS policy" : "Custom IAM policy")),
        `<span class=actions><a href="${e(inspectHref)}">inspect</a>${del}</span>`,
      ];
    });
    body = addPolicy + section("IAM Policies", table(["policy", "summary", ""], rows, [2]));
  } else if (tab === "groups") {
    const addGroup = reveal(
      assets,
      "Create group",
      `<form method=post action="/-/access/groups/add" class=fields>
        <label>group name</label><input name=name required placeholder="e.g. developers">
        <label>initial members</label><input name=members placeholder="comma-separated usernames (optional)">
        <span></span><button class=small>Create group</button>
      </form>`,
    );
    const rows = data.groups.map((g) => {
      const polChips = g.policies.length
        ? `<div class=inline-chips>${g.policies
            .map(
              (pol) =>
                `<form class=chip-form method=post action="/-/access/policies/detach"><input type=hidden name=group value="${e(g.name)}"><input type=hidden name=policy value="${e(pol)}"><span class=chip>${e(pol)}</span><button class="ghost small" title="Detach">×</button></form>`,
            )
            .join("")}</div>`
        : '<span class=mute>none</span>';
      const attachPol = policyOptions
        ? `<form class=mini-form method=post action="/-/access/policies/attach"><input type=hidden name=group value="${e(g.name)}"><select name=policy>${policyOptions}</select><button class="ghost small">+Policy</button></form>`
        : "";
      const addMem = `<form class=mini-form method=post action="/-/access/groups/members/add"><input type=hidden name=name value="${e(g.name)}"><input name=members placeholder="add user…" required><button class="ghost small">+Member</button></form>`;
      const toggle = `<form class=inline method=post action="/-/access/groups/toggle"><input type=hidden name=name value="${e(g.name)}"><input type=hidden name=enabled value="${g.status === "enabled" ? "off" : "on"}"><button class="ghost small">${g.status === "enabled" ? "Disable" : "Enable"}</button></form>`;
      const del = `<form class=inline method=post action="/-/access/groups/remove" onsubmit="return confirm('Remove group ${e(g.name)}?')"><input type=hidden name=name value="${e(g.name)}"><button class="danger small">Remove</button></form>`;
      return [
        `<code>${e(g.name)}</code>`,
        pill(g.status === "enabled" ? "ok" : "none", g.status),
        `${polChips}${attachPol}`,
        `${e(g.members.join(", ") || "—")} ${addMem}`,
        `<span class=actions>${toggle}${del}</span>`,
      ];
    });
    body = addGroup + section("IAM Groups", table(["group", "status", "policies", "members", ""], rows, [4]));
  } else if (tab === "keys") {
    const createdBanner = data.createdKey
      ? `<div class=cred-banner>
          <h4>Access key created — save the secret key now (shown once)</h4>
          <div class=cred-row><span>Access key:</span> <code id="new-ak">${e(data.createdKey.accessKey)}</code> <button type=button class="ghost small" data-copy="new-ak">Copy</button></div>
          <div class=cred-row><span>Secret key:</span> <code id="new-sk">${e(data.createdKey.secretKey)}</code> <button type=button class="ghost small" data-copy="new-sk">Copy</button></div>
        </div>`
      : "";
    const addKey = reveal(
      assets,
      "Create access key",
      `<form method=post action="/-/access/keys/create" class=fields>
        <label>name (optional)</label><input name=name placeholder="e.g. restic-backup">
        <label>description</label><input name=description placeholder="optional description">
        <label>access key (optional)</label><input name=access_key placeholder="leave blank to auto-generate">
        <label>secret key (optional)</label><input type=password name=secret_key placeholder="leave blank to auto-generate" autocomplete=new-password>
        <label>expiry (ISO 8601)</label><input name=expiry placeholder="optional, e.g. 2027-01-01T00:00:00Z">
        <span></span><button class=small>Create access key</button>
      </form>`,
    );
    const rows = data.keys.map((k) => {
      const del = `<form class=inline method=post action="/-/access/keys/remove" onsubmit="return confirm('Delete access key ${e(k.accessKey)}?')"><input type=hidden name=access_key value="${e(k.accessKey)}"><button class="danger small">Remove</button></form>`;
      return [
        `<code>${e(k.accessKey)}</code>`,
        e(k.parentUser || "—"),
        e(k.name || k.description || "—"),
        pill(k.status === "enabled" ? "ok" : "none", k.status),
        e(k.expiration || "never"),
        `<span class=actions>${del}</span>`,
      ];
    });
    body = createdBanner + addKey + section("Service & Access Keys", table(["access key", "owner", "name", "status", "expires", ""], rows, [5]));
  } else {
    const addUser = reveal(
      assets,
      "Add user",
      `<form method=post action="/-/access/users/add" class=fields>
        <label>access key (username)</label><input name=access_key required placeholder="username">
        <label>secret key (password)</label><input type=password name=secret_key required minlength=8 autocomplete=new-password>
        <span></span><button class=small>Create user</button>
      </form>`,
    );
    const rows = data.users.map((u) => {
      const polChips = u.policies.length
        ? `<div class=inline-chips>${u.policies
            .map(
              (pol) =>
                `<form class=chip-form method=post action="/-/access/policies/detach"><input type=hidden name=user value="${e(u.accessKey)}"><input type=hidden name=policy value="${e(pol)}"><span class=chip>${e(pol)}</span><button class="ghost small" title="Detach">×</button></form>`,
            )
            .join("")}</div>`
        : '<span class=mute>none</span>';
      const attachPol = policyOptions
        ? `<form class=mini-form method=post action="/-/access/policies/attach"><input type=hidden name=user value="${e(u.accessKey)}"><select name=policy>${policyOptions}</select><button class="ghost small">+Policy</button></form>`
        : "";
      const toggle = `<form class=inline method=post action="/-/access/users/toggle"><input type=hidden name=access_key value="${e(u.accessKey)}"><input type=hidden name=enabled value="${u.status === "enabled" ? "off" : "on"}"><button class="ghost small">${u.status === "enabled" ? "Disable" : "Enable"}</button></form>`;
      const del = `<form class=inline method=post action="/-/access/users/remove" onsubmit="return confirm('Remove user ${e(u.accessKey)}?')"><input type=hidden name=access_key value="${e(u.accessKey)}"><button class="danger small">Remove</button></form>`;
      return [
        `${dot(u.status === "enabled" ? "ok" : "none")}<code>${e(u.accessKey)}</code>`,
        pill(u.status === "enabled" ? "ok" : "none", u.status),
        `${polChips}${attachPol}`,
        e(u.groups.join(", ") || "—"),
        `<span class=actions>${toggle}${del}</span>`,
      ];
    });
    body = addUser + section("IAM Users", table(["access key", "status", "policies", "groups", ""], rows, [4]));
  }

  return layout(assets, { ...ctx, title: "access", body: warnBanner + body, nav: "access", bandHtml });
}

/* Renders /-/access/policies/<name> — policy JSON document viewer. */
export function renderPolicyDetailPage(
  assets: SiteUiAssets,
  policy: PolicyDocument,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const bandHtml = band(assets, policy.name, "check", {
    crumbs: [
      ["/-/access", "Access"],
      ["/-/access/policies", "Policies"],
    ],
  });
  const docBox = box(
    assets,
    "Policy JSON",
    `<pre id="policy-doc" class=policy-json>${e(policy.document)}</pre>`,
    "code",
    `<button type=button class="ghost small" data-copy="policy-doc">Copy JSON</button>`,
  );
  return layout(assets, { ...ctx, title: `policy ${policy.name}`, body: docBox, nav: "access", bandHtml });
}
