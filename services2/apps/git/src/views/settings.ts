import { dot, escapeHtml, pill, table, type State } from "../../../../lib";
import {
  folderSubpathOf,
  mirrorWebTarget,
  repoHref,
  rootOwnerOf,
  shortDid,
  shortRid,
  suggestedMirrorRepoName,
  suggestedMirrorUrl,
  type GitOrg,
  type GitRepo,
  type GitSnapshot,
  type GitUser,
  type MirrorHealth,
  type MirrorLink,
  type MirrorMode,
  type MirrorProbe,
  type RadicleSeedInfo,
} from "../types";
import {
  copyBlock,
  csrfField,
  exploreBand,
  fmtWhen,
  gitBtn,
  gitIcon,
  gitReveal,
  layout,
  mirrorBadge,
  ownerNamespace,
  pageBand,
  relTime,
  repoShell,
  settingsShell,
  visibleRepos,
  type GitIconName,
  type ViewContext,
} from "./layout";

const MIRROR_GLYPH: Record<MirrorMode, string> = {
  "two-way": "↔",
  push: "↗",
  pull: "↙",
};

const MIRROR_MODE_LABEL: Record<MirrorMode, string> = {
  "two-way": "Two-way (push + pull)",
  push: "Push",
  pull: "Pull",
};

const MIRROR_MODE_DESC: Record<MirrorMode, string> = {
  "two-way": "two-way: fast-forward whichever side is behind",
  push: "push: gitea to the remote",
  pull: "pull: the remote to gitea",
};

const MIRROR_STATUS_TEXT: Record<MirrorHealth, string> = {
  ok: "In sync",
  diverged: "Diverged",
  ahead: "One side is ahead",
  hostkey: "Host key untrusted",
  unreachable: "Unreachable",
  pending: "Waiting for the first sync (every 30 seconds)",
};

function gbox(
  title: string,
  body: string,
  opts: { icon?: GitIconName; end?: string; danger?: boolean; flush?: boolean } = {},
): string {
  const cls = opts.danger ? "gbox danger" : "gbox";
  const ico = opts.icon ? gitIcon(opts.icon, 15) : "";
  const end = opts.end ? `<span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">${opts.end}</span>` : "";
  const head = `<div class="gbox-head"><span class="inline-actions">${ico}<span>${escapeHtml(title)}</span></span>${end}</div>`;
  const bodyCls = opts.flush ? "gbox-body flush" : "gbox-body";
  return `<section class="${cls}">${head}<div class="${bodyCls}">${body}</div></section>`;
}

function mirrorStatusState(status: MirrorHealth): State {
  if (status === "ok") return "ok";
  if (status === "diverged" || status === "ahead") return "warn";
  if (status === "hostkey" || status === "unreachable") return "fail";
  return "none";
}

function mirrorStatusPill(status: MirrorHealth): string {
  return pill(mirrorStatusState(status), status);
}

function mirrorModeOptions(selected: MirrorMode, allowed?: MirrorMode[]): string {
  return (["two-way", "push", "pull"] as const)
    .map((m) => {
      const disabled = allowed && allowed.length > 0 && !allowed.includes(m) ? " disabled" : "";
      return `<option value="${m}"${m === selected ? " selected" : ""}${disabled}>${MIRROR_GLYPH[m]} ${escapeHtml(MIRROR_MODE_LABEL[m])}</option>`;
    })
    .join("");
}

function branchChips(branches: string[], kind: State): string {
  return `<span class="tag-list">${branches.map((b) => pill(kind, b)).join("")}</span>`;
}

function effectiveSeedStates(repo: GitRepo, allSeeds: string[]): RadicleSeedInfo[] {
  if (repo.radicle.seed_states && repo.radicle.seed_states.length > 0) {
    return repo.radicle.seed_states;
  }
  if (!repo.radicle.published) return [];
  const active = new Set(repo.radicle.seeds);
  const pool = allSeeds.length > 0 ? allSeeds : repo.radicle.seeds;
  return pool.map((host) => ({ host, status: active.has(host) ? "synced" : "behind" }));
}

function effectiveDelegates(snap: GitSnapshot, repo: GitRepo): Array<{ alias: string; did: string }> {
  if (repo.radicle.delegates && repo.radicle.delegates.length > 0) {
    return repo.radicle.delegates;
  }
  const root = rootOwnerOf(repo.owner);
  const owner = snap.users.find((u) => u.username.toLowerCase() === root.toLowerCase() && u.radicle_did);
  if (owner?.radicle_did) return [{ alias: owner.username, did: owner.radicle_did }];
  const admin = snap.users.find((u) => u.is_admin && u.radicle_did);
  if (admin?.radicle_did) return [{ alias: snap.meta.radicle_alias, did: admin.radicle_did }];
  return [];
}

function seedProgressBar(synced: number, total: number): string {
  if (total <= 0) return '<span class="mute">0 seeds</span>';
  const pct = Math.round((synced / total) * 100);
  const bg = synced === total ? "var(--ok)" : synced > 0 ? "var(--warn)" : "var(--bad)";
  return `<span class="sidebar-seeds"><span class="sidebar-bar"><span style="width:${pct}%;background:${bg}"></span></span><span>${synced}/${total} synced (${pct}%)</span></span>`;
}

function radicleExplorerHref(rid: string): string {
  return `https://app.radicle.xyz/nodes/iris.radicle.xyz/${encodeURIComponent(rid)}`;
}

function renderWhen(iso: string | null): string {
  if (!iso) return '<span class="mute">never</span>';
  return `<span title="${escapeHtml(fmtWhen(iso))}">${escapeHtml(fmtWhen(iso))} <span class="mute">(${escapeHtml(relTime(iso))})</span></span>`;
}

function renderMirrorTargetCard(ctx: ViewContext, base: string, m: MirrorLink): string {
  const e = escapeHtml;
  const web = mirrorWebTarget(m.url);
  const st = mirrorStatusState(m.status);
  const statusDetail = `${MIRROR_STATUS_TEXT[m.status]}${m.message ? `: ${m.message}` : ""}`;

  const infoLines = [
    `<dt>Mode</dt><dd>${e(MIRROR_MODE_DESC[m.mode])}</dd>`,
    `<dt>Status</dt><dd>${e(statusDetail)}</dd>`,
    `<dt>Last sync</dt><dd>${renderWhen(m.last_sync)}</dd>`,
    m.diverged.length ? `<dt>Diverged</dt><dd>${branchChips(m.diverged, "warn")}</dd>` : "",
    m.ahead.length ? `<dt>Ahead</dt><dd>${branchChips(m.ahead, "none")}</dd>` : "",
    m.extra.length ? `<dt>Only on one side</dt><dd>${branchChips(m.extra, "none")}</dd>` : "",
  ]
    .filter(Boolean)
    .join("");

  const divergedNote = m.diverged.length
    ? `<p class="mute" style="margin:0">Nothing was pushed. Bring diverged refs into gitea or reconcile the remote, then sync again.</p>`
    : "";

  const webLink = web
    ? `<a href="${e(web.href)}" target="_blank" rel="noreferrer" class="nowrap">${e(web.host)}/${e(web.path)} ↗</a>`
    : "";

  return (
    `<div class="gbox-row" style="flex-direction:column;align-items:stretch;gap:var(--s2)">` +
    `<div class="inline-actions">` +
    `${dot(st)}<span class="mono">${MIRROR_GLYPH[m.mode]}</span><code>${e(m.url)}</code>${webLink}${mirrorStatusPill(m.status)}` +
    `</div>` +
    `<dl class="kv">${infoLines}</dl>${divergedNote}` +
    `<div class="inline-actions">` +
    `<form class="inline" method="post" action="${base}/settings/mirrors/save">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="url" value="${e(m.url)}">` +
    `<select name="mode">${mirrorModeOptions(m.mode)}</select>` +
    `<button class="small ghost">Save</button></form>` +
    `<form class="inline" method="post" action="${base}/settings/mirrors/sync">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="back" value="${base}/settings/mirrors">` +
    `<button class="small ghost">${gitIcon("refresh", 13)}<span>Sync now</span></button></form>` +
    `<form class="inline" method="post" action="${base}/settings/mirrors/remove">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="url" value="${e(m.url)}">` +
    `<button class="small danger">Remove</button></form>` +
    `</div></div>`
  );
}

