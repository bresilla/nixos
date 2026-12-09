import gitCss from "../git.css" with { type: "text" };
import {
  dot,
  escapeHtml,
  pill,
  renderPage,
  safeHttpUrl,
  type Identity,
  type NavLink,
  type SiteUiAssets,
  type State,
} from "../../../../lib";
import { detectLanguage, highlightLine } from "../highlight";
import {
  folderHref,
  langColor,
  mirrorWebTarget,
  repoHref,
  rootOwnerOf,
  shortDid,
  shortRid,
  splitNamespace,
  type GitRepo,
  type GitSnapshot,
  type IssuedTokenResult,
  type MirrorLink,
  type MirrorMode,
} from "../types";

export interface ViewContext {
  assets: SiteUiAssets;
  identity: Identity;
  isAdmin: boolean;
  csrfToken: string;
  here: string;
  flash?: string;
  issued?: IssuedTokenResult | null;
}

export type RepoTab = "code" | "issues" | "patches" | "releases" | "wiki" | "activity" | "settings";

export interface SettingsNavItem {
  key: string;
  label: string;
  href: string;
  count?: number | string;
  warn?: boolean;
  active: boolean;
  group?: string;
}

export interface BandTab {
  href: string;
  label: string;
  icon: GitIconName;
  count?: number | string;
  state?: State | "";
  active?: boolean;
}

const GIT_ICON_SHAPES = {
  repo: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  "file-diff":
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M12 10v6M9 18h6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  book: '<path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"/>',
  issue: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>',
  "issue-closed": '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-3"/><path d="M14 4l-2 2 2 2"/>',
  "pr-merged":
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M8.5 7.5C11 10 13 15 15.5 17"/>',
  "pr-closed":
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5v-4M15.5 5.5l5 5M20.5 5.5l-5 5"/>',
  branch: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4.5-6 4.5-12 5"/>',
  commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.2" fill="currentColor" stroke="none"/>',
  release: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  star: '<path d="M12 2.5l2.9 5.88 6.5.94-4.7 4.58 1.11 6.47L12 17.3l-5.81 3.07 1.11-6.47-4.7-4.58 6.5-.94z"/>',
  "star-fill":
    '<path fill="currentColor" d="M12 2.5l2.9 5.88 6.5.94-4.7 4.58 1.11 6.47L12 17.3l-5.81 3.07 1.11-6.47-4.7-4.58 6.5-.94z"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  fork: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M6 8.5v1.5a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V8.5M12 13v2.5"/>',
  compare: '<path d="M7 16V4M4 7l3-3 3 3M17 8v12M14 17l3 3 3-3"/>',
  mirror: '<path d="M4 9h16M16 5l4 4-4 4M20 15H4M8 11l-4 4 4 4"/>',
  radicle:
    '<circle cx="12" cy="4.5" r="2.5" fill="currentColor" stroke="none"/><circle cx="5" cy="18" r="2.5" fill="currentColor" stroke="none"/><circle cx="19" cy="18" r="2.5" fill="currentColor" stroke="none"/><path d="M12 6.8L5.9 16.1M12 6.8l6.1 9.3M7.5 18h9"/>',
  activity: '<path d="M2 12h4l3-7 5 14 3-7h5"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  comment: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  milestone: '<path d="M12 3v3M5 6h12l2.5 3L17 12H5zM12 12v9"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  edit: '<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
  shield: '<path d="M12 3l8 3.5v5.5c0 5-3.4 8.3-8 9.5-4.6-1.2-8-4.5-8-9.5V6.5z"/>',
  webhook: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  org: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20c0-3 3-5 6-5s6 2 6 5M14 15c3 0 8 1 8 5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  pin: '<path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>',
  "chevron-down": '<path d="M6 9l6 6 6-6"/>',
  "chevron-right": '<path d="M9 6l6 6-6 6"/>',
  "caret-down": '<path d="M7 10l5 5 5-5z" fill="currentColor" stroke="none"/>',
  rss: '<path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
  broadcast:
    '<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9.2 9.2 0 0 0 0 13M18.5 5.5a9.2 9.2 0 0 1 0 13"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>',
  external: '<path d="M14 5h5v5M10 14L19 5M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  "file-text": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  "folder-open": '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-1.5 8a2 2 0 0 1-2 1.5H6.5a2 2 0 0 1-2-1.5z"/>',
  filter: '<path d="M4 5h16l-6 7v6l-4 2v-8z"/>',
} as const;

export type GitIconName = keyof typeof GIT_ICON_SHAPES;

/* Renders a crisp, explicitly sized 24x24 stroke icon matching site-ui's aesthetic. */
export function gitIcon(name: GitIconName, size = 16, cls = ""): string {
  const clsAttr = cls ? ` class="${escapeHtml(cls)}"` : "";
  return (
    `<svg${clsAttr} viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" ` +
    `stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GIT_ICON_SHAPES[name]}</svg>`
  );
}

function fileTypeSvg(cls: string, shape: string): string {
  return (
    `<svg viewBox="0 0 24 24" width="16" height="16" class="fi ${cls}" fill="none" stroke="currentColor" ` +
    `stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`
  );
}

/* Renders a 16x16 colored file-type or filled directory icon based on filename. */
export function fileIcon(name: string, isDir = false): string {
  if (isDir) {
    return (
      '<svg viewBox="0 0 24 24" width="16" height="16" class="fi fi-dir" fill="currentColor" aria-hidden="true">' +
      '<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z"/>' +
      "</svg>"
    );
  }
  const base = (name.split("/").pop() ?? name).toLowerCase();
  if (base.endsWith(".rs")) {
    return fileTypeSvg(
      "fi-rs",
      '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
    );
  }
  if (base.endsWith(".nix")) {
    return fileTypeSvg(
      "fi-nix",
      '<path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25l-16.4 9.5M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5M4.5 10.5L7 12l-2.5 1.5M19.5 10.5L17 12l2.5 1.5"/>',
    );
  }
  if (base.endsWith(".lua")) {
    return fileTypeSvg(
      "fi-lua",
      '<circle cx="11" cy="13" r="7"/><circle cx="18.5" cy="5.5" r="2" fill="currentColor" stroke="none"/><circle cx="13.5" cy="10.5" r="1.5" fill="currentColor" stroke="none"/>',
    );
  }
  if (base.endsWith(".lock")) {
    return fileTypeSvg(
      "fi-lock",
      '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
    );
  }
  if (base.endsWith(".toml") || base.endsWith(".json") || base.endsWith(".yml") || base.endsWith(".yaml")) {
    return fileTypeSvg(
      "fi-cfg",
      '<path d="M8 4a2.5 2.5 0 0 0-2.5 2.5v3A2.5 2.5 0 0 1 3 12a2.5 2.5 0 0 1 2.5 2.5v3A2.5 2.5 0 0 0 8 20M16 4a2.5 2.5 0 0 1 2.5 2.5v3A2.5 2.5 0 0 0 21 12a2.5 2.5 0 0 0-2.5 2.5v3A2.5 2.5 0 0 1 16 20"/>',
    );
  }
  if (base.endsWith(".md")) {
    return fileTypeSvg(
      "fi-md",
      '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M8 7h8M8 11h6"/>',
    );
  }
  if (base.endsWith(".sh") || base === ".envrc") {
    return fileTypeSvg(
      "fi-sh",
      '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15l3-3-3-3M12.5 15H17"/>',
    );
  }
  if (base === ".gitignore" || base === ".gitattributes") {
    return fileTypeSvg(
      "fi-git",
      '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4.5-6 4.5-12 5"/>',
    );
  }
  if (base.endsWith(".ts") || base.endsWith(".tsx") || base.endsWith(".js") || base.endsWith(".jsx")) {
    return fileTypeSvg("fi-ts", '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>');
  }
  return fileTypeSvg("fi-file", '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>');
}

