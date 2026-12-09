import VAULT_CSS from "./vault.css" with { type: "text" };
import { dot, escapeHtml, pill, renderPage, safeHttpUrl, type Identity, type NavLink, type SiteUiAssets } from "../../../lib";
import {
  encodePathSegments,
  folderOf,
  isPostQuantumRecipient,
  leafOf,
  LEVEL_INFO,
  normalizePath,
  passkeyPath,
  type PasskeyEntry,
  type PasswordEntry,
  type RecipientEntry,
  type RevealedPassword,
  type SecurityLevel,
  type VaultKind,
  type VaultSnapshot,
} from "./types";


export interface ViewContext {
  assets: SiteUiAssets;
  identity: Identity;
  csrfToken: string;
  isAdmin: boolean;
  here: string;
  flash?: string;
}

const NAV_LINKS: readonly NavLink[] = [
  ["passwords", "/", "Passwords"],
  ["passkeys", "/passkeys", "Passkeys"],
  ["recipients", "/recipients", "Recipients"],
  ["ops", "/ops", "Sync & Health"],
];

type IconName =
  | "lock"
  | "unlock"
  | "key"
  | "passkey"
  | "shield"
  | "folder"
  | "folder-open"
  | "plus"
  | "spark"
  | "search"
  | "copy"
  | "edit"
  | "trash"
  | "move"
  | "sync"
  | "cpu"
  | "download"
  | "upload"
  | "link"
  | "user"
  | "chevron-right"
  | "x"
  | "eye"
  | "eye-off";

const ICONS: Record<IconName, string> = {
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  passkey: '<path d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" fill="currentColor" fill-opacity="0.18"/>',
  "folder-open": '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" fill="currentColor" fill-opacity="0.18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  spark: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  move: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  sync: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M9 2v2M15 20v2M9 20v2M2 15h2M2 9h2M20 15h2M20 9h2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  "chevron-right": '<path d="m9 18 6-6-6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off": '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>',
};