function renderRepoMirrorsPanel(ctx: ViewContext, snap: GitSnapshot, repo: GitRepo, base: string): string {
  const e = escapeHtml;
  const root = rootOwnerOf(repo.owner);
  const ns = ownerNamespace(snap, repo.owner);
  const suggested = suggestedMirrorUrl(ns, repo.name, repo.owner);
  const alreadyHasSuggested = Boolean(suggested && repo.mirror_links.some((l) => l.url === suggested));
  const addDefaultUrl = suggested && !alreadyHasSuggested ? suggested : "";
  const isOrg = snap.orgs.some((o) => o.name.toLowerCase() === root.toLowerCase());
  const ownerSettingsHref = isOrg ? `/orgs/${encodeURIComponent(root)}/settings/mirrors` : "/-/settings/mirrors";
  const flatName = suggestedMirrorRepoName(repo.owner, repo.name);

  const blockedHtml = repo.private
    ? `<div class="alert-banner"><span>${dot("warn")}<b>Private repositories cannot be mirrored.</b> Only public repositories can sync with external SSH remotes.</span></div>`
    : "";

  const nsBanner = ns
    ? `<p class="mute" style="margin:0">Owner default namespace: <code>${e(ns)}</code> · suggested target: <code>${e(suggested ?? "")}</code> · <a href="${ownerSettingsHref}">Edit namespace</a></p>`
    : `<p class="mute" style="margin:0">${e(repo.owner)} has no default namespace yet; <a href="${ownerSettingsHref}">set one on its settings page</a>.</p>`;

  const cardsHtml = repo.mirror_links.length
    ? `<div style="border:1px solid var(--line);border-radius:var(--git-radius-sm);overflow:hidden">${repo.mirror_links.map((m) => renderMirrorTargetCard(ctx, base, m)).join("")}</div>`
    : `<p class="mute" style="margin:0">No mirrors yet. Gitea stays the source of truth; mirrors follow it every 30 seconds.</p>`;

  const addHelp = ns
    ? `Filled in from ${e(repo.owner)}'s namespace <code>${e(ns)}</code>; any SSH address works.`
    : `Any SSH address. ${e(repo.owner)} has no default namespace yet; set one on its settings page.`;

  const addForm = !repo.private
    ? `<hr style="border:0;border-top:1px solid var(--line);margin:var(--s1) 0">` +
      `<form class="stack" method="post" action="${base}/settings/mirrors/save">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Add mirror target</label><input name="url" required value="${e(addDefaultUrl)}" placeholder="git@github.com:${e(root)}/${e(flatName)}.git">` +
      `<label>Sync mode</label><select name="mode">${mirrorModeOptions("two-way")}</select>` +
      `</div>` +
      `<p class="mute" style="margin:0">${addHelp}</p>` +
      `<p class="mute" style="margin:0">Push and two-way first check that the remote has nothing gitea lacks; if it has, nothing is pushed and this page lists what would be lost.</p>` +
      `<div class="actions"><button>${gitIcon("plus", 14)}<span>Add mirror target</span></button></div></form>`
    : "";

  const mirrorsBox = gbox("Git mirrors", nsBanner + cardsHtml + addForm, {
    icon: "mirror",
    end: `${repo.mirror_links.length}/10 targets`,
  });

  const repoKey = `${repo.owner}/${repo.name}`;
  const probes = snap.probes.filter((p) => p.repo_key.toLowerCase() === repoKey.toLowerCase());
  const probeForm =
    `<form class="stack" method="post" action="${base}/settings/mirrors/probe">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>SSH remote URL</label><input name="url" required value="${e(suggested ?? "")}" placeholder="git@codeberg.org:${e(root)}/${e(flatName)}.git">` +
    `</div>` +
    `<div class="actions"><button class="ghost">${gitIcon("search", 14)}<span>Check / Probe SSH target</span></button></div></form>`;

  const probeRows = probes.map((p: MirrorProbe) => {
    const keyParts = (p.hostkey_line ?? "").trim().split(/\s+/);
    const keyType = keyParts[1] || "ssh-ed25519";
    const access = [
      p.read ? pill("ok", "read") : pill("none", "no read"),
      p.write ? pill("ok", "write") : pill("none", "no write"),
    ].join(" ");
    const trustAction =
      p.kind === "hostkey" && p.host_name
        ? ctx.isAdmin
          ? `<form class="inline" method="post" action="/-/mirrors/hostkey">${csrfField(ctx.csrfToken)}` +
            `<input type="hidden" name="host" value="${e(p.host_name)}">` +
            `<input type="hidden" name="key_type" value="${e(keyType)}">` +
            `<input type="hidden" name="fingerprint" value="">` +
            `<input type="hidden" name="back" value="${base}/settings/mirrors">` +
            `<button class="small">Trust host key</button></form>`
          : `<span class="mute">Admin required</span>`
        : `<span class="mute">${e(relTime(p.at))}</span>`;

    return [
      `<code>${e(p.url)}</code>${p.hostkey_line ? `<span class="sub"><code>${e(p.hostkey_line.slice(0, 72))}…</code></span>` : ""}`,
      pill(p.kind === "ok" ? "ok" : p.kind === "hostkey" ? "warn" : "fail", p.kind),
      access,
      p.modes.length ? p.modes.map((m) => pill("none", `${MIRROR_GLYPH[m]} ${m}`)).join(" ") : '<span class="mute">—</span>',
      e(p.reason),
      trustAction,
    ];
  });

  const probeTable = probes.length
    ? `<div style="margin-top:var(--s4);border:1px solid var(--line);border-radius:var(--git-radius-sm);overflow:hidden">${table(["remote", "result", "access", "allowed modes", "detail", ""], probeRows)}</div>`
    : "";

  const probeBox = gbox("Check / Probe SSH target", probeForm + probeTable, { icon: "key" });

  return blockedHtml + mirrorsBox + probeBox;
}

