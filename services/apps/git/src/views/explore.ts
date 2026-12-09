import { dot, escapeHtml, pill, safeHttpUrl, type State } from "../../../../lib";
import { parseRepositoryBook } from "../markdown";
import {
  folderHref,
  folderSubpathOf,
  langColor,
  normalizeNamespace,
  repoActionHref,
  repoHref,
  rootOwnerOf,
  shortDid,
  splitNamespace,
  type ActivityEvent,
  type GitFolder,
  type GitOrg,
  type GitPatch,
  type GitRepo,
  type GitSnapshot,
  type GitUser,
} from "../types";
import {
  csrfField,
  exploreBand,
  fileIcon,
  fmtWhen,
  gitBtn,
  gitIcon,
  gitReveal,
  gitTabs,
  layout,
  pageBand,
  relTime,
  visibleRepos,
  type GitIconName,
  type ViewContext,
} from "./layout";

function queryParam(here: string, key: string): string {
  try {
    return (new URL(here, "http://local").searchParams.get(key) ?? "").trim();
  } catch {
    return "";
  }
}

function primaryLang(languages: Record<string, number>): [string, number] | null {
  const entries = Object.entries(languages).sort((a, b) => b[1] - a[1]);
  return entries[0] ?? null;
}

function activityIcon(kind: ActivityEvent["kind"]): GitIconName {
  switch (kind) {
    case "push":
      return "commit";
    case "issue":
      return "issue";
    case "patch":
      return "pr";
    case "release":
      return "release";
    case "mirror":
      return "mirror";
    case "radicle":
      return "radicle";
  }
}

function activityState(kind: ActivityEvent["kind"]): State {
  switch (kind) {
    case "patch":
    case "release":
    case "radicle":
      return "ok";
    case "issue":
      return "warn";
    default:
      return "none";
  }
}

function patchCiBadge(patch: GitPatch): string {
  if (!patch.checks.length) return "";
  if (patch.checks.some((c) => c.state === "failure")) return pill("fail", "CI failed");
  if (patch.checks.some((c) => c.state === "pending")) return pill("warn", "CI pending");
  return pill("ok", "CI passed");
}

function divergedAlert(repos: readonly GitRepo[]): string {
  const diverged = repos.reduce((n, r) => n + r.mirror_links.filter((m) => m.status === "diverged").length, 0);
  if (!diverged) return "";
  const plural = diverged === 1 ? "repository has" : "repositories have";
  return (
    `<div class="alert-banner">` +
    `<span>${dot("warn")}<b>${diverged} mirrored ${plural} diverged branches</b> — sync paused safely without force-pushing.</span>` +
    gitBtn("/-/mirrors", "Inspect Mirrors", "mirror", { small: true }) +
    `</div>`
  );
}

function newRepoDrawer(
  ctx: ViewContext,
  snap: GitSnapshot,
  defaultOwner?: string,
  label = "New repository",
  open = false,
  defaultFolder = "",
): string {
  const e = escapeHtml;
  const owners: string[] = [];
  if (ctx.identity.user) owners.push(ctx.identity.user);
  for (const org of snap.orgs) {
    if (!owners.includes(org.name)) owners.push(org.name);
  }
  const ownerOpts = owners
    .map((o) => `<option value="${e(o)}"${o === defaultOwner ? " selected" : ""}>${e(o)}</option>`)
    .join("");

  const form =
    `<form class="stack" method="post" action="/-/repos/create">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>owner</label><select name="owner" required>${ownerOpts}</select>` +
    `<label>folder path (optional)</label><input name="folder" value="${e(defaultFolder)}" placeholder="infra/nix">` +
    `<label>repository name</label><input name="name" required pattern="[A-Za-z0-9._-]{1,100}" placeholder="my-tool">` +
    `<label>description</label><input name="description" placeholder="Short description">` +
    `</div>` +
    `<div class="options">` +
    `<label class="choice"><input type="radio" name="private" value="0" checked> <b>Public</b><span>visible to everyone, eligible for GitHub two-way mirror and Radicle publishing</span></label>` +
    `<label class="choice"><input type="radio" name="private" value="1"> <b>Private</b><span>restricted to signed-in collaborators; never mirrored or published to Radicle</span></label>` +
    `</div><div class="actions"><button>Create repository</button></div></form>`;

  return gitReveal(label, form, { icon: "plus", open });
}

interface FolderTreeNode {
  name: string;
  path: string;
  children: Map<string, FolderTreeNode>;
  repoCount: number;
  directCount: number;
}

function buildFolderTree(root: string, folders: readonly GitFolder[], repos: readonly GitRepo[]): FolderTreeNode {
  const rootNode: FolderTreeNode = { name: root, path: "", children: new Map(), repoCount: repos.length, directCount: 0 };

  const ensurePath = (subpath: string): FolderTreeNode => {
    let cur = rootNode;
    let acc = "";
    for (const seg of splitNamespace(subpath)) {
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.children.get(seg);
      if (!next) {
        next = { name: seg, path: acc, children: new Map(), repoCount: 0, directCount: 0 };
        cur.children.set(seg, next);
      }
      cur = next;
    }
    return cur;
  };

  for (const f of folders) {
    if (f.root.toLowerCase() === root.toLowerCase() && f.path) {
      ensurePath(f.path);
    }
  }

  for (const r of repos) {
    if (rootOwnerOf(r.owner).toLowerCase() !== root.toLowerCase()) continue;
    const sub = folderSubpathOf(r.owner);
    if (!sub) {
      rootNode.directCount++;
      continue;
    }
    let cur = rootNode;
    let acc = "";
    for (const seg of splitNamespace(sub)) {
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.children.get(seg);
      if (!next) {
        next = { name: seg, path: acc, children: new Map(), repoCount: 0, directCount: 0 };
        cur.children.set(seg, next);
      }
      next.repoCount++;
      cur = next;
    }
    cur.directCount++;
  }

  return rootNode;
}

function findFolderNode(tree: FolderTreeNode, subpath: string): FolderTreeNode | null {
  let cur: FolderTreeNode | undefined = tree;
  for (const seg of splitNamespace(subpath)) {
    cur = cur?.children.get(seg);
    if (!cur) return null;
  }
  return cur ?? null;
}

function renderFolderTreeNodes(
  root: string,
  node: FolderTreeNode,
  activeFolder: string,
  depth = 0,
): string {
  const e = escapeHtml;
  const activeLower = activeFolder.toLowerCase();
  const kids = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
  return kids
    .map((child) => {
      const childLower = child.path.toLowerCase();
      const isActive = activeLower === childLower;
      const isAncestor = activeLower.startsWith(`${childLower}/`);
      const href = folderHref(root, child.path);
      const countHtml = `<span class="ns-tree-cnt${child.repoCount === 0 ? " is-zero" : ""}">${child.repoCount}</span>`;
      const iconHtml = isActive ? gitIcon("folder-open", 15, "fi fi-dir") : fileIcon(child.name, true);
      if (child.children.size > 0) {
        const openAttr = isActive || isAncestor || depth === 0 ? " open" : "";
        return (
          `<details class="ns-tree-dir" data-ns-dir="${e(child.path)}"${openAttr}>` +
          `<summary class="ns-tree-row${isActive ? " on" : ""}" data-ns-path="${e(child.path)}">` +
          `${gitIcon("chevron-right", 12, "ns-tree-chev")}` +
          `<a class="ns-tree-link" href="${href}">${iconHtml}<span>${e(child.name)}</span></a>` +
          countHtml +
          `</summary>` +
          `<div class="ns-tree-children">${renderFolderTreeNodes(root, child, activeFolder, depth + 1)}</div>` +
          `</details>`
        );
      }
      return (
        `<div class="ns-tree-row ns-tree-leaf${isActive ? " on" : ""}" data-ns-path="${e(child.path)}">` +
        `<span class="ns-tree-spacer" aria-hidden="true"></span>` +
        `<a class="ns-tree-link" href="${href}">${iconHtml}<span>${e(child.name)}</span></a>` +
        countHtml +
        `</div>`
      );
    })
    .join("");
}

