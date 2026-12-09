import { escapeHtml, pill, type State } from "../../../../lib";
import { detectLanguage, highlightLine } from "../highlight";
import { renderMarkdown } from "../markdown";
import {
  fmtBytes,
  repoHref,
  shortDid,
  shortRid,
  type ActivityEvent,
  type GitCommit,
  type GitRepo,
  type GitSnapshot,
  type RepoFile,
} from "../types";
import {
  csrfField,
  fileIcon,
  fmtWhen,
  gitIcon,
  gitReveal,
  langBar,
  mirrorBadge,
  relTime,
  renderSplitDiff,
  renderUnifiedDiff,
  repoClonePopup,
  repoRefPicker,
  repoRightSidebar,
  repoShell,
  repoStatsBar,
  type GitIconName,
  type ViewContext,
} from "./layout";

export interface RepoCodeOptions {
  ref: string;
  dirPath: string;
  blob?: RepoFile | null;
  blame?: boolean;
  blobView?: "rendered" | "code";
  commitsView?: boolean;
  commitDetail?: GitCommit | null;
  branchesView?: boolean;
  tagsView?: boolean;
  compare?: { base: string; head: string } | null;
  diffStyle?: "unified" | "split";
  activityView?: boolean;
  searchQuery?: string;
  showTree?: boolean;
}

interface TreeDir {
  name: string;
  path: string;
  dirs: Map<string, TreeDir>;
  files: Array<{ name: string; path: string; file: RepoFile }>;
  latest: RepoFile | null;
}

interface BlameLine {
  sha: string;
  author: string;
  date: string;
  message: string;
}

interface PatchSection {
  path?: string;
  patch: string;
  additions: number;
  deletions: number;
}

function repoHome(repo: GitRepo): string {
  return repoHref(repo.owner, repo.name);
}

function repoBase(repo: GitRepo): string {
  return `${repoHref(repo.owner, repo.name)}/-`;
}

function encPath(path: string): string {
  return path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

function queryParam(here: string, key: string): string {
  const qIdx = here.indexOf("?");
  if (qIdx === -1) return "";
  return (new URLSearchParams(here.slice(qIdx + 1)).get(key) ?? "").trim();
}

const LANG_LABELS: Record<string, string> = {
  rust: "Rust",
  nix: "Nix",
  ts: "TypeScript",
  js: "JavaScript",
  lua: "Lua",
  go: "Go",
  python: "Python",
  sh: "Shell",
  toml: "TOML",
  json: "JSON",
  yaml: "YAML",
  css: "CSS",
  html: "HTML",
  markdown: "Markdown",
  fol: "FOL",
};

function langDisplayName(lang: string): string {
  return LANG_LABELS[lang] ?? (lang ? lang.toUpperCase() : "Text");
}

function miniAvatar(author: string): string {
  const ch = (author.trim()[0] || "?").toUpperCase();
  return `<span class="mini-avatar" aria-hidden="true">${escapeHtml(ch)}</span>`;
}

function renderGoToFile(repo: GitRepo, ref: string): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const encRef = encodeURIComponent(ref);
  const items = repo.files
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((f) => {
      const name = f.path.split("/").pop() ?? f.path;
      return (
        `<a class="goto-file-item" data-file-path="${e(f.path)}" href="${base}/blob/${encRef}/${encPath(f.path)}">` +
        `${fileIcon(name, false)}<span>${e(f.path)}</span></a>`
      );
    })
    .join("");
  return (
    `<div class="goto-file-box" data-search-base="${base}/search">` +
    `<input type="search" class="goto-file-input" placeholder="Go to file" autocomplete="off" aria-label="Go to file" data-goto-file>` +
    `<kbd class="kbd-hint">T</kbd>` +
    `<div class="goto-file-menu" hidden>` +
    `<div class="goto-file-list">${items}</div>` +
    `<div class="goto-file-empty" hidden>No matching file found</div>` +
    `<div class="goto-file-foot"><a class="goto-file-search-link" href="${base}/search">Search code in repository…</a></div>` +
    `</div>` +
    `</div>`
  );
}

function addFilePopup(ctx: ViewContext, drawerId: string): string {
  if (!ctx.identity.user) return "";
  return (
    `<details class="addfile-pop">` +
    `<summary class="addfile-btn"><span>Add File</span>${gitIcon("caret-down", 12, "branch-caret")}</summary>` +
    `<div class="addfile-menu">` +
    `<button type="button" class="addfile-item" data-open-drawer="${escapeHtml(drawerId)}">${gitIcon("plus", 14)}<span>New File</span></button>` +
    `<button type="button" class="addfile-item" data-open-drawer="${escapeHtml(drawerId)}">${gitIcon("upload", 14)}<span>Upload File</span></button>` +
    `</div>` +
    `</details>`
  );
}

function addFileDrawer(ctx: ViewContext, drawerId: string, base: string, prefix: string): string {
  if (!ctx.identity.user) return "";
  return (
    `<div id="${escapeHtml(drawerId)}" class="gbox addfile-drawer" hidden>` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px">${gitIcon("plus", 14)}<span>New file</span></span>` +
    `<button type="button" class="blob-icon-btn" data-close-drawer="${escapeHtml(drawerId)}" title="Close" aria-label="Close">${gitIcon("x", 14)}</button>` +
    `</div>` +
    `<div class="gbox-body">${fileForm(ctx, base, prefix, "", "Commit file")}</div>` +
    `</div>`
  );
}

function branchProtected(repo: GitRepo, branch: string): boolean {
  return repo.branch_protections.some((bp) => {
    const p = bp.branch_pattern.trim();
    if (!p) return false;
    if (p === branch || p === "*") return true;
    if (p.endsWith("*")) return branch.startsWith(p.slice(0, -1));
    if (p.startsWith("*")) return branch.endsWith(p.slice(1));
    return false;
  });
}

function fileForm(
  ctx: ViewContext,
  base: string,
  initialPath: string,
  initialContent: string,
  submitLabel: string,
): string {
  const e = escapeHtml;
  return (
    `<form class="stack" method="post" action="${base}/files/save">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="back" value="${e(ctx.here)}">` +
    `<div class="fields">` +
    `<label>file path</label><input name="path" required placeholder="docs/notes.md" value="${e(initialPath)}">` +
    `<label>commit message</label><input name="message" required placeholder="docs: update file">` +
    `</div>` +
    `<textarea name="content" required placeholder="File contents…">${e(initialContent)}</textarea>` +
    `<div class="actions"><button>${e(submitLabel)}</button></div></form>`
  );
}

function renderPathBreadcrumb(home: string, base: string, repoName: string, ref: string, fullPath: string): string {
  const e = escapeHtml;
  const encRef = encodeURIComponent(ref);
  const parts = fullPath.split("/").filter(Boolean);
  const crumbs: string[] = [`<a class="crumb-repo" href="${home}?ref=${encRef}">${e(repoName)}</a>`];
  let acc = "";
  parts.forEach((seg, idx) => {
    acc = acc ? `${acc}/${seg}` : seg;
    if (idx === parts.length - 1) {
      crumbs.push(`<span class="crumb-cur">${e(seg)}</span>`);
    } else {
      crumbs.push(`<a href="${base}/src/${encRef}/${encPath(acc)}">${e(seg)}</a>`);
    }
  });
  return `<div class="file-crumbs">${crumbs.join('<span class="mute">/</span>')}</div>`;
}

function renderDiffStyleSwitcher(unifiedHref: string, splitHref: string, style: "unified" | "split"): string {
  const e = escapeHtml;
  return (
    `<div class="blob-btn-group" role="group" aria-label="Diff layout">` +
    `<a${style === "unified" ? ' class="on"' : ""} href="${e(unifiedHref)}" title="Unified diff" aria-label="Unified diff">${gitIcon("list", 14)}</a>` +
    `<a${style === "split" ? ' class="on"' : ""} href="${e(splitHref)}" title="Split diff" aria-label="Split diff">${gitIcon("split", 14)}</a>` +
    `</div>`
  );
}

function splitPatchFiles(diffText: string): PatchSection[] {
  const clean = diffText.replaceAll("\r\n", "\n").trim();
  if (!clean) return [];
  const rawSections = clean.split(/^(?=diff --git )/m).filter((s) => s.trim().length > 0);
  return rawSections.map((sec) => {
    let path: string | undefined;
    let additions = 0;
    let deletions = 0;
    for (const line of sec.split("\n")) {
      if (!path) {
        const gm = /^diff --git a\/.+ b\/(.+)$/.exec(line);
        if (gm) path = gm[1]!.trim();
        else if (line.startsWith("+++ b/")) path = line.slice(6).trim();
      }
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    return { path, patch: sec, additions, deletions };
  });
}

/* Builds a nested directory/file tree structure from flat repository file paths. */
function buildFileTree(files: readonly RepoFile[]): TreeDir {
  const root: TreeDir = { name: "", path: "", dirs: new Map(), files: [], latest: null };
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    if (!parts.length) continue;
    if (!root.latest || f.last_commit_at > root.latest.last_commit_at) root.latest = f;
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [], latest: null };
        cur.dirs.set(seg, child);
      }
      if (!child.latest || f.last_commit_at > child.latest.last_commit_at) child.latest = f;
      cur = child;
    }
    const fileName = parts[parts.length - 1]!;
    cur.files.push({ name: fileName, path: parts.join("/"), file: f });
  }
  return root;
}

function findTreeDir(root: TreeDir, dirPath: string): TreeDir | null {
  let cur: TreeDir = root;
  for (const seg of dirPath.split("/").filter(Boolean)) {
    const next = cur.dirs.get(seg);
    if (!next) return null;
    cur = next;
  }
  return cur;
}

