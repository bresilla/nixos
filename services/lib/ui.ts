import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type State = "ok" | "warn" | "fail" | "none";
export type NavLink = readonly [key: string, href: string, label: string];
export type AccountMenuItem = readonly [href: string, label: string, ico?: string];
export type Crumb = readonly [href: string, label: string];
export type TabItem = readonly [
  href: string,
  label: string,
  ico: string,
  count?: number | string,
  state?: State | "",
  on?: boolean,
];

export interface SiteUiAssets {
  style: string;
  script: string;
  logo: string;
  headerMarkup: string;
  icons: Record<string, string>;
}

export const SIGN_OUT = "/oauth2/sign_out?rd=https%3A%2F%2Fgate.bresilla.com%2Fui%2Flogout";
export const RANK: Record<State, number> = { ok: 0, none: 0, warn: 1, fail: 2 };
const PAGE_NAMES = new Set([
  "caches",
  "repositories",
  "queues",
  "builders",
  "settings",
  "new cache",
  "pins",
  "sign in",
  "peers",
  "groups",
  "access",
  "new peer",
]);

export function tabTitle(site: string, title: string): string {
  const page = PAGE_NAMES.has(title) ? title.slice(0, 1).toUpperCase() + title.slice(1) : title;
  return page && page !== site ? `${page} · ${site}` : site;
}

export function worst(states: Iterable<State>): State {
  let result: State = "ok";
  let best = -1;
  for (const state of states) {
    const rank = RANK[state] ?? 0;
    if (rank > best) {
      best = rank;
      result = state;
    }
  }
  return best === -1 ? "ok" : result;
}