function countTreeFolders(node: FolderTreeNode): number {
  let n = node.children.size;
  for (const child of node.children.values()) n += countTreeFolders(child);
  return n;
}

function renderFolderTreePanel(
  ctx: ViewContext,
  root: string,
  rootBaseHref: string,
  tree: FolderTreeNode,
  activeFolder: string,
): string {
  const cleanActive = normalizeNamespace(activeFolder);
  const totalFolders = countTreeFolders(tree);
  const treeBody = renderFolderTreeNodes(root, tree, cleanActive);

  const headAdd = ctx.identity.user
    ? `<button type="button" class="ns-icon-btn" data-open-drawer="ns-drawer-folder" title="New folder" aria-label="New folder">${gitIcon("plus", 14)}</button>`
    : "";

  const filterInput =
    totalFolders >= 2
      ? `<input type="search" class="ns-tree-filter" placeholder="Filter folders…" aria-label="Filter folders">`
      : "";

  return (
    `<aside class="ns-tree-panel ns-tree-side" aria-label="Folder explorer">` +
    `<div class="ns-tree-head">` +
    `<span class="ns-tree-title">${gitIcon("folder", 14)}<span>Folders</span>${totalFolders ? `<span class="ns-tree-badge">${totalFolders}</span>` : ""}</span>` +
    headAdd +
    `</div>` +
    filterInput +
    `<nav class="ns-tree-list" aria-label="Namespace folders">` +
    `<div class="ns-tree-row ns-tree-leaf ns-tree-root${!cleanActive ? " on" : ""}">` +
    `<span class="ns-tree-spacer" aria-hidden="true"></span>` +
    `<a class="ns-tree-link" href="${rootBaseHref}">${gitIcon("repo", 14)}<span>All repositories</span></a>` +
    `<span class="ns-tree-cnt">${tree.repoCount}</span>` +
    `</div>` +
    (treeBody || '<div class="ns-tree-empty mute">No subfolders yet</div>') +
    `<div class="ns-tree-no-match mute" hidden>No matching folders</div>` +
    `</nav>` +
    `</aside>`
  );
}

function renderGlobalNamespaceTree(snap: GitSnapshot, repos: readonly GitRepo[]): string {
  const e = escapeHtml;
  const roots: Array<{ name: string; kind: "user" | "org"; href: string }> = [];
  const seen = new Set<string>();
  for (const u of snap.users) {
    if (seen.has(u.username.toLowerCase())) continue;
    const hasContent =
      repos.some((r) => rootOwnerOf(r.owner).toLowerCase() === u.username.toLowerCase()) ||
      (snap.folders ?? []).some((f) => f.root.toLowerCase() === u.username.toLowerCase());
    if (!hasContent) continue;
    seen.add(u.username.toLowerCase());
    roots.push({ name: u.username, kind: "user", href: `/u/${encodeURIComponent(u.username)}` });
  }
  for (const o of snap.orgs) {
    if (seen.has(o.name.toLowerCase())) continue;
    seen.add(o.name.toLowerCase());
    roots.push({ name: o.name, kind: "org", href: `/orgs/${encodeURIComponent(o.name)}` });
  }

  const rootItems = roots
    .map((entry) => {
      const rootRepos = repos.filter((r) => rootOwnerOf(r.owner).toLowerCase() === entry.name.toLowerCase());
      const tree = buildFolderTree(entry.name, snap.folders ?? [], rootRepos);
      const countHtml = `<span class="ns-tree-cnt${rootRepos.length === 0 ? " is-zero" : ""}">${rootRepos.length}</span>`;
      const ico = gitIcon(entry.kind === "org" ? "org" : "user", 14);
      if (tree.children.size > 0) {
        return (
          `<details class="ns-tree-dir" data-ns-dir="${e(entry.name)}" open>` +
          `<summary class="ns-tree-row" data-ns-path="${e(entry.name)}">` +
          `${gitIcon("chevron-right", 12, "ns-tree-chev")}` +
          `<a class="ns-tree-link" href="${entry.href}">${ico}<span>${e(entry.name)}</span></a>` +
          countHtml +
          `</summary>` +
          `<div class="ns-tree-children">${renderFolderTreeNodes(entry.name, tree, "", 1)}</div>` +
          `</details>`
        );
      }
      return (
        `<div class="ns-tree-row ns-tree-leaf" data-ns-path="${e(entry.name)}">` +
        `<span class="ns-tree-spacer" aria-hidden="true"></span>` +
        `<a class="ns-tree-link" href="${entry.href}">${ico}<span>${e(entry.name)}</span></a>` +
        countHtml +
        `</div>`
      );
    })
    .join("");

  return (
    `<aside class="ns-tree-panel ns-tree-side" aria-label="Namespaces">` +
    `<div class="ns-tree-head">` +
    `<span class="ns-tree-title">${gitIcon("folder", 14)}<span>Namespaces</span></span>` +
    `</div>` +
    `<input type="search" class="ns-tree-filter" placeholder="Filter namespaces…" aria-label="Filter namespaces">` +
    `<nav class="ns-tree-list" aria-label="All namespaces">` +
    `<div class="ns-tree-row ns-tree-leaf ns-tree-root on">` +
    `<span class="ns-tree-spacer" aria-hidden="true"></span>` +
    `<a class="ns-tree-link" href="/explore/repos">${gitIcon("repo", 14)}<span>All repositories</span></a>` +
    `<span class="ns-tree-cnt">${repos.length}</span>` +
    `</div>` +
    rootItems +
    `<div class="ns-tree-no-match mute" hidden>No matching namespaces</div>` +
    `</nav>` +
    `</aside>`
  );
}