function ico(name: IconName, cls = ""): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ""}>${ICONS[name]}</svg>`;
}

const CLIENT_SCRIPT = `
document.addEventListener("click", (ev) => {
  const openBtn = ev.target.closest("[data-open-drawer]");
  if (openBtn) {
    const id = openBtn.getAttribute("data-open-drawer");
    document.querySelectorAll(".v-drawer").forEach((el) => {
      if (el.id === id) el.hidden = !el.hidden;
      else el.hidden = true;
    });
    const target = document.getElementById(id);
    if (target && !target.hidden) {
      const inp = target.querySelector("input:not([type=hidden]), textarea");
      if (inp) inp.focus();
    }
    return;
  }
  const closeBtn = ev.target.closest("[data-close-drawer]");
  if (closeBtn) {
    const target = document.getElementById(closeBtn.getAttribute("data-close-drawer"));
    if (target) target.hidden = true;
    return;
  }
  const copyBtn = ev.target.closest("[data-copy-text]");
  if (copyBtn) {
    const txt = copyBtn.getAttribute("data-copy-text") || "";
    navigator.clipboard?.writeText(txt).then(() => {
      const orig = copyBtn.getAttribute("data-orig-label") || copyBtn.textContent;
      if (!copyBtn.getAttribute("data-orig-label")) copyBtn.setAttribute("data-orig-label", orig);
      const span = copyBtn.querySelector("span");
      if (span) span.textContent = "Copied";
      setTimeout(() => { if (span) span.textContent = orig; }, 1400);
    });
  }
});
document.addEventListener("input", (ev) => {
  const inp = ev.target.closest(".v-tree-filter");
  if (!inp) return;
  const panel = inp.closest(".v-tree-panel");
  if (!panel) return;
  const q = inp.value.trim().toLowerCase();
  let visible = 0;
  panel.querySelectorAll("[data-v-path]").forEach((row) => {
    const p = (row.getAttribute("data-v-path") || "").toLowerCase();
    const match = !q || p.includes(q);
    row.hidden = !match;
    if (match) {
      visible++;
      let parent = row.parentElement;
      while (parent && parent !== panel) {
        if (parent.tagName === "DETAILS") parent.open = true;
        parent = parent.parentElement;
      }
    }
  });
  panel.querySelectorAll("details.v-tree-dir").forEach((det) => {
    const anyVis = det.querySelector("[data-v-path]:not([hidden])");
    det.hidden = !anyVis;
  });
  const noMatch = panel.querySelector(".v-tree-no-match");
  if (noMatch) noMatch.hidden = visible > 0 || !q;
});
`;

function csrfInput(token: string): string {
  return `<input type="hidden" name="csrf" value="${escapeHtml(token)}">`;
}

function levelBadge(level: SecurityLevel): string {
  const info = LEVEL_INFO[level];
  return `<span class="v-lvl l${level}" title="${escapeHtml(info.gate)}">${escapeHtml(info.label)}</span>`;
}

function relTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 10);
  const diff = Math.max(0, Date.now() - ts);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return iso.slice(0, 10);
}

function shortRec(rec: string): string {
  if (rec.length <= 40) return rec;
  return `${rec.slice(0, 22)}…${rec.slice(-12)}`;
}

function layout(ctx: ViewContext, title: string, active: string, body: string): string {
  return renderPage(ctx.assets, {
    site: "vault",
    title,
    body,
    links: NAV_LINKS,
    active,
    user: ctx.identity.user,
    here: ctx.here,
    flash: ctx.flash,
    extraCss: VAULT_CSS,
    extraScript: CLIENT_SCRIPT,
  });
}

interface FolderNode {
  name: string;
  path: string;
  children: Map<string, FolderNode>;
  totalCount: number;
  directCount: number;
}

function buildPasswordTree(entries: readonly PasswordEntry[]): FolderNode {
  const root: FolderNode = { name: "", path: "", children: new Map(), totalCount: entries.length, directCount: 0 };
  for (const item of entries) {
    const dir = folderOf(item.name);
    if (!dir) {
      root.directCount++;
      continue;
    }
    let cur = root;
    let acc = "";
    for (const seg of dir.split("/")) {
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.children.get(seg);
      if (!next) {
        next = { name: seg, path: acc, children: new Map(), totalCount: 0, directCount: 0 };
        cur.children.set(seg, next);
      }
      next.totalCount++;
      cur = next;
    }
    cur.directCount++;
  }
  return root;
}

function findNode(tree: FolderNode, path: string): FolderNode | null {
  let cur: FolderNode | undefined = tree;
  for (const seg of normalizePath(path).split("/").filter(Boolean)) {
    cur = cur?.children.get(seg);
    if (!cur) return null;
  }
  return cur ?? null;
}

function folderHref(path: string, extra?: { level?: string; depth?: string; q?: string }): string {
  const qs = new URLSearchParams();
  if (path) qs.set("folder", path);
  if (extra?.level) qs.set("level", extra.level);
  if (extra?.depth === "direct") qs.set("depth", "direct");
  if (extra?.q) qs.set("q", extra.q);
  const s = qs.toString();
  return s ? `/?${s}` : "/";
}

function renderTreeNodes(node: FolderNode, activeFolder: string, levelFilter: string, depth = 0): string {
  const e = escapeHtml;
  const kids = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
  return kids
    .map((child) => {
      const isActive = activeFolder === child.path;
      const isAncestor = activeFolder.startsWith(`${child.path}/`);
      const href = folderHref(child.path, { level: levelFilter });
      const dirIcon = ico(isActive ? "folder-open" : "folder", "v-dir-ico");
      const cnt = `<span class="v-tree-cnt">${child.totalCount}</span>`;
      if (child.children.size > 0) {
        const openAttr = isActive || isAncestor || depth === 0 ? " open" : "";
        return (
          `<details class="v-tree-dir"${openAttr}>` +
          `<summary class="v-tree-row${isActive ? " on" : ""}" data-v-path="${e(child.path)}">` +
          `${ico("chevron-right", "v-tree-chev")}` +
          `<a class="v-tree-link" href="${e(href)}">${dirIcon}<span>${e(child.name)}</span></a>` +
          cnt +
          `</summary>` +
          `<div class="v-tree-children">${renderTreeNodes(child, activeFolder, levelFilter, depth + 1)}</div>` +
          `</details>`
        );
      }
      return (
        `<div class="v-tree-row${isActive ? " on" : ""}" data-v-path="${e(child.path)}">` +
        `<span class="v-tree-spacer" aria-hidden="true"></span>` +
        `<a class="v-tree-link" href="${e(href)}">${dirIcon}<span>${e(child.name)}</span></a>` +
        cnt +
        `</div>`
      );
    })
    .join("");
}

function countFolders(node: FolderNode): number {
  let n = node.children.size;
  for (const child of node.children.values()) n += countFolders(child);
  return n;
}

function levelOptions(selected: SecurityLevel = 0): string {
  return ([0, 1, 2, 3] as const)
    .map((lvl) => `<option value="${lvl}"${lvl === selected ? " selected" : ""}>${escapeHtml(LEVEL_INFO[lvl].label)} — ${escapeHtml(LEVEL_INFO[lvl].gate)}</option>`)
    .join("");
}

/* Passwords explorer page (/) with borderless folder tree, quick-jump cards, and drawers. */
export function renderPasswordsPage(
  ctx: ViewContext,
  snap: VaultSnapshot,
  filter: { folder: string; q: string; level: string; depth: "all" | "direct" },
): string {
  const e = escapeHtml;
  const activeFolder = normalizePath(filter.folder);
  const tree = buildPasswordTree(snap.passwords);
  const currentNode = activeFolder ? findNode(tree, activeFolder) : tree;
  const directFolders = currentNode
    ? [...currentNode.children.values()].sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const totalFolders = countFolders(tree);

  const inScopeAll = snap.passwords.filter((p) => {
    if (!activeFolder) return true;
    const f = folderOf(p.name);
    return f === activeFolder || f.startsWith(`${activeFolder}/`);
  });
  const inScopeDirect = snap.passwords.filter((p) => folderOf(p.name) === activeFolder);
  const pool = filter.depth === "direct" ? inScopeDirect : inScopeAll;

  const qLower = filter.q.trim().toLowerCase();
  const shown = pool.filter((p) => {
    if (filter.level !== "" && String(p.level) !== filter.level) return false;
    if (!qLower) return true;
    const hay = `${p.name} ${p.username ?? ""} ${p.url ?? ""} ${Object.entries(p.attributes ?? {}).map(([k, v]) => `${k} ${v}`).join(" ")}`.toLowerCase();
    return hay.includes(qLower);
  });

  const lvlCounts = [0, 1, 2, 3].map((l) => snap.passwords.filter((p) => p.level === l).length);
  const levelNav = ([0, 1, 2, 3] as const)
    .map((lvl) => {
      const on = filter.level === String(lvl);
      const href = folderHref(activeFolder, { level: on ? "" : String(lvl), depth: filter.depth });
      return (
        `<div class="v-tree-row${on ? " on" : ""}">` +
        `<span class="v-dot l${lvl}"></span>` +
        `<a class="v-tree-link" href="${e(href)}"><span>${e(LEVEL_INFO[lvl].label)}</span></a>` +
        `<span class="v-tree-cnt">${lvlCounts[lvl]}</span>` +
        `</div>`
      );
    })
    .join("");

  const sidebar =
    `<aside class="v-tree-panel v-side" aria-label="Vault folders">` +
    `<div class="v-tree-head">` +
    `<span class="v-tree-title">${ico("folder")}<span>Folders</span>${totalFolders ? `<span class="v-tree-badge">${totalFolders}</span>` : ""}</span>` +
    `<button type="button" class="v-icon-btn" data-open-drawer="v-drawer-add" title="New secret" aria-label="New secret">${ico("plus")}</button>` +
    `</div>` +
    (totalFolders >= 2 ? `<input type="search" class="v-tree-filter" placeholder="Filter folders…" aria-label="Filter folders">` : "") +
    `<nav class="v-tree-list" aria-label="Password folders">` +
    `<div class="v-tree-row${!activeFolder && !filter.level ? " on" : ""}">` +
    `<span class="v-tree-spacer" aria-hidden="true"></span>` +
    `<a class="v-tree-link" href="/">${ico("key")}<span>All passwords</span></a>` +
    `<span class="v-tree-cnt">${snap.passwords.length}</span>` +
    `</div>` +
    renderTreeNodes(tree, activeFolder, filter.level) +
    `<div class="v-tree-no-match mute" style="padding:8px 10px;font-size:var(--site-font-tiny)" hidden>No matching folders</div>` +
    `<hr class="v-tree-sep">` +
    `<div class="v-tree-head"><span class="v-tree-title">${ico("shield")}<span>Security levels</span></span></div>` +
    `<div class="v-level-pills">${levelNav}</div>` +
    `</nav>` +
    `</aside>`;

  const segs = activeFolder ? activeFolder.split("/") : [];
  const crumbs = [
    segs.length ? `<a href="/">vault</a>` : `<strong class="v-crumb-cur">vault</strong>`,
    ...segs.map((seg, i) => {
      const p = segs.slice(0, i + 1).join("/");
      return i === segs.length - 1
        ? `<strong class="v-crumb-cur">${e(seg)}</strong>`
        : `<a href="${e(folderHref(p, { level: filter.level }))}">${e(seg)}</a>`;
    }),
  ].join('<span class="v-crumb-sep">/</span>');

  const depthToggle = directFolders.length
    ? `<div class="v-seg" role="group" aria-label="Scope">` +
      `<a class="${filter.depth === "all" ? "on" : ""}" href="${e(folderHref(activeFolder, { level: filter.level, q: filter.q }))}">All <span class="v-seg-n">${inScopeAll.length}</span></a>` +
      `<a class="${filter.depth === "direct" ? "on" : ""}" href="${e(folderHref(activeFolder, { level: filter.level, q: filter.q, depth: "direct" }))}">Here <span class="v-seg-n">${inScopeDirect.length}</span></a>` +
      `</div>`
    : "";

  const pathBar =
    `<div class="v-path-bar">` +
    `<div class="v-crumbs">${ico(activeFolder ? "folder-open" : "lock")}${crumbs}</div>` +
    `<div class="v-actions">` +
    depthToggle +
    `<button type="button" class="v-btn" data-open-drawer="v-drawer-gen">${ico("spark")}<span>Generate</span></button>` +
    `<button type="button" class="v-btn primary" data-open-drawer="v-drawer-add">${ico("plus")}<span>New secret</span></button>` +
    `</div>` +
    `</div>`;

  const pathPrefix = activeFolder ? `${activeFolder}/` : "";
  const addDrawer =
    `<div id="v-drawer-add" class="v-drawer" hidden>` +
    `<div class="v-drawer-head"><span>${ico("plus")} Store encrypted secret</span>` +
    `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-add" aria-label="Close">${ico("x")}</button></div>` +
    `<form class="v-form" method="post" action="/passwords/add">${csrfInput(ctx.csrfToken)}` +
    `<div class="v-form-grid">` +
    `<div class="v-field"><label>Path (gopass-style)</label><input name="name" required value="${e(pathPrefix)}" placeholder="work/aws/prod"></div>` +
    `<div class="v-field"><label>Security level</label><select name="level">${levelOptions(0)}</select></div>` +
    `<div class="v-field"><label>Username (optional)</label><input name="username" placeholder="admin@bresilla.com"></div>` +
    `<div class="v-field"><label>URL (optional)</label><input name="url" placeholder="https://console.aws.amazon.com"></div>` +
    `<div class="v-field span2"><label>Secret document (line 1 = password, lines 2+ = key: value or notes)</label><textarea name="document" required placeholder="super-secret-value&#10;token_scope: readwrite&#10;Notes here..."></textarea></div>` +
    `</div>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">${ico("lock")}<span>Encrypt &amp; store</span></button></div>` +
    `</form></div>`;

  const genDrawer =
    `<div id="v-drawer-gen" class="v-drawer" hidden>` +
    `<div class="v-drawer-head"><span>${ico("spark")} Generate random password</span>` +
    `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-gen" aria-label="Close">${ico("x")}</button></div>` +
    `<form class="v-form" method="post" action="/passwords/generate">${csrfInput(ctx.csrfToken)}` +
    `<div class="v-form-grid">` +
    `<div class="v-field"><label>Path</label><input name="name" required value="${e(pathPrefix)}" placeholder="services/stripe"></div>` +
    `<div class="v-field"><label>Security level</label><select name="level">${levelOptions(1)}</select></div>` +
    `<div class="v-field"><label>Length (8–256)</label><input name="length" type="number" min="8" max="256" value="28"></div>` +
    `<div class="v-field"><label>Username (optional)</label><input name="username" placeholder="bresilla"></div>` +
    `<div class="v-field span2"><label>URL (optional)</label><input name="url" placeholder="https://dashboard.stripe.com"></div>` +
    `</div>` +
    `<label class="v-check"><input type="checkbox" name="no_symbols" value="1"> Letters &amp; digits only (omit symbols)</label>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">${ico("spark")}<span>Generate &amp; seal</span></button></div>` +
    `</form></div>`;

  const subCards =
    directFolders.length > 0 && !qLower
      ? `<div class="v-subgrid" aria-label="Subfolders">` +
        directFolders
          .map((f) => {
            const subN = f.children.size;
            const meta = [`${f.totalCount} ${f.totalCount === 1 ? "secret" : "secrets"}`, subN ? `${subN} ${subN === 1 ? "folder" : "folders"}` : ""].filter(Boolean).join(" · ");
            return (
              `<a class="v-subcard" href="${e(folderHref(f.path, { level: filter.level }))}">` +
              `<span class="v-subcard-ico">${ico("folder")}</span>` +
              `<span class="v-subcard-body"><strong class="v-subcard-name">${e(f.name)}</strong><span class="v-subcard-meta">${e(meta)}</span></span>` +
              `${ico("chevron-right", "v-subcard-chev")}` +
              `</a>`
            );
          })
          .join("") +
        `</div>`
      : "";

  const toolbar =
    `<div class="v-toolbar">` +
    `<form class="v-search" method="get" action="/">` +
    (activeFolder ? `<input type="hidden" name="folder" value="${e(activeFolder)}">` : "") +
    (filter.level ? `<input type="hidden" name="level" value="${e(filter.level)}">` : "") +
    (filter.depth === "direct" ? `<input type="hidden" name="depth" value="direct">` : "") +
    `<input name="q" value="${e(filter.q)}" placeholder="Search paths, usernames, URLs…">` +
    `<button type="submit" aria-label="Search">${ico("search")}</button>` +
    `</form>` +
    `</div>`;

  const rowsHtml = shown.length
    ? shown
        .map((p) => {
          const href = `/passwords/${encodePathSegments(p.name)}`;
          const dir = folderOf(p.name);
          let relDir = dir;
          if (activeFolder) {
            if (dir === activeFolder) relDir = "";
            else if (dir.startsWith(`${activeFolder}/`)) relDir = dir.slice(activeFolder.length + 1);
          }
          const leaf = leafOf(p.name);
          const titleHtml = relDir
            ? `<a href="${href}"><span class="v-prefix">${e(relDir)}/</span><b>${e(leaf)}</b></a>`
            : `<a href="${href}"><b>${e(leaf)}</b></a>`;
          const metaParts: string[] = [];
          if (p.username) metaParts.push(`<span>${ico("user")} ${e(p.username)}</span>`);
          const safeUrl = safeHttpUrl(p.url);
          if (safeUrl) {
            let host = safeUrl;
            try {
              host = new URL(safeUrl).host;
            } catch {
              host = safeUrl;
            }
            metaParts.push(`<a href="${e(safeUrl)}" target="_blank" rel="noreferrer noopener">${ico("link")} ${e(host)}</a>`);
          }
          const attrCount = Object.keys(p.attributes ?? {}).length;
          if (attrCount > 0) metaParts.push(`<span>${attrCount} ${attrCount === 1 ? "field" : "fields"}</span>`);
          metaParts.push(`<span title="${e(p.updated_at)}">Updated ${e(relTime(p.updated_at))}</span>`);

          return (
            `<div class="v-row">` +
            `<div class="v-row-main">` +
            `<div class="v-row-title">${ico(p.level >= 2 ? "shield" : "key")}${titleHtml}${levelBadge(p.level)}</div>` +
            `<div class="v-row-meta">${metaParts.join("")}</div>` +
            `</div>` +
            `<div class="v-row-side">` +
            `<a class="v-btn ghost" href="${href}">${ico("eye")}<span>Open</span></a>` +
            `</div>` +
            `</div>`
          );
        })
        .join("")
    : `<div class="vbox-empty">No secrets in this view.</div>`;

  const main = `<div class="v-main">${pathBar}${addDrawer}${genDrawer}${subCards}${toolbar}<div class="vbox">${rowsHtml}</div></div>`;
  return layout(ctx, activeFolder || "passwords", "passwords", `<div class="v-grid">${sidebar}${main}</div>`);
}

