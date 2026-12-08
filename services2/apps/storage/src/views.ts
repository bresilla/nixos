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
  ObjectEntry,
  ObjectStat,
  ShareLink,
} from "./types";

const EXTRA_CSS = `
main > .actions { margin: 0 0 var(--s4); }
.fields > button { justify-self: start; }
td .actions { justify-content: flex-end; flex-wrap: nowrap; }
.share-box { display: flex; gap: var(--s2); align-items: center; flex-wrap: wrap; }
.share-box pre { flex: 1; margin: 0; overflow-x: auto; }
.preview-box pre { max-height: 460px; overflow: auto; margin: 0; font-size: var(--site-font-small); }
.preview-box img { max-width: 100%; display: block; margin: 0 auto; }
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

export function storageNavLinks(): NavLink[] {
  return [["buckets", "/", "Buckets"]];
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
    links: storageNavLinks(),
    active: opts.nav || "buckets",
    user: opts.user,
    here: opts.here,
    flash,
    extraCss: EXTRA_CSS,
    accountMenuItems: opts.isAdmin
      ? [
          ["/-/access", "Access & IAM", "private"],
          ["/-/cluster", "Cluster Admin", "settings"],
        ]
      : undefined,
  });
}

/* Renders / — bucket tiles + search + Create bucket reveal. */
export function renderBucketsPage(
  assets: SiteUiAssets,
  buckets: BucketSummary[],
  query: string,
  ctx: { user: string | null; isAdmin: boolean; canWrite: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const shown = query ? buckets.filter((b) => b.name.toLowerCase().includes(query.toLowerCase())) : buckets;
  const totalBytes = buckets.reduce((acc, b) => acc + (b.sizeBytes ?? 0), 0);
  const totalObjects = buckets.reduce((acc, b) => acc + (b.objects ?? 0), 0);
  const summary =
    pill("none", `${buckets.length} buckets`) +
    ` ${pill("none", `${totalObjects} objects`)} ${pill("none", formatBytes(totalBytes))}`;

  const bandHtml = band(assets, "Buckets", "box", { summary });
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
          <span></span><button>Create bucket</button>
        </form>`,
      )
    : "";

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
    : '<div class="card empty">no matching buckets</div>';

  return layout(assets, {
    ...ctx,
    title: "buckets",
    body: `${toolbar}${createForm}${tiles}`,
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

/* Renders /-/buckets/<bucket>/settings — versioning, anonymous policy, quota, and delete bucket. */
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

  return layout(assets, { ...ctx, title: `${cfg.name} settings`, body: versioningBox + accessBox + quotaBox + danger, nav: "buckets", bandHtml });
}

/* Renders /-/cluster (overview / servers / disks sub-tabs). */
export function renderClusterPage(
  assets: SiteUiAssets,
  info: ClusterInfo,
  tab: "overview" | "servers" | "disks",
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const share = info.totalBytes > 0 ? info.usedBytes / info.totalBytes : 0;
  const [usageBar, usageState] = bar(share);
  const healthState: State = info.serversOffline > 0 || info.drivesOffline > 0 ? "fail" : "ok";

  const bandHtml = band(assets, "Cluster", "server", {
    summary:
      `${pill(healthState, info.status)} ${pill("none", `${info.buckets} buckets · ${info.objects} objects`)}` +
      (info.latencyMs !== null ? ` ${pill("ok", `${info.latencyMs.toFixed(1)} ms`)}` : ""),
    items: [
      ["/-/cluster", "Overview", "overview", "", "", tab === "overview"],
      ["/-/cluster/servers", "Servers", "server", info.servers.length, "", tab === "servers"],
      ["/-/cluster/disks", "Disks", "disk", info.disks.length, "", tab === "disks"],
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
    const rows = info.disks.map((d) => {
      const [dBar] = bar(d.totalBytes > 0 ? d.usedBytes / d.totalBytes : 0);
      return [
        `${dot(d.state === "ok" ? "ok" : "fail")}<code>${e(d.path)}</code>`,
        `<code>${e(d.endpoint)}</code>`,
        pill(d.state === "ok" ? "ok" : "fail", d.state),
        `${e(formatBytes(d.usedBytes))} / ${e(formatBytes(d.totalBytes))}`,
        dBar,
      ];
    });
    body = section("Drives", table(["path", "server", "state", "used / total", "usage"], rows));
  } else {
    body = `<div class=grid>
      ${tile("Servers", [["online", e(String(info.serversOnline))], ["offline", e(String(info.serversOffline))], ["mode", e(info.mode)]], healthState)}
      ${tile("Drives", [["online", e(String(info.drivesOnline))], ["offline", e(String(info.drivesOffline))]], info.drivesOffline > 0 ? "fail" : "ok")}
      ${tile("Capacity", [["used", e(formatBytes(info.usedBytes))], ["total", e(formatBytes(info.totalBytes))], ["usage", usageBar]], usageState)}
    </div>`;
  }

  return layout(assets, { ...ctx, title: "cluster", body, nav: "cluster", bandHtml });
}

/* Renders /-/access (users / policies / groups / keys sub-tabs). */
export function renderAccessPage(
  assets: SiteUiAssets,
  tab: "users" | "policies" | "groups" | "keys",
  data: { users: AccessUser[]; policies: AccessPolicy[]; groups: AccessGroup[]; keys: AccessKeyEntry[] },
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const bandHtml = band(assets, "Access", "key", {
    items: [
      ["/-/access", "Users", "user", data.users.length, "", tab === "users"],
      ["/-/access/policies", "Policies", "check", data.policies.length, "", tab === "policies"],
      ["/-/access/groups", "Groups", "org", data.groups.length, "", tab === "groups"],
      ["/-/access/keys", "Access keys", "key", data.keys.length, "", tab === "keys"],
    ],
  });

  let body: string;
  if (tab === "policies") {
    body = section("IAM Policies", table(["policy", "summary"], data.policies.map((p) => [`<code>${e(p.name)}</code>`, e(p.summary || "—")])));
  } else if (tab === "groups") {
    body = section(
      "IAM Groups",
      table(
        ["group", "status", "policy", "members"],
        data.groups.map((g) => [`<code>${e(g.name)}</code>`, pill(g.status === "enabled" ? "ok" : "none", g.status), e(g.policy || "—"), e(g.members.join(", ") || "—")]),
      ),
    );
  } else if (tab === "keys") {
    body = section(
      "Service & Access Keys",
      table(
        ["access key", "owner", "status", "expires"],
        data.keys.map((k) => [`<code>${e(k.accessKey)}</code>`, e(k.parentUser || "—"), pill(k.status === "enabled" ? "ok" : "none", k.status), e(k.expiration || "never")]),
      ),
    );
  } else {
    const addUser = reveal(
      assets,
      "Add user",
      `<form method=post action="/-/access/users/add" class=fields>
        <label>access key</label><input name=access_key required placeholder="username">
        <label>secret key</label><input type=password name=secret_key required minlength=8 autocomplete=new-password>
        <span></span><button class=small>Create user</button>
      </form>`,
    );
    const rows = data.users.map((u) => {
      const toggle = `<form class=inline method=post action="/-/access/users/toggle"><input type=hidden name=access_key value="${e(u.accessKey)}"><input type=hidden name=enabled value="${u.status === "enabled" ? "off" : "on"}"><button class="ghost small">${u.status === "enabled" ? "Disable" : "Enable"}</button></form>`;
      const del = `<form class=inline method=post action="/-/access/users/remove" onsubmit="return confirm('Remove user ${e(u.accessKey)}?')"><input type=hidden name=access_key value="${e(u.accessKey)}"><button class="danger small">Remove</button></form>`;
      return [
        `${dot(u.status === "enabled" ? "ok" : "none")}<code>${e(u.accessKey)}</code>`,
        pill(u.status === "enabled" ? "ok" : "none", u.status),
        e(u.policy || "—"),
        e(u.groups.join(", ") || "—"),
        `<span class=actions>${toggle}${del}</span>`,
      ];
    });
    body = addUser + section("IAM Users", table(["access key", "status", "policy", "groups", ""], rows, [4]));
  }

  return layout(assets, { ...ctx, title: "access", body, nav: "access", bandHtml });
}