/* Renders the 3-segment Commits / Branches / Tags repository stats bar. */
export function repoStatsBar(repo: GitRepo, ref: string, active?: "commits" | "branches" | "tags"): string {
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const encRef = encodeURIComponent(ref);
  return (
    `<div class="repo-stats-bar">` +
    `<a class="repo-stat${active === "commits" ? " on" : ""}" href="${base}/commits/${encRef}">${gitIcon("history", 14)}<b>${repo.commits.length}</b><span>Commits</span></a>` +
    `<a class="repo-stat${active === "branches" ? " on" : ""}" href="${base}/branches">${gitIcon("branch", 14)}<b>${repo.branches.length}</b><span>Branches</span></a>` +
    `<a class="repo-stat${active === "tags" ? " on" : ""}" href="${base}/tags">${gitIcon("tag", 14)}<b>${repo.tags.length}</b><span>Tags</span></a>` +
    `</div>`
  );
}

/* Renders a disclosure drawer using explicit gitIcon sizing. */
export function gitReveal(
  label: string,
  body: string,
  opts: { icon?: GitIconName; kind?: string; open?: boolean } = {},
): string {
  const ico = opts.icon ?? "plus";
  const kind = opts.kind ?? "";
  return (
    `<details class="reveal${kind ? ` ${kind}` : ""}"${opts.open ? " open" : ""}>` +
    `<summary>${gitIcon(ico, 14)}<span>${escapeHtml(label)}</span></summary>` +
    `<div class="panel">${body}</div></details>`
  );
}

/* Renders a compact link button with an explicitly sized gitIcon. */
export function gitBtn(
  href: string,
  label: string,
  ico?: GitIconName,
  opts: { primary?: boolean; ghost?: boolean; danger?: boolean; small?: boolean } = {},
): string {
  const cls =
    "gbtn" +
    (opts.primary ? " primary" : opts.danger ? " danger" : opts.ghost ? " ghost" : "") +
    (opts.small ? " sm" : "");
  return `<a class="${cls}" href="${escapeHtml(href)}">${ico ? gitIcon(ico, 14) : ""}<span>${escapeHtml(label)}</span></a>`;
}

/* Renders native site-ui .tabs links with explicit gitIcon sizing. */
export function gitTabs(items: readonly BandTab[], ariaLabel = "Page tabs"): string {
  if (!items.length) return "";
  const out = items
    .map((t) => {
      const badge =
        t.count !== undefined && t.count !== ""
          ? `<span class="count${t.state ? ` ${t.state}` : ""}">${escapeHtml(String(t.count))}</span>`
          : "";
      return (
        `<a href="${escapeHtml(t.href)}"${t.active ? ' class="on" aria-current="page"' : ""}>` +
        `${gitIcon(t.icon, 15)}<span class="label">${escapeHtml(t.label)}</span>${badge}</a>`
      );
    })
    .join("");
  return `<nav class="tabs" aria-label="${escapeHtml(ariaLabel)}">${out}</nav>`;
}

/* Renders an edge-to-edge full-bleed site-ui .band header with optional title, summary, and tabs. */
export function pageBand(opts: {
  title?: string;
  titleHtml?: string;
  icon?: GitIconName;
  small?: string;
  summaryHtml?: string;
  tabs?: readonly BandTab[];
  extraClass?: string;
  tabAriaLabel?: string;
}): string {
  const e = escapeHtml;
  const headHtml =
    opts.title || opts.titleHtml || opts.summaryHtml
      ? `<div class="head">` +
        `<div class="title">${opts.icon ? gitIcon(opts.icon, 19) : ""}${opts.titleHtml ?? (opts.title ? `<strong>${e(opts.title)}</strong>` : "")}${opts.small ? ` <small>${e(opts.small)}</small>` : ""}</div>` +
        (opts.summaryHtml ? `<div class="summary">${opts.summaryHtml}</div>` : "") +
        `</div>`
      : "";
  const tabsHtml = opts.tabs?.length ? gitTabs(opts.tabs, opts.tabAriaLabel ?? "Section navigation") : "";
  const cls = opts.extraClass ? `band ${opts.extraClass}` : "band";
  return `<div class="${cls}">${headHtml}${tabsHtml}</div>`;
}

/* Renders the shared edge-to-edge Explore/Orgs/Mirrors/Radicle band. */
export function exploreBand(
  snap: GitSnapshot,
  repos: readonly GitRepo[],
  active: "repos" | "orgs" | "mirrors" | "radicle",
  summaryHtml?: string,
): string {
  const totalMirrors = repos.reduce((n, r) => n + r.mirror_links.length, 0);
  const diverged = repos.some((r) =>
    r.mirror_links.some((m) => m.status === "diverged" || m.status === "hostkey" || m.status === "unreachable"),
  );
  const radPublished = repos.filter((r) => r.radicle.published).length;

  const centered = active === "repos" || active === "orgs";
  const meta: Record<typeof active, { title: string; icon: GitIconName }> = {
    repos: { title: "Explore", icon: "repo" },
    orgs: { title: "Organizations", icon: "org" },
    mirrors: { title: "Two-Way Mirrors", icon: "mirror" },
    radicle: { title: "Radicle P2P", icon: "radicle" },
  };

  const tabs: BandTab[] = centered
    ? [
        { href: "/explore/repos", label: "Repositories", icon: "repo", active: active === "repos" },
        { href: "/orgs", label: "Organizations", icon: "org", active: active === "orgs" },
      ]
    : [
        {
          href: "/-/mirrors",
          label: "Mirrors",
          icon: "mirror",
          count: totalMirrors,
          state: diverged ? "warn" : "",
          active: active === "mirrors",
        },
        {
          href: "/-/radicle",
          label: "Radicle",
          icon: "radicle",
          count: radPublished,
          active: active === "radicle",
        },
      ];

  return pageBand({
    title: centered ? undefined : meta[active].title,
    icon: centered ? undefined : meta[active].icon,
    summaryHtml: centered ? undefined : summaryHtml,
    extraClass: centered ? "band-center" : undefined,
    tabs,
  });
}

const MIRROR_ARROWS: Record<MirrorMode, string> = {
  push: "↗",
  pull: "↙",
  "two-way": "↔",
};

const MIRROR_MODES: Record<MirrorMode, string> = {
  push: "Pushed to",
  pull: "Pulled from",
  "two-way": "Kept in sync with",
};