/* Password detail and explicit-reveal inspector (/passwords/:path). */
export function renderPasswordDetailPage(
  ctx: ViewContext,
  entry: PasswordEntry,
  revealed: RevealedPassword | null = null,
): string {
  const e = escapeHtml;
  const encPath = encodePathSegments(entry.name);
  const segs = entry.name.split("/");
  const crumbs = [
    `<a href="/">vault</a>`,
    ...segs.slice(0, -1).map((seg, i) => `<a href="${e(folderHref(segs.slice(0, i + 1).join("/")))}">${e(seg)}</a>`),
    `<strong class="v-crumb-cur">${e(segs[segs.length - 1]!)}</strong>`,
  ].join('<span class="v-crumb-sep">/</span>');

  const pathBar =
    `<div class="v-path-bar">` +
    `<div class="v-crumbs">${ico("key")}${crumbs}${levelBadge(entry.level)}</div>` +
    `<div class="v-actions">` +
    `<button type="button" class="v-btn ghost" data-copy-text="${e(entry.name)}">${ico("copy")}<span>Copy path</span></button>` +
    `<button type="button" class="v-btn" data-open-drawer="v-drawer-edit">${ico("edit")}<span>Edit</span></button>` +
    `<button type="button" class="v-btn" data-open-drawer="v-drawer-move">${ico("move")}<span>Move / Level</span></button>` +
    `</div>` +
    `</div>`;

  const editDrawer =
    `<div id="v-drawer-edit" class="v-drawer" hidden>` +
    `<div class="v-drawer-head"><span>${ico("edit")} Update secret <code>${e(entry.name)}</code></span>` +
    `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-edit" aria-label="Close">${ico("x")}</button></div>` +
    `<form class="v-form" method="post" action="/passwords/add">${csrfInput(ctx.csrfToken)}` +
    `<input type="hidden" name="name" value="${e(entry.name)}">` +
    `<input type="hidden" name="replace" value="1">` +
    `<div class="v-form-grid">` +
    `<div class="v-field"><label>Username</label><input name="username" value="${e(entry.username ?? "")}"></div>` +
    `<div class="v-field"><label>Security level</label><select name="level">${levelOptions(entry.level)}</select></div>` +
    `<div class="v-field span2"><label>URL</label><input name="url" value="${e(entry.url ?? "")}"></div>` +
    `<div class="v-field span2"><label>Full document (line 1 = new password, lines 2+ = fields/notes)</label><textarea name="document" required>${e(revealed?.raw_document ?? "")}</textarea></div>` +
    `</div>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">${ico("lock")}<span>Save &amp; re-encrypt</span></button></div>` +
    `</form></div>`;

  const moveDrawer =
    `<div id="v-drawer-move" class="v-drawer" hidden>` +
    `<div class="v-drawer-head"><span>${ico("move")} Move, copy, or change security level</span>` +
    `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-move" aria-label="Close">${ico("x")}</button></div>` +
    `<div class="v-grid-2">` +
    `<form class="v-form" method="post" action="/passwords/move">${csrfInput(ctx.csrfToken)}` +
    `<input type="hidden" name="src" value="${e(entry.name)}">` +
    `<div class="v-field"><label>Move or rename to path</label><input name="dst" required value="${e(entry.name)}"></div>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">Move</button></div>` +
    `</form>` +
    `<form class="v-form" method="post" action="/passwords/level">${csrfInput(ctx.csrfToken)}` +
    `<input type="hidden" name="selector" value="${e(entry.name)}">` +
    `<div class="v-field"><label>Security level</label><select name="level">${levelOptions(entry.level)}</select></div>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">Re-seal level</button></div>` +
    `</form>` +
    `</div></div>`;

  const levelInfo = LEVEL_INFO[entry.level];
  const secretCard = revealed
    ? `<div class="vbox">` +
      `<div class="vbox-head"><span>${ico("unlock")} Secret payload (decrypted on demand)</span>` +
      `<a class="v-btn ghost" href="/passwords/${encPath}">${ico("eye-off")}<span>Mask</span></a></div>` +
      `<div class="vbox-body">` +
      `<div class="v-secret-stage revealed">` +
      `<code class="v-secret-val">${e(revealed.secret_line)}</code>` +
      `<button type="button" class="v-btn primary" data-copy-text="${e(revealed.secret_line)}">${ico("copy")}<span>Copy secret</span></button>` +
      `</div>` +
      (revealed.fields.length
        ? `<dl class="v-kv">${revealed.fields.map((f) => `<dt>${e(f.key)}</dt><dd class="v-mono">${e(f.value)}</dd>`).join("")}</dl>`
        : "") +
      (revealed.notes ? `<div><div class="mute" style="font-size:var(--site-font-tiny);margin-bottom:4px">Notes</div><pre class="v-pre">${e(revealed.notes)}</pre></div>` : "") +
      `</div></div>`
    : `<div class="vbox">` +
      `<div class="vbox-head"><span>${ico("lock")} Secret payload (masked)</span>${levelBadge(entry.level)}</div>` +
      `<div class="vbox-body">` +
      `<div class="v-secret-stage">` +
      `<span class="v-secret-mask">••••••••••••••••••••••••••••</span>` +
      `<form class="v-inline" method="post" action="/passwords/${encPath}/reveal">${csrfInput(ctx.csrfToken)}` +
      (entry.level === 2 ? `<label class="v-check"><input type="checkbox" name="recover" value="1"> YubiKey recovery</label>` : "") +
      `<button class="v-btn primary" type="submit">${ico("eye")}<span>Reveal secret</span></button>` +
      `</form>` +
      `</div>` +
      `<div class="mute" style="font-size:var(--site-font-tiny)">Gate: ${e(levelInfo.gate)}. Plaintext is never rendered on GET requests and is served with <code>Cache-Control: no-store</code>.</div>` +
      `</div></div>`;

  const metaRows: Array<[string, string]> = [
    ["Path", `<code class="v-mono">${e(entry.name)}</code>`],
    ["Security level", `${levelBadge(entry.level)} <span class="mute" style="margin-left:6px">${e(levelInfo.gate)}</span>`],
    ["Username", entry.username ? `<span class="v-mono">${e(entry.username)}</span>` : '<span class="mute">—</span>'],
    [
      "URL",
      safeHttpUrl(entry.url)
        ? `<a href="${e(safeHttpUrl(entry.url))}" target="_blank" rel="noreferrer noopener">${e(safeHttpUrl(entry.url))}</a>`
        : entry.url
          ? `<span class="mute">${e(entry.url)}</span>`
          : '<span class="mute">—</span>',
    ],
    ["Created", e(entry.created_at)],
    ["Updated", `${e(entry.updated_at)} (${e(relTime(entry.updated_at))})`],
  ];

  const metaCard =
    `<div class="vbox">` +
    `<div class="vbox-head"><span>${ico("shield")} Metadata</span></div>` +
    `<div class="vbox-body"><dl class="v-kv">${metaRows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${v}</dd>`).join("")}</dl></div>` +
    `</div>`;

  const dangerCard = ctx.isAdmin
    ? `<div class="vbox v-danger-box">` +
      `<div class="vbox-head"><span>${ico("trash")} Danger zone</span></div>` +
      `<div class="vbox-body" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">` +
      `<span class="mute" style="font-size:var(--site-font-small)">Permanently delete <code>${e(entry.name)}</code> and record a sync tombstone.</span>` +
      `<form class="v-inline" method="post" action="/passwords/delete">${csrfInput(ctx.csrfToken)}` +
      `<input type="hidden" name="selector" value="${e(entry.name)}">` +
      `<button class="v-btn danger" type="submit">${ico("trash")}<span>Delete secret</span></button>` +
      `</form>` +
      `</div></div>`
    : "";

  return layout(ctx, leafOf(entry.name), "passwords", `${pathBar}${editDrawer}${moveDrawer}${secretCard}${metaCard}${dangerCard}`);
}