export function spark(values: readonly (number | null | undefined)[], width = 110, height = 22): string {
  const clean = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (clean.length < 2) return '<span class=mute>—</span>';
  const low = Math.min(...clean);
  const high = Math.max(...clean);
  const span = high - low || 1;
  const step = width / (clean.length - 1);
  const points = clean
    .map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - low) / span) * (height - 4)).toFixed(1)}`)
    .join(" ");
  return `<svg class=spark width=${width} height=${height} viewBox="0 0 ${width} ${height}"><polyline points="${points}"/></svg>`;
}

export function reveal(
  assets: SiteUiAssets,
  label: string,
  body: string,
  opts: { ico?: string; kind?: string; open?: boolean } = {},
): string {
  const ico = opts.ico ?? "plus";
  const kind = opts.kind ?? "";
  return `<details class="reveal ${kind}"${opts.open ? " open" : ""}><summary>${icon(assets, ico)}${escapeHtml(label)}</summary><div class=panel>${body}</div></details>`;
}

export function table(head: readonly string[], rows: readonly (readonly string[])[], numeric: readonly number[] = []): string {
  if (!rows.length) return '<div class="empty">nothing here</div>';
  const numSet = new Set(numeric);
  const th = head.map((h, i) => `<th class="${numSet.has(i) ? "num" : ""}">${escapeHtml(h)}</th>`).join("");
  const body = rows
    .map(
      (row) =>
        "<tr>" +
        row.map((cell, i) => `<td class="${numSet.has(i) ? "num" : ""}">${cell}</td>`).join("") +
        "</tr>",
    )
    .join("");
  return `<table><tr>${th}</tr>${body}</table>`;
}

export function btn(
  assets: SiteUiAssets,
  href: string,
  label: string,
  ico = "",
  opts: { primary?: boolean; ghost?: boolean; small?: boolean } = {},
): string {
  const cls = "btn" + (opts.primary ? " primary" : opts.ghost ? " ghost" : "") + (opts.small ? " sm" : "");
  return `<a class="${cls}" href="${escapeHtml(href)}">${ico ? icon(assets, ico) : ""}${escapeHtml(label)}</a>`;
}

export function chips(labels: readonly string[]): string {
  return "<div class=chips>" + labels.map((l) => `<span class=chip>${escapeHtml(l)}</span>`).join("") + "</div>";
}

export function escapeHtml(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/* Returns the URL only when it uses http: or https:, blocking javascript:/data: links. */
export function safeHttpUrl(raw: string | null | undefined): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

/* Loads built bresilla-site-ui assets from SITE_UI. */
export function loadSiteUi(dir: string): SiteUiAssets {
  if (!dir || !existsSync(join(dir, "tokens.css"))) {
    throw new Error(`SITE_UI is missing built bresilla-site-ui assets: ${dir || "(unset)"}`);
  }
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  const style = read("tokens.css") + read("surfaces.css") + read("header.css") + read("base.css");
  const script = read("theme.js") + "\nBresillaUI.init({iconFromHeader: true, selects: true});\n";
  const logo = read("logo.svg")
    .split("?>")
    .pop()!
    .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"');
  const headerMarkup = read("header.html");
  const icons = JSON.parse(read("icons.json")) as Record<string, string>;
  return { style, script, logo, headerMarkup, icons };
}

export function icon(assets: SiteUiAssets, name: string): string {
  const shape = assets.icons[name];
  if (!shape) return "";
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
}

export function dot(state: State): string {
  return `<span class="st ${state}"></span>`;
}

export function pill(state: State, text?: string): string {
  return `<span class="pill ${state}">${escapeHtml(text || state)}</span>`;
}

export function bar(share: number): [string, State] {
  const state: State = share > 0.9 ? "fail" : share > 0.8 ? "warn" : "ok";
  const pct = Math.min(share, 1) * 100;
  return [`<span class=bar><i class=${state} style="width:${pct.toFixed(0)}%"></i></span>${(share * 100).toFixed(0)}%`, state];
}

export function tabs(assets: SiteUiAssets, items: readonly TabItem[]): string {
  if (!items.length) return "";
  const out = items
    .map(([href, label, ico, count, state, on]) => {
      const badge = count !== undefined && count !== "" ? `<span class="count ${state || ""}">${escapeHtml(String(count))}</span>` : "";
      return `<a href="${escapeHtml(href)}" ${on ? "class=on aria-current=page" : ""}>${icon(assets, ico)}<span class=label>${escapeHtml(label)}</span>${badge}</a>`;
    })
    .join("");
  return `<nav class=tabs aria-label="Page tabs">${out}</nav>`;
}

export function band(
  assets: SiteUiAssets,
  title: string,
  ico = "",
  opts: { crumbs?: readonly Crumb[]; summary?: string; items?: readonly TabItem[]; small?: string } = {},
): string {
  const trail = (opts.crumbs || [])
    .map(([href, label]) => `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a><span class=sep aria-hidden=true>/</span>`)
    .join("");
  const small = opts.small ? ` <small>${escapeHtml(opts.small)}</small>` : "";
  const head = `<div class=head><div class=title>${icon(assets, ico)}${trail}<strong>${escapeHtml(title)}</strong>${small}</div><div class=summary>${opts.summary || ""}</div></div>`;
  return `<div class=band>${head}${tabs(assets, opts.items || [])}</div>`;
}

export function box(assets: SiteUiAssets, title: string, body: string, ico = "", end = "", padded = true): string {
  const head = `<div class=bh>${ico ? icon(assets, ico) : ""}<b>${escapeHtml(title)}</b>${end ? `<span class=end>${end}</span>` : ""}</div>`;
  return `<div class=box>${head}${padded ? `<div class=bb>${body}</div>` : body}</div>`;
}

export function tile(
  title: string,
  rows: readonly (readonly [string, string])[],
  state?: State,
  opts: { href?: string; note?: string; foot?: string } = {},
): string {
  const e = escapeHtml;
  const facts = rows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${v}</dd>`).join("");
  const head = `<h3>${state ? dot(state) : ""}${e(title)}${opts.note || ""}</h3>`;
  const body = `${head}${facts ? `<dl>${facts}</dl>` : ""}${opts.foot ? `<div class=foot>${opts.foot}</div>` : ""}`;
  return opts.href ? `<a class=tile href="${e(opts.href)}">${body}</a>` : `<div class=tile>${body}</div>`;
}