const CLIENT_SCRIPT = `(() => {
const boot = () => {
  for (const box of document.querySelectorAll(".sidebar-section[data-section]")) {
    const head = box.querySelector(":scope > .sidebar-toggle");
    if (!head) continue;
    const name = box.dataset.section;
    const set = (o) => box.classList.toggle("sidebar-closed", !o);
    try {
      const saved = localStorage.getItem("sidebar-" + name);
      if (saved) set(saved === "open");
    } catch {}
    head.addEventListener("click", (e) => {
      if (e.target.closest("a,button")) return;
      const o = box.classList.contains("sidebar-closed");
      set(o);
      try { localStorage.setItem("sidebar-" + name, o ? "open" : "closed"); } catch {}
    });
  }

  for (const pop of document.querySelectorAll(".clone-pop")) {
    const tabs = [...pop.querySelectorAll(".clone-tab")];
    const input = pop.querySelector(".clone-input");
    const copyBtn = pop.querySelector(".clone-copy-btn");
    const hint = pop.querySelector(".clone-hint");
    const radExtra = pop.querySelector(".clone-rad-extra");
    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        for (const t of tabs) {
          t.classList.toggle("active", t === tab);
          t.setAttribute("aria-selected", t === tab ? "true" : "false");
        }
        const val = tab.dataset.cloneUrl || "";
        if (input) input.value = val;
        if (copyBtn) copyBtn.dataset.copyText = val;
        if (hint) hint.textContent = tab.dataset.cloneHint || "";
        if (radExtra) radExtra.hidden = tab.dataset.cloneKind !== "radicle";
      });
    }
  }

  for (const pop of document.querySelectorAll(".branch-pop")) {
    const filterInput = pop.querySelector(".branch-filter");
    const tabs = [...pop.querySelectorAll(".branch-tab")];
    const panes = [...pop.querySelectorAll("[data-branch-pane]")];
    const empty = pop.querySelector(".branch-empty");
    let activePane = pop.dataset.activePane || "branches";

    const refresh = () => {
      const q = filterInput ? filterInput.value.trim().toLowerCase() : "";
      let visible = 0;
      for (const pane of panes) {
        const isCurrent = pane.dataset.branchPane === activePane;
        pane.hidden = !isCurrent;
        if (!isCurrent) continue;
        for (const item of pane.querySelectorAll(".branch-item")) {
          const name = (item.dataset.refName || "").toLowerCase();
          const show = !q || name.includes(q);
          item.hidden = !show;
          if (show) visible++;
        }
      }
      if (empty) empty.hidden = visible > 0;
    };

    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        activePane = tab.dataset.branchTab || "branches";
        for (const t of tabs) t.classList.toggle("on", t === tab);
        refresh();
      });
    }
    if (filterInput) filterInput.addEventListener("input", refresh);
    pop.addEventListener("toggle", () => {
      if (pop.open) {
        for (const other of document.querySelectorAll(".branch-pop[open], .clone-pop[open], .addfile-pop[open]")) {
          if (other !== pop) other.removeAttribute("open");
        }
        refresh();
        if (filterInput) {
          filterInput.value = "";
          refresh();
          filterInput.focus();
        }
      }
    });
  }

  for (const box of document.querySelectorAll(".goto-file-box")) {
    const input = box.querySelector(".goto-file-input");
    const menu = box.querySelector(".goto-file-menu");
    const items = [...box.querySelectorAll(".goto-file-item")];
    const empty = box.querySelector(".goto-file-empty");
    const searchLink = box.querySelector(".goto-file-search-link");
    const searchBase = box.dataset.searchBase || "";
    if (!input || !menu) continue;
    let activeIdx = -1;

    const visibleItems = () => items.filter((it) => !it.hidden);
    const setActive = (idx) => {
      const list = visibleItems();
      for (const it of items) it.classList.remove("on");
      if (!list.length) {
        activeIdx = -1;
        return;
      }
      activeIdx = ((idx % list.length) + list.length) % list.length;
      list[activeIdx].classList.add("on");
      list[activeIdx].scrollIntoView({ block: "nearest" });
    };
    const filterList = () => {
      const q = input.value.trim().toLowerCase();
      let shown = 0;
      for (const it of items) {
        const p = (it.dataset.filePath || "").toLowerCase();
        const match = !q || p.includes(q);
        it.hidden = !match;
        if (match) shown++;
      }
      if (empty) empty.hidden = shown > 0;
      if (searchLink && searchBase) {
        searchLink.href = q ? searchBase + "?q=" + encodeURIComponent(input.value.trim()) : searchBase;
      }
      setActive(shown > 0 ? 0 : -1);
    };
    const openMenu = () => {
      filterList();
      menu.hidden = false;
    };
    const closeMenu = () => {
      menu.hidden = true;
      activeIdx = -1;
    };
    input.addEventListener("focus", openMenu);
    input.addEventListener("input", openMenu);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeMenu();
        input.blur();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (menu.hidden) openMenu();
        else setActive(activeIdx + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (menu.hidden) openMenu();
        else setActive(activeIdx - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const list = visibleItems();
        if (activeIdx >= 0 && list[activeIdx]) {
          location.href = list[activeIdx].href;
        } else if (searchBase) {
          const q = input.value.trim();
          location.href = q ? searchBase + "?q=" + encodeURIComponent(q) : searchBase;
        }
      }
    });
  }

  for (const acct of document.querySelectorAll("details.site-account")) {
    acct.addEventListener("toggle", () => {
      if (!acct.open) return;
      for (const other of document.querySelectorAll("details.site-account[open], .branch-pop[open], .clone-pop[open], .addfile-pop[open]")) {
        if (other !== acct) other.removeAttribute("open");
      }
    });
  }

  document.addEventListener("click", (e) => {
    for (const pop of document.querySelectorAll("details.site-account[open], .clone-pop[open], .branch-pop[open], .addfile-pop[open]")) {
      if (!pop.contains(e.target)) pop.removeAttribute("open");
    }
    for (const box of document.querySelectorAll(".goto-file-box")) {
      const menu = box.querySelector(".goto-file-menu");
      if (menu && !menu.hidden && !box.contains(e.target)) menu.hidden = true;
    }
    const btn = e.target.closest("[data-copy-text]");
    if (!btn) return;
    const text = btn.dataset.copyText || "";
    if (!text) return;
    const mark = () => {
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(mark).catch(() => {});
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      for (const pop of document.querySelectorAll("details.site-account[open], .clone-pop[open], .branch-pop[open], .addfile-pop[open]")) {
        pop.removeAttribute("open");
      }
      for (const menu of document.querySelectorAll(".goto-file-menu")) menu.hidden = true;
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target;
    if (el && (el.closest("input,textarea,select") || el.isContentEditable)) return;
    if (e.key === "s" || e.key === "S") {
      const searchInput = document.querySelector(".side-search input");
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
    } else if (e.key === "t" || e.key === "T") {
      const gotoInput = document.querySelector("[data-goto-file]");
      if (gotoInput) {
        e.preventDefault();
        if (gotoInput.tagName === "INPUT") {
          gotoInput.focus();
          gotoInput.select();
        } else {
          gotoInput.click();
        }
      }
    }
  });

  const filter = document.querySelector(".repo-book-filter");
  if (filter) {
    const navId = filter.getAttribute("aria-controls");
    const nav = navId ? document.getElementById(navId) : null;
    if (nav) {
      const rows = [...nav.querySelectorAll("[data-book-title]")];
      const originalOpen = new Map([...nav.querySelectorAll("details")].map((item) => [item, item.open]));
      const empty = nav.querySelector(".repo-book-empty");
      filter.hidden = false;
      filter.addEventListener("input", () => {
        const query = filter.value.trim().toLocaleLowerCase();
        const visible = new Set();
        for (const row of rows) {
          if (!query || !(row.dataset.bookTitle || "").toLocaleLowerCase().includes(query)) continue;
          for (let item = row.closest("li"); item; item = item.parentElement ? item.parentElement.closest("li") : null) {
            visible.add(item);
          }
        }
        for (const row of rows) {
          const li = row.closest("li");
          if (li) li.hidden = Boolean(query) && !visible.has(li);
        }
        for (const item of nav.querySelectorAll(".repo-book-divider")) item.hidden = Boolean(query);
        for (const [item, wasOpen] of originalOpen) item.open = query ? visible.has(item.closest("li")) : wasOpen;
        if (empty) empty.hidden = !query || visible.size > 0;
      });
    }
  }

  for (const treeFilter of document.querySelectorAll(".tree-filter")) {
    const scope = treeFilter.closest(".tree-sidebar") || document;
    const files = [...scope.querySelectorAll(".tree-file[data-tree-path]")];
    const dirs = [...scope.querySelectorAll("details.tree-dir")];
    const originalOpen = new Map(dirs.map((d) => [d, d.open]));
    const empty = scope.querySelector(".tree-empty");
    treeFilter.addEventListener("input", () => {
      const query = treeFilter.value.trim().toLocaleLowerCase();
      const visibleDirs = new Set();
      let matchedCount = 0;
      for (const file of files) {
        const path = (file.dataset.treePath || "").toLocaleLowerCase();
        const match = !query || path.includes(query);
        file.hidden = !match;
        if (match) {
          matchedCount++;
          for (let d = file.closest("details.tree-dir"); d; d = d.parentElement ? d.parentElement.closest("details.tree-dir") : null) {
            visibleDirs.add(d);
          }
        }
      }
      for (const [dir, wasOpen] of originalOpen) {
        dir.hidden = Boolean(query) && !visibleDirs.has(dir);
        dir.open = query ? visibleDirs.has(dir) : wasOpen;
      }
      if (empty) empty.hidden = !query || matchedCount > 0;
    });
  }

  for (const treeFilter of document.querySelectorAll(".ns-tree-filter")) {
    const scope = treeFilter.closest(".ns-tree-panel") || document;
    const rows = [...scope.querySelectorAll("[data-ns-path]")];
    const dirs = [...scope.querySelectorAll("details.ns-tree-dir")];
    const originalOpen = new Map(dirs.map((d) => [d, d.open]));
    const empty = scope.querySelector(".ns-tree-no-match");
    treeFilter.addEventListener("input", () => {
      const q = treeFilter.value.trim().toLocaleLowerCase();
      const visibleDirs = new Set();
      let matched = 0;
      for (const row of rows) {
        const p = (row.dataset.nsPath || "").toLocaleLowerCase();
        const hit = !q || p.includes(q);
        row.hidden = !hit;
        if (hit) {
          matched++;
          for (let d = row.closest("details.ns-tree-dir"); d; d = d.parentElement ? d.parentElement.closest("details.ns-tree-dir") : null) {
            visibleDirs.add(d);
          }
        }
      }
      for (const [dir, wasOpen] of originalOpen) {
        const selfHit = !q || (dir.dataset.nsDir || "").toLocaleLowerCase().includes(q);
        const keep = !q || selfHit || visibleDirs.has(dir);
        dir.hidden = !keep;
        dir.open = q ? visibleDirs.has(dir) || selfHit : wasOpen;
      }
      if (empty) empty.hidden = !q || matched > 0;
    });
  }

  for (const btn of document.querySelectorAll("[data-open-drawer]")) {
    btn.addEventListener("click", () => {
      const target = document.getElementById(btn.dataset.openDrawer || "");
      const pop = btn.closest("details");
      if (pop) pop.removeAttribute("open");
      if (target) {
        target.hidden = false;
        const inp = target.querySelector("input[name='path'], input:not([type='hidden'])");
        if (inp) inp.focus();
      }
    });
  }
  for (const closeBtn of document.querySelectorAll("[data-close-drawer]")) {
    closeBtn.addEventListener("click", () => {
      const target = document.getElementById(closeBtn.dataset.closeDrawer || "");
      if (target) target.hidden = true;
    });
  }
};
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
})();`;