/* Passkeys explorer (/passkeys) with site/group sidebar, level control, and import/export. */
export function renderPasskeysPage(
  ctx: ViewContext,
  snap: VaultSnapshot,
  filter: { group: string; q: string; level: string },
): string {
  const e = escapeHtml;
  const groups = new Map<string, number>();
  for (const pk of snap.passkeys) {
    const g = pk.group || "(ungrouped)";
    groups.set(g, (groups.get(g) ?? 0) + 1);
  }
  const sortedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const qLower = filter.q.trim().toLowerCase();
  const shown = snap.passkeys.filter((pk) => {
    if (filter.group) {
      const g = pk.group || "(ungrouped)";
      if (g !== filter.group) return false;
    }
    if (filter.level !== "" && String(pk.level) !== filter.level) return false;
    if (!qLower) return true;
    return `${passkeyPath(pk)} ${pk.rp_id} ${pk.rp_name ?? ""} ${pk.user_name ?? ""} ${pk.id}`.toLowerCase().includes(qLower);
  });

  const pkHref = (g: string, lvl = filter.level) => {
    const qs = new URLSearchParams();
    if (g) qs.set("group", g);
    if (lvl) qs.set("level", lvl);
    const s = qs.toString();
    return s ? `/passkeys?${s}` : "/passkeys";
  };

  const sidebar =
    `<aside class="v-tree-panel v-side" aria-label="Passkey groups">` +
    `<div class="v-tree-head"><span class="v-tree-title">${ico("passkey")}<span>Groups</span><span class="v-tree-badge">${sortedGroups.length}</span></span></div>` +
    `<nav class="v-tree-list">` +
    `<div class="v-tree-row${!filter.group ? " on" : ""}">` +
    `<span class="v-tree-spacer"></span>` +
    `<a class="v-tree-link" href="/passkeys">${ico("passkey")}<span>All passkeys</span></a>` +
    `<span class="v-tree-cnt">${snap.passkeys.length}</span>` +
    `</div>` +
    sortedGroups
      .map(
        ([g, cnt]) =>
          `<div class="v-tree-row${filter.group === g ? " on" : ""}">` +
          `<span class="v-tree-spacer"></span>` +
          `<a class="v-tree-link" href="${e(pkHref(g))}">${ico("folder", "v-dir-ico")}<span>${e(g)}</span></a>` +
          `<span class="v-tree-cnt">${cnt}</span>` +
          `</div>`,
      )
      .join("") +
    `</nav></aside>`;

  const pathBar =
    `<div class="v-path-bar">` +
    `<div class="v-crumbs">${ico("passkey")}<strong class="v-crumb-cur">FIDO2 Passkeys</strong>${filter.group ? `<span class="v-crumb-sep">/</span><span>${e(filter.group)}</span>` : ""}</div>` +
    `<div class="v-actions">` +
    `<button type="button" class="v-btn primary" data-open-drawer="v-drawer-import-pk">${ico("upload")}<span>Import passkey JSON</span></button>` +
    `</div></div>`;

  const importDrawer =
    `<div id="v-drawer-import-pk" class="v-drawer" hidden>` +
    `<div class="v-drawer-head"><span>${ico("upload")} Import passkey export JSON</span>` +
    `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-import-pk" aria-label="Close">${ico("x")}</button></div>` +
    `<form class="v-form" method="post" action="/passkeys/import">${csrfInput(ctx.csrfToken)}` +
    `<div class="v-form-grid">` +
    `<div class="v-field"><label>Security level</label><select name="level">${levelOptions(1)}</select></div>` +
    `<div class="v-field span2"><label>Passkey JSON (from besa pk export)</label><textarea name="payload" required placeholder='{"format":"besa-credential-export","version":1,"kind":"passkey","record":{...}}'></textarea></div>` +
    `</div>` +
    `<div class="v-actions"><button class="v-btn primary" type="submit">Import passkey</button></div>` +
    `</form></div>`;

  const toolbar =
    `<div class="v-toolbar">` +
    `<form class="v-search" method="get" action="/passkeys">` +
    (filter.group ? `<input type="hidden" name="group" value="${e(filter.group)}">` : "") +
    `<input name="q" value="${e(filter.q)}" placeholder="Filter passkeys by site, account, or credential ID…">` +
    `<button type="submit" aria-label="Search">${ico("search")}</button>` +
    `</form></div>`;

  const rowsHtml = shown.length
    ? shown
        .map((pk) => {
          const acct = pk.user_name || pk.user_display || "—";
          const shortId = pk.id.slice(0, 12);
          return (
            `<div class="v-row">` +
            `<div class="v-row-main">` +
            `<div class="v-row-title">` +
            `${ico("passkey")}` +
            `<span>${pk.group ? `<span class="v-prefix">${e(pk.group)}/</span>` : ""}<b>${e(pk.rp_id)}</b></span>` +
            levelBadge(pk.level) +
            `</div>` +
            `<div class="v-row-meta">` +
            `<span>${ico("user")} ${e(acct)}</span>` +
            `<span class="v-mono" title="${e(pk.id)}">${e(shortId)}…</span>` +
            `<span>${pk.sign_count} ${pk.sign_count === 1 ? "use" : "uses"}</span>` +
            `<span>Created ${e(relTime(pk.created_at))}</span>` +
            `</div>` +
            `</div>` +
            `<div class="v-row-side">` +
            `<form class="v-inline" method="post" action="/passkeys/move">${csrfInput(ctx.csrfToken)}` +
            `<input type="hidden" name="selector" value="${e(pk.id)}">` +
            `<input name="group" value="${e(pk.group ?? "")}" placeholder="group" style="width:96px;height:28px;padding:0 8px;border:1px solid var(--line);border-radius:var(--v-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-tiny)">` +
            `<button class="v-btn ghost" type="submit" title="Set group">Move</button>` +
            `</form>` +
            `<form class="v-inline" method="post" action="/passkeys/level">${csrfInput(ctx.csrfToken)}` +
            `<input type="hidden" name="selector" value="${e(pk.id)}">` +
            `<select name="level" data-autosubmit="1" aria-label="Level" style="height:28px;border:1px solid var(--line);border-radius:var(--v-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-tiny)">` +
            ([0, 1, 2, 3] as const).map((l) => `<option value="${l}"${l === pk.level ? " selected" : ""}>L${l}</option>`).join("") +
            `</select></form>` +
            (ctx.isAdmin
              ? `<form class="v-inline" method="post" action="/passkeys/${encodeURIComponent(pk.id)}/export">${csrfInput(ctx.csrfToken)}` +
                `<button class="v-btn ghost" type="submit" title="Export JSON">${ico("download")}</button></form>`
              : "") +
            (ctx.isAdmin
              ? `<form class="v-inline" method="post" action="/passkeys/delete">${csrfInput(ctx.csrfToken)}` +
                `<input type="hidden" name="selector" value="${e(pk.id)}">` +
                `<button class="v-btn danger" type="submit" title="Delete passkey">${ico("trash")}</button></form>`
              : "") +
            `</div></div>`
          );
        })
        .join("")
    : `<div class="vbox-empty">No FIDO2 passkeys match this filter.</div>`;

  const main = `<div class="v-main">${pathBar}${importDrawer}${toolbar}<div class="vbox">${rowsHtml}</div></div>`;
  return layout(ctx, "passkeys", "passkeys", `<div class="v-grid">${sidebar}${main}</div>`);
}

