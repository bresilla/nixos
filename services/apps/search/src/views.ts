import { createHmac } from "node:crypto";
import clientJs from "./client.js" with { type: "text" };
import searchCss from "./search.css" with { type: "text" };
import type { SiteUiAssets, TabItem } from "../../../lib";
import { band, escapeHtml, icon, renderPage, safeHttpUrl, section, tabs } from "../../../lib";
import { groupBySite, localAnswerHtml, rerankResults, siteOf } from "./answers";
import type {
  EngineInfo,
  Infobox,
  ModelResult,
  OwnItem,
  PaperResult,
  QueryPayload,
  ReadResult,
  SiteVerdict,
  UserHistory,
  UserPrefs,
  WebResult,
} from "./types";
import { BANGS, CATEGORIES, ELSEWHERE, FEATURES, SEARCH_LINKS, SOURCE_URL, TIMES } from "./types";

const EXTRA_HEAD =
  '<link rel=search type="application/opensearchdescription+xml" title=search href="/opensearch.xml"><link rel=icon href="/favicon.svg">';

function signedProxy(secret: string, path: string, url: string): string {
  if (!url) return "";
  if (url.startsWith("data:")) return url;
  const full = safeHttpUrl(url.startsWith("//") ? `https:${url}` : url);
  if (!full) return "";
  if (!secret) return full;
  const sig = createHmac("sha256", secret).update(full).digest("hex");
  return `${path}?url=${encodeURIComponent(full)}&h=${sig}`;
}

function faviconUrl(secret: string, url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return signedProxy(secret, "/favicon_proxy", `${u.protocol}//${u.host}`);
  } catch {
    return "";
  }
}

export function searchLink(q: string, over: { c?: string; t?: string; p?: number } = {}): string {
  const params = new URLSearchParams({ q });
  if (over.c && over.c !== "general") params.set("c", over.c);
  if (over.t) params.set("t", over.t);
  if (over.p && over.p > 1) params.set("p", String(over.p));
  return `/search?${params.toString()}`;
}

function searchBox(assets: SiteUiAssets, q = "", category = "general", autofocus = false): string {
  const e = escapeHtml;
  const keep = category !== "general" ? `<input type=hidden name=c value="${e(category)}">` : "";
  return (
    `<form class=q action=/search method=get role=search>` +
    `<input type=search name=q value="${e(q)}" placeholder="Search the web" autocomplete=off spellcheck=false aria-label=Search${autofocus ? " autofocus" : ""}>${keep}` +
    `<ul class=suggest></ul><button type=submit aria-label="Search">${icon(assets, "search")}<span>Search</span></button></form>`
  );
}

export function renderSearchShell(
  assets: SiteUiAssets,
  opts: { title: string; body: string; user: string | null; here: string; active?: string },
): string {
  return renderPage(assets, {
    site: "search",
    title: opts.title,
    body: opts.body,
    links: SEARCH_LINKS,
    active: opts.active ?? "search",
    user: opts.user,
    here: opts.here,
    extraCss: searchCss,
    extraScript: `\n${clientJs}`,
    extraHead: EXTRA_HEAD,
    accountMenuItems: opts.user ? [["/settings", "Settings", "settings"]] : undefined,
  });
}