export function section(title: string, body: string, state?: State, note = "", kind = ""): string {
  const e = escapeHtml;
  const extra = note ? ` <span class=mute style="font-weight:normal">· ${e(note)}</span>` : "";
  return `<section class="set ${kind}"><h3>${state ? dot(state) : ""}${e(title)}${extra}</h3><div>${body}</div></section>`;
}

export function segmented(assets: SiteUiAssets, items: readonly (readonly [href: string, label: string, on: boolean, ico?: string])[]): string {
  const e = escapeHtml;
  const links = items
    .map(([href, label, on, ico]) => `<a href="${e(href)}" class="${on ? "on" : ""}">${ico ? icon(assets, ico) : ""}${e(label)}</a>`)
    .join("");
  return `<div class=seg>${links}</div>`;
}

const ACCOUNT_MENU_CSS =
  "\nheader .site-account > div { min-width: 180px; }" +
  "\nheader .site-account > div a.item { display: flex; align-items: center; gap: 8px; white-space: nowrap; }" +
  "\nheader .site-account > div a.item svg { width: 14px; height: 14px; flex: none; opacity: 0.8; }" +
  "\nheader .site-account > div hr.acct-sep { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }\n";

export function renderAccountMenuItems(assets: SiteUiAssets, items: readonly AccountMenuItem[]): string {
  if (!items.length) return "";
  const e = escapeHtml;
  const rows = items
    .map(([href, label, ico]) => `<a href="${e(href)}" class=item>${ico ? icon(assets, ico) : ""}<span>${e(label)}</span></a>`)
    .join("");
  return `<hr class=acct-sep>${rows}<hr class=acct-sep>`;
}

export function renderPage(
  assets: SiteUiAssets,
  opts: {
    site: string;
    title: string;
    body: string;
    links: readonly NavLink[];
    active: string;
    user: string | null;
    here: string;
    flash?: string;
    extraCss?: string;
    extraScript?: string;
    extraHead?: string;
    accountExtra?: string;
    accountMenu?: string;
    accountMenuItems?: readonly AccountMenuItem[];
    signIn?: boolean;
    authPrefix?: string;
  },
): string {
  const e = escapeHtml;
  const authPrefix = opts.authPrefix ?? "/oauth2";
  const signOutHref = `${authPrefix}/sign_out?rd=https%3A%2F%2Fgate.bresilla.com%2Fui%2Flogout`;
  const nav = opts.links
    .map(([key, href, label]) => `<a href="${e(href)}" ${key === opts.active ? "class=on aria-current=location" : ""}>${e(label)}</a>`)
    .join("");
  const menuHtml =
    (opts.accountMenu || "") +
    (opts.accountMenuItems?.length ? renderAccountMenuItems(assets, opts.accountMenuItems) : "");
  const account =
    (opts.accountExtra || "") +
    (opts.user
      ? `<details class=site-account><summary aria-label="${e(opts.user)} account">${icon(assets, "user")}</summary><div><span class=mute>${e(opts.user)}</span>${menuHtml}<a href="${signOutHref}" class=item>Sign out</a></div></details>`
      : opts.signIn !== false
        ? `<a href="${authPrefix}/start?rd=${encodeURIComponent(opts.here)}" class=item>Sign in</a>`
        : "");

  const values: Record<string, string> = {
    ATTRS: "",
    LOGO: assets.logo,
    HOME: "/",
    NAME: e(opts.site),
    NAV: nav,
    ACCOUNT: account,
  };
  const header = assets.headerMarkup.replace(/@(ATTRS|LOGO|HOME|NAME|NAV|ACCOUNT)@/g, (_, key: string) => values[key] ?? "");
  const note = opts.flash ? `<div class=flash>${e(opts.flash)}</div>` : "";
  const titleText = tabTitle(opts.site, opts.title);

  return `<!doctype html><html><head><meta charset=utf-8>
<meta name=viewport content="width=device-width, initial-scale=1"><title>${e(titleText)}</title>${opts.extraHead || ""}
<script data-site-csp>${assets.script}${opts.extraScript || ""}</script><style>${assets.style}${ACCOUNT_MENU_CSS}${opts.extraCss || ""}</style></head><body>
${header}
<main>${note}${opts.body}</main></body></html>`;
}