function renderRecipientTable(ctx: ViewContext, kind: VaultKind, title: string, list: readonly RecipientEntry[]): string {
  const e = escapeHtml;
  const rows = list.length
    ? `<table class="v-table"><thead><tr><th>Label</th><th>Role</th><th>PQ</th><th>PCRs</th><th>Recipient</th><th>Added</th><th></th></tr></thead><tbody>` +
      list
        .map((r) => {
          const pq = isPostQuantumRecipient(r.recipient);
          const pcrs = r.pcrs?.length ? r.pcrs.map((n) => `PCR ${n}`).join(", ") : "—";
          return (
            `<tr>` +
            `<td><b>${e(r.label)}</b></td>` +
            `<td>${pill(r.role === "yubikey" ? "ok" : r.role === "tpm-l1" ? "warn" : "none", r.role)}</td>` +
            `<td>${pq ? pill("ok", "PQ · ML-KEM-768") : pill("warn", "Classical")}</td>` +
            `<td class="mute">${e(pcrs)}</td>` +
            `<td><code class="v-mono" title="${e(r.recipient)}">${e(shortRec(r.recipient))}</code> <button type="button" class="v-btn ghost" style="height:24px;padding:0 6px" data-copy-text="${e(r.recipient)}">${ico("copy")}</button></td>` +
            `<td class="mute">${e(relTime(r.added_at))}</td>` +
            `<td style="text-align:right">` +
            (ctx.isAdmin
              ? `<form class="v-inline" method="post" action="/recipients/remove">${csrfInput(ctx.csrfToken)}` +
                `<input type="hidden" name="kind" value="${kind}">` +
                `<input type="hidden" name="selector" value="${e(r.label)}">` +
                `<button class="v-btn danger" type="submit" title="Remove recipient">${ico("trash")}</button></form>`
              : "") +
            `</td></tr>`
          );
        })
        .join("") +
      `</tbody></table>`
    : `<div class="vbox-empty">No recipients enrolled in the ${kind} vault.</div>`;

  return (
    `<div class="vbox">` +
    `<div class="vbox-head"><span>${ico("shield")} ${e(title)} (${list.length})</span></div>` +
    rows +
    `</div>`
  );
}