function renderRepoRadiclePanel(ctx: ViewContext, snap: GitSnapshot, repo: GitRepo, base: string): string {
  const e = escapeHtml;
  const r = repo.radicle;
  const isBlocked = r.blocked.length > 0;

  const blockedHtml = isBlocked
    ? `<div class="alert-banner"><span>${dot("warn")}<b>Not published:</b> ${e(r.blocked.join(", "))}</span></div>`
    : "";

  const settingsForm =
    `<form class="stack" method="post" action="${base}/settings/radicle">${csrfField(ctx.csrfToken)}` +
    `<div class="options">` +
    `<label class="choice"><input type="checkbox" name="publish" value="1" id="radicle-publish-1"${r.publish ? " checked" : ""}${isBlocked ? " disabled" : ""}> ` +
    `<b>Publish this repository on Radicle</b>` +
    `<span>Hive's node announces it and keeps it in step with every push. Turning this off stops serving it; copies already on the network stay there.</span></label>` +
    `</div>` +
    `<div class="options">` +
    `<div class="field-label">Whose changes the node fetches, such as patches</div>` +
    `<label class="choice"><input type="radio" name="scope" value="all" id="radicle-scope-all"${r.scope !== "followed" ? " checked" : ""}> <b>Anyone on the network</b></label>` +
    `<label class="choice"><input type="radio" name="scope" value="followed" id="radicle-scope-followed"${r.scope === "followed" ? " checked" : ""}> <b>Only nodes hive's node follows</b></label>` +
    `</div>` +
    `<div class="actions"><button${isBlocked ? " disabled" : ""}>Update Radicle settings</button></div></form>`;

  const settingsBox = gbox("Radicle", settingsForm, { icon: "radicle" });

  const statusPill = isBlocked
    ? pill("warn", `Not published: ${r.blocked.join(", ")}`)
    : !r.publish
      ? pill("none", "Not published: turned off here")
      : r.published
        ? pill("ok", "Published")
        : pill("warn", "Waiting for the next sync (every 30 seconds)");

  const seedStates = effectiveSeedStates(repo, snap.meta.radicle_seeds);
  const syncedCount = seedStates.filter((s) => s.status === "synced").length;
  const delegates = effectiveDelegates(snap, repo);

  const ridHtml = r.rid
    ? `<div class="inline-actions"><code>${e(r.rid)}</code>` +
      `<a href="${radicleExplorerHref(r.rid)}" target="_blank" rel="noreferrer" class="nowrap">Open in Radicle Explorer ↗</a></div>`
    : '<span class="mute">Not initialized yet</span>';

  const delegatesHtml = delegates.length
    ? `<div class="tag-list">${delegates
        .map((d) => `<span class="chip" title="${e(d.did)}"><b>${e(d.alias)}</b> <code>${e(shortDid(d.did))}</code></span>`)
        .join("")}</div>`
    : `<span class="mute">${e(snap.meta.radicle_alias)}</span>`;

  const statusMeta =
    `<dl class="kv">` +
    `<dt>Status</dt><dd>${statusPill}</dd>` +
    `<dt>Radicle ID</dt><dd>${ridHtml}</dd>` +
    `<dt>Seed Sync</dt><dd>${seedProgressBar(syncedCount, seedStates.length)}</dd>` +
    `<dt>Delegates</dt><dd>${delegatesHtml}</dd>` +
    `<dt>Last Synced</dt><dd>${renderWhen(r.updated)}</dd>` +
    `</dl>` +
    (r.rid ? `<div style="margin-top:var(--s2)">${copyBlock(ctx.assets, "rad-settings-clone", `rad clone ${r.rid}`)}</div>` : "");

  const seedTable = seedStates.length
    ? `<div style="border:1px solid var(--line);border-radius:var(--git-radius-sm);overflow:hidden">${table(
        ["seed node", "status"],
        seedStates.map((s) => [
          `<code>${e(s.host)}</code>`,
          s.status === "synced" ? pill("ok", "✓ synced") : pill("warn", "✗ behind"),
        ]),
      )}</div>`
    : `<p class="mute" style="margin:0">Not held by any other seed node yet.</p>`;

  const statusBox = gbox("Published Status & Seeds", statusMeta + seedTable, {
    icon: "server",
    end: r.published ? `${syncedCount}/${seedStates.length} seeds` : "",
  });

  return blockedHtml + settingsBox + statusBox;
}