function renderNamespaceMain(
  ctx: ViewContext,
  snap: GitSnapshot,
  root: string,
  rootBaseHref: string,
  allRootRepos: readonly GitRepo[],
  activeFolder: string,
  tree: FolderTreeNode,
): string {
  const e = escapeHtml;
  const cleanActive = normalizeNamespace(activeFolder);
  const currentNode = cleanActive ? findFolderNode(tree, cleanActive) : tree;
  const directFolders = currentNode
    ? [...currentNode.children.values()].sort((a, b) => a.name.localeCompare(b.name))
    : [];

  const q = queryParam(ctx.here, "q");
  const sort = queryParam(ctx.here, "sort") || "updated";
  const depth = queryParam(ctx.here, "depth") === "direct" ? "direct" : "all";
  const formAction = cleanActive ? folderHref(root, cleanActive) : rootBaseHref;
  const fullDisplayPath = cleanActive ? `${root}/${cleanActive}` : root;

  const inScopeAll = allRootRepos.filter((r) => {
    const sub = folderSubpathOf(r.owner).toLowerCase();
    const target = cleanActive.toLowerCase();
    if (!target) return true;
    return sub === target || sub.startsWith(`${target}/`);
  });
  const inScopeDirect = allRootRepos.filter(
    (r) => folderSubpathOf(r.owner).toLowerCase() === cleanActive.toLowerCase(),
  );

  const pool = depth === "direct" ? inScopeDirect : inScopeAll;
  const filtered = pool.filter(
    (r) => !q || `${r.owner}/${r.name} ${r.description} ${r.topics.join(" ")}`.toLowerCase().includes(q.toLowerCase()),
  );
  const sorted = filtered.slice().sort((a, b) =>
    sort === "stars"
      ? b.stars - a.stars
      : sort === "name"
        ? `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`)
        : b.updated_at.localeCompare(a.updated_at),
  );

  // Breadcrumb + action bar
  const segs = splitNamespace(cleanActive);
  const crumbs = [
    segs.length
      ? `<a class="ns-crumb-root" href="${rootBaseHref}">${e(root)}</a>`
      : `<strong class="ns-crumb-cur">${e(root)}</strong>`,
    ...segs.map((seg, i) => {
      const segPath = segs.slice(0, i + 1).join("/");
      return i === segs.length - 1
        ? `<strong class="ns-crumb-cur">${e(seg)}</strong>`
        : `<a href="${folderHref(root, segPath)}">${e(seg)}</a>`;
    }),
  ].join('<span class="ns-crumb-sep">/</span>');

  const isEmptyFolder = Boolean(cleanActive && currentNode && currentNode.repoCount === 0 && currentNode.children.size === 0);

  const buildUrl = (extra: Record<string, string>) => {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (sort !== "updated") qs.set("sort", sort);
    for (const [k, v] of Object.entries(extra)) {
      if (v) qs.set(k, v);
      else qs.delete(k);
    }
    const s = qs.toString();
    return s ? `${formAction}?${s}` : formAction;
  };

  const depthToggle =
    directFolders.length > 0
      ? `<div class="seg ns-depth-seg" role="group" aria-label="Scope">` +
        `<a class="${depth === "all" ? "on" : ""}" href="${buildUrl({ depth: "" })}">All <span class="ns-seg-n">${inScopeAll.length}</span></a>` +
        `<a class="${depth === "direct" ? "on" : ""}" href="${buildUrl({ depth: "direct" })}">Here <span class="ns-seg-n">${inScopeDirect.length}</span></a>` +
        `</div>`
      : "";

  const headerActions = ctx.identity.user
    ? `<div class="ns-path-actions">` +
      depthToggle +
      `<button type="button" class="gbtn sm ghost" data-open-drawer="ns-drawer-folder">${gitIcon("folder", 14)}<span>New folder</span></button>` +
      `<button type="button" class="gbtn sm primary" data-open-drawer="ns-drawer-repo">${gitIcon("plus", 14)}<span>New repo</span></button>` +
      (cleanActive
        ? `<button type="button" class="gbtn sm ghost" data-open-drawer="ns-drawer-rename" title="Rename folder">${gitIcon("edit", 13)}<span>Rename</span></button>`
        : "") +
      (isEmptyFolder
        ? `<form class="inline" method="post" action="/-/folders/delete">${csrfField(ctx.csrfToken)}` +
          `<input type="hidden" name="root" value="${e(root)}">` +
          `<input type="hidden" name="path" value="${e(cleanActive)}">` +
          `<button class="small danger" title="Delete empty folder">${gitIcon("trash", 13)}<span>Delete</span></button></form>`
        : "") +
      `</div>`
    : depthToggle
      ? `<div class="ns-path-actions">${depthToggle}</div>`
      : "";

  const pathBar =
    `<div class="ns-path-bar">` +
    `<div class="ns-crumbs">` +
    `${cleanActive ? gitIcon("folder-open", 16, "fi fi-dir") : gitIcon("repo", 15)}` +
    crumbs +
    (cleanActive
      ? `<button type="button" class="blob-icon-btn" data-copy-text="${e(fullDisplayPath)}" title="Copy path ${e(fullDisplayPath)}" aria-label="Copy path">${gitIcon("copy", 12)}</button>`
      : "") +
    `</div>` +
    headerActions +
    `</div>`;

  // Full-width drawers opened from header action buttons (never crammed in sidebar)
  let drawersHtml = "";
  if (ctx.identity.user) {
    const owners: string[] = [];
    if (ctx.identity.user) owners.push(ctx.identity.user);
    for (const org of snap.orgs) {
      if (!owners.includes(org.name)) owners.push(org.name);
    }
    if (!owners.includes(root)) owners.unshift(root);
    const ownerOpts = owners.map((o) => `<option value="${e(o)}"${o === root ? " selected" : ""}>${e(o)}</option>`).join("");

    drawersHtml +=
      `<div id="ns-drawer-folder" class="ns-drawer" hidden>` +
      `<div class="ns-drawer-head"><span>${gitIcon("folder", 14)} New folder${cleanActive ? ` in <code>${e(fullDisplayPath)}/</code>` : ` in <code>${e(root)}/</code>`}</span>` +
      `<button type="button" class="ns-icon-btn" data-close-drawer="ns-drawer-folder" aria-label="Close">${gitIcon("x", 14)}</button></div>` +
      `<form class="stack" method="post" action="/-/folders/create">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="root" value="${e(root)}">` +
      `<input type="hidden" name="parent" value="${e(cleanActive)}">` +
      `<div class="fields"><label>folder path</label><input name="name" required placeholder="e.g. infra/nix"></div>` +
      `<div class="actions"><button>Create folder</button></div></form></div>`;

    drawersHtml +=
      `<div id="ns-drawer-repo" class="ns-drawer" hidden>` +
      `<div class="ns-drawer-head"><span>${gitIcon("plus", 14)} New repository in <code>${e(fullDisplayPath)}/</code></span>` +
      `<button type="button" class="ns-icon-btn" data-close-drawer="ns-drawer-repo" aria-label="Close">${gitIcon("x", 14)}</button></div>` +
      `<form class="stack" method="post" action="/-/repos/create">${csrfField(ctx.csrfToken)}` +
      `<div class="fields">` +
      `<label>owner</label><select name="owner" required>${ownerOpts}</select>` +
      `<label>folder path (optional)</label><input name="folder" value="${e(cleanActive)}" placeholder="infra/nix">` +
      `<label>repository name</label><input name="name" required pattern="[A-Za-z0-9._-]{1,100}" placeholder="my-tool">` +
      `<label>description</label><input name="description" placeholder="Short description">` +
      `</div>` +
      `<div class="options">` +
      `<label class="choice"><input type="radio" name="private" value="0" checked> <b>Public</b><span>visible to everyone, eligible for mirrors and Radicle</span></label>` +
      `<label class="choice"><input type="radio" name="private" value="1"> <b>Private</b><span>restricted to signed-in collaborators</span></label>` +
      `</div><div class="actions"><button>Create repository</button></div></form></div>`;

    if (cleanActive) {
      drawersHtml +=
        `<div id="ns-drawer-rename" class="ns-drawer" hidden>` +
        `<div class="ns-drawer-head"><span>${gitIcon("edit", 14)} Rename or move folder <code>${e(fullDisplayPath)}</code></span>` +
        `<button type="button" class="ns-icon-btn" data-close-drawer="ns-drawer-rename" aria-label="Close">${gitIcon("x", 14)}</button></div>` +
        `<form class="stack" method="post" action="/-/folders/rename">${csrfField(ctx.csrfToken)}` +
        `<input type="hidden" name="root" value="${e(root)}">` +
        `<input type="hidden" name="old_path" value="${e(cleanActive)}">` +
        `<div class="fields"><label>new folder path</label><input name="new_path" required value="${e(cleanActive)}"></div>` +
        `<div class="actions"><button>Rename folder</button></div></form></div>`;
    }
  }

  // Subfolder quick-jump cards
  let subCardsHtml = "";
  if (directFolders.length > 0 && !q) {
    const cards = directFolders
      .map((child) => {
        const subCount = child.children.size;
        const metaParts: string[] = [];
        metaParts.push(`${child.repoCount} ${child.repoCount === 1 ? "repo" : "repos"}`);
        if (subCount > 0) metaParts.push(`${subCount} ${subCount === 1 ? "folder" : "folders"}`);
        return (
          `<a class="ns-subcard" href="${folderHref(root, child.path)}">` +
          `<span class="ns-subcard-icon">${fileIcon(child.name, true)}</span>` +
          `<span class="ns-subcard-body">` +
          `<strong class="ns-subcard-name">${e(child.name)}</strong>` +
          `<span class="ns-subcard-meta">${e(metaParts.join(" · "))}</span>` +
          `</span>` +
          `${gitIcon("chevron-right", 13, "ns-subcard-chev")}` +
          `</a>`
        );
      })
      .join("");
    subCardsHtml = `<div class="ns-subgrid" aria-label="Subfolders">${cards}</div>`;
  }

  const toolbar =
    `<div class="toolbar ns-toolbar">` +
    `<form method="get" action="${formAction}" class="joined">` +
    `<input name="q" value="${e(q)}" placeholder="Filter repositories in ${e(fullDisplayPath)}…">` +
    (depth === "direct" ? `<input type="hidden" name="depth" value="direct">` : "") +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    `<form method="get" action="${formAction}" class="inline ghost-selects">` +
    (q ? `<input type="hidden" name="q" value="${e(q)}">` : "") +
    (depth === "direct" ? `<input type="hidden" name="depth" value="direct">` : "") +
    `<select name="sort" aria-label="Sort repositories" data-autosubmit="1">` +
    `<option value="updated"${sort === "updated" ? " selected" : ""}>Sort: Updated</option>` +
    `<option value="stars"${sort === "stars" ? " selected" : ""}>Sort: Stars</option>` +
    `<option value="name"${sort === "name" ? " selected" : ""}>Sort: Name</option>` +
    `</select>` +
    `</form>` +
    `</div>`;

  const listHtml = sorted.length
    ? `<div class="gbox ns-repo-box"><div class="flex-list">${sorted.map((r) => renderRepoFlexRow(r, { omitRootOwner: true, stripPrefix: cleanActive })).join("")}</div></div>`
    : `<div class="gbox"><div class="gbox-body empty">${
        q
          ? `No repositories matching "${e(q)}".`
          : cleanActive
            ? `No repositories in <code>${e(fullDisplayPath)}</code> yet.`
            : "No visible repositories."
      }</div></div>`;

  return `${pathBar}${drawersHtml}${subCardsHtml}${toolbar}${listHtml}`;
}