function navFor(user: string | null): NavLink[] {
  if (!user) {
    return [["explore", "/explore/repos", "Explore"]];
  }
  return [
    ["dash", "/", "Dashboard"],
    ["issues", "/issues", "Issues"],
    ["pulls", "/pulls", "Patches"],
    ["explore", "/explore/repos", "Explore"],
  ];
}

function accountCreateMenu(): string {
  return (
    `<details class="site-account nav-create">` +
    `<summary aria-label="Create new" title="Create…">${gitIcon("plus", 16)}</summary>` +
    `<div>` +
    `<a class="item" href="/explore/repos?new=1">${gitIcon("repo", 14)}<span>New Repository</span></a>` +
    `<a class="item" href="/orgs?new=1">${gitIcon("org", 14)}<span>New Organization</span></a>` +
    `</div>` +
    `</details>`
  );
}

function accountUserMenu(user: string, isAdmin: boolean): string {
  const encUser = encodeURIComponent(user);
  return (
    `<hr class="acct-sep">` +
    `<a class="item" href="/u/${encUser}">${gitIcon("user", 14)}<span>Your Profile</span></a>` +
    `<a class="item" href="/u/${encUser}?tab=stars">${gitIcon("star", 14)}<span>Your Starred</span></a>` +
    `<a class="item" href="/-/settings">${gitIcon("settings", 14)}<span>Settings</span></a>` +
    (isAdmin
      ? `<a class="item" href="/-/admin">${gitIcon("shield", 14)}<span>Site Administration</span></a>`
      : "") +
    `<hr class="acct-sep">`
  );
}

function radicleExplorerUrl(rid: string): string {
  return `https://app.radicle.xyz/nodes/iris.radicle.xyz/${encodeURIComponent(rid)}`;
}

/* Renders a hidden CSRF input field. */
export function csrfField(token: string): string {
  return `<input type="hidden" name="csrf" value="${escapeHtml(token)}">`;
}

/* Renders a monospace command block with clipboard copy button. */
export function copyBlock(_assets: SiteUiAssets, id: string, code: string): string {
  return (
    `<div class="cmd">` +
    `<button type="button" class="iconbtn" title="Copy" data-copy="${escapeHtml(id)}" data-copy-text="${escapeHtml(code)}">${gitIcon("copy", 15)}</button>` +
    `<pre id="${escapeHtml(id)}">${escapeHtml(code)}</pre>` +
    `</div>`
  );
}

/* Formats an ISO timestamp as YYYY-MM-DD HH:MM. */
export function fmtWhen(iso: string | null): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "—";
}

/* Formats an ISO timestamp as a concise relative age or calendar date. */
export function relTime(iso: string | null): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return fmtWhen(iso);
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return iso.slice(0, 10);
}

/* Renders a status pill summarizing a mirror link's direction and health. */
export function mirrorBadge(m: MirrorLink): string {
  const arrow = MIRROR_ARROWS[m.mode] ?? "↗";
  if (m.status === "diverged") return pill("warn", `${arrow} ${m.mode} · diverged`);
  if (m.status === "ahead") return pill("warn", `${arrow} ${m.mode} · ahead`);
  if (m.status === "hostkey" || m.status === "unreachable") return pill("fail", `${arrow} ${m.mode} · ${m.status}`);
  if (m.status === "ok") return pill("ok", `${arrow} ${m.mode}`);
  return pill("none", `${arrow} ${m.mode} · pending`);
}

/* Renders a proportional language bar and optional dot legend. */
export function langBar(languages: Record<string, number>, withLegend = false): string {
  const entries = Object.entries(languages).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "";
  const segs = entries
    .map(([lang, pct]) => `<i style="width:${pct}%;background:${langColor(lang)}" title="${escapeHtml(lang)} ${pct}%"></i>`)
    .join("");
  const legend = withLegend
    ? `<div class="lang-legend">${entries
        .map(
          ([lang, pct]) =>
            `<span><i class="lang-dot" style="background:${langColor(lang)}"></i><b>${escapeHtml(lang)}</b> ${pct.toFixed(1)}%</span>`,
        )
        .join("")}</div>`
    : "";
  return `<div class="lang-bar">${segs}</div>${legend}`;
}

/* Renders unified diff text as a numbered, syntax-highlighted table. */
export function renderUnifiedDiff(patchText: string, filePath?: string): string {
  const lines = patchText.replaceAll("\r\n", "\n").split("\n");
  let lang = detectLanguage(filePath ?? "");
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  const rows = lines.map((line) => {
    if (line.startsWith("+++ b/")) {
      lang = detectLanguage(line.slice(6).trim());
    }
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      return `<tr class="diff-hunk"><td class="diff-ln">…</td><td class="diff-ln">…</td><td class="diff-code">${escapeHtml(line)}</td></tr>`;
    }
    if (!inHunk || line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
      return "";
    }
    if (line.startsWith("\\")) {
      return `<tr><td class="diff-ln"></td><td class="diff-ln"></td><td class="diff-code mute">${escapeHtml(line)}</td></tr>`;
    }
    if (line.startsWith("+")) {
      const n = newLine++;
      return `<tr class="diff-add"><td class="diff-ln"></td><td class="diff-ln">${n}</td><td class="diff-code"><span class="diff-sign">+</span>${highlightLine(line.slice(1), lang)}</td></tr>`;
    }
    if (line.startsWith("-")) {
      const o = oldLine++;
      return `<tr class="diff-del"><td class="diff-ln">${o}</td><td class="diff-ln"></td><td class="diff-code"><span class="diff-sign">-</span>${highlightLine(line.slice(1), lang)}</td></tr>`;
    }
    const o = oldLine++;
    const n = newLine++;
    const code = line.startsWith(" ") ? line.slice(1) : line;
    const prefix = line.startsWith(" ") ? '<span class="diff-sign"> </span>' : "";
    return `<tr><td class="diff-ln">${o}</td><td class="diff-ln">${n}</td><td class="diff-code">${prefix}${highlightLine(code, lang)}</td></tr>`;
  });

  return `<div class="diff-body"><table class="diff-table"><tbody>${rows.join("")}</tbody></table></div>`;
}