/* Repository Settings (/:owner/:repo/settings[/:sub]) */
export function renderRepoSettingsPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  sub: "options" | "mirrors" | "radicle" | "collaborators" | "branches" | "hooks" | "labels",
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const hasMirrorWarn = repo.mirror_links.some((m) => m.status === "diverged" || m.status === "hostkey");

  const navItems = [
    { key: "options", label: "Options", href: `${base}/settings`, active: sub === "options" },
    { key: "mirrors", label: "Git mirrors", href: `${base}/settings/mirrors`, warn: hasMirrorWarn, active: sub === "mirrors" },
    { key: "radicle", label: "Radicle", href: `${base}/settings/radicle`, active: sub === "radicle" },
    { key: "collaborators", label: "Collaborators", href: `${base}/settings/collaborators`, active: sub === "collaborators" },
    { key: "branches", label: "Branches", href: `${base}/settings/branches`, active: sub === "branches" },
    { key: "hooks", label: "Webhooks & Keys", href: `${base}/settings/hooks`, active: sub === "hooks" },
    { key: "labels", label: "Labels & Milestones", href: `${base}/settings/labels`, active: sub === "labels" },
  ];

  let contentHtml = "";

  if (sub === "options") {
    const branchOpts = repo.branches
      .map((b) => `<option value="${e(b)}"${repo.default_branch === b ? " selected" : ""}>${e(b)}</option>`)
      .join("");
    const basicForm =
      `<form class="stack" method="post" action="${base}/settings/options">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Description</label><input name="description" value="${e(repo.description)}" placeholder="Short repository summary">` +
      `<label>Website</label><input name="website" value="${e(repo.website)}" placeholder="https://...">` +
      `<label>Default branch</label><select name="default_branch">${branchOpts}</select>` +
      `<label>Topics</label><input name="topics" value="${e(repo.topics.join(", "))}" placeholder="rust, nixos, no-radicle">` +
      `</div>` +
      `<div class="check-list">` +
      `<label class="check-row"><input type="checkbox" name="private" value="1"${repo.private ? " checked" : ""}> <span><b>Private repository</b> <span class="mute">— restrict visibility and block external mirrors &amp; Radicle publishing</span></span></label>` +
      `<label class="check-row"><input type="checkbox" name="archived" value="1"${repo.archived ? " checked" : ""}> <span><b>Archived</b> <span class="mute">— mark repository read-only</span></span></label>` +
      `</div><div class="actions"><button>Update settings</button></div></form>`;

    const currentRoot = rootOwnerOf(repo.owner);
    const currentFolder = folderSubpathOf(repo.owner);
    const rootOpts: string[] = [];
    if (ctx.identity.user) rootOpts.push(ctx.identity.user);
    for (const o of snap.orgs) {
      if (!rootOpts.includes(o.name)) rootOpts.push(o.name);
    }
    if (!rootOpts.includes(currentRoot)) rootOpts.unshift(currentRoot);
    const moveForm =
      `<form class="stack" method="post" action="${base}/settings/move">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Owner / Organization</label><select name="target_root">${rootOpts.map((o) => `<option value="${e(o)}"${o === currentRoot ? " selected" : ""}>${e(o)}</option>`).join("")}</select>` +
      `<label>Subfolder path (optional)</label><input name="target_folder" value="${e(currentFolder)}" placeholder="infra/nix">` +
      `<label>Repository name</label><input name="target_name" required value="${e(repo.name)}" pattern="[A-Za-z0-9._-]{1,100}">` +
      `</div>` +
      `<p class="mute" style="margin:0">Moves the bare git repository on disk atomically to <code>&lt;owner&gt;/&lt;folder&gt;/&lt;name&gt;.git</code>.</p>` +
      `<div class="actions"><button class="ghost">${gitIcon("folder", 14)}<span>Move / rename repository</span></button></div></form>`;

    const dangerBody =
      `<p class="mute" style="margin:0">Deleting <b>${e(repo.owner)}/${e(repo.name)}</b> permanently removes its repository tree, issues, patches, releases, mirror links, and Radicle configuration.</p>` +
      `<form method="post" action="${base}/settings/delete">${csrfField(ctx.csrfToken)}<button class="danger">${gitIcon("trash", 14)}<span>Delete this repository</span></button></form>`;

    contentHtml =
      gbox("Basic settings", basicForm, { icon: "settings" }) +
      gbox("Move or rename repository", moveForm, { icon: "folder" }) +
      gbox("Danger zone", dangerBody, { icon: "x", danger: true });
  } else if (sub === "mirrors") {
    contentHtml = renderRepoMirrorsPanel(ctx, snap, repo, base);
  } else if (sub === "radicle") {
    contentHtml = renderRepoRadiclePanel(ctx, snap, repo, base);
  } else if (sub === "collaborators") {
    const addForm =
      `<form class="stack" method="post" action="${base}/settings/collaborators/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Username</label><input name="username" required placeholder="alice">` +
      `<label>Permission</label><select name="permission"><option value="read">read</option><option value="write" selected>write</option><option value="admin">admin</option></select>` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Add collaborator</span></button></div></form>`;

    const rows = repo.collaborators.map((c) => [
      `<a class="row-link" href="/u/${encodeURIComponent(c.username)}">${e(c.username)}</a>`,
      pill(c.permission === "admin" ? "ok" : "none", c.permission),
      `<form class="inline" method="post" action="${base}/settings/collaborators/${encodeURIComponent(c.username)}/remove">${csrfField(ctx.csrfToken)}<button class="small danger">Remove</button></form>`,
    ]);

    contentHtml =
      gbox("Collaborators", table(["user", "permission", ""], rows), {
        icon: "user",
        end: String(repo.collaborators.length),
      }) + gbox("Add collaborator", addForm, { icon: "plus" });
  } else if (sub === "branches") {
    const addForm =
      `<form class="stack" method="post" action="${base}/settings/branches/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Branch pattern</label><input name="branch_pattern" required placeholder="main">` +
      `<label>Required approvals</label><input type="number" name="require_approvals" value="1" min="0" max="10">` +
      `</div>` +
      `<div class="options">` +
      `<label class="choice"><input type="checkbox" name="block_force_push" value="1" checked> <b>Block force pushes</b><span>reject non-fast-forward history rewrites</span></label>` +
      `<label class="choice"><input type="checkbox" name="require_ci" value="1" checked> <b>Require CI status checks</b><span>require passing checks from build.bresilla.com before merge</span></label>` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Add protection rule</span></button></div></form>`;

    const rows = repo.branch_protections.map((b) => [
      `<code>${e(b.branch_pattern)}</code>`,
      b.block_force_push ? pill("ok", "blocked") : pill("warn", "allowed"),
      String(b.require_approvals),
      b.require_ci ? pill("ok", "required") : pill("none", "optional"),
      `<form class="inline" method="post" action="${base}/settings/branches/${encodeURIComponent(b.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    contentHtml =
      gbox("Branch protection rules", table(["pattern", "force push", "approvals", "CI", ""], rows, [2]), {
        icon: "shield",
        end: String(repo.branch_protections.length),
      }) + gbox("Add branch protection rule", addForm, { icon: "plus" });
  } else if (sub === "hooks") {
    const hookForm =
      `<form class="stack" method="post" action="${base}/settings/hooks/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Target URL</label><input name="url" required placeholder="https://build.bresilla.com/hooks/gitea">` +
      `<label>Events</label><input name="events" value="push,pull_request,create">` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Add webhook</span></button></div></form>`;

    const hookRows = repo.webhooks.map((w) => [
      `<code>${e(w.url)}</code>`,
      w.events.map((ev) => pill("none", ev)).join(" "),
      w.last_status ? pill(w.last_status < 300 ? "ok" : "fail", String(w.last_status)) : pill("none", "never"),
      `<form class="inline" method="post" action="${base}/settings/hooks/${encodeURIComponent(w.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    const keyForm =
      `<form class="stack" method="post" action="${base}/settings/keys/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields"><label>Title</label><input name="title" required placeholder="ci-deploy-key"></div>` +
      `<textarea name="key" required placeholder="ssh-ed25519 AAAA..."></textarea>` +
      `<div class="options"><label class="choice"><input type="checkbox" name="read_only" value="1" checked> <b>Read-only</b><span>prevent push access with this deploy key</span></label></div>` +
      `<div class="actions"><button>${gitIcon("key", 14)}<span>Add deploy key</span></button></div></form>`;

    const keyRows = repo.deploy_keys.map((k) => [
      `<b>${e(k.title)}</b><span class="sub"><code>${e(k.fingerprint)}</code></span>`,
      k.read_only ? pill("none", "read-only") : pill("warn", "read-write"),
      `<span class="mute">${e(fmtWhen(k.created_at))}</span>`,
      `<form class="inline" method="post" action="${base}/settings/keys/${encodeURIComponent(k.id)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    contentHtml =
      gbox("Webhooks", gitReveal("Add webhook", hookForm, { icon: "plus" }) + table(["url", "events", "last delivery", ""], hookRows), {
        icon: "webhook",
        end: String(repo.webhooks.length),
      }) +
      gbox("Deploy keys", gitReveal("Add deploy key", keyForm, { icon: "key" }) + table(["key", "access", "added", ""], keyRows), {
        icon: "key",
        end: String(repo.deploy_keys.length),
      });
  } else {
    const labelForm =
      `<form class="stack" method="post" action="${base}/settings/labels/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Name</label><input name="name" required placeholder="bug">` +
      `<label>Color</label><input name="color" value="#2f81f7" pattern="#[0-9a-fA-F]{6}" required placeholder="#2f81f7">` +
      `<label>Description</label><input name="description" placeholder="Short label description">` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Add label</span></button></div></form>`;

    const labelRows = repo.labels.map((l) => [
      `<span class="chip"><i class="lang-dot" style="background:${e(l.color)}"></i><b>${e(l.name)}</b></span>`,
      e(l.description || "—"),
      `<code>${e(l.color)}</code>`,
      `<form class="inline" method="post" action="${base}/settings/labels/${encodeURIComponent(l.name)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    const milestoneForm =
      `<form class="stack" method="post" action="${base}/settings/milestones/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Title</label><input name="title" required placeholder="v0.11">` +
      `<label>Due date</label><input type="date" name="due_on">` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Add milestone</span></button></div></form>`;

    const milestoneRows = repo.milestones.map((m) => [
      `<b>${e(m.title)}</b>`,
      pill(m.state === "open" ? "ok" : "none", m.state),
      m.due_on ? `<code>${e(m.due_on)}</code>` : '<span class="mute">no due date</span>',
      `<form class="inline" method="post" action="${base}/settings/milestones/${encodeURIComponent(m.title)}/delete">${csrfField(ctx.csrfToken)}<button class="small danger">Delete</button></form>`,
    ]);

    contentHtml =
      gbox("Labels", gitReveal("New label", labelForm, { icon: "plus" }) + table(["label", "description", "color", ""], labelRows), {
        icon: "tag",
        end: String(repo.labels.length),
      }) +
      gbox(
        "Milestones",
        gitReveal("New milestone", milestoneForm, { icon: "plus" }) + table(["milestone", "state", "due date", ""], milestoneRows),
        { icon: "milestone", end: String(repo.milestones.length) },
      );
  }

  return repoShell(ctx, snap, repo, "settings", settingsShell("", "Settings", navItems, contentHtml));
}

/* User Settings (/-/settings[/:sub]) */
export function renderUserSettingsPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  user: GitUser,
  sub: "profile" | "mirrors" | "keys" | "tokens",
): string {
  const e = escapeHtml;

  const navItems = [
    { key: "profile", label: "Profile", href: "/-/settings", active: sub === "profile" },
    { key: "mirrors", label: "Git mirrors", href: "/-/settings/mirrors", active: sub === "mirrors" },
    { key: "keys", label: "SSH / GPG Keys", href: "/-/settings/keys", active: sub === "keys" },
    { key: "tokens", label: "Access Tokens", href: "/-/settings/tokens", active: sub === "tokens" },
  ];

  let contentHtml = "";

  if (sub === "profile") {
    const didPill = user.radicle_did
      ? `<button type="button" class="sidebar-copy" data-copy-text="${e(user.radicle_did)}" title="Copy ${e(user.radicle_did)}"><span>${e(shortDid(user.radicle_did))}</span>${gitIcon("copy", 12)}</button>`
      : '<span class="mute">not linked</span>';

    const profileSummary =
      `<dl class="kv">` +
      `<dt>Username</dt><dd><code>${e(user.username)}</code> ${user.is_admin ? pill("ok", "site admin") : pill("none", "member")}</dd>` +
      `<dt>Email</dt><dd><code>${e(user.email)}</code></dd>` +
      `<dt>Radicle DID</dt><dd>${didPill}</dd>` +
      `<dt>Joined</dt><dd>${renderWhen(user.created_at)}</dd>` +
      `</dl>`;

    const profileForm =
      `<hr style="border:0;border-top:1px solid var(--line);margin:var(--s1) 0">` +
      `<form class="stack" method="post" action="/-/settings/profile">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Full name</label><input name="full_name" value="${e(user.full_name)}" placeholder="Your display name">` +
      `<label>Bio</label><input name="bio" value="${e(user.bio)}" placeholder="Short bio">` +
      `<label>Location</label><input name="location" value="${e(user.location ?? "")}" placeholder="City, Country">` +
      `<label>Website</label><input name="website" value="${e(user.website ?? "")}" placeholder="https://...">` +
      `<label>Radicle DID</label><input name="radicle_did" value="${e(user.radicle_did ?? "")}" placeholder="did:key:z6Mk...">` +
      `</div>` +
      `<div class="actions"><button>Save profile</button></div>` +
      `</form>`;

    contentHtml = gbox("Profile", profileSummary + profileForm, { icon: "user" });
  } else if (sub === "mirrors") {
    const nsForm =
      `<form class="stack" method="post" action="/-/mirrors/namespace">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="owner" value="${e(user.username)}">` +
      `<input type="hidden" name="back" value="/-/settings/mirrors">` +
      `<div class="fields">` +
      `<label>Default remote namespace</label><input name="namespace" value="${e(user.mirror_namespace ?? "")}" placeholder="git@github.com:${e(user.username)}">` +
      `</div>` +
      `<p class="mute" style="margin:0">New mirror targets of ${e(user.username)}'s repositories start as &lt;namespace&gt;/&lt;repo&gt;.git, and repositories migrated from a URL under it get a push mirror back to it. Any SSH address works, on any host.</p>` +
      `<div class="actions"><button>Update mirror namespace</button></div></form>`;

    const userRepos = visibleRepos(snap, ctx.identity.user).filter(
      (r) => rootOwnerOf(r.owner).toLowerCase() === user.username.toLowerCase() && r.mirror_links.length > 0,
    );
    const mirrorRows: string[][] = [];
    for (const r of userRepos) {
      const repoHomeUrl = repoHref(r.owner, r.name);
      const repoSubUrl = `${repoHomeUrl}/-`;
      for (const m of r.mirror_links) {
        mirrorRows.push([
          `<a class="row-link" href="${repoHomeUrl}">${e(r.owner)}/${e(r.name)}</a>`,
          `<code>${e(m.url)}</code><span class="sub">${e(m.message)}</span>`,
          mirrorBadge(m),
          `<span class="mute">${e(relTime(m.last_sync))}</span>`,
          gitBtn(`${repoSubUrl}/settings/mirrors`, "Manage", "settings", { small: true, ghost: true }),
        ]);
      }
    }

    contentHtml =
      gbox("Git mirrors", nsForm, { icon: "mirror" }) +
      gbox(`${user.username}'s mirrored repositories`, table(["repository", "remote target", "status", "last sync", ""], mirrorRows), {
        icon: "repo",
        end: String(mirrorRows.length),
      });
  } else if (sub === "keys") {
    const sshForm =
      `<form class="stack" method="post" action="/-/settings/ssh-keys/add">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="/-/settings/keys">` +
      `<div class="fields"><label>Title</label><input name="title" required placeholder="laptop-ed25519"></div>` +
      `<textarea name="key" required placeholder="ssh-ed25519 AAAA..."></textarea>` +
      `<div class="actions"><button>${gitIcon("key", 14)}<span>Add SSH key</span></button></div></form>`;

    const sshRows = user.ssh_keys.map((k) => [
      `<b>${e(k.title)}</b><span class="sub"><code>${e(k.fingerprint)}</code></span>`,
      `<code>${e(k.key_type)}</code>`,
      `<span class="mute">${e(fmtWhen(k.created_at))}</span>`,
      `<form class="inline" method="post" action="/-/settings/ssh-keys/${encodeURIComponent(k.id)}/delete">${csrfField(ctx.csrfToken)}<input type="hidden" name="back" value="/-/settings/keys"><button class="small danger">Delete</button></form>`,
    ]);

    const gpgForm =
      `<form class="stack" method="post" action="/-/settings/gpg-keys/add">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="/-/settings/keys">` +
      `<div class="fields">` +
      `<label>Email</label><input name="email" value="${e(user.email)}" placeholder="you@bresilla.com">` +
      `<label>Expires (optional)</label><input type="date" name="expires_at">` +
      `</div>` +
      `<textarea name="key" required placeholder="-----BEGIN PGP PUBLIC KEY BLOCK----- (or 16-char key ID)"></textarea>` +
      `<div class="actions"><button>${gitIcon("shield", 14)}<span>Add GPG key</span></button></div></form>`;

    const gpgRows = user.gpg_keys.map((g) => [
      `<code>${e(g.key_id)}</code>`,
      e(g.email),
      g.expires_at ? `<span class="mute">${e(fmtWhen(g.expires_at))}</span>` : '<span class="mute">never</span>',
      `<form class="inline" method="post" action="/-/settings/gpg-keys/${encodeURIComponent(g.id)}/delete">${csrfField(ctx.csrfToken)}<input type="hidden" name="back" value="/-/settings/keys"><button class="small danger">Delete</button></form>`,
    ]);

    contentHtml =
      gbox("SSH keys", gitReveal("Add SSH key", sshForm, { icon: "key" }) + table(["key", "type", "added", ""], sshRows), {
        icon: "key",
        end: String(user.ssh_keys.length),
      }) +
      gbox("GPG keys", gitReveal("Add GPG key", gpgForm, { icon: "shield" }) + table(["key ID", "email", "expires", ""], gpgRows), {
        icon: "shield",
        end: String(user.gpg_keys.length),
      });
  } else {
    const tokForm =
      `<form class="stack" method="post" action="/-/settings/tokens/create">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="/-/settings/tokens">` +
      `<div class="fields">` +
      `<label>Token name</label><input name="name" required placeholder="cli-laptop">` +
      `<label>Scopes</label><input name="scopes" value="write:repository,write:issue">` +
      `</div><div class="actions"><button>${gitIcon("plus", 14)}<span>Generate token</span></button></div></form>`;

    const tokRows = user.tokens.map((t) => [
      `<b>${e(t.name)}</b><span class="sub"><code>…${e(t.sha1_last_eight)}</code></span>`,
      t.scopes.map((s) => pill("none", s)).join(" "),
      `<span class="mute">${e(fmtWhen(t.created_at))}</span>`,
      `<form class="inline" method="post" action="/-/settings/tokens/${encodeURIComponent(t.id)}/revoke">${csrfField(ctx.csrfToken)}<input type="hidden" name="back" value="/-/settings/tokens"><button class="small danger">Revoke</button></form>`,
    ]);

    contentHtml = gbox(
      "Personal access tokens",
      gitReveal("Generate access token", tokForm, { icon: "plus" }) + table(["token", "scopes", "created", ""], tokRows),
      { icon: "key", end: String(user.tokens.length) },
    );
  }

  return layout(ctx, {
    title: "settings",
    active: "",
    body: settingsShell("", "User settings", navItems, contentHtml),
  });
}

/* Organization Settings (/orgs/:name/settings[/:sub]) */
export function renderOrgSettingsPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  org: GitOrg,
  sub: "options" | "mirrors" | "members",
): string {
  const e = escapeHtml;
  const orgBase = `/orgs/${encodeURIComponent(org.name)}`;

  const navItems = [
    { key: "options", label: "Options", href: `${orgBase}/settings`, active: sub === "options" },
    { key: "mirrors", label: "Git mirrors", href: `${orgBase}/settings/mirrors`, active: sub === "mirrors" },
    { key: "members", label: "Members & Teams", href: `${orgBase}/settings/members`, active: sub === "members" },
  ];

  let contentHtml = "";

  if (sub === "options") {
    const optsForm =
      `<form class="stack" method="post" action="${orgBase}/settings/options">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>Full name</label><input name="full_name" value="${e(org.full_name)}" placeholder="Organization display name">` +
      `<label>Description</label><input name="description" value="${e(org.description)}" placeholder="What this organization builds">` +
      `<label>Website</label><input name="website" value="${e(org.website ?? "")}" placeholder="https://...">` +
      `<label>Visibility</label><select name="visibility">` +
      (["public", "limited", "private"] as const)
        .map((v) => `<option value="${v}"${org.visibility === v ? " selected" : ""}>${v}</option>`)
        .join("") +
      `</select>` +
      `</div><div class="actions"><button>Update organization</button></div></form>`;

    contentHtml = gbox("Organization options", optsForm, {
      icon: "org",
      end: gitBtn(orgBase, "View org", "org", { small: true, ghost: true }),
    });
  } else if (sub === "mirrors") {
    const nsForm =
      `<form class="stack" method="post" action="/-/mirrors/namespace">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="owner" value="${e(org.name)}">` +
      `<input type="hidden" name="back" value="${orgBase}/settings/mirrors">` +
      `<div class="fields">` +
      `<label>Default remote namespace</label><input name="namespace" value="${e(org.mirror_namespace ?? "")}" placeholder="git@github.com:${e(org.name)}">` +
      `</div>` +
      `<p class="mute" style="margin:0">New mirror targets of ${e(org.name)}'s repositories start as &lt;namespace&gt;/&lt;repo&gt;.git, and repositories migrated from a URL under it get a push mirror back to it. Any SSH address works, on any host.</p>` +
      `<div class="actions"><button>Update mirror namespace</button></div></form>`;

    const orgRepos = visibleRepos(snap, ctx.identity.user).filter(
      (r) => rootOwnerOf(r.owner).toLowerCase() === org.name.toLowerCase() && r.mirror_links.length > 0,
    );
    const rows: string[][] = [];
    for (const r of orgRepos) {
      const repoHomeUrl = repoHref(r.owner, r.name);
      const repoSubUrl = `${repoHomeUrl}/-`;
      for (const m of r.mirror_links) {
        rows.push([
          `<a class="row-link" href="${repoHomeUrl}">${e(r.owner)}/${e(r.name)}</a>`,
          `<code>${e(m.url)}</code><span class="sub">${e(m.message)}</span>`,
          mirrorBadge(m),
          `<span class="mute">${e(relTime(m.last_sync))}</span>`,
          gitBtn(`${repoSubUrl}/settings/mirrors`, "Manage", "settings", { small: true, ghost: true }),
        ]);
      }
    }

    contentHtml =
      gbox("Git mirrors", nsForm, { icon: "mirror" }) +
      gbox(`${org.name} mirrored repositories`, table(["repository", "remote target", "status", "last sync", ""], rows), {
        icon: "repo",
        end: String(rows.length),
      });
  } else {
    const addMemberForm =
      `<form class="stack" method="post" action="${orgBase}/settings/members/add">${csrfField(ctx.csrfToken)}` +
      `<div class="fields"><label>Username</label><input name="username" required placeholder="alice"></div>` +
      `<div class="actions"><button>${gitIcon("plus", 14)}<span>Add member</span></button></div></form>`;

    const memberRows = org.members.map((m) => [
      `<a class="row-link" href="/u/${encodeURIComponent(m)}">${e(m)}</a>`,
      `<form class="inline" method="post" action="${orgBase}/settings/members/${encodeURIComponent(m)}/remove">${csrfField(ctx.csrfToken)}<button class="small danger">Remove</button></form>`,
    ]);

    const teamRows = org.teams.map((t) => [
      `<b>${e(t.name)}</b>`,
      pill(t.permission === "admin" ? "ok" : "none", t.permission),
      t.members.map((u) => `<a href="/u/${encodeURIComponent(u)}">${e(u)}</a>`).join(", ") || '<span class="mute">—</span>',
    ]);

    contentHtml =
      gbox("Members", gitReveal("Add member", addMemberForm, { icon: "plus" }) + table(["member", ""], memberRows), {
        icon: "user",
        end: String(org.members.length),
      }) +
      gbox("Teams", table(["team", "permission", "members"], teamRows), {
        icon: "org",
        end: String(org.teams.length),
      });
  }

  return layout(ctx, {
    title: `${org.name} settings`,
    active: "explore",
    body: settingsShell("", `${org.name} settings`, navItems, contentHtml),
  });
}