/* Collapses chains of single-child directories containing no direct files. */
function collapseDirChain(start: TreeDir): { segments: string[]; target: TreeDir } {
  const segments = [start.name];
  let cur = start;
  while (cur.files.length === 0 && cur.dirs.size === 1) {
    const only = cur.dirs.values().next().value!;
    segments.push(only.name);
    cur = only;
  }
  return { segments, target: cur };
}

/* Renders the borderless left repository file tree sidebar. */
function renderFileTreeSidebar(repo: GitRepo, ref: string, currentPath: string): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const encRef = encodeURIComponent(ref);
  const cleanCurrent = currentPath.replace(/^\/+|\/+$/g, "");
  const root = buildFileTree(repo.files);

  const renderBranch = (dir: TreeDir): string => {
    const dirItems = [...dir.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub) => {
        const isCurrentDir = cleanCurrent === sub.path;
        const isAncestor = isCurrentDir || cleanCurrent.startsWith(`${sub.path}/`);
        return (
          `<li style="display:contents">` +
          `<details class="tree-dir${isCurrentDir ? " active" : ""}"${isAncestor ? " open" : ""}>` +
          `<summary>` +
          `${gitIcon("chevron-right", 13)}` +
          `${fileIcon(sub.name, true)}` +
          `<a href="${base}/src/${encRef}/${encPath(sub.path)}">${e(sub.name)}</a>` +
          `</summary>` +
          `<ul class="tree-list">${renderBranch(sub)}</ul>` +
          `</details>` +
          `</li>`
        );
      });

    const fileItems = dir.files
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => {
        const isActive = cleanCurrent === f.path;
        return (
          `<li style="display:contents">` +
          `<a class="tree-file${isActive ? " active" : ""}" data-tree-path="${e(f.path)}" href="${base}/blob/${encRef}/${encPath(f.path)}">` +
          `${fileIcon(f.name, false)}<span>${e(f.name)}</span>` +
          `</a>` +
          `</li>`
        );
      });

    return dirItems.join("") + fileItems.join("");
  };

  const treeContent = repo.files.length
    ? `<ul class="tree-list">${renderBranch(root)}</ul>`
    : '<div class="tree-empty">No files in repository.</div>';

  return (
    `<aside class="tree-sidebar" aria-label="Repository file tree">` +
    `<div class="tree-head" style="justify-content:flex-start">${gitIcon("sidebar", 15)}<span>Files</span></div>` +
    treeContent +
    `</aside>`
  );
}

/* Resolves the most recent commit touching files inside a directory prefix. */
function latestDirCommit(
  repo: GitRepo,
  ref: string,
  prefix: string,
): { sha: string; author: string; message: string; date: string } | null {
  if (prefix) {
    let newest: RepoFile | null = null;
    for (const f of repo.files) {
      if (!f.path.startsWith(prefix)) continue;
      if (!newest || f.last_commit_at > newest.last_commit_at) newest = f;
    }
    if (newest) {
      const matched = repo.commits.find((c) => c.sha === newest!.last_commit_sha);
      if (matched) return matched;
      return {
        sha: newest.last_commit_sha,
        author: newest.last_author,
        message: newest.last_commit_msg,
        date: newest.last_commit_at,
      };
    }
  }
  return repo.commits.find((c) => c.branch === ref) ?? repo.commits[0] ?? null;
}