/* Renders unified diff text as a side-by-side split diff table with paired change rows. */
export function renderSplitDiff(patchText: string, filePath?: string): string {
  const lines = patchText.replaceAll("\r\n", "\n").split("\n");
  let lang = detectLanguage(filePath ?? "");
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const rows: string[] = [];
  let dels: Array<{ ln: number; text: string }> = [];
  let adds: Array<{ ln: number; text: string }> = [];

  const flushChanges = () => {
    const count = Math.max(dels.length, adds.length);
    for (let i = 0; i < count; i++) {
      const d = dels[i];
      const a = adds[i];
      const left = d
        ? `<td class="diff-ln diff-del">${d.ln}</td><td class="diff-code diff-del"><span class="diff-sign">-</span>${highlightLine(d.text, lang)}</td>`
        : `<td class="diff-ln diff-empty"></td><td class="diff-code diff-empty"></td>`;
      const right = a
        ? `<td class="diff-ln diff-mid-sep diff-add">${a.ln}</td><td class="diff-code diff-add"><span class="diff-sign">+</span>${highlightLine(a.text, lang)}</td>`
        : `<td class="diff-ln diff-mid-sep diff-empty"></td><td class="diff-code diff-empty"></td>`;
      rows.push(`<tr>${left}${right}</tr>`);
    }
    dels = [];
    adds = [];
  };

  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      lang = detectLanguage(line.slice(6).trim());
    }
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hunkMatch) {
      flushChanges();
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      rows.push(`<tr class="diff-hunk"><td class="diff-ln">…</td><td class="diff-code" colspan="3">${escapeHtml(line)}</td></tr>`);
      continue;
    }
    if (!inHunk || line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
      flushChanges();
      continue;
    }
    if (line.startsWith("\\")) {
      flushChanges();
      rows.push(`<tr><td class="diff-ln"></td><td class="diff-code mute" colspan="3">${escapeHtml(line)}</td></tr>`);
      continue;
    }
    if (line.startsWith("-")) {
      dels.push({ ln: oldLine++, text: line.slice(1) });
      continue;
    }
    if (line.startsWith("+")) {
      adds.push({ ln: newLine++, text: line.slice(1) });
      continue;
    }
    flushChanges();
    const o = oldLine++;
    const n = newLine++;
    const code = line.startsWith(" ") ? line.slice(1) : line;
    const html = highlightLine(code, lang);
    rows.push(
      `<tr><td class="diff-ln">${o}</td><td class="diff-code">${html}</td>` +
        `<td class="diff-ln diff-mid-sep">${n}</td><td class="diff-code">${html}</td></tr>`,
    );
  }
  flushChanges();

  return (
    `<div class="diff-body"><table class="diff-table diff-split">` +
    `<colgroup><col style="width:44px"><col><col style="width:44px"><col></colgroup>` +
    `<tbody>${rows.join("")}</tbody></table></div>`
  );
}

/* Returns repositories visible to the current signed-in user or anonymous visitor. */
export function visibleRepos(snap: GitSnapshot, user: string | null): GitRepo[] {
  return snap.repos.filter((r) => !r.private || Boolean(user));
}

/* Resolves the configured default mirror namespace for an organization or user. */
export function ownerNamespace(snap: GitSnapshot, owner: string): string | null {
  const root = rootOwnerOf(owner);
  const org = snap.orgs.find((o) => o.name.toLowerCase() === root.toLowerCase());
  if (org) return org.mirror_namespace;
  const user = snap.users.find((u) => u.username.toLowerCase() === root.toLowerCase());
  return user?.mirror_namespace ?? null;
}

/* Renders the full page shell with edge-to-edge band first, flash/issued banners below, and client wiring. */
export function layout(
  ctx: ViewContext,
  opts: {
    title: string;
    active: string;
    band?: string;
    body: string;
  },
): string {
  const flashHtml = ctx.flash ? `<div class="flash">${escapeHtml(ctx.flash)}</div>` : "";
  const issuedHtml = ctx.issued
    ? `<div class="token-banner"><div>${dot("ok")}<b>${escapeHtml(ctx.issued.label)}</b></div>${copyBlock(ctx.assets, "issued-tok", ctx.issued.command)}</div>`
    : "";

  return renderPage(ctx.assets, {
    site: "git",
    title: opts.title,
    body: `${opts.band ?? ""}${flashHtml}${issuedHtml}${opts.body}`,
    links: navFor(ctx.identity.user),
    active: opts.active,
    user: ctx.identity.user,
    here: ctx.here,
    extraCss: gitCss,
    extraScript: CLIENT_SCRIPT,
    accountExtra: ctx.identity.user ? accountCreateMenu() : undefined,
    accountMenu: ctx.identity.user ? accountUserMenu(ctx.identity.user, ctx.isAdmin) : undefined,
    signIn: !ctx.identity.user,
  });
}

/* Renders a simple message card page for status notices and errors. */
export function renderMessagePage(ctx: ViewContext, title: string, message: string): string {
  const body =
    `<div class="gbox">` +
    `<div class="gbox-head"><span>${escapeHtml(title)}</span></div>` +
    `<div class="gbox-body"><p style="margin:0">${escapeHtml(message)}</p></div>` +
    `</div>`;
  return layout(ctx, {
    title,
    active: ctx.identity.user ? "dash" : "explore",
    body,
  });
}