/* Renders / — Home page with animated pixel-glitch logo, search box, recent searches, shortcuts. */
export function renderHomePage(assets: SiteUiAssets, user: string | null, history: UserHistory): string {
  const e = escapeHtml;
  let recentHtml = "";
  if (user) {
    if (!history.on) {
      recentHtml = '<div class=recent><button type=button data-hist=on>Remember my searches</button></div>';
    } else {
      const chips = history.items
        .slice(0, 12)
        .map((x) => `<span class=chip><a href="${e(searchLink(x))}">${e(x)}</a><button type=button data-hist=forget data-q="${e(x)}" title="Forget">×</button></span>`)
        .join("");
      recentHtml =
        `<div class=recent>${chips || '<span class=mute>No searches yet.</span>'}` +
        `<span class=hist-acts><button type=button data-hist=clear>clear</button><button type=button data-hist=off>stop remembering</button></span></div>`;
    }
  }
  const own = Object.keys(BANGS)
    .map((b) => `<code>!${e(b)}</code>`)
    .join(" ");
  const body =
    `<div class=home><div class="mark big">${assets.logo}</div>${searchBox(assets, "", "general", true)}${recentHtml}` +
    `<div class=hint><kbd>/</kbd> to search · <kbd>j</kbd> <kbd>k</kbd> to move · <kbd>1</kbd>–<kbd>9</kbd> to open · ` +
    `<kbd>a</kbd> to ask · <kbd>r</kbd> to read · <kbd>b</kbd> to block<br>` +
    `<code>!w</code> <code>!gh</code> <code>!yt</code> to pick an engine · <code>!!g</code> to go straight there · ` +
    `mine: ${own} · end with <code>?</code> for a quick answer</div></div>`;
  return renderSearchShell(assets, { title: "search", body, user, here: "/" });
}

function shapeStyle(r: WebResult): string {
  const m = String(r.resolution ?? "").toLowerCase().replace(/\s+/g, "").split("x");
  if (m.length !== 2) return "";
  const w = Number(m[0]);
  const h = Number(m[1]);
  if (!w || !h) return "";
  return `--ar:${Math.max(0.4, Math.min(w / h, 3)).toFixed(3)};`;
}