function renderTreeHome(ctx: ViewContext, snap: GitSnapshot, repo: GitRepo, opts: RepoCodeOptions): string {
  const e = escapeHtml;
  const home = repoHome(repo);
  const base = repoBase(repo);
  const encRef = encodeURIComponent(opts.ref);
  const cleanDir = opts.dirPath.replace(/^\/+|\/+$/g, "");
  const prefix = cleanDir ? `${cleanDir}/` : "";
  const isTreeView = Boolean(cleanDir || opts.showTree);

  const addFileBtn = addFilePopup(ctx, "addfile-drawer-tree");
  const newFileDrawer = addFileDrawer(ctx, "addfile-drawer-tree", base, prefix);

  const refPicker = repoRefPicker(repo, opts.ref, (r) => {
    const er = encodeURIComponent(r);
    if (cleanDir) return `${base}/src/${er}/${encPath(cleanDir)}`;
    if (opts.showTree) return `${home}?ref=${er}&tree=1`;
    return r === repo.default_branch ? home : `${home}?ref=${er}`;
  });

  const actionBar = isTreeView
    ? `<div class="code-toolbar repo-actionbar">` +
      `<div class="code-toolbar-left">` +
      refPicker +
      renderPathBreadcrumb(home, base, repo.name, opts.ref, cleanDir) +
      (cleanDir
        ? `<button type="button" class="blob-icon-btn" data-copy-text="${e(cleanDir)}" title="Copy path">${gitIcon("copy", 13)}</button>`
        : "") +
      `</div>` +
      `<div class="code-toolbar-right">` +
      renderGoToFile(repo, opts.ref) +
      addFileBtn +
      `<a class="gbtn sm" href="${base}/commits/${encRef}">${gitIcon("history", 14)}<span>History</span></a>` +
      `</div>` +
      `</div>`
    : `<div class="code-toolbar repo-actionbar">` +
      `<div class="code-toolbar-left">${refPicker}</div>` +
      `<div class="code-toolbar-right">` +
      renderGoToFile(repo, opts.ref) +
      addFileBtn +
      repoClonePopup(ctx, snap, repo) +
      `</div>` +
      `</div>`;

  const root = buildFileTree(repo.files);
  const currentDir = cleanDir ? findTreeDir(root, cleanDir) : root;

  const latest = latestDirCommit(repo, opts.ref, prefix);
  const headLeft = latest
    ? `<div class="commit-summary">` +
      miniAvatar(latest.author) +
      `<a class="row-link" href="/u/${encodeURIComponent(latest.author)}">${e(latest.author)}</a>` +
      `<a class="commit-sha" href="${base}/commit/${encodeURIComponent(latest.sha)}">${e(latest.sha.slice(0, 7))}</a>` +
      `<a class="commit-msg" href="${base}/commit/${encodeURIComponent(latest.sha)}">${e(latest.message)}</a>` +
      `</div>`
    : `<span class="mute">No commits yet</span>`;

  const headRight = latest
    ? `<span class="file-age" title="${e(fmtWhen(latest.date))}">${e(relTime(latest.date))}</span>`
    : "";

  const rows: string[] = [];
  if (cleanDir) {
    const parent = cleanDir.includes("/") ? cleanDir.slice(0, cleanDir.lastIndexOf("/")) : "";
    const upHref = parent ? `${base}/src/${encRef}/${encPath(parent)}` : `${home}?ref=${encRef}`;
    rows.push(
      `<div class="file-row">` +
        `<a class="file-name is-dir" href="${upHref}">${fileIcon("..", true)}<span>..</span></a>` +
        `<span class="file-msg"></span><span class="file-age"></span>` +
        `</div>`,
    );
  }

  if (currentDir) {
    for (const sub of [...currentDir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const { segments, target } = collapseDirChain(sub);
      const leaf = segments[segments.length - 1]!;
      const labelHtml =
        segments.length > 1
          ? `<span><span class="mute">${e(segments.slice(0, -1).join("/"))}/</span>${e(leaf)}</span>`
          : `<span>${e(leaf)}</span>`;
      const sample = target.latest;
      rows.push(
        `<div class="file-row">` +
          `<a class="file-name is-dir" href="${base}/src/${encRef}/${encPath(target.path)}">${fileIcon(leaf, true)}${labelHtml}</a>` +
          `<span class="file-msg">${sample ? e(sample.last_commit_msg) : ""}</span>` +
          `<span class="file-age"${sample ? ` title="${e(fmtWhen(sample.last_commit_at))}"` : ""}>${sample ? e(relTime(sample.last_commit_at)) : ""}</span>` +
          `</div>`,
      );
    }

    for (const item of currentDir.files.slice().sort((a, b) => a.name.localeCompare(b.name))) {
      rows.push(
        `<div class="file-row">` +
          `<a class="file-name" href="${base}/blob/${encRef}/${encPath(item.path)}">${fileIcon(item.name, false)}<span>${e(item.name)}</span></a>` +
          `<span class="file-msg">${e(item.file.last_commit_msg)}</span>` +
          `<span class="file-age" title="${e(fmtWhen(item.file.last_commit_at))}">${e(relTime(item.file.last_commit_at))}</span>` +
          `</div>`,
      );
    }
  }

  const fileBox =
    `<div class="file-box">` +
    `<div class="file-box-head">${headLeft}${headRight}</div>` +
    (rows.length ? `<div class="file-rows">${rows.join("")}</div>` : '<div class="gbox-body empty">This directory is empty.</div>') +
    `</div>`;

  const readme = repo.files.find((f) => f.path.toLowerCase() === `${prefix}readme.md`);
  const readmeName = readme ? readme.path.slice(prefix.length) : "README.md";
  const readmeBox = readme
    ? `<div class="readme-box gbox">` +
      `<div class="readme-head">` +
      `<span class="readme-head-title">${gitIcon("book", 15)}<span>${e(readmeName)}</span></span>` +
      (ctx.identity.user
        ? `<a class="blob-icon-btn" href="${base}/blob/${encRef}/${encPath(readme.path)}?view=code" title="Edit ${e(readmeName)}" aria-label="Edit ${e(readmeName)}">${gitIcon("edit", 14)}</a>`
        : "") +
      `</div>` +
      `<div class="readme-body prose">${renderMarkdown(readme.content, { repoBase: base })}</div>` +
      `</div>`
    : "";

  if (isTreeView) {
    const mainCol = `<div class="repo-main">${actionBar}${newFileDrawer}${fileBox}${readmeBox}</div>`;
    return `<div class="repo-tree-layout">${renderFileTreeSidebar(repo, opts.ref, cleanDir)}${mainCol}</div>`;
  }

  const mainCol = `<div class="repo-main">${repoStatsBar(repo, opts.ref)}${actionBar}${newFileDrawer}${fileBox}${readmeBox}</div>`;
  return `<div class="repo-grid-2col">${mainCol}${repoRightSidebar(ctx, snap, repo)}</div>`;
}

/* Derives per-line blame metadata from commit diffs matching the file, falling back to the file's latest commit. */
function buildBlameLines(repo: GitRepo, blob: RepoFile, lines: readonly string[]): BlameLine[] {
  const fallback: BlameLine = {
    sha: blob.last_commit_sha,
    author: blob.last_author,
    date: blob.last_commit_at,
    message: blob.last_commit_msg,
  };
  const out: BlameLine[] = lines.map(() => fallback);
  const chronological = repo.commits.slice().sort((a, b) => a.date.localeCompare(b.date));
  for (const c of chronological) {
    if (!c.diff || !c.diff.includes(blob.path)) continue;
    for (const sec of splitPatchFiles(c.diff)) {
      if (sec.path && sec.path !== blob.path) continue;
      let newLn = 0;
      let inHunk = false;
      for (const raw of sec.patch.split("\n")) {
        const hm = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(raw);
        if (hm) {
          newLn = Number(hm[1]);
          inHunk = true;
          continue;
        }
        if (!inHunk) continue;
        if (raw.startsWith("+") && !raw.startsWith("+++")) {
          const idx = newLn - 1;
          if (idx >= 0 && idx < out.length && lines[idx] === raw.slice(1)) {
            out[idx] = { sha: c.sha, author: c.author, date: c.date, message: c.message };
          }
          newLn++;
        } else if (!raw.startsWith("-")) {
          newLn++;
        }
      }
    }
  }
  return out;
}

function renderBlobView(ctx: ViewContext, repo: GitRepo, opts: RepoCodeOptions, blob: RepoFile): string {
  const e = escapeHtml;
  const home = repoHome(repo);
  const base = repoBase(repo);
  const encRef = encodeURIComponent(opts.ref);
  const encodedPath = encPath(blob.path);
  const lines = blob.content.replaceAll("\r\n", "\n").split("\n");
  const sizeStr = fmtBytes(Buffer.byteLength(blob.content));
  const lang = detectLanguage(blob.path);
  const langLabel = langDisplayName(lang);
  const isMarkdown = /\.md$/i.test(blob.path);
  const resolvedView = opts.blobView ?? (queryParam(ctx.here, "view") === "code" ? "code" : "rendered");
  const showRenderedMd = isMarkdown && resolvedView !== "code" && !opts.blame;

  const toggleHref = `${base}/${opts.blame ? "blob" : "blame"}/${encRef}/${encodedPath}`;
  const rawHref = `${base}/raw/${encRef}/${encodedPath}`;
  const parentDir = blob.path.includes("/") ? blob.path.slice(0, blob.path.lastIndexOf("/")) : "";
  const parentHref = parentDir ? `${base}/src/${encRef}/${encPath(parentDir)}` : `${home}?ref=${encRef}`;
  const commitHref = `${base}/commit/${encodeURIComponent(blob.last_commit_sha)}`;

  const addFileBtn = addFilePopup(ctx, "addfile-drawer-blob");
  const newFileDrawer = addFileDrawer(ctx, "addfile-drawer-blob", base, parentDir ? `${parentDir}/` : "");

  const editDrawer = ctx.identity.user
    ? `<details class="reveal ghost">` +
      `<summary class="blob-icon-btn" title="Edit file" aria-label="Edit file">${gitIcon("edit", 14)}</summary>` +
      `<div class="panel">${fileForm(ctx, base, blob.path, blob.content, "Commit changes")}</div>` +
      `</details>`
    : "";

  const deleteForm =
    `<form class="stack" method="post" action="${base}/files/delete">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="path" value="${e(blob.path)}">` +
    `<input type="hidden" name="back" value="${e(parentHref)}">` +
    `<div class="fields">` +
    `<label>commit message</label><input name="message" required value="${e(`delete ${blob.path}`)}">` +
    `</div>` +
    `<div class="actions"><button class="gbtn sm danger">${gitIcon("trash", 13)}<span>Confirm delete</span></button></div></form>`;

  const deleteDrawer = ctx.identity.user
    ? `<details class="reveal danger">` +
      `<summary class="blob-icon-btn danger" title="Delete" aria-label="Delete">${gitIcon("trash", 14)}</summary>` +
      `<div class="panel">${deleteForm}</div>` +
      `</details>`
    : "";

  const blobRefPicker = repoRefPicker(
    repo,
    opts.ref,
    (r) => `${base}/${opts.blame ? "blame" : "blob"}/${encodeURIComponent(r)}/${encodedPath}`,
  );
  const permalinkHref = `${base}/blob/${encodeURIComponent(blob.last_commit_sha)}/${encodedPath}`;

  const topBar =
    `<div class="code-toolbar repo-actionbar">` +
    `<div class="code-toolbar-left">` +
    blobRefPicker +
    renderPathBreadcrumb(home, base, repo.name, opts.ref, blob.path) +
    `<button type="button" class="blob-icon-btn" data-copy-text="${e(blob.path)}" title="Copy path">${gitIcon("copy", 13)}</button>` +
    `</div>` +
    `<div class="code-toolbar-right">` +
    renderGoToFile(repo, opts.ref) +
    addFileBtn +
    `</div>` +
    `</div>`;

  const commitBar =
    `<div class="blob-commit-bar">` +
    `<div class="commit-summary">` +
    miniAvatar(blob.last_author) +
    `<a class="row-link" href="/u/${encodeURIComponent(blob.last_author)}">${e(blob.last_author)}</a>` +
    `<a class="commit-sha" href="${commitHref}">${e(blob.last_commit_sha.slice(0, 7))}</a>` +
    `<a class="commit-msg" href="${commitHref}">${e(blob.last_commit_msg)}</a>` +
    `</div>` +
    `<span class="file-age" title="${e(fmtWhen(blob.last_commit_at))}">${e(relTime(blob.last_commit_at))}</span>` +
    `</div>`;

  const mdToggle = isMarkdown
    ? `<div class="blob-btn-group" role="group" aria-label="Markdown display mode">` +
      `<a${!showRenderedMd && !opts.blame ? ' class="on"' : ""} href="${base}/blob/${encRef}/${encodedPath}?view=code" title="View source" aria-label="View source">${gitIcon("code", 14)}</a>` +
      `<a${showRenderedMd ? ' class="on"' : ""} href="${base}/blob/${encRef}/${encodedPath}?view=rendered" title="Display rendered file" aria-label="Display rendered file">${gitIcon("file-text", 14)}</a>` +
      `</div>`
    : "";

  const blobBtnGroup =
    `<div class="blob-btn-group" role="group" aria-label="File actions">` +
    `<a href="${rawHref}">Raw</a>` +
    `<a href="${permalinkHref}">Permalink</a>` +
    `<a${opts.blame ? ' class="on"' : ""} href="${toggleHref}">${opts.blame ? "Normal" : "Blame"}</a>` +
    `<a href="${base}/commits/${encRef}">History</a>` +
    `</div>`;

  let contentHtml: string;
  if (showRenderedMd) {
    contentHtml = `<div class="readme-body prose">${renderMarkdown(blob.content, { repoBase: base })}</div>`;
  } else {
    const blameLines = opts.blame ? buildBlameLines(repo, blob, lines) : null;
    const trs = lines
      .map((line, idx) => {
        const n = idx + 1;
        const highlighted = highlightLine(line, lang);
        if (!blameLines) {
          return `<tr id="L${n}"><td class="ln"><a href="#L${n}">${n}</a></td><td class="src">${highlighted}</td></tr>`;
        }
        const info = blameLines[idx]!;
        const prevSha = idx > 0 ? blameLines[idx - 1]!.sha : null;
        const isHunkStart = info.sha !== prevSha;
        const rowCls = idx > 0 && isHunkStart ? ' class="blame-sep"' : "";
        const blameCell = isHunkStart
          ? `<td class="blame-meta"><a class="blame-sha" href="${base}/commit/${encodeURIComponent(info.sha)}" title="${e(info.message)}"><code>${e(info.sha.slice(0, 7))}</code></a> <span class="blame-author">${e(info.author)}</span> · <span title="${e(fmtWhen(info.date))}">${e(relTime(info.date))}</span></td>`
          : `<td class="blame-meta blame-cont"></td>`;
        return `<tr id="L${n}"${rowCls}>${blameCell}<td class="ln"><a href="#L${n}">${n}</a></td><td class="src">${highlighted}</td></tr>`;
      })
      .join("");
    contentHtml = `<div class="code-scroll"><table class="code-table${opts.blame ? " is-blame" : ""}"><tbody>${trs}</tbody></table></div>`;
  }

  const metaLeft = showRenderedMd
    ? `<span>${e(sizeStr)}</span>`
    : `<span class="inline-actions" style="gap:8px">` +
      `<span>${lines.length} lines</span>` +
      `<span class="mute">|</span>` +
      `<span>${e(sizeStr)}</span>` +
      `<span class="mute">|</span>` +
      `<span>${e(langLabel)}</span>` +
      `</span>`;

  const codeBox =
    `<div class="code-wrap">` +
    `<div class="code-head">` +
    metaLeft +
    `<div class="inline-actions" style="gap:6px">` +
    mdToggle +
    blobBtnGroup +
    `<a class="blob-icon-btn" href="${rawHref}" download title="Download raw file" aria-label="Download raw file">${gitIcon("download", 14)}</a>` +
    `<button type="button" class="blob-icon-btn" data-copy-text="${e(blob.content)}" title="Copy file contents" aria-label="Copy file contents">${gitIcon("copy", 14)}</button>` +
    `<a class="blob-icon-btn" href="${base}/rss" title="RSS feed" aria-label="RSS feed">${gitIcon("rss", 14)}</a>` +
    editDrawer +
    deleteDrawer +
    `</div>` +
    `</div>` +
    contentHtml +
    `</div>`;

  return `<div class="repo-tree-layout">${renderFileTreeSidebar(repo, opts.ref, blob.path)}<div class="repo-main">${topBar}${newFileDrawer}${commitBar}${codeBox}</div></div>`;
}

function highlightMatch(text: string, query: string): string {
  if (!query) return escapeHtml(text);
  const lower = text.toLowerCase();
  const qLower = query.toLowerCase();
  let out = "";
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(qLower, pos);
    if (idx === -1) {
      out += escapeHtml(text.slice(pos));
      break;
    }
    if (idx > pos) out += escapeHtml(text.slice(pos, idx));
    out += `<mark class="search-hit" style="background:color-mix(in srgb,var(--accent) 28%,transparent);color:inherit;border-radius:2px;padding:0 2px">${escapeHtml(text.slice(idx, idx + query.length))}</mark>`;
    pos = idx + query.length;
  }
  return out;
}