function renderNamespaceBrowser(
  ctx: ViewContext,
  snap: GitSnapshot,
  root: string,
  rootBaseHref: string,
  allRootRepos: readonly GitRepo[],
  activeFolder: string,
): string {
  const tree = buildFolderTree(root, snap.folders ?? [], allRootRepos);
  const treePanel = renderFolderTreePanel(ctx, root, rootBaseHref, tree, activeFolder);
  const mainPane = renderNamespaceMain(ctx, snap, root, rootBaseHref, allRootRepos, activeFolder, tree);
  return `<div class="ns-browser-grid">${treePanel}<div class="ns-browser-main">${mainPane}</div></div>`;
}

function collectActivity(snap: GitSnapshot, repos: readonly GitRepo[]): ActivityEvent[] {
  const visibleKeys = new Set(repos.map((r) => `${r.owner.toLowerCase()}/${r.name.toLowerCase()}`));
  if (snap.activity && snap.activity.length) {
    return snap.activity
      .filter((ev) => visibleKeys.has(`${ev.repo_owner.toLowerCase()}/${ev.repo_name.toLowerCase()}`))
      .slice()
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  const derived: ActivityEvent[] = [];
  for (const r of repos) {
    for (const c of r.commits.slice(0, 3)) {
      derived.push({
        id: `c-${r.id}-${c.sha.slice(0, 7)}`,
        actor: c.author,
        kind: "push",
        repo_owner: r.owner,
        repo_name: r.name,
        summary: `pushed to ${c.branch}`,
        detail: `${c.sha.slice(0, 7)} ${c.message}`,
        href: repoActionHref(r.owner, r.name, `commit/${encodeURIComponent(c.sha)}`),
        created_at: c.date,
      });
    }
    for (const p of r.patches.slice(0, 2)) {
      derived.push({
        id: `p-${r.id}-${p.number}`,
        actor: p.author,
        radicle_did: p.radicle_did,
        kind: "patch",
        repo_owner: r.owner,
        repo_name: r.name,
        summary: `${p.state} patch #${p.number}`,
        detail: p.title,
        href: repoActionHref(r.owner, r.name, `patches/${p.number}`),
        created_at: p.updated_at,
      });
    }
    for (const i of r.issues.slice(0, 2)) {
      derived.push({
        id: `i-${r.id}-${i.number}`,
        actor: i.author,
        radicle_did: i.radicle_did,
        kind: "issue",
        repo_owner: r.owner,
        repo_name: r.name,
        summary: `${i.state} issue #${i.number}`,
        detail: i.title,
        href: repoActionHref(r.owner, r.name, `issues/${i.number}`),
        created_at: i.updated_at,
      });
    }
  }
  return derived.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30);
}

function renderActivityRow(ev: ActivityEvent): string {
  const e = escapeHtml;
  const repoUrl = repoHref(ev.repo_owner, ev.repo_name);
  const actorHref = `/u/${encodeURIComponent(ev.actor)}`;
  return (
    `<div class="activity-item">` +
    `<span class="activity-avatar">${e((ev.actor[0] || "?").toUpperCase())}</span>` +
    `<div class="activity-body">` +
    `<div class="inline-actions" style="gap:5px">` +
    `<a class="row-link" href="${actorHref}">${e(ev.actor)}</a>` +
    `<a href="${e(ev.href)}" class="row-link" style="font-weight:400">${e(ev.summary)}</a>` +
    `<span class="mute">in</span>` +
    `<a href="${repoUrl}">${e(ev.repo_owner)}/${e(ev.repo_name)}</a>` +
    `</div>` +
    (ev.detail ? `<div class="mute">${e(ev.detail)}</div>` : "") +
    `</div>` +
    `<span class="activity-time" title="${e(fmtWhen(ev.created_at))}">${e(relTime(ev.created_at))}</span>` +
    `</div>`
  );
}

function renderRepoFlexRow(
  r: GitRepo,
  opts: { omitOwner?: boolean; omitRootOwner?: boolean; stripPrefix?: string } = {},
): string {
  const e = escapeHtml;
  const href = repoHref(r.owner, r.name);
  const lang = primaryLang(r.languages);
  const badges = [
    r.private ? pill("warn", "private") : "",
    r.archived ? pill("none", "archived") : "",
    r.radicle.published ? pill("ok", "radicle") : "",
    r.mirror_links.length ? pill("none", "mirror") : "",
  ].filter(Boolean);
  const sub = folderSubpathOf(r.owner);
  let relSub = sub;
  if (opts.stripPrefix) {
    const pref = opts.stripPrefix.toLowerCase();
    if (sub.toLowerCase() === pref) relSub = "";
    else if (sub.toLowerCase().startsWith(`${pref}/`)) relSub = sub.slice(pref.length + 1);
  }
  const titleHtml = opts.omitOwner
    ? `<a href="${href}"><b>${e(r.name)}</b></a>`
    : opts.omitRootOwner
      ? relSub
        ? `<a href="${href}"><span class="repo-path-prefix">${e(relSub)}/</span><b>${e(r.name)}</b></a>`
        : `<a href="${href}"><b>${e(r.name)}</b></a>`
      : `<a href="${href}"><span class="repo-path-prefix">${e(r.owner)}/</span><b>${e(r.name)}</b></a>`;

  const topicsHtml = r.topics.length
    ? `<div class="flex-item-topics">${r.topics
        .slice(0, 4)
        .map((t) => `<a class="topic-pill" href="/explore/repos?q=${encodeURIComponent(t)}">${e(t)}</a>`)
        .join("")}</div>`
    : "";

  return (
    `<div class="flex-item">` +
    `<div class="flex-item-main">` +
    `<div class="flex-item-title">` +
    `${gitIcon(r.private ? "lock" : "repo", 16)}` +
    titleHtml +
    (badges.length ? `<span class="tag-list">${badges.join("")}</span>` : "") +
    `</div>` +
    (r.description ? `<p class="flex-item-desc">${e(r.description)}</p>` : "") +
    topicsHtml +
    `<div class="flex-item-meta"><span title="${e(fmtWhen(r.updated_at))}">Updated ${e(relTime(r.updated_at))}</span></div>` +
    `</div>` +
    `<div class="flex-item-side">` +
    (lang ? `<span><span class="lang-dot" style="background:${langColor(lang[0])}"></span>${e(lang[0])}</span>` : "") +
    `<span title="Stars">${gitIcon("star", 14)} ${r.stars}</span>` +
    `<span title="Patches">${gitIcon("pr", 14)} ${r.patches.length}</span>` +
    `<span title="Forks">${gitIcon("fork", 14)} ${r.forks}</span>` +
    `</div>` +
    `</div>`
  );
}