/* Global Two-Way Mirrors Hub (/-/mirrors) */
export function renderMirrorsHubPage(ctx: ViewContext, snap: GitSnapshot): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);

  let totalLinks = 0;
  let okCount = 0;
  let warnCount = 0;
  const rows: string[][] = [];

  for (const r of repos) {
    const repoHomeUrl = repoHref(r.owner, r.name);
    const repoSubUrl = `${repoHomeUrl}/-`;
    for (const m of r.mirror_links) {
      totalLinks++;
      if (m.status === "ok") okCount++;
      if (m.status === "diverged" || m.status === "ahead" || m.status === "hostkey" || m.status === "unreachable") {
        warnCount++;
      }
      const web = mirrorWebTarget(m.url);
      const branchNotes = [
        m.diverged.length ? `diverged: ${branchChips(m.diverged, "warn")}` : "",
        m.ahead.length ? `ahead: ${branchChips(m.ahead, "none")}` : "",
      ]
        .filter(Boolean)
        .join(" ");

      rows.push([
        `<a class="row-link" href="${repoHomeUrl}">${e(r.owner)}/${e(r.name)}</a>`,
        `<div class="inline-actions"><code>${e(m.url)}</code>${web ? `<a href="${e(web.href)}" target="_blank" rel="noreferrer" class="nowrap">↗</a>` : ""}</div>` +
          `<span class="sub">${e(m.message || MIRROR_STATUS_TEXT[m.status])}${branchNotes ? ` · ${branchNotes}` : ""}</span>`,
        mirrorBadge(m),
        `<span class="mute" title="${e(fmtWhen(m.last_sync))}">${e(relTime(m.last_sync))}</span>`,
        ctx.identity.user
          ? `<div class="inline-actions">` +
            `<form class="inline" method="post" action="${repoSubUrl}/settings/mirrors/sync">${csrfField(ctx.csrfToken)}` +
            `<input type="hidden" name="back" value="/-/mirrors"><button class="small ghost">${gitIcon("refresh", 13)}<span>Sync</span></button></form>` +
            gitBtn(`${repoSubUrl}/settings/mirrors`, "Manage", "settings", { small: true, ghost: true }) +
            `</div>`
          : "",
      ]);
    }
  }

  const alertHtml = warnCount
    ? `<div class="alert-banner"><span>${dot("warn")}<b>${warnCount} mirror target(s) require attention</b> — diverged branches stay paused without force-pushing.</span></div>`
    : "";

  const kpis =
    `<div class="kpis">` +
    `<div class="kpi"><span class="label">Mirror Targets</span><span class="val">${totalLinks}</span><span class="sub">fast-forward sync every 30s</span></div>` +
    `<div class="kpi"><span class="label">In Sync</span><span class="val">${okCount} ${pill("ok", "ok")}</span><span class="sub">clean two-way / push / pull</span></div>` +
    `<div class="kpi"><span class="label">Attention</span><span class="val">${warnCount} ${warnCount ? pill("warn", "check") : pill("ok", "clear")}</span><span class="sub">diverged, ahead, or hostkey</span></div>` +
    `<div class="kpi"><span class="label">Trusted Hosts</span><span class="val">${snap.meta.known_hosts.length}</span><span class="sub">pinned NixOS + admin known_hosts</span></div>` +
    `</div>`;

  const nsRows = [
    ...snap.users
      .filter((u) => u.mirror_namespace)
      .map((u) => [
        `user: <a class="row-link" href="/u/${encodeURIComponent(u.username)}">${e(u.username)}</a>`,
        `<code>${e(u.mirror_namespace!)}</code>`,
        ctx.identity.user && ctx.identity.user.toLowerCase() === u.username.toLowerCase()
          ? gitBtn("/-/settings/mirrors", "Edit", "settings", { small: true, ghost: true })
          : "",
      ]),
    ...snap.orgs
      .filter((o) => o.mirror_namespace)
      .map((o) => [
        `org: <a class="row-link" href="/orgs/${encodeURIComponent(o.name)}">${e(o.name)}</a>`,
        `<code>${e(o.mirror_namespace!)}</code>`,
        ctx.identity.user ? gitBtn(`/orgs/${encodeURIComponent(o.name)}/settings/mirrors`, "Edit", "settings", { small: true, ghost: true }) : "",
      ]),
  ];

  const khRows = snap.meta.known_hosts.map((k) => [
    `<code>${e(k.host)}</code>`,
    `<code>${e(k.key_type)}</code>`,
    `<code title="${e(k.fingerprint)}">${e(k.fingerprint.length > 18 ? `${k.fingerprint.slice(0, 18)}…` : k.fingerprint)}</code>`,
    k.pinned ? pill("ok", "pinned in NixOS") : pill("none", "admin trusted"),
  ]);

  const body =
    alertHtml +
    kpis +
    `<div class="settings-content">` +
    gbox("Repository Mirrors", table(["repository", "remote & status", "mode / health", "last sync", ""], rows), {
      icon: "mirror",
      end: `${rows.length} link(s)`,
    }) +
    `<div class="grid-2"><div>` +
    gbox("Trusted SSH known_hosts", table(["host", "key type", "fingerprint", "source"], khRows), {
      icon: "key",
      end: ctx.isAdmin ? gitBtn("/-/admin/mirrors", "Manage keys", "settings", { small: true, ghost: true }) : String(khRows.length),
    }) +
    `</div><div>` +
    gbox("Owner Default Namespaces", table(["owner", "SSH namespace", ""], nsRows), {
      icon: "org",
      end: String(nsRows.length),
    }) +
    `</div></div></div>`;

  return layout(ctx, {
    title: "mirrors",
    active: "explore",
    band: exploreBand(
      snap,
      repos,
      "mirrors",
      `<span>${totalLinks} mirror target(s) across ${repos.length} repositories · SSH agent + GitHub SSH:443</span>`,
    ),
    body,
  });
}