/* Renders the edge-to-edge repository band header, title links, split counters, and native site-ui tabs. */
export function repoShell(
  ctx: ViewContext,
  _snap: GitSnapshot,
  repo: GitRepo,
  activeTab: RepoTab,
  body: string,
  opts: { showTitleLinks?: boolean } = {},
): string {
  const e = escapeHtml;
  const home = repoHref(repo.owner, repo.name);
  const base = `${home}/-`;
  const ownerSegs = splitNamespace(repo.owner);
  const ownerCrumbs = ownerSegs
    .map((seg, idx) => {
      const href = idx === 0 ? `/u/${encodeURIComponent(seg)}` : folderHref(ownerSegs[0]!, ownerSegs.slice(1, idx + 1).join("/"));
      return `<a class="repo-owner" href="${href}">${e(seg)}</a><span class="repo-sep" aria-hidden="true">/</span>`;
    })
    .join("");
  const openIssues = repo.issues.filter((i) => i.state === "open").length;
  const openPatches = repo.patches.filter((p) => p.state === "open").length;
  const mirrorWarn = repo.mirror_links.some(
    (m) => m.status === "diverged" || m.status === "hostkey" || m.status === "unreachable",
  );

  const labelParts: string[] = [];
  if (repo.private) {
    labelParts.push('<span class="repo-label-pill private">Private</span>');
  }
  if (repo.archived) {
    labelParts.push('<span class="repo-label-pill archived">Archived</span>');
  }
  if (opts.showTitleLinks) {
    if (repo.radicle.published && repo.radicle.rid) {
      const seedStates =
        repo.radicle.seed_states ?? repo.radicle.seeds.map((host) => ({ host, status: "synced" as const }));
      const synced = seedStates.filter((s) => s.status === "synced").length;
      const radTip = synced
        ? `On Radicle: ${synced} of ${seedStates.length} seeds up to date`
        : "On Radicle: no seed up to date yet";
      labelParts.push(
        `<a class="title-link" href="${e(radicleExplorerUrl(repo.radicle.rid))}" target="_blank" rel="noopener" title="${e(radTip)}">` +
          `${gitIcon("radicle", 14)}<span>Radicle</span></a>`,
      );
    }
    for (const link of repo.mirror_links) {
      const target = mirrorWebTarget(link.url);
      if (!target) continue;
      const tip = `${MIRROR_MODES[link.mode]} ${target.host}/${target.path}: ${link.message || link.status}`;
      labelParts.push(
        `<a class="title-link" href="${e(target.href)}" target="_blank" rel="noopener" title="${e(tip)}">` +
          `${gitIcon("mirror", 13)}<span>${e(target.host)}</span></a>`,
      );
    }
  }

  const signedIn = Boolean(ctx.identity.user);
  const loginHref = `/oauth2/start?rd=${encodeURIComponent(ctx.here)}`;
  const watchCount = repo.watchers ?? 1;
  const rssBtn = `<a class="repo-rss-btn" href="${base}/rss" title="RSS feed" aria-label="RSS feed">${gitIcon("rss", 14)}</a>`;

  const watchBtn = signedIn
    ? `<div class="split-btn"><form method="post" action="${base}/watch">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="${e(ctx.here)}">` +
      `<button type="submit" class="split-btn-act${repo.watching ? " on" : ""}">${gitIcon("eye", 14)}<span>${repo.watching ? "Unwatch" : "Watch"}</span></button>` +
      `</form><span class="split-btn-count">${watchCount}</span></div>`
    : `<div class="split-btn"><a class="split-btn-act" href="${loginHref}">${gitIcon("eye", 14)}<span>Watch</span></a><span class="split-btn-count">${watchCount}</span></div>`;

  const starBtn = signedIn
    ? `<div class="split-btn"><form method="post" action="${base}/star">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="${e(ctx.here)}">` +
      `<button type="submit" class="split-btn-act${repo.starred ? " on is-starred" : ""}">${gitIcon(repo.starred ? "star-fill" : "star", 14)}<span>${repo.starred ? "Unstar" : "Star"}</span></button>` +
      `</form><span class="split-btn-count">${repo.stars}</span></div>`
    : `<div class="split-btn"><a class="split-btn-act" href="${loginHref}">${gitIcon("star", 14)}<span>Star</span></a><span class="split-btn-count">${repo.stars}</span></div>`;

  const forkBtn = signedIn
    ? `<div class="split-btn"><form method="post" action="${base}/fork">${csrfField(ctx.csrfToken)}` +
      `<button type="submit" class="split-btn-act">${gitIcon("fork", 14)}<span>Fork</span></button>` +
      `</form><span class="split-btn-count">${repo.forks}</span></div>`
    : `<div class="split-btn"><a class="split-btn-act" href="${loginHref}">${gitIcon("fork", 14)}<span>Fork</span></a><span class="split-btn-count">${repo.forks}</span></div>`;

  const tabSpecs: BandTab[] = [
    { href: home, label: "Code", icon: "code", active: activeTab === "code" },
    {
      href: `${base}/issues`,
      label: "Issues",
      icon: "issue",
      count: openIssues || undefined,
      active: activeTab === "issues",
    },
    {
      href: `${base}/patches`,
      label: "Patches",
      icon: "pr",
      count: openPatches || undefined,
      active: activeTab === "patches",
    },
    {
      href: `${base}/releases`,
      label: "Releases",
      icon: "tag",
      count: repo.releases.length || undefined,
      active: activeTab === "releases",
    },
    {
      href: `${base}/wiki`,
      label: "Wiki",
      icon: "book",
      active: activeTab === "wiki",
    },
    { href: `${base}/activity`, label: "Activity", icon: "activity", active: activeTab === "activity" },
  ];
  if (signedIn) {
    tabSpecs.push({
      href: `${base}/settings`,
      label: "Settings",
      icon: "settings",
      count: mirrorWarn ? "!" : undefined,
      state: mirrorWarn ? "warn" : "",
      active: activeTab === "settings",
    });
  }

  const bandHtml =
    `<div class="band repo-band">` +
    `<div class="repo-title-row">` +
    `<div class="repo-title-main">` +
    `<div class="repo-title-name">` +
    `${gitIcon(repo.private ? "lock" : "repo", 18)}` +
    ownerCrumbs +
    `<a class="repo-name" href="${home}">${e(repo.name)}</a>` +
    `</div>` +
    (labelParts.length ? `<div id="repo-title-labels">${labelParts.join("")}</div>` : "") +
    `</div>` +
    `<div class="repo-actions">${rssBtn}${watchBtn}${starBtn}${forkBtn}</div>` +
    `</div>` +
    gitTabs(tabSpecs, "Repository navigation") +
    `</div>`;

  return layout(ctx, {
    title: `${repo.owner}/${repo.name}`,
    active: "",
    band: bandHtml,
    body,
  });
}

/* Renders a Gitea-style Branch/Tag dropdown switcher without wrapping a native select. */
export function repoRefPicker(
  repo: GitRepo,
  currentRef: string,
  hrefForRef: (ref: string) => string,
  opts: { prefix?: string } = {},
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const isTag = !repo.branches.includes(currentRef) && repo.tags.includes(currentRef);
  const activePane = isTag ? "tags" : "branches";
  const prefixHtml = opts.prefix ? `<span class="branch-prefix">${e(opts.prefix)}</span>` : "";

  const branchRows = repo.branches
    .map((b) => {
      const on = b === currentRef;
      const isDef = b === repo.default_branch;
      return (
        `<a class="branch-item${on ? " on" : ""}" data-ref-name="${e(b)}" href="${e(hrefForRef(b))}">` +
        `<span class="branch-check">${on ? gitIcon("check", 13) : ""}</span>` +
        `<span class="branch-item-name">${e(b)}</span>` +
        (isDef ? '<span class="branch-def-tag">default</span>' : "") +
        `</a>`
      );
    })
    .join("");

  const tagRows = repo.tags.length
    ? repo.tags
        .map((t) => {
          const on = t === currentRef;
          return (
            `<a class="branch-item${on ? " on" : ""}" data-ref-name="${e(t)}" href="${e(hrefForRef(t))}">` +
            `<span class="branch-check">${on ? gitIcon("check", 13) : ""}</span>` +
            `<span class="branch-item-name">${e(t)}</span>` +
            `</a>`
          );
        })
        .join("")
    : '<div class="branch-none">No tags</div>';

  return (
    `<details class="branch-pop" data-active-pane="${activePane}">` +
    `<summary class="branch-btn" aria-label="Switch branch or tag">` +
    `${gitIcon(isTag ? "tag" : "branch", 14)}` +
    prefixHtml +
    `<strong class="branch-label">${e(currentRef)}</strong>` +
    `${gitIcon("caret-down", 12, "branch-caret")}` +
    `</summary>` +
    `<div class="branch-menu">` +
    `<div class="branch-search"><input type="search" class="branch-filter" placeholder="Filter branch or tag..." autocomplete="off"></div>` +
    `<div class="branch-tabs">` +
    `<button type="button" class="branch-tab${!isTag ? " on" : ""}" data-branch-tab="branches">${gitIcon("branch", 13)}<span>Branches</span></button>` +
    `<button type="button" class="branch-tab${isTag ? " on" : ""}" data-branch-tab="tags">${gitIcon("tag", 13)}<span>Tags</span></button>` +
    `</div>` +
    `<div class="branch-list" data-branch-pane="branches"${isTag ? " hidden" : ""}>${branchRows}</div>` +
    `<div class="branch-list" data-branch-pane="tags"${!isTag ? " hidden" : ""}>${tagRows}</div>` +
    `<div class="branch-empty" hidden>No matching branches or tags.</div>` +
    `<div class="branch-foot">` +
    `<a href="${base}/branches">View all branches</a>` +
    `<a href="${base}/tags">View all tags</a>` +
    `</div>` +
    `</div>` +
    `</details>`
  );
}