/* Renders repository-scoped file path and code content search results. */
function renderRepoSearchView(_ctx: ViewContext, repo: GitRepo, opts: RepoCodeOptions): string {
  const e = escapeHtml;
  const home = repoHome(repo);
  const base = repoBase(repo);
  const encRef = encodeURIComponent(opts.ref);
  const q = (opts.searchQuery ?? "").trim();
  const qLower = q.toLowerCase();

  const toolbar =
    `<div class="toolbar">` +
    `<form class="joined" method="get" action="${base}/search">` +
    `<input type="search" name="q" value="${e(q)}" placeholder="Search file paths and code in ${e(repo.name)}…" aria-label="Search repository files and code">` +
    `<input type="hidden" name="ref" value="${e(opts.ref)}">` +
    `<button type="submit">${gitIcon("search", 14)}<span>Search</span></button>` +
    `</form>` +
    (q ? `<a class="gbtn sm" href="${base}/search?ref=${encRef}">Clear</a>` : "") +
    `<a class="gbtn sm" href="${home}?ref=${encRef}">${gitIcon("code", 14)}<span>Back to code</span></a>` +
    `</div>`;

  if (!q) {
    const sortedFiles = repo.files.slice().sort((a, b) => a.path.localeCompare(b.path));
    const fileRows = sortedFiles.length
      ? sortedFiles
          .map(
            (f) =>
              `<div class="file-row">` +
              `<a class="file-name" href="${base}/blob/${encRef}/${encPath(f.path)}">${fileIcon(f.path, false)}<span>${e(f.path)}</span></a>` +
              `<span class="file-msg">${e(f.last_commit_msg)}</span>` +
              `<span class="file-age" title="${e(fmtWhen(f.last_commit_at))}">${e(relTime(f.last_commit_at))}</span>` +
              `</div>`,
          )
          .join("")
      : '<div class="gbox-body empty">No files in this repository.</div>';

    return (
      toolbar +
      `<div class="file-box">` +
      `<div class="file-box-head">` +
      `<span class="inline-actions" style="gap:6px">${gitIcon("folder-open", 15)}<span>All files (${sortedFiles.length})</span></span>` +
      `<span class="mute" style="font-size:var(--site-font-tiny)">Enter a query above to search paths and file contents</span>` +
      `</div>` +
      `<div class="file-rows">${fileRows}</div>` +
      `</div>`
    );
  }

  const pathMatches = repo.files
    .filter((f) => f.path.toLowerCase().includes(qLower))
    .sort((a, b) => a.path.localeCompare(b.path));

  const contentMatches: Array<{
    file: RepoFile;
    lang: string;
    total: number;
    matches: Array<{ lineNum: number; text: string }>;
  }> = [];

  for (const f of repo.files.slice().sort((a, b) => a.path.localeCompare(b.path))) {
    const lines = f.content.replaceAll("\r\n", "\n").split("\n");
    const matches: Array<{ lineNum: number; text: string }> = [];
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i]!;
      if (text.toLowerCase().includes(qLower)) {
        total++;
        if (matches.length < 5) matches.push({ lineNum: i + 1, text });
      }
    }
    if (matches.length) {
      contentMatches.push({ file: f, lang: detectLanguage(f.path), total, matches });
    }
  }

  const totalLineHits = contentMatches.reduce((sum, item) => sum + item.total, 0);
  const summary =
    `<div class="search-summary mute" style="margin-bottom:var(--s3);font-size:var(--site-font-small)">` +
    `Found <b>${pathMatches.length}</b> file path${pathMatches.length === 1 ? "" : "s"} and ` +
    `<b>${totalLineHits}</b> matching line${totalLineHits === 1 ? "" : "s"} across ` +
    `<b>${contentMatches.length}</b> file${contentMatches.length === 1 ? "" : "s"} for <code>${e(q)}</code>.` +
    `</div>`;

  if (!pathMatches.length && !contentMatches.length) {
    return (
      toolbar +
      summary +
      `<div class="gbox"><div class="gbox-body empty">No files or code lines matched <code>${e(q)}</code>.</div></div>`
    );
  }

  const pathBox = pathMatches.length
    ? `<div class="gbox" style="margin-bottom:var(--s4)">` +
      `<div class="gbox-head"><span class="inline-actions" style="gap:6px">${gitIcon("file", 15)}<span>Matching file paths (${pathMatches.length})</span></span></div>` +
      `<div class="file-rows">` +
      pathMatches
        .map(
          (f) =>
            `<div class="file-row">` +
            `<a class="file-name" href="${base}/blob/${encRef}/${encPath(f.path)}">${fileIcon(f.path, false)}<span>${highlightMatch(f.path, q)}</span></a>` +
            `<span class="file-msg">${e(f.last_commit_msg)}</span>` +
            `<span class="file-age" title="${e(fmtWhen(f.last_commit_at))}">${e(relTime(f.last_commit_at))}</span>` +
            `</div>`,
        )
        .join("") +
      `</div></div>`
    : "";

  const contentCards = contentMatches
    .map((item) => {
      const blobHref = `${base}/blob/${encRef}/${encPath(item.file.path)}`;
      const trs = item.matches
        .map(
          (m) =>
            `<tr class="search-match-row">` +
            `<td class="ln"><a href="${blobHref}#L${m.lineNum}">${m.lineNum}</a></td>` +
            `<td class="src">${highlightMatch(m.text, q)}</td>` +
            `</tr>`,
        )
        .join("");
      const moreNotice =
        item.total > item.matches.length
          ? `<div class="search-more" style="padding:7px 12px;border-top:1px solid var(--line);font-size:var(--site-font-tiny)"><a href="${blobHref}">+${item.total - item.matches.length} more match${item.total - item.matches.length === 1 ? "" : "es"} in ${e(item.file.path)}</a></div>`
          : "";
      return (
        `<div class="code-wrap search-result-card" style="margin-bottom:var(--s3)">` +
        `<div class="code-head">` +
        `<span class="inline-actions" style="gap:7px">${fileIcon(item.file.path, false)}<a class="row-link mono" href="${blobHref}">${highlightMatch(item.file.path, q)}</a>${item.lang ? `<span class="tab-count code-lang">${e(item.lang)}</span>` : ""}</span>` +
        `<span class="mute" style="font-size:var(--site-font-tiny)">${item.total} match${item.total === 1 ? "" : "es"}</span>` +
        `</div>` +
        `<div class="code-scroll"><table class="code-table"><tbody>${trs}</tbody></table></div>` +
        moreNotice +
        `</div>`
      );
    })
    .join("");

  return toolbar + summary + pathBox + contentCards;
}

