import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { extractReadable, siteOf, verdictFor } from "./answers";
import type { EngineInfo, ModelResult, OwnItem, PaperResult, QueryPayload, ReadResult, SiteVerdict, UserHistory, UserPrefs, WebResult } from "./types";
import { defaultPrefs, FEATURES, SITE_TABS } from "./types";

const BOOL_FLAGS = new Set(["json"]);

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (BOOL_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined) flags[key] = true;
        else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string {
  const v = flags[key];
  return typeof v === "string" ? v : "";
}

function safeUser(user: string): string {
  return user.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(dir: string, file: string, data: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, file);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), "utf8");
  renameSync(tmp, target);
}

function isIpv4InNetbird(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isPublicIpv4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return false;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
  if (p[0] === 192 && p[1] === 168) return false;
  if (p[0] === 169 && p[1] === 254) return false;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
  return p[0] < 224;
}

function isPublicIpv6(rawIp: string): boolean {
  const ip = rawIp.split("%")[0].toLowerCase();
  if (ip === "::" || ip === "::1") return false;
  const v4MappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4MappedDotted) return isPublicIpv4(v4MappedDotted[1]);
  const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    return isPublicIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
  }
  const firstSeg = ip.split(":")[0];
  if (!firstSeg) return false;
  const firstWord = parseInt(firstSeg, 16);
  if (!Number.isFinite(firstWord)) return false;
  if ((firstWord & 0xfe00) === 0xfc00) return false;
  if ((firstWord & 0xffc0) === 0xfe80) return false;
  if ((firstWord & 0xff00) === 0xff00) return false;
  return true;
}

function isPublicAddress(rawIp: string): boolean {
  const clean = rawIp.replace(/^\[|\]$/g, "").split("%")[0];
  const ver = isIP(clean);
  if (ver === 4) return isPublicIpv4(clean);
  if (ver === 6) return isPublicIpv6(clean);
  return false;
}

async function assertPublicWebUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("not a web address");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new Error("not a web address");
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new Error("not a public address");
    return u;
  }
  const addrs = await lookup(host, { all: true });
  if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) {
    throw new Error("not a public address");
  }
  return u;
}

async function fetchPublicWithRedirects(rawUrl: string, maxHops = 3): Promise<{ res: Response; finalUrl: string }> {
  let current = rawUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    await assertPublicWebUrl(current);
    const res = await fetch(current, {
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) reader", accept: "text/html,text/plain" },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("broken redirect");
      if (hop === maxHops) throw new Error("too many redirects");
      current = new URL(loc, current).toString();
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error("too many redirects");
}

async function validateOllama(raw: string): Promise<{ address: string | null; error?: string }> {
  const trimmed = raw.trim();
  if (!trimmed) return { address: "" };
  const urlStr = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return { address: null, error: "use host:port, like lama.netbird:11434" };
  }
  if (u.protocol !== "http:" || !u.hostname || (u.pathname !== "" && u.pathname !== "/")) {
    return { address: null, error: "use host:port, like lama.netbird:11434" };
  }
  const port = u.port || "11434";
  if (port !== "11434") {
    return { address: null, error: "only port 11434 is allowed for Ollama" };
  }
  try {
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const addrs = await lookup(host, { all: true });
    if (!addrs.length || !addrs.every((a) => a.family === 4 && isIpv4InNetbird(a.address))) {
      return { address: null, error: "only NetBird machines (100.64.0.0/10) are allowed" };
    }
    return { address: `http://${host}:11434` };
  } catch {
    return { address: null, error: `${u.hostname} does not resolve here` };
  }
}

async function askSearx(
  engineHost: string,
  path: string,
  params: Record<string, string | number>,
  timeoutMs = 15_000,
): Promise<{ status: number; data: unknown; redirect: string | null }> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
  const res = await fetch(`http://${engineHost}${path}?${qs.toString()}`, {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status >= 300 && res.status < 400) {
    return { status: res.status, data: null, redirect: res.headers.get("location") };
  }
  const data = await res.json().catch(() => null);
  return { status: res.status, data, redirect: null };
}