/* Global Radicle P2P Hub (/-/radicle) */
export function renderRadicleHubPage(ctx: ViewContext, snap: GitSnapshot): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const publishedRepos = repos.filter((r) => r.radicle.published);

  const kpis =
    `<div class="kpis">` +
    `<div class="kpi"><span class="label">Node Alias</span><span class="val"><code>${e(snap.meta.radicle_alias)}</code></span><span class="sub">2-way Gitea ↔ Radicle COB sync</span></div>` +
    `<div class="kpi"><span class="label">Published Repos</span><span class="val">${publishedRepos.length} <span class="sub">/ ${repos.length}</span></span><span class="sub">announced on P2P network</span></div>` +
    `<div class="kpi"><span class="label">Public Seeds</span><span class="val">${snap.meta.radicle_seeds.length} ${pill("ok", "connected")}</span><span class="sub">outbound gossip replication</span></div>` +
    `<div class="kpi"><span class="label">Encrypted Backup</span><span class="val">${pill("ok", relTime(snap.meta.radicle_last_backup))}</span><span class="sub">${e(fmtWhen(snap.meta.radicle_last_backup))} · age YubiKey</span></div>` +
    `</div>`;

  const repoRows = repos.map((r) => {
    const repoHomeUrl = repoHref(r.owner, r.name);
    const repoSubUrl = `${repoHomeUrl}/-`;
    const states = effectiveSeedStates(r, snap.meta.radicle_seeds);
    const synced = states.filter((s) => s.status === "synced").length;
    const ridCell = r.radicle.rid
      ? `<div class="inline-actions"><code title="${e(r.radicle.rid)}">${e(shortRid(r.radicle.rid))}</code>` +
        `<a href="${radicleExplorerHref(r.radicle.rid)}" target="_blank" rel="noreferrer" class="nowrap">↗</a></div>`
      : '<span class="mute">—</span>';
    const statusCell = r.radicle.published
      ? pill("ok", `published · ${r.radicle.scope}`)
      : r.radicle.blocked.length
        ? pill("warn", r.radicle.blocked[0]!)
        : pill("none", "disabled");

    return [
      `<a class="row-link" href="${repoHomeUrl}">${e(r.owner)}/${e(r.name)}</a>`,
      ridCell,
      statusCell,
      r.radicle.published ? seedProgressBar(synced, states.length) : '<span class="mute">—</span>',
      `<span class="mute" title="${e(fmtWhen(r.radicle.updated))}">${e(relTime(r.radicle.updated))}</span>`,
      ctx.identity.user ? gitBtn(`${repoSubUrl}/settings/radicle`, "Configure", "settings", { small: true, ghost: true }) : "",
    ];
  });

  const seedRows = snap.meta.radicle_seeds.map((host) => {
    const count = publishedRepos.filter((r) =>
      effectiveSeedStates(r, snap.meta.radicle_seeds).some((s) => s.host === host && s.status === "synced"),
    ).length;
    return [`<code>${e(host)}</code>`, pill("ok", "outbound connected"), `${count}/${publishedRepos.length} repos`];
  });

  const didRows = snap.users
    .filter((u) => u.radicle_did)
    .map((u) => [
      `<a class="row-link" href="/u/${encodeURIComponent(u.username)}">${e(u.username)}</a>`,
      `<code title="${e(u.radicle_did!)}">${e(shortDid(u.radicle_did!))}</code>`,
    ]);

  const body =
    kpis +
    `<div class="settings-content">` +
    gbox("Published Repositories", table(["repository", "RID", "scope & status", "seed sync", "synced", ""], repoRows), {
      icon: "radicle",
      end: `${publishedRepos.length}/${repos.length} published`,
    }) +
    `<div class="grid-2"><div>` +
    gbox("Connected Public Seed Nodes", table(["seed node", "state", "replicated"], seedRows), {
      icon: "server",
      end: String(seedRows.length),
    }) +
    `</div><div>` +
    gbox("Linked User Radicle DIDs", table(["user", "DID"], didRows), {
      icon: "user",
      end: String(didRows.length),
    }) +
    `</div></div></div>`;

  return layout(ctx, {
    title: "radicle",
    active: "explore",
    band: exploreBand(
      snap,
      repos,
      "radicle",
      `<span>node <code>${e(snap.meta.radicle_alias)}</code> · ${publishedRepos.length} published RIDs · ${snap.meta.radicle_seeds.length} public seeds · 2-way COB bridge</span>`,
    ),
    body,
  });
}