function renderCommitsListView(ctx: ViewContext, repo: GitRepo, ref: string): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const encRef = encodeURIComponent(ref);
  const byBranch = repo.commits.filter((c) => c.branch === ref);
  const scope = queryParam(ctx.here, "all") === "1" ? "all" : "branch";
  const baseCommits = scope === "all" ? repo.commits : byBranch.length ? byBranch : repo.commits;
  const commitQuery = queryParam(ctx.here, "q");
  const qLower = commitQuery.toLowerCase();
  const commits = commitQuery
    ? baseCommits.filter(
        (c) =>
          c.message.toLowerCase().includes(qLower) ||
          c.author.toLowerCase().includes(qLower) ||
          c.sha.toLowerCase().includes(qLower),
      )
    : baseCommits;

  const topBar =
    `<div class="code-toolbar repo-actionbar">` +
    `<div class="code-toolbar-left">` +
    repoRefPicker(repo, ref, (r) => `${base}/commits/${encodeURIComponent(r)}`) +
    `<a class="gbtn sm" href="${base}/compare">${gitIcon("branch", 14)}<span>Commit Graph</span></a>` +
    `</div>` +
    `</div>`;

  const searchRow =
    `<div class="gbox-body" style="padding:10px 14px;border-bottom:1px solid var(--line)">` +
    `<div class="toolbar" style="margin:0">` +
    `<form class="joined" method="get" action="${base}/commits/${encRef}">` +
    `<input type="search" name="q" value="${e(commitQuery)}" placeholder="Search commits..." aria-label="Search commits">` +
    `<select name="all" aria-label="Commit search scope" onchange="this.form.submit()">` +
    `<option value=""${scope === "branch" ? " selected" : ""}>This Branch</option>` +
    `<option value="1"${scope === "all" ? " selected" : ""}>All Branches</option>` +
    `</select>` +
    `<button type="submit" class="ghost" aria-label="Search commits">${gitIcon("search", 14)}</button>` +
    `</form>` +
    (commitQuery ? `<a class="gbtn sm" href="${base}/commits/${encRef}">Clear</a>` : "") +
    `</div>` +
    `</div>`;

  const tableHtml = commits.length
    ? `<div class="gbox-body flush" style="overflow-x:auto"><table class="commits-table">` +
      `<thead><tr><th class="col-author">Author</th><th class="col-sha">SHA1</th><th class="col-msg">Message</th><th class="col-date">Date</th></tr></thead>` +
      `<tbody>` +
      commits
        .map((c, idx) => {
          const shaId = `csha-${idx}`;
          const commitHref = `${base}/commit/${encodeURIComponent(c.sha)}`;
          const matchingTags = idx === 0 && repo.tags.length ? [repo.tags[0]!] : [];
          const refBadges = matchingTags
            .map((t) => `<a class="commit-tag-badge" href="${base}/releases">${gitIcon("tag", 11)}<span>${e(t)}</span></a>`)
            .join(" ");
          return (
            `<tr>` +
            `<td class="col-author"><span class="inline-actions" style="gap:7px">${miniAvatar(c.author)}<a class="row-link" href="/u/${encodeURIComponent(c.author)}">${e(c.author)}</a></span></td>` +
            `<td class="col-sha"><a class="commit-sha" href="${commitHref}"><span id="${shaId}">${e(c.sha.slice(0, 10))}</span></a></td>` +
            `<td class="col-msg"><a class="commit-msg-link" href="${commitHref}">${e(c.message)}</a>${refBadges ? ` ${refBadges}` : ""}</td>` +
            `<td class="col-date"><span class="inline-actions" style="gap:6px;justify-content:flex-end">` +
            `<span title="${e(fmtWhen(c.date))}">${e(relTime(c.date))}</span>` +
            `<button type="button" class="blob-icon-btn" title="Copy SHA" data-copy="${shaId}" data-copy-text="${e(c.sha)}">${gitIcon("copy", 13)}</button>` +
            `<a class="blob-icon-btn" href="${base}/src/${encodeURIComponent(c.branch)}" title="Browse code">${gitIcon("code", 13)}</a>` +
            `</span></td>` +
            `</tr>`
          );
        })
        .join("") +
      `</tbody></table></div>`
    : '<div class="gbox-body empty">No commits found matching this filter.</div>';

  return (
    `<div class="repo-main">` +
    repoStatsBar(repo, ref, "commits") +
    topBar +
    `<div class="gbox">` +
    `<div class="gbox-head"><span>${commits.length} Commits</span></div>` +
    searchRow +
    tableHtml +
    `</div>` +
    `</div>`
  );
}

function renderCommitDetailView(
  ctx: ViewContext,
  repo: GitRepo,
  ref: string,
  commit: GitCommit,
  optsStyle?: "unified" | "split",
): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const diffStyle: "unified" | "split" =
    optsStyle ?? (queryParam(ctx.here, "style") === "split" ? "split" : "unified");
  const commitUrl = `${base}/commit/${encodeURIComponent(commit.sha)}`;
  const renderDiff = diffStyle === "split" ? renderSplitDiff : renderUnifiedDiff;
  const totalChanges = Math.max(1, commit.additions + commit.deletions);
  const addPct = Math.round((commit.additions / totalChanges) * 100);

  const header =
    `<div class="gbox" style="margin-bottom:var(--s3)">` +
    `<div class="gbox-head">` +
    `<span style="font-size:15px;font-weight:600">${e(commit.message)}</span>` +
    `<a class="gbtn sm" href="${base}/src/${encodeURIComponent(commit.branch || ref)}">Browse Source</a>` +
    `</div>` +
    `<div class="gbox-row">` +
    `<span class="inline-actions" style="gap:7px">` +
    miniAvatar(commit.author) +
    `<a class="row-link" href="/u/${encodeURIComponent(commit.author)}">${e(commit.author)}</a>` +
    `<span class="mute">committed <span title="${e(fmtWhen(commit.date))}">${e(relTime(commit.date))}</span></span>` +
    `</span>` +
    `<span class="inline-actions" style="gap:6px">` +
    `<span class="mute">commit</span>` +
    `<span class="commit-sha">${e(commit.sha.slice(0, 10))}</span>` +
    `<button type="button" class="blob-icon-btn" data-copy-text="${e(commit.sha)}" title="Copy full SHA ${e(commit.sha)}">${gitIcon("copy", 13)}</button>` +
    `</span>` +
    `</div>` +
    `<div class="gbox-row">` +
    `<span style="font-size:var(--site-font-small)"><b>${commit.files_changed} file${commit.files_changed === 1 ? "" : "s"} changed</b></span>` +
    `<span class="inline-actions" style="gap:8px;font-size:var(--site-font-small)">` +
    `<span class="diff-stat-add">+${commit.additions}</span>` +
    `<span class="diff-stat-del">-${commit.deletions}</span>` +
    `<span class="diffstat-bar"><i class="add" style="width:${addPct}%"></i><i class="del" style="width:${100 - addPct}%"></i></span>` +
    `</span>` +
    `</div>` +
    `</div>`;

  const sections = commit.diff ? splitPatchFiles(commit.diff) : [];

  const diffToolbar =
    `<div class="code-toolbar" style="margin-bottom:var(--s3)">` +
    `<span class="blob-icon-btn" title="Changed files">${gitIcon("sidebar", 15)}</span>` +
    renderDiffStyleSwitcher(`${commitUrl}?style=unified`, `${commitUrl}?style=split`, diffStyle) +
    `</div>`;

  if (!sections.length) {
    return header + diffToolbar + `<div class="gbox"><div class="gbox-body empty">No diff content available.</div></div>`;
  }

  const fileListSide =
    `<aside class="tree-sidebar" aria-label="Changed files">` +
    `<input type="search" class="tree-filter" placeholder="Filter Files..." aria-label="Filter changed files">` +
    `<ul class="tree-list">` +
    sections
      .map((sec, idx) => {
        const p = sec.path || commit.sha.slice(0, 10);
        const name = p.split("/").pop() ?? p;
        return (
          `<li><a class="tree-file diff-side-file" data-tree-path="${e(p)}" href="#diff-${idx}">` +
          `${fileIcon(name, false)}<span>${e(p)}</span><span class="diff-mod-dot" title="Modified"></span>` +
          `</a></li>`
        );
      })
      .join("") +
    `</ul>` +
    `<div class="tree-empty" hidden>No matching files.</div>` +
    `</aside>`;

  const diffsHtml = sections
    .map((sec, idx) => {
      const p = sec.path || commit.sha.slice(0, 10);
      const adds = sec.path ? sec.additions : commit.additions;
      const dels = sec.path ? sec.deletions : commit.deletions;
      const tot = Math.max(1, adds + dels);
      const aPct = Math.round((adds / tot) * 100);
      return (
        `<details class="diff-card" id="diff-${idx}" open>` +
        `<summary class="diff-head">` +
        `<span class="inline-actions" style="gap:6px">` +
        `${gitIcon("chevron-right", 13, "diff-chev")}` +
        `<span>${e(p)}</span>` +
        `<button type="button" class="blob-icon-btn" data-copy-text="${e(p)}" title="Copy file path">${gitIcon("copy", 13)}</button>` +
        `</span>` +
        `<span class="inline-actions" style="gap:8px">` +
        `<span><span class="diff-stat-add">+${adds}</span> <span class="diff-stat-del">-${dels}</span></span>` +
        `<span class="diffstat-bar"><i class="add" style="width:${aPct}%"></i><i class="del" style="width:${100 - aPct}%"></i></span>` +
        `</span>` +
        `</summary>` +
        renderDiff(sec.patch, sec.path) +
        `</details>`
      );
    })
    .join("");

  return header + diffToolbar + `<div class="repo-tree-layout">${fileListSide}<div class="repo-main">${diffsHtml}</div></div>`;
}