function parseMetadata(r: WebResult): Record<string, string> {
  if (r.metadata && typeof r.metadata === "object") return r.metadata;
  const out: Record<string, string> = {};
  for (const part of String(r.metadata ?? "").split(" | ")) {
    const idx = part.indexOf(":");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function rankControls(url: string, said?: SiteVerdict | null): string {
  const site = siteOf(url);
  if (!site) return "";
  const buttons = (
    [
      ["raise", "▲ raise", "Show first:"],
      ["lower", "▼ lower", "Show last:"],
      ["block", "⊘ block", "Never show:"],
    ] as const
  )
    .map(([act, label, tip]) => `<button type=button data-act=${act} class="${said === act ? "on" : ""}" title="${tip} ${escapeHtml(site)}">${label}</button>`)
    .join("");
  return `<div class=rank data-site="${escapeHtml(site)}">${buttons}</div>`;
}

function renderHit(secret: string, r: WebResult, i: number, signedIn: boolean, prefs: UserPrefs): string {
  const e = escapeHtml;
  const rawUrl = r.url || "";
  const url = safeHttpUrl(rawUrl);
  let where = rawUrl;
  const isHttp = Boolean(url);
  if (url) {
    const u = new URL(url);
    where = u.host + (u.pathname !== "/" ? u.pathname : "");
  }
  const fav = url ? faviconUrl(secret, url) : "";
  const said = r._verdict ?? null;
  const pin = said === "raise" ? '<span class=pin>★ raised</span>' : "";
  const titleHtml = url
    ? `<a href="${e(url)}" rel="noreferrer noopener">${e(r.title || url)}</a>`
    : `<span>${e(r.title || rawUrl)}</span>`;
  const head =
    `<div class=where>${fav ? `<img src="${e(fav)}" alt="" loading=lazy>` : ""}<span>${e(where)}</span></div>` +
    `<h3>${titleHtml}${pin}</h3>`;
  const meta: string[] = [];
  if (r.publishedDate) meta.push(`<span>${e(String(r.publishedDate).slice(0, 10))}</span>`);
  if (r.author) meta.push(`<span>${e(r.author)}</span>`);
  for (const eng of r.engines ?? (r.engine ? [r.engine] : [])) {
    if (eng) meta.push(`<span class=eng>${e(eng)}</span>`);
  }
  if (isHttp && prefs.tools) {
    meta.push(`<a class=tool href="https://web.archive.org/web/2/${e(url)}" rel="noreferrer noopener" title="The Wayback Machine's copy">archived</a>`);
    meta.push(`<a class=tool data-read="${e(url)}" href="/read?url=${encodeURIComponent(url)}" title="Read its text here (r)">read</a>`);
  }
  const more = (r._more ?? [])
    .map((m) => {
      const mUrl = safeHttpUrl(m.url);
      return mUrl ? `<a href="${e(mUrl)}" rel="noreferrer noopener">${e(m.title || mUrl)}</a>` : "";
    })
    .filter(Boolean)
    .join("");
  const inner = `${head}${r.content ? `<p>${e(r.content)}</p>` : ""}${more ? `<div class=sub>${more}</div>` : ""}<div class=meta>${meta.join("")}</div>`;
  const rank = signedIn && prefs.rank ? rankControls(url, said) : "";
  const kind = said === "lower" ? " lowered" : "";
  const rawThumb = r.thumbnail || ((r.template || "").includes("video") ? r.img_src : "");
  const thumb = rawThumb ? signedProxy(secret, "/image_proxy", rawThumb) : "";
  if (thumb) {
    return `<div class="hit media${kind}" style="--i:${Math.min(i, 14)}"><img class=thumb src="${e(thumb)}" alt="" loading=lazy><div>${inner}</div>${rank}</div>`;
  }
  return `<div class="hit${kind}" style="--i:${Math.min(i, 14)}">${inner}${rank}</div>`;
}

function renderVideoTile(assets: SiteUiAssets, secret: string, r: WebResult, i: number): string {
  const e = escapeHtml;
  const url = safeHttpUrl(r.url);
  if (!url) return "";
  const meta = parseMetadata(r);
  const thumb = signedProxy(secret, "/image_proxy", r.thumbnail || r.img_src || "");
  const pic = thumb ? `<img src="${e(thumb)}" alt="" loading=lazy>` : "";
  const len = meta.length || "";
  const badge = len ? `<span class=len>${e(len)}</span>` : "";
  const when = meta.published || (r.publishedDate ? String(r.publishedDate).slice(0, 10) : "");
  const facts = [r.author, meta.views, when].filter(Boolean).map((x) => e(x!)).join(" · ");
  return (
    `<a class=vid href="${e(url)}" rel="noreferrer noopener" style="--i:${Math.min(i, 30)}">` +
    `<span class=frame>${pic}${badge}<span class=play>${icon(assets, "play")}</span></span>` +
    `<span class=vt>${e(r.title || url)}</span><span class=vm>${facts}</span><span class=vs>${e(siteOf(url))}</span></a>`
  );
}

function renderImageTile(secret: string, r: WebResult, i: number): string {
  const e = escapeHtml;
  const src = safeHttpUrl(r.thumbnail || r.thumbnail_src || r.img_src || "");
  const full = safeHttpUrl(r.img_src) || src;
  const pageUrl = safeHttpUrl(r.url) || full;
  if (!pageUrl || !src) return "";
  const facts = [r.resolution, r.img_format].filter(Boolean).join(" · ");
  return (
    `<a href="${e(pageUrl)}" title="${e(r.title || "")}" rel="noreferrer noopener" style="--i:${Math.min(i, 30)};${shapeStyle(r)}"` +
    ` data-full="${e(signedProxy(secret, "/image_proxy", full))}" data-raw="${e(full)}" data-facts="${e(facts)}">` +
    `<span class=frame><img src="${e(signedProxy(secret, "/image_proxy", src))}" alt="" loading=lazy></span>` +
    `<span>${e(r.title || "")}</span><span>${e(siteOf(pageUrl))}</span></a>`
  );
}

function renderPaper(r: PaperResult, i: number): string {
  const e = escapeHtml;
  const who = r.authors.slice(0, 4).join(", ") + (r.authors.length > 4 ? ` + ${r.authors.length - 4} more` : "");
  const facts = [r.venue, r.year ? String(r.year) : "", r.type, r.cites ? `${r.cites.toLocaleString()} citations` : ""].filter(Boolean);
  const url = safeHttpUrl(r.url);
  const pdf = safeHttpUrl(r.pdf);
  const doi = safeHttpUrl(r.doi);
  const links = [pdf ? `<a class=tool href="${e(pdf)}" rel="noreferrer noopener">PDF</a>` : "", doi ? `<a class=tool href="${e(doi)}" rel="noreferrer noopener">DOI</a>` : ""].join("");
  const abs = r.abstract ? `<p class=abstract title="Show all">${e(r.abstract)}</p>` : '<p class="abstract none">No abstract.</p>';
  const titleHtml = url ? `<a href="${e(url)}" rel="noreferrer noopener">${e(r.title)}</a>` : `<span>${e(r.title)}</span>`;
  return `<div class="hit paper" style="--i:${Math.min(i, 14)}"><h3>${titleHtml}</h3><div class=authors>${e(who)}</div><div class=meta><span>${e(facts.join(" · "))}</span>${links}</div>${abs}</div>`;
}

function renderModelTile(secret: string, r: ModelResult, i: number): string {
  const e = escapeHtml;
  const url = safeHttpUrl(r.url);
  if (!url) return "";
  const fav = r.site ? faviconUrl(secret, `https://${r.site}`) : "";
  const thumb = signedProxy(secret, "/image_proxy", r.thumb);
  const pic = thumb
    ? `<img src="${e(thumb)}" alt="" loading=lazy>`
    : `<span class=noimg>${fav ? `<img src="${e(fav)}" alt="">` : ""}</span>`;
  const facts = [r.by ? `by ${r.by}` : "", r.likes ? `♥ ${r.likes.toLocaleString()}` : "", r.note].filter(Boolean);
  return `<a class="vid model" href="${e(url)}" rel="noreferrer noopener" style="--i:${Math.min(i, 30)}"><span class=frame>${pic}</span><span class=vt>${e(r.title)}</span><span class=vm>${e(facts.join(" · "))}</span><span class=vs>${e(r.site.replace(/^www\./, ""))}</span></a>`;
}

function renderYours(assets: SiteUiAssets, items: OwnItem[]): string {
  if (!items.length) return "";
  const e = escapeHtml;
  const icoMap: Record<OwnItem["kind"], string> = { repo: "repo", project: "folder", task: "check", plan: "paths" };
  const rows = items
    .slice(0, 8)
    .map((x) => {
      const url = safeHttpUrl(x.url);
      return url ? `<a href="${e(url)}" rel="noreferrer noopener"><span class=k>${icon(assets, icoMap[x.kind])}</span><span class=t>${e(x.title)}</span><span class=n>${e(x.note)}</span></a>` : "";
    })
    .filter(Boolean)
    .join("");
  if (!rows) return "";
  return `<div class=yours><h4>${icon(assets, "user")}<span>Yours</span></h4>${rows}</div>`;
}

function sideBox(assets: SiteUiAssets, title: string, ico: string, body: string): string {
  return `<section class=sbox><h4>${icon(assets, ico)}<span>${escapeHtml(title)}</span></h4>${body}</section>`;
}

function renderInfobox(secret: string, b: Infobox): string {
  const e = escapeHtml;
  const imgUrl = signedProxy(secret, "/image_proxy", b.img_src || "");
  const img = imgUrl ? `<div class=pic><img src="${e(imgUrl)}" alt=""></div>` : "";
  const pairs: [string, string][] = Array.isArray(b.attributes)
    ? b.attributes.map((a) => [a.label, a.value])
    : Object.entries(b.attributes ?? {});
  const attrs = pairs
    .slice(0, 12)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v)}</dd>`)
    .join("");
  const urls = (b.urls ?? [])
    .slice(0, 6)
    .map((u) => {
      const safe = safeHttpUrl(u.url);
      return safe ? `<a href="${e(safe)}" rel="noreferrer noopener">${e(u.title)}</a>` : "";
    })
    .filter(Boolean)
    .join("");
  const about = b.content ? `<p class=about title="Show all">${e(b.content)}</p>` : "";
  const src = b.engine ? `<span class=source>${e(b.engine.replaceAll("_", " "))}</span>` : "";
  return `<div class=infobox>${img}<div class=body><div class=top><h3>${e(b.infobox || b.title || "")}</h3>${src}</div>${about}${attrs ? `<dl>${attrs}</dl>` : ""}${urls ? `<div class=links>${urls}</div>` : ""}</div></div>`;
}

function renderSourcesBox(assets: SiteUiAssets, results: WebResult[]): string {
  const e = escapeHtml;
  const counts = new Map<string, number>();
  for (const r of results) {
    for (const eng of r.engines ?? (r.engine ? [r.engine] : [])) {
      if (eng) counts.set(eng, (counts.get(eng) ?? 0) + 1);
    }
  }
  if (!counts.size) return "";
  const top = Math.max(...counts.values());
  const rows = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, n]) => `<div class=src><span>${e(name)}</span><i style="--w:${(n / top).toFixed(2)}"></i><b>${n}</b></div>`)
    .join("");
  return sideBox(assets, "Sources", "server", rows);
}

/* Renders /search — Full search results across all 6 tabs, local answers, AI box, Yours, strips, sidebar. */
export function renderResultsPage(
  assets: SiteUiAssets,
  data: QueryPayload,
  opts: { q: string; category: string; when: string; page: number; user: string | null; prefs: UserPrefs; sites: Record<string, SiteVerdict>; secret: string },
): string {
  const e = escapeHtml;
  const { q, category, when, page, user, prefs, sites, secret } = opts;
  const here = searchLink(q, { c: category, t: when, p: page });
  const tabItems: TabItem[] = CATEGORIES.map(([key, label, ico]) => [searchLink(q, { c: key, t: when }), label, ico, "", "", key === category]);
  const times = TIMES.map(([key, label]) => `<a href="${e(searchLink(q, { c: category, t: key }))}" class="${key === when ? "on" : ""}">${e(label)}</a>`).join("");
  const bandHtml = `<div class="band qband"><div class="head">${searchBox(assets, q, category)}</div>${tabs(assets, tabItems)}</div>`;

  const ranked = rerankResults(data.results as WebResult[], sites);
  let results = ranked.results;
  const hidden = ranked.hidden;
  if (category === "general" && prefs.group) results = groupBySite(results);

  const summary =
    `${results.length} results` +
    (data.number_of_results > results.length ? ` of about ${data.number_of_results.toLocaleString()}` : "");
  const firstWeb = category === "general" && page === 1 && !q.startsWith("!");

  let main = firstWeb && prefs.answers ? localAnswerHtml(q) : "";
  if (firstWeb && prefs.ai && prefs.ollama) {
    const auto = prefs.ai_auto && q.trim().endsWith("?") ? " data-auto=1" : "";
    main += `<div class=ai data-q="${e(q)}"${auto}><button type=button class=ask>✦ Quick answer <kbd>a</kbd></button><div class=said></div><ol class=cites></ol></div>`;
  }
  if (firstWeb && prefs.yours) main += renderYours(assets, data.strips.own);
  for (const a of data.answers) {
    if (typeof a === "string") main += `<div class=answer>${e(a)}</div>`;
    else {
      const aUrl = safeHttpUrl(a.url);
      main += `<div class=answer>${e(a.answer || a.content || "")}${aUrl ? ` <a href="${e(aUrl)}" rel="noreferrer noopener">source</a>` : ""}</div>`;
    }
  }
  if (data.corrections.length) {
    main +=
      "<div class=did>Did you mean " +
      data.corrections.slice(0, 3).map((c) => `<a href="${e(searchLink(c, { c: category, t: when }))}">${e(c)}</a>`).join(", ") +
      "?</div>";
  }

  if (category === "images") {
    main += `<div class=images>${results.map((r, i) => renderImageTile(secret, r, i)).join("")}</div>`;
  } else if (category === "videos") {
    main += `<div class=videos>${results.map((r, i) => renderVideoTile(assets, secret, r, i)).join("")}</div>`;
  } else if (category === "models") {
    main += `<div class=videos>${(data.results as ModelResult[]).map((r, i) => renderModelTile(secret, r, i)).join("")}</div>`;
  } else if (category === "science") {
    main += (data.results as PaperResult[]).map((r, i) => renderPaper(r, i)).join("");
  } else {
    let imgStrip = "";
    const stripImgs = rerankResults(data.strips.images, sites).results.slice(0, 8);
    if (stripImgs.length) {
      const tiles = stripImgs
        .map((r) => {
          const src = signedProxy(secret, "/image_proxy", r.thumbnail || r.thumbnail_src || r.img_src || "");
          const href = safeHttpUrl(r.url) || safeHttpUrl(r.img_src);
          return src && href
            ? `<a href="${e(href)}" rel="noreferrer noopener" style="${shapeStyle(r)}" title="${e(r.title || "")}"><img src="${e(src)}" alt="" loading=lazy></a>`
            : "";
        })
        .join("");
      if (tiles) imgStrip = `<div class=strip><h4><span>Images</span><a href="${e(searchLink(q, { c: "images" }))}">all images →</a></h4><div class=row>${tiles}</div></div>`;
    }
    let vidStrip = "";
    const stripVids = rerankResults(data.strips.videos, sites).results.slice(0, 3);
    if (stripVids.length) {
      vidStrip = `<div class=strip><h4><span>Videos</span><a href="${e(searchLink(q, { c: "videos" }))}">all videos →</a></h4><div class=videos>${stripVids.map((r, i) => renderVideoTile(assets, secret, r, i)).join("")}</div></div>`;
    }
    results.forEach((r, i) => {
      main += renderHit(secret, r, i, Boolean(user), prefs);
      if (i === 1 && imgStrip) {
        main += imgStrip;
        imgStrip = "";
      } else if (i === 3 && vidStrip) {
        main += vidStrip;
        vidStrip = "";
      }
    });
    main += imgStrip + vidStrip;
  }

  if (!results.length && !data.answers.length) main += `<div class=empty>Nothing found for <b>${e(q)}</b>.</div>`;
  if (hidden) main += `<div class=hidden-note>${hidden} result${hidden > 1 ? "s" : ""} from blocked sites left out · <a href="/sites">sites</a></div>`;

  let nav = "";
  if (page > 1) nav += `<a href="${e(searchLink(q, { c: category, t: when, p: page - 1 }))}">← Previous</a>`;
  if (results.length) nav += `<span class=mute>page ${page}</span><a href="${e(searchLink(q, { c: category, t: when, p: page + 1 }))}">Next →</a>`;

  const slowNote = data.unresponsive_engines.length
    ? `<div class=slow>No answer from ${data.unresponsive_engines.map((s) => e(Array.isArray(s) ? s[0] : s)).join(", ")}</div>`
    : "";

  let side = data.infoboxes.slice(0, 2).map((b) => renderInfobox(secret, b)).join("");
  if (data.suggestions.length) {
    side += sideBox(
      assets,
      "Related searches",
      "search",
      `<div class=related>${data.suggestions.slice(0, 8).map((s) => `<a href="${e(searchLink(s, { c: category }))}">${icon(assets, "search")}<span>${e(s)}</span></a>`).join("")}</div>`,
    );
  }
  const wide = category === "images" || category === "videos" || category === "models";
  if (!wide) {
    const bangs = ELSEWHERE.map(([label, base]) => `<a href="${e(base + encodeURIComponent(q))}" rel="noreferrer noopener">${e(label)}</a>`).join("");
    side += sideBox(assets, "Search elsewhere", "globe", `<div class=bangs>${bangs}</div>`) + renderSourcesBox(assets, results);
  }

  const body =
    `${bandHtml}<div class=filters>${times}<span class=count>${e(summary)}</span></div>` +
    `<div class="layout${wide ? " wide" : ""}"><div><div class=results>${main}</div><div class=pages>${nav}</div>${slowNote}</div><aside>${side}</aside></div>`;
  return renderSearchShell(assets, { title: q, body, user, here });
}

/* Renders /sites — Raised, Lowered, Blocked site rules. */
export function renderSitesPage(assets: SiteUiAssets, user: string | null, sites: Record<string, SiteVerdict>, secret: string): string {
  const e = escapeHtml;
  if (!user) {
    return renderSearchShell(assets, { title: "sites", body: band(assets, "Sites", "globe") + '<div class=empty>Sign in to raise, lower or block sites.</div>', user, here: "/sites", active: "sites" });
  }
  const groups = (
    [
      ["raise", "Raised: shown first"],
      ["lower", "Lowered: shown last"],
      ["block", "Blocked: never shown"],
    ] as const
  )
    .map(([act, title]) => {
      const rows = Object.entries(sites)
        .filter(([, v]) => v === act)
        .map(([s]) => s)
        .sort()
        .map((s) => `<div class=site-row data-site="${e(s)}"><img src="${e(faviconUrl(secret, `https://${s}`))}" alt="" loading=lazy><b>${e(s)}</b><button type=button data-act=clear>remove</button></div>`)
        .join("");
      return section(title, rows ? `<div class=site-list>${rows}</div>` : '<div class=mute>None yet.</div>');
    })
    .join("");
  const body = band(assets, "Sites", "globe", { summary: `${Object.keys(sites).length} sites · hover a result and use ▲ ▼ ⊘ to add one` }) + groups;
  return renderSearchShell(assets, { title: "sites", body, user, here: "/sites", active: "sites" });
}

/* Renders /settings — 8 feature toggles + Ollama model picker. */
export function renderSettingsPage(assets: SiteUiAssets, user: string | null, prefs: UserPrefs): string {
  const e = escapeHtml;
  if (!user) {
    return renderSearchShell(assets, { title: "settings", body: band(assets, "Settings", "settings") + '<div class=empty>Sign in to change settings.</div>', user, here: "/settings", active: "settings" });
  }
  const switches = FEATURES.map(
    ([key, title, about]) =>
      `<label class=switch><input type=checkbox data-pref="${key}"${prefs[key] ? " checked" : ""}><span class=knob></span><span class=what><b>${e(title)}</b><span>${e(about)}</span></span></label>`,
  ).join("");
  const addr = prefs.ollama.replace(/^http:\/\//, "");
  const model =
    `<div class=field><label for=addr>Ollama</label><input id=addr value="${e(addr)}" placeholder="lama.netbird:11434" spellcheck=false><button type=button class=test>Load models</button></div>` +
    `<div class=field><label for=model>Model</label><select id=model data-now="${e(prefs.model)}"><option value="${e(prefs.model)}">${e(prefs.model)}</option></select><button type=button class=save>Save</button></div>` +
    `<div class=note>Any NetBird machine by name or address, like <code>tron.netbird:11434</code>; hive lets search reach them on port 11434 only. <span class=state></span></div>`;
  const body =
    band(assets, "Settings", "settings", { summary: "saved for your login; switches take effect on the next search" }) +
    section("Features", `<div class=switches>${switches}</div>`) +
    section("Quick answer model", `<div class=model-form>${model}</div>`);
  return renderSearchShell(assets, { title: "settings", body, user, here: "/settings", active: "settings" });
}

/* Renders /engines — Per-user engine switches grouped by category. */
export function renderEnginesPage(assets: SiteUiAssets, user: string | null, engines: EngineInfo[], prefs: UserPrefs): string {
  const e = escapeHtml;
  const off = new Set(user ? prefs.off : []);
  const running = engines.filter((x) => x.enabled).sort((a, b) => (a.categories[0] || "~").localeCompare(b.categories[0] || "~") || a.name.localeCompare(b.name));
  const idle = engines.filter((x) => !x.enabled).map((x) => x.name).sort();
  const groups = new Map<string, EngineInfo[]>();
  for (const x of running) {
    const cat = x.categories[0] || "other";
    const list = groups.get(cat) ?? [];
    list.push(x);
    groups.set(cat, list);
  }
  let sectionsHtml = "";
  for (const [cat, items] of groups.entries()) {
    const rows = items
      .map(
        (x) =>
          `<label class=switch><input type=checkbox data-engine="${e(x.name)}"${off.has(x.name) ? "" : " checked"}${user ? "" : " disabled"}><span class=knob></span><span class=what><b>${e(x.name)}</b><span>${e(x.categories.join(", "))}</span></span></label>`,
      )
      .join("");
    sectionsHtml += section(cat.slice(0, 1).toUpperCase() + cat.slice(1), `<div class="switches engines">${rows}</div>`);
  }
  if (idle.length) sectionsHtml += section("Not run by searx", `<div class=mute>${e(idle.join(", "))}</div>`);
  const onCount = running.filter((x) => !off.has(x.name)).length;
  const body =
    band(assets, "Engines", "search", { summary: `${onCount} of ${running.length} on for you · <a href="${SOURCE_URL}">searx source</a> (AGPL-3.0)` }) +
    sectionsHtml;
  return renderSearchShell(assets, { title: "engines", body, user, here: "/engines", active: "engines" });
}

/* Renders /read — Standalone reader page. */
export function renderReaderPage(assets: SiteUiAssets, got: ReadResult, user: string | null): string {
  const e = escapeHtml;
  const safeUrl = safeHttpUrl(got.url);
  let inner: string;
  if (got.error) {
    const fallbackLink = safeUrl ? ` · <a href="${e(safeUrl)}" rel="noreferrer noopener">open the page</a>` : "";
    inner = `<div class=empty>Could not read it: ${e(got.error)}${fallbackLink}</div>`;
  } else {
    const tagMap: Record<string, string> = { h: "h3", li: "li", pre: "pre", q: "blockquote", p: "p" };
    const blocks = (got.blocks ?? []).map(([t, s]) => `<${tagMap[t] || "p"}>${e(s)}</${tagMap[t] || "p"}>`).join("") || '<div class=empty>No readable text on this page.</div>';
    const origLink = safeUrl ? `<a class=orig href="${e(safeUrl)}" rel="noreferrer noopener">open the original →</a>` : "";
    inner = `<article class=reader><div class=where>${e(got.site || "")}</div><h2>${e(got.title || got.url)}</h2>${origLink}${blocks}</article>`;
  }
  return renderSearchShell(assets, { title: got.title || "read", body: `<div class=readwrap>${inner}</div>`, user, here: "/read" });
}

export function renderOpenSearchXml(domain: string): string {
  const base = `https://${domain}`;
  return `<?xml version="1.0" encoding="utf-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/" xmlns:moz="http://www.mozilla.org/2006/browser/search/">
  <ShortName>search</ShortName>
  <Description>search.bresilla.com</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Image type="image/svg+xml">${base}/favicon.svg</Image>
  <Url type="text/html" method="get" template="${base}/search?q={searchTerms}"/>
  <Url type="application/x-suggestions+json" method="get" template="${base}/ac?q={searchTerms}"/>
  <moz:SearchForm>${base}/</moz:SearchForm>
</OpenSearchDescription>`;
}