/* Site Admin (/-/admin[/:sub]) */
export function renderAdminPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  sub: "overview" | "users" | "orgs" | "repos" | "mirrors" | "radicle" = "overview",
): string {
  const e = escapeHtml;
  const anyMirrorWarn = snap.repos.some((r) =>
    r.mirror_links.some((m) => m.status === "diverged" || m.status === "hostkey" || m.status === "unreachable"),
  );

  const navItems = [
    { key: "overview", label: "Overview", href: "/-/admin", active: sub === "overview", group: "System" },
    { key: "mirrors", label: "Mirrors & Host Keys", href: "/-/admin/mirrors", warn: anyMirrorWarn, active: sub === "mirrors", group: "System" },
    { key: "radicle", label: "Radicle & Backups", href: "/-/admin/radicle", active: sub === "radicle", group: "System" },
    { key: "users", label: "Users", href: "/-/admin/users", active: sub === "users", group: "Management" },
    { key: "orgs", label: "Organizations", href: "/-/admin/orgs", active: sub === "orgs", group: "Management" },
    { key: "repos", label: "Repositories", href: "/-/admin/repos", active: sub === "repos", group: "Management" },
  ];

  let contentHtml = "";

  if (sub === "overview") {
    const totalMirrors = snap.repos.reduce((n, r) => n + r.mirror_links.length, 0);
    const totalPublished = snap.repos.filter((r) => r.radicle.published).length;

    const kpis =
      `<div class="kpis">` +
      `<div class="kpi"><span class="label">Users</span><span class="val">${snap.users.length}</span><span class="sub">${snap.users.filter((u) => u.is_admin).length} admin(s)</span></div>` +
      `<div class="kpi"><span class="label">Organizations</span><span class="val">${snap.orgs.length}</span><span class="sub">team namespaces</span></div>` +
      `<div class="kpi"><span class="label">Repositories</span><span class="val">${snap.repos.length}</span><span class="sub">${snap.repos.filter((r) => r.private).length} private</span></div>` +
      `<div class="kpi"><span class="label">Sync Bridges</span><span class="val">${totalMirrors} / ${totalPublished}</span><span class="sub">mirrors / radicle RIDs</span></div>` +
      `</div>`;

    const healthBody =
      `<dl class="kv">` +
      `<dt>Web Domain</dt><dd><code>${e(snap.meta.domain)}</code></dd>` +
      `<dt>SSH Endpoint</dt><dd><code>${e(snap.meta.ssh_domain)}</code></dd>` +
      `<dt>CI Integration</dt><dd><a href="${e(snap.meta.ci_url)}" target="_blank" rel="noreferrer">${e(snap.meta.ci_url)} ↗</a></dd>` +
      `<dt>Radicle Node</dt><dd><code>${e(snap.meta.radicle_alias)}</code> · ${snap.meta.radicle_seeds.length} public seeds</dd>` +
      `<dt>Gitea Backup</dt><dd>${pill("ok", fmtWhen(snap.meta.gitea_last_backup))} <span class="mute">(${e(relTime(snap.meta.gitea_last_backup))})</span></dd>` +
      `<dt>Radicle Backup</dt><dd>${pill("ok", fmtWhen(snap.meta.radicle_last_backup))} <span class="mute">age YubiKey encrypted (${e(relTime(snap.meta.radicle_last_backup))})</span></dd>` +
      `</dl>`;

    contentHtml = kpis + gbox("Forge & Infrastructure Health", healthBody, { icon: "server" });
  } else if (sub === "users") {
    const rows = snap.users.map((u) => [
      `<a class="row-link" href="/u/${encodeURIComponent(u.username)}">${e(u.username)}</a><span class="sub">${e(u.full_name)} · ${e(u.email)}</span>`,
      u.is_admin ? pill("ok", "admin") : pill("none", "member"),
      u.radicle_did ? `<code title="${e(u.radicle_did)}">${e(shortDid(u.radicle_did))}</code>` : '<span class="mute">—</span>',
      u.mirror_namespace ? `<code>${e(u.mirror_namespace)}</code>` : '<span class="mute">—</span>',
      `${u.ssh_keys.length} SSH / ${u.gpg_keys.length} GPG / ${u.tokens.length} PAT`,
      `<span class="mute">${e(fmtWhen(u.created_at))}</span>`,
    ]);
    contentHtml = gbox("Users", table(["user", "role", "radicle DID", "mirror namespace", "credentials", "joined"], rows), {
      icon: "user",
      end: String(snap.users.length),
    });
  } else if (sub === "orgs") {
    const rows = snap.orgs.map((o) => {
      const repoCount = snap.repos.filter((r) => r.owner.toLowerCase() === o.name.toLowerCase()).length;
      return [
        `<a class="row-link" href="/orgs/${encodeURIComponent(o.name)}">${e(o.name)}</a><span class="sub">${e(o.description)}</span>`,
        pill("none", o.visibility),
        String(repoCount),
        String(o.members.length),
        o.mirror_namespace ? `<code>${e(o.mirror_namespace)}</code>` : '<span class="mute">—</span>',
        gitBtn(`/orgs/${encodeURIComponent(o.name)}/settings`, "Settings", "settings", { small: true, ghost: true }),
      ];
    });
    contentHtml = gbox("Organizations", table(["organization", "visibility", "repos", "members", "mirror namespace", ""], rows, [2, 3]), {
      icon: "org",
      end: String(snap.orgs.length),
    });
  } else if (sub === "repos") {
    const rows = snap.repos.map((r) => {
      const repoHomeUrl = repoHref(r.owner, r.name);
      const repoSubUrl = `${repoHomeUrl}/-`;
      return [
        `<a class="row-link" href="${repoHomeUrl}">${e(r.owner)}/${e(r.name)}</a><span class="sub">${e(r.description)}</span>`,
        r.private ? pill("warn", "private") : pill("none", "public"),
        r.mirror_links.length ? r.mirror_links.map((m) => mirrorBadge(m)).join(" ") : '<span class="mute">—</span>',
        r.radicle.published ? pill("ok", "radicle") : '<span class="mute">—</span>',
        `<span class="mute">${e(relTime(r.updated_at))}</span>`,
        gitBtn(`${repoSubUrl}/settings`, "Settings", "settings", { small: true, ghost: true }),
      ];
    });
    contentHtml = gbox("Repositories", table(["repository", "visibility", "mirrors", "radicle", "updated", ""], rows), {
      icon: "repo",
      end: String(snap.repos.length),
    });
  } else if (sub === "mirrors") {
    const khRows = snap.meta.known_hosts.map((k) => [
      `<code>${e(k.host)}</code>`,
      `<code>${e(k.key_type)}</code>`,
      `<code>${e(k.fingerprint)}</code>`,
      k.pinned ? pill("ok", "pinned in NixOS") : pill("none", "admin trusted"),
    ]);

    const hostkeyForm =
      `<form class="stack" method="post" action="/-/mirrors/hostkey">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="/-/admin/mirrors">` +
      `<div class="fields">` +
      `<label>Host</label><input name="host" required placeholder="gitlab.com">` +
      `<label>Key type</label><input name="key_type" value="ssh-ed25519" required>` +
      `<label>Fingerprint</label><input name="fingerprint" placeholder="SHA256:...">` +
      `</div><div class="actions"><button>${gitIcon("key", 14)}<span>Trust SSH host key</span></button></div></form>`;

    const probeSection = snap.probes.length
      ? gbox(
          "Recent SSH Probes",
          table(
            ["repository", "remote", "result", "detail", "when"],
            snap.probes.map((p) => [
              `<code>${e(p.repo_key)}</code>`,
              `<code>${e(p.url)}</code>`,
              pill(p.kind === "ok" ? "ok" : p.kind === "hostkey" ? "warn" : "fail", p.kind),
              e(p.reason),
              `<span class="mute">${e(relTime(p.at))}</span>`,
            ]),
          ),
          { icon: "search", end: String(snap.probes.length) },
        )
      : "";

    contentHtml =
      gbox("Trusted SSH known_hosts", table(["host", "key type", "fingerprint", "source"], khRows), {
        icon: "key",
        end: String(khRows.length),
      }) +
      gbox("Trust new SSH host key", hostkeyForm, { icon: "plus" }) +
      probeSection;
  } else {
    const publishedCount = snap.repos.filter((r) => r.radicle.published).length;
    const nodeInfo =
      `<dl class="kv">` +
      `<dt>Node Alias</dt><dd><code>${e(snap.meta.radicle_alias)}</code></dd>` +
      `<dt>Published Repos</dt><dd>${publishedCount} / ${snap.repos.length}</dd>` +
      `<dt>Backup Schedule</dt><dd>Nightly systemd timer · age YubiKey encrypted</dd>` +
      `<dt>Last Radicle Backup</dt><dd>${pill("ok", fmtWhen(snap.meta.radicle_last_backup))} <span class="mute">(${e(relTime(snap.meta.radicle_last_backup))})</span></dd>` +
      `<dt>Last Gitea Backup</dt><dd>${pill("ok", fmtWhen(snap.meta.gitea_last_backup))} <span class="mute">(${e(relTime(snap.meta.gitea_last_backup))})</span></dd>` +
      `</dl>`;

    const seedRows = snap.meta.radicle_seeds.map((s) => [`<code>${e(s)}</code>`, pill("ok", "outbound connected")]);
    const didRows = snap.users
      .filter((u) => u.radicle_did)
      .map((u) => [
        `<a class="row-link" href="/u/${encodeURIComponent(u.username)}">${e(u.username)}</a>`,
        `<code title="${e(u.radicle_did!)}">${e(u.radicle_did!)}</code>`,
      ]);

    contentHtml =
      gbox("Radicle Node & Backups", nodeInfo, { icon: "database" }) +
      gbox("Connected Public Seeds", table(["seed host", "state"], seedRows), {
        icon: "radicle",
        end: String(seedRows.length),
      }) +
      gbox("Linked User Radicle DIDs", table(["user", "DID"], didRows), {
        icon: "user",
        end: String(didRows.length),
      });
  }

  return layout(ctx, {
    title: "admin",
    active: "",
    body: settingsShell("", "Site administration", navItems, contentHtml),
  });
}
