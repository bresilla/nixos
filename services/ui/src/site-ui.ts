import { ICONS, PAGE_NAMES, SERVICES } from "./tokens";
import { escapeHtml, HEADER_MARKUP } from "./runtime/header";

export type State = "ok" | "warn" | "fail" | "none";
export type NavLink = readonly [key: string, href: string, label: string];
export type Crumb = readonly [href: string, label: string];
export type TabItem = readonly [
  href: string,
  label: string,
  ico: string,
  count?: number | string,
  state?: State | "",
  on?: boolean,
];

export interface PageOptions {
  site: string;
  title: string;
  body: string;
  links: readonly NavLink[];
  active: string;
  name?: string | null;
  here?: string;
  flash?: string;
  style: string;
  script: string;
  logo: string;
  accountExtra?: string;
  signIn?: boolean;
}

export const SIGN_OUT = "/oauth2/sign_out?rd=https%3A%2F%2Fgate.bresilla.com%2Fui%2Flogout";
export const RANK: Record<State, number> = { ok: 0, none: 0, warn: 1, fail: 2 };
export const PAGE_NAME_SET = new Set<string>(PAGE_NAMES);
export { SERVICES };

export function icon(name: string): string {
  const shape = ICONS[name];
  if (!shape) return "";
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
}

export function tabTitle(site: string, title: string): string {
  const page = PAGE_NAME_SET.has(title) ? title.slice(0, 1).toUpperCase() + title.slice(1) : title;
  return page && page !== site ? `${page} · ${site}` : site;
}

export function page(opts: PageOptions): string {
  const e = escapeHtml;
  const nav = opts.links
    .map(([key, href, label]) => `<a href="${e(href)}" ${key === opts.active ? "class=on aria-current=location" : ""}>${e(label)}</a>`)
    .join("");
  const account =
    (opts.accountExtra || "") +
    (opts.name
      ? `<details class=site-account><summary aria-label="${e(opts.name)} account">${icon("user")}</summary><div><span class=mute>${e(opts.name)}</span><a href="${SIGN_OUT}" class=item>Sign out</a></div></details>`
      : opts.signIn !== false
        ? `<a href="/oauth2/start?rd=${encodeURIComponent(opts.here || "/")}" class=item>Sign in</a>`
        : "");
  const values: Record<string, string> = {
    ATTRS: "",
    LOGO: opts.logo,
    HOME: "/",
    NAME: e(opts.site),
    NAV: nav,
    ACCOUNT: account,
  };
  const header = HEADER_MARKUP.replace(/@(ATTRS|LOGO|HOME|NAME|NAV|ACCOUNT)@/g, (_, key: string) => values[key] ?? "");
  const note = opts.flash ? `<div class=flash>${e(opts.flash)}</div>` : "";
  return `<!doctype html><html><head><meta charset=utf-8>
<meta name=viewport content="width=device-width, initial-scale=1"><title>${e(tabTitle(opts.site, opts.title))}</title>
<script>${opts.script}</script><style>${opts.style}</style></head><body>
${header}
<main>${note}${opts.body}</main></body></html>`;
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

export function tabs(items: readonly TabItem[]): string {
  if (!items.length) return "";
  const e = escapeHtml;
  const out = items
    .map(([href, label, ico, count, state, on]) => {
      const badge = count ? `<span class="count ${state || ""}">${e(String(count))}</span>` : "";
      return `<a href="${e(href)}" ${on ? "class=on aria-current=page" : ""}>${icon(ico)}<span class=label>${e(label)}</span>${badge}</a>`;
    })
    .join("");
  return `<nav class=tabs aria-label="Page tabs">${out}</nav>`;
}

export function band(
  title: string,
  ico = "",
  opts: { crumbs?: readonly Crumb[]; summary?: string; items?: readonly TabItem[]; small?: string } = {},
): string {
  const e = escapeHtml;
  const trail = (opts.crumbs || []).map(([href, label]) => `<a href="${e(href)}">${e(label)}</a><span class=sep aria-hidden=true>/</span>`).join("");
  const small = opts.small ? ` <small>${e(opts.small)}</small>` : "";
  const head = `<div class=head><div class=title>${icon(ico)}${trail}<strong>${e(title)}</strong>${small}</div><div class=summary>${opts.summary || ""}</div></div>`;
  return `<div class=band>${head}${tabs(opts.items || [])}</div>`;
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

export function segmented(items: readonly (readonly [href: string, label: string, on: boolean, ico?: string])[]): string {
  const e = escapeHtml;
  const links = items
    .map(([href, label, on, ico]) => `<a href="${e(href)}" class="${on ? "on" : ""}">${ico ? icon(ico) : ""}${e(label)}</a>`)
    .join("");
  return `<div class=seg>${links}</div>`;
}

export function box(title: string, body: string, ico = "", end = "", padded = true): string {
  const e = escapeHtml;
  const head = `<div class=bh>${ico ? icon(ico) : ""}<b>${e(title)}</b>${end ? `<span class=end>${end}</span>` : ""}</div>`;
  return `<div class=box>${head}${padded ? `<div class=bb>${body}</div>` : body}</div>`;
}