function globalWorkBand(repos: readonly GitRepo[], active: "issues" | "pulls"): string {
  const openIssues = repos.reduce((n, r) => n + r.issues.filter((i) => i.state === "open").length, 0);
  const openPatches = repos.reduce((n, r) => n + r.patches.filter((p) => p.state === "open").length, 0);
  return pageBand({
    title: active === "issues" ? "Issues" : "Patches",
    icon: active === "issues" ? "issue" : "pr",
    summaryHtml: `<span>Across ${repos.length} repositories</span>`,
    tabs: [
      { href: "/issues", label: "Issues", icon: "issue", count: openIssues, active: active === "issues" },
      {
        href: "/pulls",
        label: "Patches",
        icon: "pr",
        count: openPatches,
        state: openPatches ? "ok" : "",
        active: active === "pulls",
      },
    ],
  });
}

/* Signed-in 2-column Dashboard (/) with Activity Feed and Repository sidebar. */
export function renderDashboardPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  filter: { q: string; scope: "all" | "public" | "mirrored" | "radicle" | "private" },
): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const q = filter.q.trim().toLowerCase();
  const activity = collectActivity(snap, repos);

  const feedRows = activity.length
    ? `<div class="activity-list">${activity.map((ev) => renderActivityRow(ev)).join("")}</div>`
    : '<div class="gbox-body empty">No recent activity across your repositories.</div>';

  const leftCol =
    `<div class="dash-feed">` +
    `<div class="gbox">` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px">${gitIcon("activity", 15)}<span>Activity</span></span>` +
    `</div>` +
    feedRows +
    `</div>` +
    `</div>`;

  const scopedRepos = repos
    .filter((r) => {
      if (filter.scope === "public" && r.private) return false;
      if (filter.scope === "mirrored" && !r.mirror_links.length) return false;
      if (filter.scope === "radicle" && !r.radicle.published) return false;
      if (filter.scope === "private" && !r.private) return false;
      if (q && !`${r.owner}/${r.name} ${r.description}`.toLowerCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const scopeTabs = (
    [
      ["all", "All"],
      ["mirrored", "Mirrors"],
      ["radicle", "Radicle"],
      ["private", "Private"],
    ] as const
  )
    .map(([scope, label]) => {
      const qs = new URLSearchParams();
      if (scope !== "all") qs.set("scope", scope);
      if (filter.q) qs.set("q", filter.q);
      const href = qs.toString() ? `/?${qs.toString()}` : "/";
      return `<a class="dash-tab${filter.scope === scope ? " on" : ""}" href="${href}">${label}</a>`;
    })
    .join("");

  const compactRepoRows = scopedRepos.length
    ? `<div class="dash-repo-list">` +
      scopedRepos
        .map((r) => {
          const href = repoHref(r.owner, r.name);
          return (
            `<a class="dash-repo-item" href="${href}">` +
            `<span class="dash-repo-name">${gitIcon(r.private ? "lock" : "repo", 14)}<span><span class="mute">${e(r.owner)}/</span><b>${e(r.name)}</b></span></span>` +
            `</a>`
          );
        })
        .join("") +
      `</div>`
    : '<div class="gbox-body empty">No matching repositories.</div>';

  const orgRows = snap.orgs.length
    ? `<div class="dash-repo-list">` +
      snap.orgs
        .map((o) => {
          const count = repos.filter((r) => rootOwnerOf(r.owner).toLowerCase() === o.name.toLowerCase()).length;
          return (
            `<a class="dash-repo-item" href="/orgs/${encodeURIComponent(o.name)}">` +
            `<span class="dash-repo-name">${gitIcon("org", 14)}<span>${e(o.name)}</span></span>` +
            `<span class="mute" style="font-size:var(--site-font-tiny)">${count}</span>` +
            `</a>`
          );
        })
        .join("") +
      `</div>`
    : '<div class="gbox-body empty">No organizations yet.</div>';

  const rightCol =
    `<div class="dash-side">` +
    `<div class="gbox">` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px"><span>Repositories</span> <span class="tab-count">${repos.length}</span></span>` +
    (ctx.identity.user
      ? `<a class="blob-icon-btn" href="/explore/repos?new=1" title="New Repository" aria-label="New Repository">${gitIcon("plus", 15)}</a>`
      : "") +
    `</div>` +
    `<div class="gbox-body" style="gap:8px;padding:10px 12px 0;border-bottom:1px solid var(--line)">` +
    `<div class="toolbar" style="margin:0">` +
    `<form method="get" action="/" class="joined">` +
    `<input name="q" value="${e(filter.q)}" placeholder="Search repos...">` +
    (filter.scope !== "all" ? `<input type="hidden" name="scope" value="${e(filter.scope)}">` : "") +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 14)}</button>` +
    `</form>` +
    `</div>` +
    `<div class="dash-scope-tabs">${scopeTabs}</div>` +
    `</div>` +
    compactRepoRows +
    `</div>` +
    `<div class="gbox">` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px"><span>Organizations</span> <span class="tab-count">${snap.orgs.length}</span></span>` +
    `<a class="blob-icon-btn" href="/orgs?new=1" title="New Organization" aria-label="New Organization">${gitIcon("plus", 15)}</a>` +
    `</div>` +
    orgRows +
    `</div>` +
    `</div>`;

  return layout(ctx, {
    title: "dashboard",
    active: "dash",
    body: `<div class="dash-grid">${leftCol}${rightCol}</div>`,
  });
}