/* Post-quantum recipients & key audit page (/recipients). */
export function renderRecipientsPage(ctx: ViewContext, snap: VaultSnapshot): string {
  const all = [...snap.password_recipients, ...snap.passkey_recipients];
  const classical = all.filter((r) => !isPostQuantumRecipient(r.recipient));
  const banner =
    classical.length === 0 && all.length > 0
      ? `<div class="v-banner"><span>${dot("ok")} <b>100% Post-Quantum Encrypted</b> — all ${all.length} recipients across password and passkey vaults use hybrid <code>ML-KEM-768 + X25519</code>.</span></div>`
      : `<div class="v-banner warn"><span>${dot("warn")} <b>${classical.length} classical recipient(s) detected</b> — classical keys reduce post-quantum guarantees until rotated to <code>age1pq1...</code> / <code>age1tagpq1...</code>.</span></div>`;

  const header =
    `<div class="v-path-bar">` +
    `<div class="v-crumbs">${ico("shield")}<strong class="v-crumb-cur">Post-Quantum Recipients</strong></div>` +
    (ctx.isAdmin
      ? `<div class="v-actions"><button type="button" class="v-btn primary" data-open-drawer="v-drawer-rec">${ico("plus")}<span>Add recipient</span></button></div>`
      : "") +
    `</div>`;

  const addDrawer = ctx.isAdmin
    ? `<div id="v-drawer-rec" class="v-drawer" hidden>` +
      `<div class="v-drawer-head"><span>${ico("plus")} Add age recipient &amp; re-encrypt vault</span>` +
      `<button type="button" class="v-icon-btn" data-close-drawer="v-drawer-rec" aria-label="Close">${ico("x")}</button></div>` +
      `<form class="v-form" method="post" action="/recipients/add">${csrfInput(ctx.csrfToken)}` +
      `<div class="v-form-grid">` +
      `<div class="v-field"><label>Target vault</label><select name="kind"><option value="password">Password vault</option><option value="passkey">Passkey vault</option></select></div>` +
      `<div class="v-field"><label>Role</label><select name="role"><option value="yubikey">yubikey (PQ hardware key)</option><option value="recovery">recovery (offline PQ key)</option><option value="tpm-l0">tpm-l0 (machine L0)</option><option value="tpm-l1">tpm-l1 (machine L1 PolicySigned)</option></select></div>` +
      `<div class="v-field"><label>Label</label><input name="label" required placeholder="yubikey-5c-backup"></div>` +
      `<div class="v-field"><label>Public recipient key</label><input name="recipient" required placeholder="age1tagpq1..."></div>` +
      `</div>` +
      `<div class="v-actions"><button class="v-btn primary" type="submit">Add &amp; re-encrypt</button></div>` +
      `</form></div>`
    : "";

  const pwTable = renderRecipientTable(ctx, "password", "Password Vault Recipients", snap.password_recipients);
  const pkTable = renderRecipientTable(ctx, "passkey", "Passkey Vault Recipients", snap.passkey_recipients);
  return layout(ctx, "recipients", "recipients", `${header}${banner}${addDrawer}${pwTable}${pkTable}`);
}