function renderBranchesView(ctx: ViewContext, repo: GitRepo): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const defaultBranch = repo.default_branch || repo.branches[0] || "main";
  const otherBranches = repo.branches.filter((b) => b !== defaultBranch);

  const fromOpts = repo.branches
    .map((b) => `<option value="${e(b)}"${b === defaultBranch ? " selected" : ""}>${e(b)}</option>`)
    .join("");

  const createBranchForm =
    `<form class="stack" method="post" action="${base}/branches/create">${csrfField(ctx.csrfToken)}` +
    `<input type="hidden" name="back" value="${base}/branches">` +
    `<div class="fields">` +
    `<label>branch name</label><input name="name" required pattern="[A-Za-z0-9._/-]{1,100}" placeholder="feat/my-change">` +
    `<label>create from</label><select name="from">${fromOpts}</select>` +
    `</div>` +
    `<div class="actions"><button>Create branch</button></div></form>`;

  const defaultCommit = repo.commits.find((c) => c.branch === defaultBranch) ?? repo.commits[0];
  const defaultProtected = branchProtected(repo, defaultBranch);
  const defaultRow =
    `<div class="gbox-row">` +
    `<div style="flex:1;min-width:0;display:grid;gap:4px">` +
    `<div class="inline-actions" style="gap:6px">` +
    `<a class="branch-name-link" href="${base}/src/${encodeURIComponent(defaultBranch)}">${e(defaultBranch)}</a>` +
    `<button type="button" class="blob-icon-btn" data-copy-text="${e(defaultBranch)}" title="Copy branch name">${gitIcon("copy", 13)}</button>` +
    (defaultProtected ? `<span class="tag-list">${pill("warn", "protected")}</span>` : "") +
    `</div>` +
    (defaultCommit
      ? `<div class="inline-actions mute" style="gap:6px;font-size:var(--site-font-tiny)">` +
        `${gitIcon("commit", 13)}` +
        `<a href="${base}/commit/${encodeURIComponent(defaultCommit.sha)}">${e(defaultCommit.sha.slice(0, 10))}</a>` +
        `<span>· ${e(defaultCommit.message)} · Updated <span title="${e(fmtWhen(defaultCommit.date))}">${e(relTime(defaultCommit.date))}</span></span>` +
        `</div>`
      : `<div class="mute" style="font-size:var(--site-font-tiny)">No commits recorded</div>`) +
    `</div>` +
    `<div class="inline-actions" style="gap:4px">` +
    `<a class="blob-icon-btn" href="${base}/rss" title="RSS feed" aria-label="RSS feed">${gitIcon("rss", 14)}</a>` +
    `<a class="blob-icon-btn" href="${base}/archive/${encodeURIComponent(defaultBranch)}.tar.gz" title="Download archive" aria-label="Download archive">${gitIcon("download", 14)}</a>` +
    `</div>` +
    `</div>`;

  const defaultBox =
    `<div class="gbox">` +
    `<div class="gbox-head"><span>Default Branch</span></div>` +
    defaultRow +
    `</div>`;

  const branchQ = queryParam(ctx.here, "q");
  const filteredOther = branchQ
    ? otherBranches.filter((b) => b.toLowerCase().includes(branchQ.toLowerCase()))
    : otherBranches;

  const branchSearch =
    `<div class="gbox-body" style="padding:10px 14px;border-bottom:1px solid var(--line)">` +
    `<div class="toolbar" style="margin:0">` +
    `<form class="joined" method="get" action="${base}/branches">` +
    `<input type="search" name="q" value="${e(branchQ)}" placeholder="Search branches..." aria-label="Search branches">` +
    `<button type="submit" class="ghost" aria-label="Search branches">${gitIcon("search", 14)}</button>` +
    `</form>` +
    (branchQ ? `<a class="gbtn sm" href="${base}/branches">Clear</a>` : "") +
    `</div>` +
    `</div>`;

  const otherRows = filteredOther.length
    ? filteredOther
        .map((b) => {
          const isProtected = branchProtected(repo, b);
          const commit = repo.commits.find((c) => c.branch === b);
          const compareHref = `${base}/compare?base=${encodeURIComponent(defaultBranch)}&head=${encodeURIComponent(b)}`;
          const deleteForm = ctx.identity.user
            ? `<form class="inline" method="post" action="${base}/branches/${encodeURIComponent(b)}/delete">${csrfField(ctx.csrfToken)}<input type="hidden" name="back" value="${base}/branches"><button class="blob-icon-btn danger" title="Delete branch ${e(b)}" aria-label="Delete branch ${e(b)}">${gitIcon("trash", 14)}</button></form>`
            : "";
          const aheadCount = repo.commits.filter((c) => c.branch === b).length;
          const behindCount = Math.max(0, repo.commits.length - aheadCount);
          return (
            `<div class="gbox-row">` +
            `<div style="flex:1;min-width:0;display:grid;gap:4px">` +
            `<div class="inline-actions" style="gap:6px">` +
            `<a class="branch-name-link" href="${base}/src/${encodeURIComponent(b)}">${e(b)}</a>` +
            `<button type="button" class="blob-icon-btn" data-copy-text="${e(b)}" title="Copy branch name">${gitIcon("copy", 13)}</button>` +
            (isProtected ? `<span class="tag-list">${pill("warn", "protected")}</span>` : "") +
            `</div>` +
            (commit
              ? `<div class="inline-actions mute" style="gap:6px;font-size:var(--site-font-tiny)">` +
                `${gitIcon("commit", 13)}` +
                `<a href="${base}/commit/${encodeURIComponent(commit.sha)}">${e(commit.sha.slice(0, 10))}</a>` +
                `<span>· ${e(commit.message)} · Updated <span title="${e(fmtWhen(commit.date))}">${e(relTime(commit.date))}</span></span>` +
                `</div>`
              : `<div class="mute" style="font-size:var(--site-font-tiny)">No branch-specific commits recorded</div>`) +
            `</div>` +
            `<div class="branch-diverge" title="${behindCount} behind, ${aheadCount} ahead">` +
            `<span class="branch-div-nums"><span>${behindCount}</span><span class="branch-div-sep"></span><span>${aheadCount}</span></span>` +
            `<span class="branch-div-bars"><span class="bar-l"><i style="width:${behindCount ? 100 : 0}%"></i></span><span class="bar-r"><i style="width:${aheadCount ? 100 : 0}%"></i></span></span>` +
            `</div>` +
            `<div class="inline-actions" style="gap:6px">` +
            `<a class="gbtn sm" href="${compareHref}">${gitIcon("pr", 13)}<span>New Patch</span></a>` +
            `<a class="blob-icon-btn" href="${base}/rss" title="RSS feed">${gitIcon("rss", 14)}</a>` +
            `<a class="blob-icon-btn" href="${base}/archive/${encodeURIComponent(b)}.tar.gz" title="Download archive">${gitIcon("download", 14)}</a>` +
            deleteForm +
            `</div>` +
            `</div>`
          );
        })
        .join("")
    : '<div class="gbox-body empty">No other branches.</div>';

  const branchesBox =
    `<div class="gbox">` +
    `<div class="gbox-head">` +
    `<span>Branches</span>` +
    (ctx.identity.user ? gitReveal("Create branch", createBranchForm, { icon: "plus", kind: "ghost" }) : "") +
    `</div>` +
    branchSearch +
    otherRows +
    `</div>`;

  return `<div class="repo-main">${repoStatsBar(repo, defaultBranch, "branches")}${defaultBox}${branchesBox}</div>`;
}

function renderTagsView(ctx: ViewContext, repo: GitRepo): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const tagQ = queryParam(ctx.here, "q");
  const shownTags = tagQ
    ? repo.tags.filter((t) => t.toLowerCase().includes(tagQ.toLowerCase()))
    : repo.tags;

  const topSwitch =
    `<div class="release-switch-bar">` +
    `<div class="seg">` +
    `<a href="${base}/releases">${repo.releases.length} Releases</a>` +
    `<a class="on" href="${base}/tags">${repo.tags.length} Tags</a>` +
    `</div>` +
    `<a class="gbtn sm" href="${base}/rss">${gitIcon("rss", 14)}<span>RSS Feed</span></a>` +
    `</div>`;

  const searchBar =
    `<div class="gbox-body" style="padding:10px 14px;border-bottom:1px solid var(--line)">` +
    `<div class="toolbar" style="margin:0">` +
    `<form class="joined" method="get" action="${base}/tags">` +
    `<input type="search" name="q" value="${e(tagQ)}" placeholder="Search tags..." aria-label="Search tags">` +
    `<button type="submit" class="ghost" aria-label="Search tags">${gitIcon("search", 14)}</button>` +
    `</form>` +
    (tagQ ? `<a class="gbtn sm" href="${base}/tags">Clear</a>` : "") +
    `</div>` +
    `</div>`;

  const rows = shownTags.length
    ? shownTags
        .map((t) => {
          const rel = repo.releases.find((r) => r.tag_name === t);
          const commit = repo.commits[0];
          const when = rel ? relTime(rel.published_at) : commit ? relTime(commit.date) : "—";
          return (
            `<div class="gbox-row">` +
            `<div style="flex:1;min-width:0;display:grid;gap:5px">` +
            `<div class="inline-actions" style="gap:8px">` +
            `<a class="branch-name-link" href="${base}/src/${encodeURIComponent(t)}">${e(t)}</a>` +
            `</div>` +
            `<div class="tag-meta-links">` +
            `<span>${gitIcon("clock", 13)} ${e(when)}</span>` +
            (commit ? `<a href="${base}/commit/${encodeURIComponent(commit.sha)}">${gitIcon("commit", 13)} ${e(commit.sha.slice(0, 10))}</a>` : "") +
            `<a href="${base}/archive/${encodeURIComponent(t)}.zip">${gitIcon("download", 13)} ZIP</a>` +
            `<a href="${base}/archive/${encodeURIComponent(t)}.tar.gz">${gitIcon("download", 13)} TAR.GZ</a>` +
            `</div>` +
            `</div>` +
            `</div>`
          );
        })
        .join("")
    : '<div class="gbox-body empty">No tags found.</div>';

  return (
    `<div class="repo-main">` +
    topSwitch +
    `<div class="gbox">` +
    `<div class="gbox-head"><span>${shownTags.length} Tags</span></div>` +
    searchBar +
    rows +
    `</div>` +
    `</div>`
  );
}