/* Explore Repositories (/explore/repos). */
export function renderExplorePage(
  ctx: ViewContext,
  snap: GitSnapshot,
  filter: { q: string; kind: "all" | "mirrored" | "radicle" | "books" | "private"; sort: "updated" | "stars" | "name" },
): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const q = filter.q.trim().toLowerCase();

  const filtered = repos
    .filter((r) => {
      if (filter.kind === "mirrored" && !r.mirror_links.length) return false;
      if (filter.kind === "radicle" && !r.radicle.published) return false;
      if (filter.kind === "books" && !parseRepositoryBook(r.files)) return false;
      if (filter.kind === "private" && !r.private) return false;
      if (q) {
        const hay = `${r.owner}/${r.name} ${r.description} ${r.topics.join(" ")} ${r.radicle.rid ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (filter.sort === "stars") return b.stars - a.stars || b.updated_at.localeCompare(a.updated_at);
      if (filter.sort === "name") return `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`);
      return b.updated_at.localeCompare(a.updated_at);
    });

  const counts = {
    all: repos.length,
    mirrored: repos.filter((r) => r.mirror_links.length > 0).length,
    radicle: repos.filter((r) => r.radicle.published).length,
    books: repos.filter((r) => Boolean(parseRepositoryBook(r.files))).length,
    private: repos.filter((r) => r.private).length,
  };

  const openNewRepo = queryParam(ctx.here, "new") === "1";
  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="/explore/repos" class="joined">` +
    `<input name="q" value="${e(filter.q)}" placeholder="Search repos...">` +
    (filter.kind !== "all" ? `<input type="hidden" name="kind" value="${e(filter.kind)}">` : "") +
    (filter.sort !== "updated" ? `<input type="hidden" name="sort" value="${e(filter.sort)}">` : "") +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    `<form method="get" action="/explore/repos" class="inline ghost-selects">` +
    (filter.q ? `<input type="hidden" name="q" value="${e(filter.q)}">` : "") +
    `<select name="kind" aria-label="Filter repositories" data-autosubmit="1">` +
    `<option value="all"${filter.kind === "all" ? " selected" : ""}>Filter (${counts.all})</option>` +
    `<option value="mirrored"${filter.kind === "mirrored" ? " selected" : ""}>Mirrored (${counts.mirrored})</option>` +
    `<option value="radicle"${filter.kind === "radicle" ? " selected" : ""}>Radicle (${counts.radicle})</option>` +
    `<option value="books"${filter.kind === "books" ? " selected" : ""}>Books (${counts.books})</option>` +
    (ctx.identity.user
      ? `<option value="private"${filter.kind === "private" ? " selected" : ""}>Private (${counts.private})</option>`
      : "") +
    `</select>` +
    `<select name="sort" aria-label="Sort repositories" data-autosubmit="1">` +
    `<option value="updated"${filter.sort === "updated" ? " selected" : ""}>Sort: Updated</option>` +
    `<option value="stars"${filter.sort === "stars" ? " selected" : ""}>Sort: Stars</option>` +
    `<option value="name"${filter.sort === "name" ? " selected" : ""}>Sort: Name</option>` +
    `</select>` +
    `</form>` +
    (ctx.identity.user && openNewRepo
      ? newRepoDrawer(ctx, snap, ctx.identity.user, "New repository", true)
      : "") +
    `</div>`;

  const listHtml = filtered.length
    ? `<div class="gbox ns-repo-box"><div class="flex-list">${filtered.map((r) => renderRepoFlexRow(r)).join("")}</div></div>`
    : '<div class="gbox"><div class="gbox-body empty">No repositories match this filter.</div></div>';

  const nsTree = renderGlobalNamespaceTree(snap, repos);

  return layout(ctx, {
    title: "explore",
    active: "explore",
    band: exploreBand(snap, repos, "repos"),
    body: `<div class="ns-browser-grid">${nsTree}<div class="ns-browser-main">${toolbar}${listHtml}</div></div>`,
  });
}

/* Cross-repository Issues (/issues). */
export function renderGlobalIssuesPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  filter: { state: "open" | "closed" | "all"; q: string },
): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const q = filter.q.trim().toLowerCase();

  const all = repos
    .flatMap((repo) => repo.issues.map((issue) => ({ repo, issue })))
    .sort((a, b) => b.issue.updated_at.localeCompare(a.issue.updated_at));

  const queryMatched = all.filter(({ repo, issue }) => {
    if (!q) return true;
    const hay = `${repo.owner}/${repo.name} #${issue.number} ${issue.title} ${issue.body} ${issue.author} ${issue.labels.join(" ")} ${issue.milestone ?? ""}`.toLowerCase();
    return hay.includes(q);
  });

  const openCount = queryMatched.filter((x) => x.issue.state === "open").length;
  const closedCount = queryMatched.filter((x) => x.issue.state === "closed").length;
  const shown = queryMatched.filter((x) => filter.state === "all" || x.issue.state === filter.state);

  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="/issues" class="joined">` +
    `<input name="q" value="${e(filter.q)}" placeholder="Filter issues across repositories…">` +
    `<input type="hidden" name="state" value="${e(filter.state)}">` +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    `</div>`;

  const stateBar =
    `<div class="issue-filter-bar">` +
    `<div class="seg">` +
    `<a class="${filter.state === "open" ? "on" : ""}" href="/issues${filter.q ? `?q=${encodeURIComponent(filter.q)}` : ""}">${gitIcon("issue", 14)} ${openCount} Open</a>` +
    `<a class="${filter.state === "closed" ? "on" : ""}" href="/issues?state=closed${filter.q ? `&q=${encodeURIComponent(filter.q)}` : ""}">${gitIcon("issue-closed", 14)} ${closedCount} Closed</a>` +
    `</div>` +
    `</div>`;

  const rowsHtml = shown.length
    ? shown
        .map(({ repo, issue }) => {
          const home = repoHref(repo.owner, repo.name);
          return (
            `<div class="issue-row">` +
            `<span class="issue-icon ${issue.state}">${gitIcon(issue.state === "open" ? "issue" : "issue-closed", 16)}</span>` +
            `<div class="issue-main">` +
            `<div class="issue-title-line">` +
            `<a class="mute" href="${home}">${e(repo.owner)}/${e(repo.name)}#${issue.number}</a>` +
            `<a class="issue-title" href="${repoActionHref(repo.owner, repo.name, `issues/${issue.number}`)}">${e(issue.title)}</a>` +
            `<span class="tag-list">` +
            issue.labels.map((l) => pill("none", l)).join("") +
            (issue.radicle_id ? pill("ok", "radicle") : "") +
            `</span>` +
            `</div>` +
            `<div class="issue-sub">` +
            `<span>opened by <a href="/u/${encodeURIComponent(issue.author)}">${e(issue.author)}</a> ${e(relTime(issue.created_at))}</span>` +
            (issue.milestone ? `<span class="inline-actions" style="gap:4px">· ${gitIcon("milestone", 13)} ${e(issue.milestone)}</span>` : "") +
            `</div>` +
            `</div>` +
            `<div class="issue-meta">` +
            `<span class="inline-actions" style="gap:4px">${gitIcon("comment", 14)} ${issue.comments.length}</span>` +
            `</div>` +
            `</div>`
          );
        })
        .join("")
    : '<div class="gbox-body empty">No matching issues.</div>';

  const boxHtml = `<div class="issue-box">${rowsHtml}</div>`;

  return layout(ctx, {
    title: "issues",
    active: "issues",
    body: toolbar + stateBar + boxHtml,
  });
}