/* Renders the Code clone dropdown popup with HTTPS, SSH, Tea CLI, and Radicle tabs. */
export function repoClonePopup(_ctx: ViewContext, snap: GitSnapshot, repo: GitRepo): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const httpsUrl = `https://${snap.meta.domain}/${repo.owner}/${repo.name}.git`;
  const sshUrl = `git@${snap.meta.ssh_domain}:${repo.owner}/${repo.name}.git`;
  const teaCmd = `tea clone ${repo.owner}/${repo.name}`;
  const radCmd = repo.radicle.published && repo.radicle.rid ? `rad clone ${repo.radicle.rid}` : null;

  const tabs: Array<{ kind: string; label: string; url: string; hint: string }> = [
    { kind: "https", label: "HTTPS", url: httpsUrl, hint: "Clone via HTTPS or personal access token" },
    { kind: "ssh", label: "SSH", url: sshUrl, hint: `Clone using your SSH key on ${snap.meta.ssh_domain}` },
    { kind: "tea", label: "Tea CLI", url: teaCmd, hint: "Clone with the Gitea command-line client" },
  ];
  if (radCmd) {
    tabs.push({
      kind: "radicle",
      label: "Radicle",
      url: radCmd,
      hint: `Peer-to-peer clone over Radicle (${repo.radicle.seeds.length} seeds)`,
    });
  }

  const tabsHtml = tabs
    .map(
      (t, i) =>
        `<button type="button" class="clone-tab${i === 0 ? " active" : ""}" role="tab" aria-selected="${i === 0 ? "true" : "false"}" ` +
        `data-clone-kind="${e(t.kind)}" data-clone-url="${e(t.url)}" data-clone-hint="${e(t.hint)}">${e(t.label)}</button>`,
    )
    .join("");

  let radExtraHtml = "";
  if (radCmd && repo.radicle.rid) {
    const rid = repo.radicle.rid;
    const seedCmd = `rad seed ${rid}`;
    const syncCmd = `rad sync --fetch ${rid}`;
    const seedStates =
      repo.radicle.seed_states ?? repo.radicle.seeds.map((host) => ({ host, status: "synced" as const }));
    const seedsTitle = seedStates.length
      ? `Held by ${seedStates.length} other node${seedStates.length === 1 ? "" : "s"}`
      : "Not held by any other node yet";
    const seedRows = seedStates
      .map((s) => {
        const mark = s.status === "synced" ? "✓" : "✗";
        return (
          `<div class="clone-rad-seed ${s.status}" title="${e(s.host)}: ${e(s.status)}">` +
          `<span class="clone-rad-mark">${mark}</span>` +
          `<span>${e(s.host)}</span>` +
          `</div>`
        );
      })
      .join("");
    const signers = (repo.radicle.delegates ?? []).map((d) => d.alias || shortDid(d.did)).join(", ");
    const footHtml = signers ? `<div class="clone-rad-foot">Signed by ${e(signers)}</div>` : "";
    radExtraHtml =
      `<div class="clone-rad-extra" hidden>` +
      `<div class="clone-rad-row">` +
      `<span class="clone-rad-title">Seed it on your node</span>` +
      `<div class="clone-input-row">` +
      `<input type="text" class="clone-input" readonly value="${e(seedCmd)}" aria-label="Radicle seed command">` +
      `<button type="button" class="clone-copy-btn" data-copy-text="${e(seedCmd)}" title="Copy">${gitIcon("copy", 14)}</button>` +
      `</div>` +
      `</div>` +
      `<div class="clone-rad-row">` +
      `<span class="clone-rad-title">Fetch the latest from the network</span>` +
      `<div class="clone-input-row">` +
      `<input type="text" class="clone-input" readonly value="${e(syncCmd)}" aria-label="Radicle sync command">` +
      `<button type="button" class="clone-copy-btn" data-copy-text="${e(syncCmd)}" title="Copy">${gitIcon("copy", 14)}</button>` +
      `</div>` +
      `</div>` +
      `<div class="clone-rad-seeds">` +
      `<div class="clone-rad-title">${e(seedsTitle)}</div>` +
      seedRows +
      `</div>` +
      footHtml +
      `</div>`;
  }

  return (
    `<details class="clone-pop">` +
    `<summary>${gitIcon("code", 14)}<span>Code</span>${gitIcon("caret-down", 12)}</summary>` +
    `<div class="clone-menu">` +
    `<div class="clone-tabs" role="tablist">${tabsHtml}</div>` +
    `<div class="clone-body">` +
    `<div class="clone-input-row">` +
    `<input type="text" class="clone-input" readonly value="${e(httpsUrl)}" aria-label="Clone URL">` +
    `<button type="button" class="clone-copy-btn" data-copy-text="${e(httpsUrl)}" title="Copy">${gitIcon("copy", 14)}</button>` +
    `</div>` +
    `<div class="clone-hint">${e(tabs[0]!.hint)}</div>` +
    radExtraHtml +
    `</div>` +
    `<div class="clone-foot">` +
    `<a href="${base}/archive/${encodeURIComponent(repo.default_branch)}.tar.gz">${gitIcon("download", 13)}<span>Download .tar.gz</span></a>` +
    `<a href="${base}/archive/${encodeURIComponent(repo.default_branch)}.zip">${gitIcon("download", 13)}<span>Download .zip</span></a>` +
    `</div>` +
    `</div>` +
    `</details>`
  );
}

function sidebarSection(
  name: string,
  iconHtml: string,
  title: string,
  bodyHtml: string,
  opts: {
    closed?: boolean;
    collapsible?: boolean;
    statusDot?: { state: "ok" | "warn"; text: string } | null;
    badge?: string;
  } = {},
): string {
  const collapsible = opts.collapsible !== false;
  const dotHtml = opts.statusDot
    ? `<span class="sidebar-dot sidebar-dot-${opts.statusDot.state}" title="${escapeHtml(opts.statusDot.text)}"></span>`
    : "";
  const badgeHtml = opts.badge ? `<span class="tab-count">${escapeHtml(opts.badge)}</span>` : "";
  const arrowHtml = collapsible ? `<span class="sidebar-arrow">${gitIcon("chevron-down", 14)}</span>` : "";
  const closedCls = collapsible && opts.closed ? " sidebar-closed" : "";
  const headCls = collapsible ? "sidebar-head sidebar-toggle" : "sidebar-head";
  return (
    `<section class="sidebar-section${closedCls}" data-section="${escapeHtml(name)}">` +
    `<div class="${headCls}">` +
    `${iconHtml}${dotHtml}<span class="sidebar-title">${escapeHtml(title)}</span>${badgeHtml}${arrowHtml}` +
    `</div>` +
    `<div class="sidebar-body">${bodyHtml}</div>` +
    `</section>`
  );
}