function renderCompareView(
  ctx: ViewContext,
  repo: GitRepo,
  compare: { base: string; head: string },
  optsStyle?: "unified" | "split",
): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const baseRef = compare.base || repo.default_branch;
  const headRef = compare.head || repo.branches.find((b) => b !== baseRef) || repo.default_branch;
  const sameRef = baseRef === headRef;
  const diffStyle: "unified" | "split" =
    optsStyle ?? (queryParam(ctx.here, "style") === "split" ? "split" : "unified");
  const renderDiff = diffStyle === "split" ? renderSplitDiff : renderUnifiedDiff;
  const baseQs = `base=${encodeURIComponent(baseRef)}&head=${encodeURIComponent(headRef)}`;

  const selectorBox =
    `<div class="gbox" style="margin-bottom:var(--s4)">` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px">${gitIcon("compare", 15)}<span>Compare changes</span></span>` +
    `<a class="gbtn sm" href="${base}/branches">${gitIcon("branch", 14)}<span>Branches</span></a>` +
    `</div>` +
    `<div class="gbox-body">` +
    `<div class="inline-actions" style="gap:8px;flex-wrap:wrap">` +
    repoRefPicker(
      repo,
      baseRef,
      (r) => `${base}/compare?base=${encodeURIComponent(r)}&head=${encodeURIComponent(headRef)}&style=${e(diffStyle)}`,
      { prefix: "base:" },
    ) +
    `<span class="mute">←</span>` +
    repoRefPicker(
      repo,
      headRef,
      (r) => `${base}/compare?base=${encodeURIComponent(baseRef)}&head=${encodeURIComponent(r)}&style=${e(diffStyle)}`,
      { prefix: "head:" },
    ) +
    `</div>` +
    `</div>` +
    `</div>`;

  if (sameRef) {
    return (
      selectorBox +
      `<div class="gbox"><div class="gbox-body empty">Base and head both point to <code>${e(baseRef)}</code>. Select a different head branch to compare commits and diffs.</div></div>`
    );
  }

  const headCommits = repo.commits.filter((c) => c.branch === headRef);
  const matchingPatch = repo.patches.find((p) => p.head_branch === headRef && p.base_branch === baseRef);

  const defaultTitle = headCommits[0]?.message ?? `Merge ${headRef} into ${baseRef}`;
  const createPatchBox = ctx.identity.user
    ? `<div class="gbox" style="margin-bottom:var(--s4)">` +
      `<div class="gbox-head">` +
      `<span class="inline-actions" style="gap:6px">${gitIcon("pr", 15)}<span>Create Patch from <code>${e(headRef)}</code> → <code>${e(baseRef)}</code></span></span>` +
      (matchingPatch ? `<a href="${base}/patches/${matchingPatch.number}">Existing patch #${matchingPatch.number}</a>` : "") +
      `</div>` +
      `<div class="gbox-body">` +
      `<form class="stack" method="post" action="${base}/patches/create">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="base_branch" value="${e(baseRef)}">` +
      `<input type="hidden" name="head_branch" value="${e(headRef)}">` +
      `<div class="fields"><label>title</label><input name="title" required value="${e(defaultTitle)}"></div>` +
      `<textarea name="body" placeholder="Describe these changes in Markdown…"></textarea>` +
      `<div class="actions"><button>Create patch</button></div>` +
      `</form>` +
      `</div>` +
      `</div>`
    : "";

  const commitsBox =
    `<div class="gbox" style="margin-bottom:var(--s4)">` +
    `<div class="gbox-head">` +
    `<span class="inline-actions" style="gap:6px">${gitIcon("commit", 15)}<span>Commits (${headCommits.length})</span></span>` +
    `<span class="mute" style="font-size:var(--site-font-tiny)"><code>${e(baseRef)}</code>…<code>${e(headRef)}</code></span>` +
    `</div>` +
    (headCommits.length
      ? headCommits
          .map(
            (c) =>
              `<div class="gbox-row">` +
              `<div><a class="row-link" href="${base}/commit/${encodeURIComponent(c.sha)}">${e(c.message)}</a>` +
              `<div class="mute" style="font-size:var(--site-font-tiny)">by ${e(c.author)} · ${e(relTime(c.date))} · <span class="diff-stat-add">+${c.additions}</span> <span class="diff-stat-del">-${c.deletions}</span></div></div>` +
              `<a class="commit-sha" href="${base}/commit/${encodeURIComponent(c.sha)}">${e(c.sha.slice(0, 7))}</a>` +
              `</div>`,
          )
          .join("")
      : '<div class="gbox-body empty">No unmerged commits recorded directly on this branch.</div>') +
    `</div>`;

  const diffToolbar =
    `<div class="code-toolbar" style="margin-bottom:var(--s3)">` +
    `<span class="mute" style="font-size:var(--site-font-small)">File diffs for <code>${e(baseRef)}</code>…<code>${e(headRef)}</code></span>` +
    renderDiffStyleSwitcher(`${base}/compare?${baseQs}&style=unified`, `${base}/compare?${baseQs}&style=split`, diffStyle) +
    `</div>`;

  let diffsHtml = "";
  if (matchingPatch && matchingPatch.files.length) {
    diffsHtml = matchingPatch.files
      .map(
        (f) =>
          `<details class="diff-card" open>` +
          `<summary class="diff-head">` +
          `<span class="inline-actions" style="gap:6px">${gitIcon("chevron-right", 13, "diff-chev")}<code>${e(f.path)}</code> ${pill("none", f.status)}</span>` +
          `<span><span class="diff-stat-add">+${f.additions}</span> <span class="diff-stat-del">-${f.deletions}</span></span>` +
          `</summary>` +
          renderDiff(f.patch, f.path) +
          `</details>`,
      )
      .join("");
  } else if (headCommits.some((c) => c.diff)) {
    diffsHtml = headCommits
      .filter((c) => c.diff)
      .flatMap((c) => {
        const secs = splitPatchFiles(c.diff);
        if (!secs.length) return [];
        return secs.map((sec) => {
          const heading = sec.path
            ? `<code>${e(sec.path)}</code> <span class="mute">${e(c.sha.slice(0, 7))}</span>`
            : `<code>${e(c.sha.slice(0, 7))}</code> ${e(c.message)}`;
          const adds = sec.path ? sec.additions : c.additions;
          const dels = sec.path ? sec.deletions : c.deletions;
          return (
            `<details class="diff-card" open>` +
            `<summary class="diff-head">` +
            `<span class="inline-actions" style="gap:6px">${gitIcon("chevron-right", 13, "diff-chev")}${heading}</span>` +
            `<span><span class="diff-stat-add">+${adds}</span> <span class="diff-stat-del">-${dels}</span></span>` +
            `</summary>` +
            renderDiff(sec.patch, sec.path) +
            `</details>`
          );
        });
      })
      .join("");
  } else {
    diffsHtml = `<div class="gbox"><div class="gbox-body empty">No file diffs available between <code>${e(baseRef)}</code> and <code>${e(headRef)}</code>.</div></div>`;
  }

  return selectorBox + createPatchBox + commitsBox + diffToolbar + diffsHtml;
}