/* Sync, Backup & TPM 2.0 Health page (/ops). */
export function renderOpsPage(ctx: ViewContext, snap: VaultSnapshot): string {
  const e = escapeHtml;
  const allItems = [...snap.passwords, ...snap.passkeys];
  const total = Math.max(1, allItems.length);
  const byLvl = [0, 1, 2, 3].map((l) => allItems.filter((x) => x.level === l).length);
  const allRecs = [...snap.password_recipients, ...snap.passkey_recipients];
  const pqCount = allRecs.filter((r) => isPostQuantumRecipient(r.recipient)).length;
  const pqPct = allRecs.length ? Math.round((pqCount / allRecs.length) * 100) : 0;

  const kpis =
    `<div class="v-kpis">` +
    `<div class="v-kpi"><span class="v-kpi-label">Passwords</span><span class="v-kpi-val">${snap.passwords.length}</span><span class="v-kpi-sub">${e(snap.meta.password_vault)}</span></div>` +
    `<div class="v-kpi"><span class="v-kpi-label">Passkeys</span><span class="v-kpi-val">${snap.passkeys.length}</span><span class="v-kpi-sub">${e(snap.meta.passkey_vault)}</span></div>` +
    `<div class="v-kpi"><span class="v-kpi-label">PQ Compliance</span><span class="v-kpi-val">${dot(pqPct === 100 ? "ok" : "warn")} ${pqPct}%</span><span class="v-kpi-sub">${pqCount}/${allRecs.length} ML-KEM-768 recipients</span></div>` +
    `<div class="v-kpi"><span class="v-kpi-label">TPM 2.0</span><span class="v-kpi-val">${dot(snap.meta.tpm.ok ? "ok" : "fail")} ${snap.meta.tpm.ok ? "Healthy" : "Check"}</span><span class="v-kpi-sub">${e(snap.meta.version)}</span></div>` +
    `</div>`;

  const distCard =
    `<div class="vbox">` +
    `<div class="vbox-head"><span>${ico("shield")} Security Level Distribution</span><span class="mute">${allItems.length} total credentials</span></div>` +
    `<div class="vbox-body">` +
    `<div class="v-dist-bar">` +
    byLvl.map((cnt, i) => `<i class="l${i}" style="width:${((cnt / total) * 100).toFixed(1)}%"></i>`).join("") +
    `</div>` +
    `<div class="v-dist-legend">` +
    ([0, 1, 2, 3] as const)
      .map((l) => `<span><i class="v-dot l${l}"></i><b>${e(LEVEL_INFO[l].label)}</b>: ${byLvl[l]}</span>`)
      .join("") +
    `</div></div></div>`;

  const syncCard =
    `<div class="vbox">` +
    `<div class="vbox-head"><span>${ico("sync")} Git Vault Sync</span>` +
    `<span class="mute">${snap.meta.sync.last_at ? `Last: ${e(relTime(snap.meta.sync.last_at))}` : "Idle"}</span></div>` +
    `<div class="vbox-body">` +
    `<pre class="v-pre">${e(snap.meta.sync.output)}</pre>` +
    (ctx.isAdmin
      ? `<div class="v-actions">` +
        `<form class="v-inline" method="post" action="/ops/sync">${csrfInput(ctx.csrfToken)}<input type="hidden" name="mode" value="dry-run"><button class="v-btn" type="submit">Dry-run preview</button></form>` +
        `<form class="v-inline" method="post" action="/ops/sync">${csrfInput(ctx.csrfToken)}<input type="hidden" name="mode" value="pull-only"><button class="v-btn" type="submit">Pull &amp; merge</button></form>` +
        `<form class="v-inline" method="post" action="/ops/sync">${csrfInput(ctx.csrfToken)}<input type="hidden" name="mode" value="full"><button class="v-btn primary" type="submit">${ico("sync")}<span>Sync now</span></button></form>` +
        `</div>`
      : "") +
    `</div></div>`;

  const tpmCard =
    `<div class="vbox">` +
    `<div class="vbox-head"><span>${ico("cpu")} TPM 2.0 &amp; Broker</span>` +
    `<span class="mute">${snap.meta.tpm.checked_at ? `Checked ${e(relTime(snap.meta.tpm.checked_at))}` : "Not run"}</span></div>` +
    `<div class="vbox-body">` +
    `<dl class="v-kv"><dt>Broker socket</dt><dd class="v-mono">${e(snap.meta.broker_socket)}</dd><dt>CLI version</dt><dd class="v-mono">${e(snap.meta.version)}</dd></dl>` +
    `<pre class="v-pre">${e(snap.meta.tpm.output)}</pre>` +
    (ctx.isAdmin
      ? `<form class="v-inline" method="post" action="/ops/tpm-selftest">${csrfInput(ctx.csrfToken)}<button class="v-btn" type="submit">${ico("cpu")}<span>Run tpm-selftest</span></button></form>`
      : "") +
    `</div></div>`;

  const backupCard = ctx.isAdmin
    ? `<div class="vbox">` +
      `<div class="vbox-head"><span>${ico("download")} Encrypted Backup Bundle</span></div>` +
      `<div class="vbox-body">` +
      `<form class="v-form" method="post" action="/ops/backup">${csrfInput(ctx.csrfToken)}` +
      `<div class="v-form-grid">` +
      `<div class="v-field"><label>Vault</label><select name="kind"><option value="password">Password vault</option><option value="passkey">Passkey vault</option></select></div>` +
      `<div class="v-field"><label>Backup filename</label><input name="output" required pattern="[A-Za-z0-9._-]{1,120}" value="vault.backup"></div>` +
      `</div>` +
      `<div class="v-actions"><button class="v-btn" type="submit">${ico("download")}<span>Write encrypted backup</span></button></div>` +
      `</form></div></div>`
    : "";

  return layout(ctx, "sync & health", "ops", `${kpis}${distCard}<div class="v-grid-2">${syncCard}${tpmCard}</div>${backupCard}`);
}

export function renderMessagePage(ctx: ViewContext, title: string, message: string): string {
  return layout(
    ctx,
    title,
    "",
    `<div class="vbox"><div class="vbox-head"><span>${ico("lock")} ${escapeHtml(title)}</span></div><div class="vbox-body"><p style="margin:0">${escapeHtml(message)}</p></div></div>`,
  );
}