/* Cross-repository Patches / Pull Requests (/pulls). */
export function renderGlobalPatchesPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  filter: { state: "open" | "merged" | "closed" | "all"; q: string },
): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const q = filter.q.trim().toLowerCase();

  const all = repos
    .flatMap((repo) => repo.patches.map((patch) => ({ repo, patch })))
    .sort((a, b) => b.patch.updated_at.localeCompare(a.patch.updated_at));

  const queryMatched = all.filter(({ repo, patch }) => {
    if (!q) return true;
    const hay = `${repo.owner}/${repo.name} #${patch.number} ${patch.title} ${patch.body} ${patch.author} ${patch.head_branch} ${patch.base_branch} ${patch.labels.join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  const counts = {
    open: queryMatched.filter((x) => x.patch.state === "open").length,
    merged: queryMatched.filter((x) => x.patch.state === "merged").length,
    closed: queryMatched.filter((x) => x.patch.state === "closed").length,
    all: queryMatched.length,
  };
  const shown = queryMatched.filter((x) => filter.state === "all" || x.patch.state === filter.state);

  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="/pulls" class="joined">` +
    `<input name="q" value="${e(filter.q)}" placeholder="Filter patches across repositories…">` +
    `<input type="hidden" name="state" value="${e(filter.state)}">` +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    `</div>`;

  const stateBar =
    `<div class="issue-filter-bar">` +
    `<div class="seg">` +
    `<a class="${filter.state === "open" ? "on" : ""}" href="/pulls${filter.q ? `?q=${encodeURIComponent(filter.q)}` : ""}">${gitIcon("pr", 14)} ${counts.open} Open</a>` +
    `<a class="${filter.state === "merged" ? "on" : ""}" href="/pulls?state=merged${filter.q ? `&q=${encodeURIComponent(filter.q)}` : ""}">${gitIcon("pr-merged", 14)} ${counts.merged} Merged</a>` +
    `<a class="${filter.state === "closed" ? "on" : ""}" href="/pulls?state=closed${filter.q ? `&q=${encodeURIComponent(filter.q)}` : ""}">${gitIcon("pr-closed", 14)} ${counts.closed} Closed</a>` +
    `</div>` +
    `</div>`;

  const rowsHtml = shown.length
    ? shown
        .map(({ repo, patch }) => {
          const home = repoHref(repo.owner, repo.name);
          const st: State = patch.state === "open" || patch.state === "merged" ? "ok" : "none";
          const ico: GitIconName =
            patch.state === "merged" ? "pr-merged" : patch.state === "closed" ? "pr-closed" : "pr";
          return (
            `<div class="issue-row">` +
            `<span class="issue-icon ${patch.state}">${gitIcon(ico, 16)}</span>` +
            `<div class="issue-main">` +
            `<div class="issue-title-line">` +
            `<a class="mute" href="${home}">${e(repo.owner)}/${e(repo.name)}#${patch.number}</a>` +
            `<a class="issue-title" href="${repoActionHref(repo.owner, repo.name, `patches/${patch.number}`)}">${e(patch.title)}</a>` +
            `<span class="tag-list">` +
            pill(st, patch.state) +
            patchCiBadge(patch) +
            (patch.radicle_patch_id ? pill("ok", "radicle") : "") +
            patch.labels.map((l) => pill("none", l)).join("") +
            `</span>` +
            `</div>` +
            `<div class="issue-sub">` +
            `<span><code>${e(patch.head_branch)}</code> → <code>${e(patch.base_branch)}</code></span>` +
            `<span>· by <a href="/u/${encodeURIComponent(patch.author)}">${e(patch.author)}</a> · updated ${e(relTime(patch.updated_at))}</span>` +
            `</div>` +
            `</div>` +
            `<div class="issue-meta">` +
            `<span class="inline-actions" style="gap:4px">${gitIcon("comment", 14)} ${patch.comments.length + patch.reviews.length}</span>` +
            `</div>` +
            `</div>`
          );
        })
        .join("")
    : '<div class="gbox-body empty">No matching patches.</div>';

  const boxHtml = `<div class="issue-box">${rowsHtml}</div>`;

  return layout(ctx, {
    title: "patches",
    active: "pulls",
    body: toolbar + stateBar + boxHtml,
  });
}

/* Organizations Directory (/orgs). */
export function renderOrgsPage(ctx: ViewContext, snap: GitSnapshot): string {
  const e = escapeHtml;
  const repos = visibleRepos(snap, ctx.identity.user);
  const orgQ = queryParam(ctx.here, "q");
  const orgSort = queryParam(ctx.here, "sort") || "name";
  const openNewOrg = queryParam(ctx.here, "new") === "1";
  const filteredOrgs = orgQ
    ? snap.orgs.filter((o) =>
        `${o.name} ${o.full_name} ${o.description}`.toLowerCase().includes(orgQ.toLowerCase()),
      )
    : snap.orgs.slice();
  const shownOrgs = filteredOrgs.sort((a, b) =>
    orgSort === "repos"
      ? repos.filter((r) => rootOwnerOf(r.owner).toLowerCase() === b.name.toLowerCase()).length -
        repos.filter((r) => rootOwnerOf(r.owner).toLowerCase() === a.name.toLowerCase()).length
      : a.name.localeCompare(b.name),
  );

  const newOrgForm =
    `<form class="stack" method="post" action="/-/orgs/create">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>slug</label><input name="name" required pattern="[A-Za-z0-9._-]{1,100}" placeholder="labs">` +
    `<label>full name</label><input name="full_name" placeholder="Labs">` +
    `<label>description</label><input name="description" placeholder="Experimental repos">` +
    `</div><div class="actions"><button>Create organization</button></div></form>`;

  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="/orgs" class="joined">` +
    `<input name="q" value="${e(orgQ)}" placeholder="Search orgs...">` +
    (orgSort !== "name" ? `<input type="hidden" name="sort" value="${e(orgSort)}">` : "") +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    `<form method="get" action="/orgs" class="inline ghost-selects">` +
    (orgQ ? `<input type="hidden" name="q" value="${e(orgQ)}">` : "") +
    `<select name="sort" aria-label="Sort organizations" data-autosubmit="1">` +
    `<option value="name"${orgSort === "name" ? " selected" : ""}>Sort: Name</option>` +
    `<option value="repos"${orgSort === "repos" ? " selected" : ""}>Sort: Repositories</option>` +
    `</select>` +
    `</form>` +
    (ctx.identity.user && openNewOrg
      ? gitReveal("New organization", newOrgForm, { icon: "plus", open: true })
      : "") +
    `</div>`;

  const listHtml = shownOrgs.length
    ? `<div class="flex-list">` +
      shownOrgs
        .map((o) => {
          const repoCount = repos.filter((r) => rootOwnerOf(r.owner).toLowerCase() === o.name.toLowerCase()).length;
          return (
            `<div class="flex-item">` +
            `<span class="org-avatar">${e(o.name.slice(0, 1).toUpperCase())}</span>` +
            `<div class="flex-item-main">` +
            `<div class="flex-item-title">` +
            `<a class="org-list-name" href="/orgs/${encodeURIComponent(o.name)}">${e(o.name)}</a>` +
            (o.visibility !== "public" ? pill("none", o.visibility) : "") +
            `</div>` +
            (o.description ? `<p class="flex-item-desc">${e(o.description)}</p>` : "") +
            `<div class="flex-item-meta">` +
            `<span>${gitIcon("repo", 13)} ${repoCount} repositories</span>` +
            `<span>${gitIcon("user", 13)} ${o.members.length} members</span>` +
            `</div>` +
            `</div>` +
            `</div>`
          );
        })
        .join("") +
      `</div>`
    : '<div class="gbox"><div class="gbox-body empty">No organizations match this filter.</div></div>';

  return layout(ctx, {
    title: "organizations",
    active: "explore",
    band: exploreBand(snap, repos, "orgs"),
    body: toolbar + listHtml,
  });
}

/* Organization Profile (/orgs/:name). */
export function renderOrgDetailPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  org: GitOrg,
  tab: "repos" | "members" | "teams" = "repos",
  activeFolder = "",
): string {
  const e = escapeHtml;
  const orgHref = `/orgs/${encodeURIComponent(org.name)}`;
  const repos = visibleRepos(snap, ctx.identity.user)
    .filter((r) => rootOwnerOf(r.owner).toLowerCase() === org.name.toLowerCase())
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const orgHeaderHtml =
    `<div class="org-header">` +
    `<div class="org-header-id">` +
    `<span class="org-header-avatar">${e(org.name.slice(0, 1).toUpperCase())}</span>` +
    `<div class="org-band-info">` +
    `<div class="org-band-title">` +
    `<strong>${e(org.name)}</strong>` +
    (org.visibility !== "public" ? pill("none", org.visibility) : "") +
    `</div>` +
    (org.description ? `<p class="org-band-desc">${e(org.description)}</p>` : "") +
    (safeHttpUrl(org.website)
      ? `<div class="flex-item-meta"><span>${gitIcon("link", 13)}<a href="${e(safeHttpUrl(org.website))}" target="_blank" rel="noreferrer noopener">${e(safeHttpUrl(org.website))}</a></span></div>`
      : "") +
    `</div>` +
    `</div>` +
    `<div class="inline-actions">` +
    `<a class="repo-rss-btn" href="/explore/repos?q=${encodeURIComponent(org.name)}" title="Organization feed" aria-label="Organization feed">${gitIcon("rss", 14)}</a>` +
    (ctx.identity.user ? gitBtn(`${orgHref}/settings`, "Settings", "settings", { small: true }) : "") +
    `</div>` +
    `</div>` +
    gitTabs(
      [
        { href: orgHref, label: "Repositories", icon: "repo", count: repos.length, active: tab === "repos" },
        {
          href: `${orgHref}?tab=members`,
          label: "Members",
          icon: "user",
          count: org.members.length,
          active: tab === "members",
        },
        {
          href: `${orgHref}?tab=teams`,
          label: "Teams",
          icon: "org",
          count: org.teams.length,
          active: tab === "teams",
        },
      ],
      "Organization navigation",
    );

  let contentHtml = "";
  if (tab === "members") {
    const memberRows = org.members.length
      ? org.members
          .map((uname) => {
            const u = snap.users.find((x) => x.username.toLowerCase() === uname.toLowerCase());
            return (
              `<div class="gbox-row">` +
              `<div class="inline-actions" style="gap:10px">` +
              `<span class="org-avatar sm">${e(uname.slice(0, 1).toUpperCase())}</span>` +
              `<div><a class="row-link" href="/u/${encodeURIComponent(uname)}">${e(u?.full_name || uname)}</a>` +
              `<div class="mute" style="font-size:var(--site-font-tiny)">@${e(uname)}${u?.bio ? ` · ${e(u.bio)}` : ""}</div></div>` +
              `</div>` +
              `<div class="tag-list">${u?.radicle_did ? pill("ok", shortDid(u.radicle_did)) : ""}</div>` +
              `</div>`
            );
          })
          .join("")
      : '<div class="gbox-body empty">No public members listed.</div>';
    contentHtml = `<div class="gbox"><div class="gbox-head"><span class="inline-actions">${gitIcon("user", 15)}<span>Members (${org.members.length})</span></span></div>${memberRows}</div>`;
  } else if (tab === "teams") {
    const teamRows = org.teams.length
      ? org.teams
          .map(
            (t) =>
              `<div class="gbox-row">` +
              `<div style="display:grid;gap:4px">` +
              `<div class="inline-actions" style="gap:8px"><b>${e(t.name)}</b>${pill(t.permission === "admin" ? "ok" : "none", t.permission)}</div>` +
              `<div class="mute" style="font-size:var(--site-font-tiny)">Members: ${t.members.map((m) => `<a href="/u/${encodeURIComponent(m)}">${e(m)}</a>`).join(", ") || "—"}</div>` +
              `</div>` +
              `<span class="mute" style="font-size:var(--site-font-tiny)">${t.members.length} member(s)</span>` +
              `</div>`,
          )
          .join("")
      : '<div class="gbox-body empty">No teams configured.</div>';
    contentHtml = `<div class="gbox"><div class="gbox-head"><span class="inline-actions">${gitIcon("org", 15)}<span>Teams (${org.teams.length})</span></span></div>${teamRows}</div>`;
  } else {
    contentHtml = renderNamespaceBrowser(ctx, snap, org.name, orgHref, repos, activeFolder);
  }

  return layout(ctx, {
    title: org.name,
    active: "explore",
    body: `${orgHeaderHtml}<div style="margin-top:var(--s4)">${contentHtml}</div>`,
  });
}

/* User Profile (/u/:username) with Radicle DID copy row and 2-column layout. */
export function renderUserProfilePage(
  ctx: ViewContext,
  snap: GitSnapshot,
  user: GitUser,
  tab: "repos" | "activity" | "stars" = "repos",
  activeFolder = "",
): string {
  const e = escapeHtml;
  const profileHref = `/u/${encodeURIComponent(user.username)}`;
  const allVisible = visibleRepos(snap, ctx.identity.user);
  const userRepos = allVisible
    .filter((r) => rootOwnerOf(r.owner).toLowerCase() === user.username.toLowerCase())
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const starredRepos = allVisible
    .filter((r) => Boolean(r.starred))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const userActivity = collectActivity(snap, allVisible).filter(
    (ev) => ev.actor.toLowerCase() === user.username.toLowerCase(),
  );
  const userOrgs = snap.orgs.filter((o) =>
    o.members.some((m) => m.toLowerCase() === user.username.toLowerCase()),
  );

  const radicleRow = user.radicle_did
    ? `<div id="radicle-profile-row" class="profile-meta-row">` +
      `<button type="button" class="profile-copy-row" data-copy-text="${e(user.radicle_did)}" title="Copy ${e(user.radicle_did)}">` +
      `${gitIcon("broadcast", 14)}<span>Radicle ${e(shortDid(user.radicle_did))}</span>` +
      `</button></div>`
    : "";

  const sidebar =
    `<aside class="profile-card">` +
    `<div class="profile-avatar-wrap">` +
    `<div class="profile-avatar">${e((user.full_name || user.username).slice(0, 1).toUpperCase())}</div>` +
    `</div>` +
    `<div class="profile-identity">` +
    `<h2 class="profile-name">${e(user.username)}</h2>` +
    (user.full_name ? `<div class="profile-handle">${e(user.full_name)}</div>` : "") +
    (user.bio ? `<p class="profile-bio">${e(user.bio)}</p>` : "") +
    `<div class="profile-follow-row mute">${gitIcon("user", 13)}<span>0 Followers · 0 Following</span><span class="spacer"></span>${gitIcon("rss", 13)}</div>` +
    `</div>` +
    `<div class="profile-divider-list">` +
    (user.location ? `<div class="profile-meta-row">${gitIcon("pin", 14)}<span>${e(user.location)}</span></div>` : "") +
    (safeHttpUrl(user.website)
      ? `<div class="profile-meta-row">${gitIcon("link", 14)}<a href="${e(safeHttpUrl(user.website))}" target="_blank" rel="noreferrer noopener">${e(safeHttpUrl(user.website))}</a></div>`
      : "") +
    radicleRow +
    `<div class="profile-meta-row">${gitIcon("calendar", 14)}<span>Joined on ${e(fmtWhen(user.created_at).slice(0, 10))}</span></div>` +
    `</div>` +
    (userOrgs.length
      ? `<div class="profile-meta">` +
        `<div class="profile-orgs-row">${userOrgs
          .map(
            (o) =>
              `<a class="profile-org-tile" href="/orgs/${encodeURIComponent(o.name)}" title="${e(o.full_name || o.name)}">${e(o.name.slice(0, 1).toUpperCase())}</a>`,
          )
          .join("")}</div>` +
        `</div>`
      : "") +
    `</aside>`;

  const profileTabs = gitTabs(
    [
      { href: profileHref, label: "Repositories", icon: "repo", count: userRepos.length, active: tab === "repos" },
      {
        href: `${profileHref}?tab=activity`,
        label: "Public Activity",
        icon: "activity",
        active: tab === "activity",
      },
      {
        href: `${profileHref}?tab=stars`,
        label: "Starred Repositories",
        icon: "star",
        count: starredRepos.length,
        active: tab === "stars",
      },
    ],
    "Profile sections",
  );

  const userTree = buildFolderTree(user.username, snap.folders ?? [], userRepos);
  const leftTreeHtml =
    tab === "repos" ? renderFolderTreePanel(ctx, user.username, profileHref, userTree, activeFolder) : "";

  let mainContent = "";
  if (tab === "activity") {
    mainContent =
      `<div class="gbox">` +
      `<div class="gbox-head"><span class="inline-actions">${gitIcon("activity", 15)}<span>Public Activity (${userActivity.length})</span></span></div>` +
      (userActivity.length
        ? `<div class="activity-list">${userActivity.map((ev) => renderActivityRow(ev)).join("")}</div>`
        : '<div class="gbox-body empty">No public activity recorded.</div>') +
      `</div>`;
  } else if (tab === "stars") {
    mainContent = starredRepos.length
      ? `<div class="gbox ns-repo-box"><div class="flex-list">${starredRepos.map((r) => renderRepoFlexRow(r)).join("")}</div></div>`
      : '<div class="gbox"><div class="gbox-body empty">No starred repositories yet.</div></div>';
  } else {
    mainContent = renderNamespaceMain(ctx, snap, user.username, profileHref, userRepos, activeFolder, userTree);
  }

  return layout(ctx, {
    title: activeFolder ? `${user.username}/${activeFolder}` : user.username,
    active: "",
    body: `<div class="profile-layout"><div class="profile-rail">${sidebar}${leftTreeHtml}</div><div class="profile-main">${profileTabs}${mainContent}</div></div>`,
  });
}