async function fetchOwnRepos(giteaUrl: string, giteaHost: string, q: string): Promise<OwnItem[]> {
  if (!giteaUrl) return [];
  try {
    const res = await fetch(`${giteaUrl.replace(/\/+$/, "")}/api/v1/repos/search?q=${encodeURIComponent(q)}&limit=4&sort=updated`, {
      headers: { host: giteaHost, accept: "application/json" },
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: { full_name?: string; description?: string }[] };
    return (data.data ?? [])
      .filter((r) => r.full_name)
      .map((r) => ({ title: r.full_name!, url: `https://${giteaHost}/${r.full_name}`, kind: "repo" as const, note: (r.description ?? "").slice(0, 120) }));
  } catch {
    return [];
  }
}

async function fetchOwnWork(workUrl: string, tokenFile: string, q: string): Promise<OwnItem[]> {
  if (!workUrl || !existsSync(tokenFile)) return [];
  try {
    const token = readFileSync(tokenFile, "utf8").trim();
    const res = await fetch(`${workUrl.replace(/\/+$/, "")}/api/search?q=${encodeURIComponent(q)}`, {
      headers: { authorization: `Bearer ${token}`, "x-work-machine": "search" },
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      projects?: { name: string; description?: string }[];
      tasks?: { project: string; number: number; title: string; state?: string }[];
      plans?: { project: string; number: number; title: string }[];
    };
    const base = workUrl.replace(/\/+$/, "");
    return [
      ...(data.projects ?? []).slice(0, 3).map((p) => ({ title: p.name, url: `${base}/p/${encodeURIComponent(p.name)}`, kind: "project" as const, note: p.description ?? "" })),
      ...(data.tasks ?? []).slice(0, 3).map((t) => ({ title: t.title, url: `${base}/p/${encodeURIComponent(t.project)}/t/${t.number}`, kind: "task" as const, note: `${t.project} #${t.number} · ${t.state ?? ""}` })),
      ...(data.plans ?? []).slice(0, 2).map((l) => ({ title: l.title, url: `${base}/p/${encodeURIComponent(l.project)}/plans/${l.number}`, kind: "plan" as const, note: `${l.project} plan ${l.number}` })),
    ];
  } catch {
    return [];
  }
}

async function fetchPapers(q: string, pageno: number, when: string): Promise<QueryPayload> {
  const sinceDays: Record<string, number> = { day: 1, week: 7, month: 31, year: 365 };
  const filters = ["type:article|preprint|review"];
  if (when in sinceDays) {
    const d = new Date(Date.now() - sinceDays[when] * 86_400_000).toISOString().slice(0, 10);
    filters.push(`from_publication_date:${d}`);
  }
  const qs = new URLSearchParams({
    search: q,
    filter: filters.join(","),
    "per-page": "20",
    page: String(pageno),
    select: "id,title,publication_year,publication_date,type,doi,cited_by_count,primary_location,open_access,authorships,abstract_inverted_index",
  });
  try {
    const res = await fetch(`https://api.openalex.org/works?${qs.toString()}`, { headers: { "user-agent": "search.bresilla.com", accept: "application/json" } });
    const data = (await res.json()) as { results?: Record<string, unknown>[]; meta?: { count?: number } };
    const results: PaperResult[] = (data.results ?? []).map((w) => {
      const inv = (w.abstract_inverted_index as Record<string, number[]> | null) ?? {};
      const spots: [number, string][] = [];
      for (const [word, ats] of Object.entries(inv)) for (const at of ats) spots.push([at, word]);
      spots.sort((a, b) => a[0] - b[0]);
      const loc = (w.primary_location as Record<string, unknown> | null) ?? {};
      const src = (loc.source as Record<string, unknown> | null) ?? {};
      const oa = (w.open_access as Record<string, unknown> | null) ?? {};
      const authors = Array.isArray(w.authorships)
        ? (w.authorships as { author?: { display_name?: string } }[]).map((a) => a.author?.display_name ?? "").filter(Boolean)
        : [];
      return {
        title: String(w.title ?? ""),
        url: String(w.doi ?? loc.landing_page_url ?? w.id ?? ""),
        abstract: spots.map((s) => s[1]).join(" "),
        year: typeof w.publication_year === "number" ? w.publication_year : null,
        type: String(w.type ?? ""),
        venue: String(src.display_name ?? ""),
        cites: Number(w.cited_by_count ?? 0),
        pdf: String(oa.oa_url ?? ""),
        doi: String(w.doi ?? ""),
        authors,
      };
    });
    return { status: 200, redirect: null, results, number_of_results: data.meta?.count ?? results.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
  } catch (err) {
    return { status: 200, redirect: null, results: [], number_of_results: 0, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [["openalex", err instanceof Error ? err.name : "Error"]], strips: { images: [], videos: [], own: [] } };
  }
}

async function main(): Promise<number> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const stateDir = strFlag(flags, "state-dir") || process.env.SEARCH_STATE_DIR || "/var/lib/search";
  const engineHost = strFlag(flags, "engine") || process.env.SEARCH_ENGINE || "127.0.0.1:8095";
  const giteaUrl = process.env.SEARCH_GITEA || "";
  const giteaHost = process.env.SEARCH_GITEA_HOST || "git.bresilla.com";
  const workUrl = process.env.SEARCH_WORK || "";
  const defaultOllama = process.env.SEARCH_OLLAMA || "";
  const defaultModel = process.env.SEARCH_MODEL || "qwen3:8b";
  const cmd = positional[0] || "";

  const loadPrefs = (user: string): UserPrefs => {
    const base = defaultPrefs(defaultOllama, defaultModel);
    const safe = safeUser(user);
    if (!safe) return base;
    const saved = readJson<Record<string, unknown>>(join(stateDir, "settings", `${safe}.json`), {});
    const out = { ...base };
    for (const [k] of FEATURES) if (typeof saved[k] === "boolean") (out as Record<string, unknown>)[k] = saved[k];
    if (typeof saved.ollama === "string") out.ollama = saved.ollama;
    if (typeof saved.model === "string") out.model = saved.model;
    if (Array.isArray(saved.off)) out.off = saved.off.map(String);
    return out;
  };

  if (cmd === "engines") {
    const res = await askSearx(engineHost, "/config", {}, 8_000);
    const raw = (res.data as { engines?: { name?: string; enabled?: boolean; categories?: string[] }[] } | null)?.engines ?? [];
    const engines: EngineInfo[] = raw
      .filter((e) => e.name)
      .map((e) => ({ name: e.name!, enabled: Boolean(e.enabled), categories: Array.isArray(e.categories) ? e.categories : [] }));
    await Bun.write(Bun.stdout, `${JSON.stringify(engines)}\n`);
    return 0;
  }

  if (cmd === "ac") {
    const q = strFlag(flags, "q");
    if (q.length < 2) {
      await Bun.write(Bun.stdout, `${JSON.stringify([q, []])}\n`);
      return 0;
    }
    const res = await askSearx(engineHost, "/autocompleter", { q }, 4_000);
    const raw = Array.isArray(res.data) ? res.data : [];
    const items = raw.length === 2 && Array.isArray(raw[1]) ? (raw[1] as unknown[]) : raw;
    const clean = items.filter((s): s is string => typeof s === "string" && s.trim().toLowerCase() !== q.trim().toLowerCase());
    await Bun.write(Bun.stdout, `${JSON.stringify([q, clean])}\n`);
    return 0;
  }

  if (cmd === "sites") {
    const sub = positional[1] || "list";
    const user = safeUser(strFlag(flags, "user"));
    if (!user) {
      await Bun.write(Bun.stdout, "{}\n");
      return 0;
    }
    const dir = join(stateDir, "sites");
    const current = readJson<Record<string, SiteVerdict>>(join(dir, `${user}.json`), {});
    if (sub === "set") {
      const site = strFlag(flags, "site").toLowerCase().trim();
      const act = strFlag(flags, "act");
      if (act === "raise" || act === "lower" || act === "block") current[site] = act;
      else delete current[site];
      writeJsonAtomic(dir, `${user}.json`, current);
      await Bun.write(Bun.stdout, `${JSON.stringify({ site, act: current[site] ?? null })}\n`);
      return 0;
    }
    await Bun.write(Bun.stdout, `${JSON.stringify(current)}\n`);
    return 0;
  }

  if (cmd === "prefs") {
    const sub = positional[1] || "get";
    const user = safeUser(strFlag(flags, "user"));
    const cur = loadPrefs(user);
    if (sub === "set" && user) {
      const patch = JSON.parse(strFlag(flags, "patch") || "{}") as Record<string, unknown>;
      for (const [k] of FEATURES) if (typeof patch[k] === "boolean") (cur as Record<string, unknown>)[k] = patch[k];
      if (typeof patch.engine === "string" && typeof patch.on === "boolean") {
        cur.off = [...cur.off.filter((x) => x !== patch.engine), ...(patch.on ? [] : [patch.engine])].sort();
      }
      if (typeof patch.ollama === "string") {
        const checked = await validateOllama(patch.ollama);
        if (checked.address === null) {
          await Bun.write(Bun.stderr, `${checked.error}\n`);
          return 1;
        }
        cur.ollama = checked.address;
      }
      if (typeof patch.model === "string") cur.model = patch.model.trim();
      writeJsonAtomic(join(stateDir, "settings"), `${user}.json`, cur);
    }
    await Bun.write(Bun.stdout, `${JSON.stringify(cur)}\n`);
    return 0;
  }

  if (cmd === "history") {
    const sub = positional[1] || "get";
    const user = safeUser(strFlag(flags, "user"));
    const dir = join(stateDir, "history");
    let h = user ? readJson<UserHistory>(join(dir, `${user}.json`), { on: false, items: [] }) : { on: false, items: [] };
    if (sub === "update" && user) {
      const act = strFlag(flags, "act");
      const q = strFlag(flags, "q");
      if (act === "on") h.on = true;
      else if (act === "off") h = { on: false, items: [] };
      else if (act === "clear") h.items = [];
      else if (act === "forget") h.items = h.items.filter((x) => x !== q);
      else if (act === "add" && h.on && q) h.items = [q, ...h.items.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 30);
      writeJsonAtomic(dir, `${user}.json`, h);
    }
    await Bun.write(Bun.stdout, `${JSON.stringify(h)}\n`);
    return 0;
  }

  if (cmd === "models") {
    const checked = await validateOllama(strFlag(flags, "address"));
    if (!checked.address) {
      await Bun.write(Bun.stdout, `${JSON.stringify({ error: checked.error || "no address" })}\n`);
      return 0;
    }
    try {
      const res = await fetch(`${checked.address}/api/tags`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
      const data = (await res.json()) as { models?: { name?: string }[] };
      const models = (data.models ?? []).map((m) => m.name ?? "").filter(Boolean).sort();
      await Bun.write(Bun.stdout, `${JSON.stringify({ models })}\n`);
    } catch (err) {
      await Bun.write(Bun.stdout, `${JSON.stringify({ error: `no answer from ${checked.address} (${err instanceof Error ? err.name : "Error"})` })}\n`);
    }
    return 0;
  }

  if (cmd === "read") {
    const target = strFlag(flags, "url");
    try {
      const { res, finalUrl } = await fetchPublicWithRedirects(target, 3);
      const ct = res.headers.get("content-type") || "";
      if (!res.ok || (!ct.startsWith("text/html") && !ct.startsWith("text/plain") && !ct.startsWith("application/xhtml"))) {
        throw new Error(`the page answered ${res.status}`);
      }
      const raw = (await res.text()).slice(0, 3 * 1024 * 1024);
      const out: ReadResult = ct.startsWith("text/plain")
        ? { title: finalUrl, site: siteOf(finalUrl), url: finalUrl, blocks: [["pre", raw.slice(0, 20_000)]] }
        : extractReadable(finalUrl, raw);
      await Bun.write(Bun.stdout, `${JSON.stringify(out)}\n`);
    } catch (err) {
      await Bun.write(Bun.stdout, `${JSON.stringify({ error: err instanceof Error ? err.message : "failed", url: target })}\n`);
    }
    return 0;
  }

  if (cmd === "query") {
    const q = strFlag(flags, "q").trim();
    const category = strFlag(flags, "category") || "general";
    const when = strFlag(flags, "time");
    const page = Math.max(1, Math.min(20, Number(strFlag(flags, "page") || "1") || 1));
    const user = strFlag(flags, "user");
    const prefs = loadPrefs(user);

    if (category === "science") {
      await Bun.write(Bun.stdout, `${JSON.stringify(await fetchPapers(q, page, when))}\n`);
      return 0;
    }

    const baseParams: Record<string, string | number> = { q, format: "json", categories: category, pageno: page };
    if (when) baseParams.time_range = when;
    if (prefs.off.length) {
      const cfg = await askSearx(engineHost, "/config", {}, 3_000).catch(() => null);
      const rawEngs = ((cfg?.data as { engines?: { name?: string; enabled?: boolean; categories?: string[] }[] } | null)?.engines ?? []);
      const offSet = new Set(prefs.off);
      const targetCat = category in SITE_TABS ? "general" : category;
      const keep = rawEngs
        .filter((e) => e.name && e.enabled && Array.isArray(e.categories) && e.categories.includes(targetCat) && !offSet.has(e.name))
        .map((e) => e.name!);
      if (keep.length) baseParams.engines = keep.join(",");
    }

    if (category in SITE_TABS) {
      const sites = SITE_TABS[category];
      const joined = `${q} (${sites.map((s) => `site:${s}`).join(" OR ")})`;
      const res = await askSearx(engineHost, "/search", { ...baseParams, categories: "general", q: joined }, 18_000);
      const raw = ((res.data as Record<string, unknown> | null)?.results as WebResult[] | undefined) ?? [];
      const wanted = Object.fromEntries(sites.map((s) => [s, "raise" as SiteVerdict]));
      const filtered = raw.filter((r) => verdictFor(r.url || "", wanted) === "raise");
      const results =
        category === "models"
          ? filtered.map((r): ModelResult => ({ title: r.title ?? "", url: r.url ?? "", thumb: r.thumbnail || r.img_src || "", by: "", likes: 0, note: "", site: siteOf(r.url || "") }))
          : filtered;
      const out: QueryPayload = { status: res.status, redirect: res.redirect, results, number_of_results: results.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
      await Bun.write(Bun.stdout, `${JSON.stringify(out)}\n`);
      return 0;
    }

    const firstWeb = category === "general" && page === 1 && !q.startsWith("!");
    const stripParams: Record<string, string | number> = { q, format: "json", pageno: 1 };
    if (when) stripParams.time_range = when;
    const [main, imgRes, vidRes, repos, work] = await Promise.all([
      askSearx(engineHost, "/search", baseParams, 18_000),
      firstWeb && prefs.strips ? askSearx(engineHost, "/search", { ...stripParams, categories: "images" }, 2_500).catch(() => null) : Promise.resolve(null),
      firstWeb && prefs.strips ? askSearx(engineHost, "/search", { ...stripParams, categories: "videos" }, 2_500).catch(() => null) : Promise.resolve(null),
      firstWeb && user && prefs.yours ? fetchOwnRepos(giteaUrl, giteaHost, q) : Promise.resolve([]),
      firstWeb && user && prefs.yours ? fetchOwnWork(workUrl, join(stateDir, "work-token"), q) : Promise.resolve([]),
    ]);
    const body = (main.data as Record<string, unknown> | null) ?? {};
    const rawImages = Array.isArray((imgRes?.data as Record<string, unknown> | null)?.results)
      ? ((imgRes!.data as Record<string, unknown>).results as WebResult[]).slice(0, 16)
      : [];
    const rawVideos = Array.isArray((vidRes?.data as Record<string, unknown> | null)?.results)
      ? ((vidRes!.data as Record<string, unknown>).results as WebResult[]).slice(0, 8)
      : [];
    const out: QueryPayload = {
      status: main.status,
      redirect: main.redirect,
      results: Array.isArray(body.results) ? (body.results as WebResult[]) : [],
      number_of_results: Number(body.number_of_results ?? 0),
      answers: Array.isArray(body.answers) ? (body.answers as QueryPayload["answers"]) : [],
      corrections: Array.isArray(body.corrections) ? (body.corrections as string[]) : [],
      suggestions: Array.isArray(body.suggestions) ? (body.suggestions as string[]) : [],
      infoboxes: Array.isArray(body.infoboxes) ? (body.infoboxes as QueryPayload["infoboxes"]) : [],
      unresponsive_engines: Array.isArray(body.unresponsive_engines) ? (body.unresponsive_engines as QueryPayload["unresponsive_engines"]) : [],
      strips: {
        images: rawImages,
        videos: rawVideos,
        own: [...work, ...repos],
      },
    };
    await Bun.write(Bun.stdout, `${JSON.stringify(out)}\n`);
    return 0;
  }

  await Bun.write(Bun.stderr, "usage: hive-search <query|ac|engines|read|sites|prefs|history|models> [--json]\n");
  return 2;
}

main().then((code) => {
  process.exitCode = code;
});