/* Renders the repository right sidebar with code search and Description, Radicle, Mirror, Releases, and Languages cards. */
export function repoRightSidebar(_ctx: ViewContext, _snap: GitSnapshot, repo: GitRepo): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const cards: string[] = [];

  const searchBar =
    `<form class="side-search" method="get" action="${base}/search">` +
    `<input name="q" placeholder="Search code…" aria-label="Search code">` +
    `<span class="kbd-hint">S</span>` +
    `<button type="submit" aria-label="Search">${gitIcon("search", 14)}</button>` +
    `</form>`;

  const descRows: string[] = [
    `<p class="repo-description">${e(repo.description || "No description provided.")}</p>`,
  ];
  const safeWebsite = safeHttpUrl(repo.website);
  if (safeWebsite) {
    descRows.push(
      `<div class="sidebar-row"><span class="sidebar-arrowhead">${gitIcon("globe", 14)}</span>` +
        `<a class="sidebar-value" href="${e(safeWebsite)}" target="_blank" rel="noreferrer noopener">${e(safeWebsite.replace(/^https?:\/\//, ""))}</a></div>`,
    );
  }
  if (repo.topics.length) {
    descRows.push(
      `<div class="tag-list">${repo.topics.map((t) => `<a class="topic-pill" href="/explore/repos?q=${encodeURIComponent(t)}">${e(t)}</a>`).join("")}</div>`,
    );
  }
  descRows.push(
    `<div class="sidebar-row"><span class="sidebar-key">Stars</span><span class="sidebar-value">${repo.stars}</span></div>`,
    `<div class="sidebar-row"><span class="sidebar-key">Watchers</span><span class="sidebar-value">${repo.watchers ?? 1}</span></div>`,
    `<div class="sidebar-row"><span class="sidebar-key">Forks</span><span class="sidebar-value">${repo.forks}</span></div>`,
  );
  cards.push(sidebarSection("description", gitIcon("book", 15), "Description", descRows.join(""), { closed: true }));

  if (repo.radicle.published && repo.radicle.rid) {
    const rid = repo.radicle.rid;
    const seedStates =
      repo.radicle.seed_states ?? repo.radicle.seeds.map((host) => ({ host, status: "synced" as const }));
    const total = seedStates.length;
    const synced = seedStates.filter((s) => s.status === "synced").length;
    const pct = total ? Math.round((100 * synced) / total) : 0;
    const statusDot =
      synced > 0
        ? { state: "ok" as const, text: `On Radicle: ${synced} of ${total} seeds up to date` }
        : { state: "warn" as const, text: "On Radicle: no seed up to date yet" };

    const radRows: string[] = [
      `<div class="sidebar-row"><span class="sidebar-key">ID</span>` +
        `<button type="button" class="sidebar-copy" data-copy-text="${e(rid)}" title="Copy ${e(rid)}"><span>${e(shortRid(rid))}</span>${gitIcon("copy", 12)}</button></div>`,
      `<div class="sidebar-row"><span class="sidebar-key">Seeds</span>` +
        `<span class="sidebar-seeds" title="${synced} synced, ${total - synced} behind">` +
        `<span class="sidebar-bar"><span style="width:${pct}%"></span></span><span>${synced}/${total}</span></span></div>`,
    ];
    if (repo.radicle.delegates?.length) {
      const delegates = repo.radicle.delegates.map((d) => d.alias || shortDid(d.did)).join(", ");
      radRows.push(
        `<div class="sidebar-row"><span class="sidebar-key">Delegate</span><span class="sidebar-value" title="${e(delegates)}">${e(delegates)}</span></div>`,
      );
    }
    const cloneCmd = `rad clone ${rid}`;
    radRows.push(
      `<div class="sidebar-row"><span class="sidebar-key">Clone</span>` +
        `<button type="button" class="sidebar-copy" data-copy-text="${e(cloneCmd)}" title="Copy ${e(cloneCmd)}"><span>rad clone</span>${gitIcon("copy", 12)}</button></div>`,
      `<div class="sidebar-row"><span class="sidebar-key"></span>` +
        `<a class="sidebar-more" href="${e(radicleExplorerUrl(rid))}" target="_blank" rel="noopener">Open in explorer ↗</a></div>`,
    );
    cards.push(sidebarSection("radicle", gitIcon("radicle", 15), "Radicle", radRows.join(""), { closed: true, statusDot }));
  }

  if (repo.mirror_links.length) {
    const bad = repo.mirror_links.filter((l) => l.status !== "ok");
    const statusDot = bad.length
      ? {
          state: "warn" as const,
          text: bad.map((l) => `${mirrorWebTarget(l.url)?.host ?? l.url}: ${l.message || l.status}`).join("; "),
        }
      : { state: "ok" as const, text: "All mirrors in sync" };

    const mirrorRows = repo.mirror_links
      .map((link) => {
        const target = mirrorWebTarget(link.url);
        const label = target ? `${target.host}/${target.path}` : link.url;
        const href = target ? target.href : "#";
        const dotCls = link.status === "ok" ? "sidebar-dot-ok" : "sidebar-dot-warn";
        const tip = `${MIRROR_MODES[link.mode]} ${label}: ${link.message || link.status}${link.last_sync ? `, ${relTime(link.last_sync)}` : ""}`;
        const detail =
          link.status === "diverged" && link.diverged.length
            ? `<div class="sidebar-detail">diverged: ${e(link.diverged.join(", "))}</div>`
            : link.status !== "ok" && link.message
              ? `<div class="sidebar-detail">${e(link.message)}</div>`
              : "";
        return (
          `<div class="sidebar-entry">` +
          `<div class="sidebar-row sidebar-link" title="${e(tip)}">` +
          `<span class="sidebar-arrowhead">${MIRROR_ARROWS[link.mode]}</span>` +
          `<a class="sidebar-value" href="${e(href)}" target="_blank" rel="noopener">${e(label)}</a>` +
          `<span class="sidebar-dot ${dotCls}"></span>` +
          `</div>${detail}</div>`
        );
      })
      .join("");
    cards.push(sidebarSection("mirror", gitIcon("mirror", 15), "Mirror", mirrorRows, { closed: true, statusDot }));
  }

  if (repo.releases.length) {
    const latest = repo.releases[0]!;
    const relBody =
      `<div class="sidebar-row"><a class="row-link sidebar-value" href="${base}/releases">${e(latest.title)}</a>${pill("ok", latest.tag_name)}</div>` +
      `<div class="sidebar-row"><span class="mute">${e(relTime(latest.published_at))}</span></div>` +
      `<div class="sidebar-row"><a class="sidebar-more" href="${base}/releases">All ${repo.releases.length} release${repo.releases.length === 1 ? "" : "s"} →</a></div>`;
    cards.push(
      sidebarSection("releases", gitIcon("tag", 15), "Releases", relBody, {
        closed: true,
      }),
    );
  }

  if (Object.keys(repo.languages).length) {
    cards.push(
      sidebarSection("languages", gitIcon("code", 15), "Languages", langBar(repo.languages, true), {
        collapsible: false,
      }),
    );
  }

  return `<aside class="repo-side repo-home-sidebar-top">${searchBar}${cards.join("")}</aside>`;
}

/* Renders a vertical settings layout with borderless left menu and collapsible groups. */
export function settingsShell(
  title: string,
  menuHeader: string,
  navItems: SettingsNavItem[],
  contentHtml: string,
  opts: { defaultOpen?: boolean } = {},
): string {
  const e = escapeHtml;

  const renderItem = (item: SettingsNavItem): string => {
    const countHtml =
      item.count !== undefined && item.count !== ""
        ? `<span class="sm-count${item.warn ? " warn" : ""}">${e(String(item.count))}</span>`
        : "";
    return (
      `<a class="sm-item${item.active ? " active" : ""}" href="${e(item.href)}"${item.active ? ' aria-current="page"' : ""}>` +
      `<span>${e(item.label)}</span>${countHtml}</a>`
    );
  };

  const navParts: string[] = [];
  for (let i = 0; i < navItems.length; ) {
    const current = navItems[i]!;
    if (!current.group) {
      navParts.push(renderItem(current));
      i++;
      continue;
    }
    const groupName = current.group;
    const grouped: SettingsNavItem[] = [];
    while (i < navItems.length && navItems[i]!.group === groupName) {
      grouped.push(navItems[i]!);
      i++;
    }
    const isOpen = opts.defaultOpen !== false || grouped.some((g) => g.active);
    navParts.push(
      `<details class="sm-group"${isOpen ? " open" : ""}>` +
        `<summary><span>${e(groupName)}</span>${gitIcon("chevron-right", 13, "sm-chev")}</summary>` +
        `<div class="sm-group-items">${grouped.map(renderItem).join("")}</div>` +
        `</details>`,
    );
  }

  const heading = title ? `<h2 class="settings-title">${e(title)}</h2>` : "";
  return (
    `<div class="settings-layout">` +
    `<nav class="settings-menu" aria-label="${e(menuHeader)}">` +
    `<div class="sm-head">${e(menuHeader)}</div>` +
    `${navParts.join("")}` +
    `</nav>` +
    `<div class="settings-content">${heading}${contentHtml}</div>` +
    `</div>`
  );
}