function repoActivityEvents(snap: GitSnapshot, repo: GitRepo): ActivityEvent[] {
  const fromSnap = (snap.activity ?? []).filter(
    (ev) =>
      ev.repo_owner.toLowerCase() === repo.owner.toLowerCase() &&
      ev.repo_name.toLowerCase() === repo.name.toLowerCase(),
  );
  if (fromSnap.length) {
    return fromSnap.slice().sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  const base = repoBase(repo);
  const derived: ActivityEvent[] = [];
  for (const c of repo.commits) {
    derived.push({
      id: `c-${c.sha.slice(0, 7)}`,
      actor: c.author,
      kind: "push",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `committed to ${c.branch}`,
      detail: `${c.sha.slice(0, 7)} ${c.message}`,
      href: `${base}/commit/${encodeURIComponent(c.sha)}`,
      created_at: c.date,
    });
  }
  for (const i of repo.issues) {
    derived.push({
      id: `i-${i.number}`,
      actor: i.author,
      radicle_did: i.radicle_did,
      kind: "issue",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `${i.state} issue #${i.number}`,
      detail: i.title,
      href: `${base}/issues/${i.number}`,
      created_at: i.updated_at,
    });
  }
  for (const p of repo.patches) {
    derived.push({
      id: `p-${p.number}`,
      actor: p.author,
      radicle_did: p.radicle_did,
      kind: "patch",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `${p.state} patch #${p.number}`,
      detail: p.title,
      href: `${base}/patches/${p.number}`,
      created_at: p.updated_at,
    });
  }
  for (const rel of repo.releases) {
    derived.push({
      id: `r-${rel.id}`,
      actor: rel.author,
      kind: "release",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `published release ${rel.tag_name}`,
      detail: rel.title,
      href: `${base}/releases`,
      created_at: rel.published_at,
    });
  }
  return derived.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function renderActivityPulseView(ctx: ViewContext, _snap: GitSnapshot, repo: GitRepo): string {
  const e = escapeHtml;
  const base = repoBase(repo);
  const sub = queryParam(ctx.here, "tab") || "pulse";
  const openIssues = repo.issues.filter((i) => i.state === "open").length;
  const closedIssues = repo.issues.filter((i) => i.state === "closed").length;
  const activeIssues = openIssues + closedIssues;
  const openPatches = repo.patches.filter((p) => p.state === "open").length;
  const mergedPatches = repo.patches.filter((p) => p.state === "merged").length;
  const activePatches = openPatches + mergedPatches;
  const authors = new Set(repo.commits.map((c) => c.author));
  const totalAdd = repo.commits.reduce((n, c) => n + c.additions, 0);
  const totalDel = repo.commits.reduce((n, c) => n + c.deletions, 0);
  const totalFiles = repo.commits.reduce((n, c) => n + c.files_changed, 0);

  const navHtml =
    `<nav class="settings-menu" aria-label="Activity sections">` +
    `<a class="sm-item${sub === "pulse" ? " active" : ""}" href="${base}/activity">Pulse</a>` +
    `<a class="sm-item${sub === "contributors" ? " active" : ""}" href="${base}/activity?tab=contributors">Contributors</a>` +
    `<a class="sm-item${sub === "frequency" ? " active" : ""}" href="${base}/activity?tab=frequency">Code Frequency</a>` +
    `<a class="sm-item${sub === "commits" ? " active" : ""}" href="${base}/activity?tab=commits">Recent Commits</a>` +
    `</nav>`;

  const byAuthor = new Map<string, { commits: number; adds: number; dels: number }>();
  for (const c of repo.commits) {
    const cur = byAuthor.get(c.author) ?? { commits: 0, adds: 0, dels: 0 };
    cur.commits++;
    cur.adds += c.additions;
    cur.dels += c.deletions;
    byAuthor.set(c.author, cur);
  }
  const topAuthors = [...byAuthor.entries()].sort((a, b) => b[1].commits - a[1].commits);

  let mainHtml = "";
  if (sub === "contributors") {
    const rows = topAuthors
      .map(
        ([author, st]) =>
          `<div class="gbox-row">` +
          `<span class="inline-actions" style="gap:8px">${miniAvatar(author)}<a class="row-link" href="/u/${encodeURIComponent(author)}">${e(author)}</a></span>` +
          `<span class="inline-actions mute" style="gap:12px;font-size:var(--site-font-tiny)">` +
          `<b>${st.commits} commit${st.commits === 1 ? "" : "s"}</b>` +
          `<span class="diff-stat-add">+${st.adds}</span>` +
          `<span class="diff-stat-del">-${st.dels}</span>` +
          `</span>` +
          `</div>`,
      )
      .join("");
    mainHtml =
      `<div class="gbox"><div class="gbox-head"><span>Contributors (${byAuthor.size})</span></div>` +
      (rows || '<div class="gbox-body empty">No contributors recorded.</div>') +
      `</div>`;
  } else if (sub === "frequency") {
    mainHtml =
      `<div class="gbox"><div class="gbox-head"><span>Code Frequency</span></div>` +
      `<div class="gbox-body" style="font-size:var(--site-font-small)">` +
      `<p style="margin:0"><span class="diff-stat-add">+${totalAdd} additions</span> and <span class="diff-stat-del">-${totalDel} deletions</span> across ${repo.commits.length} commits.</p>` +
      `</div></div>`;
  } else if (sub === "commits") {
    const rows = repo.commits
      .map(
        (c) =>
          `<div class="gbox-row">` +
          `<span class="inline-actions" style="gap:8px;min-width:0">${miniAvatar(c.author)}<a class="commit-sha" href="${base}/commit/${encodeURIComponent(c.sha)}">${e(c.sha.slice(0, 10))}</a><a class="row-link" href="${base}/commit/${encodeURIComponent(c.sha)}">${e(c.message)}</a></span>` +
          `<span class="mute nowrap" style="font-size:var(--site-font-tiny)">${e(relTime(c.date))}</span>` +
          `</div>`,
      )
      .join("");
    mainHtml =
      `<div class="gbox"><div class="gbox-head"><span>Recent Commits (${repo.commits.length})</span></div>` +
      (rows || '<div class="gbox-body empty">No recent commits.</div>') +
      `</div>`;
  } else {
    const period = queryParam(ctx.here, "period") || "1w";
    const periodDays: Record<string, { days: number; label: string }> = {
      "1d": { days: 1, label: "1 day" },
      "3d": { days: 3, label: "3 days" },
      "1w": { days: 7, label: "1 week" },
      "1m": { days: 30, label: "1 month" },
    };
    const activePeriod = periodDays[period] ?? periodDays["1w"]!;
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - activePeriod.days * 86_400_000);
    const fmtDate = (d: Date) =>
      d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    const rangeHeading = `${fmtDate(startDate)} - ${fmtDate(endDate)}`;

    const patchPct = activePatches ? Math.round((mergedPatches / activePatches) * 100) : 0;
    const issuePct = activeIssues ? Math.round((closedIssues / activeIssues) * 100) : 0;
    const maxCommits = Math.max(1, ...topAuthors.map(([, st]) => st.commits));
    const authorBarsHtml = topAuthors
      .slice(0, 6)
      .map(([author, st]) => {
        const h = Math.max(24, Math.round((st.commits / maxCommits) * 64));
        return (
          `<div class="pulse-author-bar" title="${e(author)}: ${st.commits} commit(s)">` +
          `<div class="pulse-author-col" style="height:${h}px"><span>${st.commits}</span></div>` +
          miniAvatar(author) +
          `</div>`
        );
      })
      .join("");

    const periodMenu =
      `<details class="branch-pop pulse-period-pop">` +
      `<summary class="pulse-period">Period: <b>${e(activePeriod.label)}</b> ${gitIcon("caret-down", 12)}</summary>` +
      `<div class="branch-menu" style="width:160px;right:0;left:auto">` +
      `<div class="branch-list">` +
      Object.entries(periodDays)
        .map(
          ([k, v]) =>
            `<a class="branch-item${k === period ? " on" : ""}" href="${base}/activity?period=${k}"><span class="branch-check">${k === period ? gitIcon("check", 12) : ""}</span><span>${e(v.label)}</span></a>`,
        )
        .join("") +
      `</div></div></details>`;

    const overviewBox =
      `<div class="pulse-head">` +
      `<h2 class="pulse-range">${e(rangeHeading)}</h2>` +
      periodMenu +
      `</div>` +
      `<div class="gbox">` +
      `<div class="gbox-head"><span>Overview</span></div>` +
      `<div class="pulse-bars">` +
      `<div class="pulse-bar-col"><div class="pulse-bar"><i style="width:${patchPct}%"></i></div><span><b>${activePatches}</b> Active Patches</span></div>` +
      `<div class="pulse-bar-col"><div class="pulse-bar"><i style="width:${issuePct}%"></i></div><span><b>${activeIssues}</b> Active Issues</span></div>` +
      `</div>` +
      `<div class="pulse-stats-4">` +
      `<div class="pulse-stat"><div>${gitIcon("pr-merged", 15)} <b>${mergedPatches}</b></div><span>Merged Patches</span></div>` +
      `<div class="pulse-stat"><div>${gitIcon("pr", 15)} <b>${openPatches}</b></div><span>Proposed Patches</span></div>` +
      `<div class="pulse-stat"><div>${gitIcon("issue-closed", 15)} <b>${closedIssues}</b></div><span>Closed Issues</span></div>` +
      `<div class="pulse-stat"><div>${gitIcon("issue", 15)} <b>${openIssues}</b></div><span>New Issues</span></div>` +
      `</div>` +
      `<div class="pulse-summary-row">` +
      `<p style="margin:0;line-height:1.6">Excluding merges, <b>${authors.size} author${authors.size === 1 ? "" : "s"}</b> ${authors.size === 1 ? "has" : "have"} pushed <b>${repo.commits.length} commit${repo.commits.length === 1 ? "" : "s"}</b> to ${e(repo.default_branch)} across ${repo.branches.length} branch${repo.branches.length === 1 ? "" : "es"}. ` +
      `<b>${totalFiles} file${totalFiles === 1 ? "" : "s"}</b> changed with <span class="diff-stat-add">${totalAdd} additions</span> and <span class="diff-stat-del">${totalDel} deletions</span>.</p>` +
      `<div class="pulse-author-chart">${authorBarsHtml}</div>` +
      `</div>` +
      `</div>`;

    const releasesDivider =
      `<div class="pulse-divider">${gitIcon("tag", 14)}<span>${repo.releases.length} Release${repo.releases.length === 1 ? "" : "s"} published by ${Math.max(1, new Set(repo.releases.map((r) => r.author)).size)} user</span></div>`;

    const releaseRows = repo.releases.length
      ? `<div class="pulse-releases">` +
        repo.releases
          .map(
            (r) =>
              `<div class="pulse-release-row">` +
              `<span class="pulse-pub-badge">Published</span>` +
              `<a class="row-link" href="${base}/releases">${e(r.tag_name)}</a>` +
              `<span class="mute">${e(relTime(r.published_at))}</span>` +
              `</div>`,
          )
          .join("") +
        `</div>`
      : "";

    mainHtml = overviewBox + releasesDivider + releaseRows;
  }

  return `<div class="settings-layout">${navHtml}<div class="settings-content">${mainHtml}</div></div>`;
}

/* Repository Code Browser, Blobs, Blame, Search, Commits, Branches, Tags, Compare, and Activity Pulse. */
export function renderRepoCodePage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  opts: RepoCodeOptions,
): string {
  let body = "";
  if (opts.activityView) {
    body = renderActivityPulseView(ctx, snap, repo);
  } else if (opts.searchQuery !== undefined) {
    body = renderRepoSearchView(ctx, repo, opts);
  } else if (opts.branchesView) {
    body = renderBranchesView(ctx, repo);
  } else if (opts.tagsView) {
    body = renderTagsView(ctx, repo);
  } else if (opts.compare) {
    body = renderCompareView(ctx, repo, opts.compare, opts.diffStyle);
  } else if (opts.commitDetail) {
    body = renderCommitDetailView(ctx, repo, opts.ref, opts.commitDetail, opts.diffStyle);
  } else if (opts.commitsView) {
    body = renderCommitsListView(ctx, repo, opts.ref);
  } else if (opts.blob) {
    body = renderBlobView(ctx, repo, opts, opts.blob);
  } else {
    body = renderTreeHome(ctx, snap, repo, opts);
  }

  const isHome =
    !opts.activityView &&
    opts.searchQuery === undefined &&
    !opts.branchesView &&
    !opts.tagsView &&
    !opts.compare &&
    !opts.commitDetail &&
    !opts.commitsView &&
    !opts.blob &&
    !opts.dirPath &&
    !opts.showTree;
  const activeTab = opts.activityView ? "activity" : opts.tagsView ? "releases" : "code";
  return repoShell(ctx, snap, repo, activeTab, body, { showTitleLinks: isHome });
}
