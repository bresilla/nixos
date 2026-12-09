import { createHash } from "node:crypto";
import { escapeHtml } from "../../../lib";
import type { SiteVerdict, WebResult } from "./types";
import { BANGS } from "./types";

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function verdictFor(url: string, sites: Record<string, SiteVerdict>): SiteVerdict | null {
  let host = siteOf(url);
  while (host) {
    if (host in sites) return sites[host];
    const dot = host.indexOf(".");
    if (dot < 0) break;
    const rest = host.slice(dot + 1);
    host = rest.includes(".") ? rest : "";
  }
  return null;
}

export function rerankResults<T extends { url?: string; _verdict?: SiteVerdict | null }>(
  results: T[],
  sites: Record<string, SiteVerdict>,
): { results: T[]; hidden: number } {
  if (!Object.keys(sites).length) return { results, hidden: 0 };
  const up: T[] = [];
  const mid: T[] = [];
  const down: T[] = [];
  let hidden = 0;
  for (const r of results) {
    const v = verdictFor(r.url || "", sites);
    if (v === "block") {
      hidden++;
      continue;
    }
    const copy = { ...r, _verdict: v };
    if (v === "raise") up.push(copy);
    else if (v === "lower") down.push(copy);
    else mid.push(copy);
  }
  return { results: [...up, ...mid, ...down], hidden };
}

export function groupBySite(results: WebResult[]): WebResult[] {
  const first = new Map<string, WebResult>();
  const out: WebResult[] = [];
  for (const r of results) {
    const site = siteOf(r.url || "");
    const lead = site ? first.get(site) : undefined;
    if (lead && (lead._more?.length ?? 0) < 3) {
      lead._more = [...(lead._more ?? []), r];
      continue;
    }
    const copy: WebResult = { ...r };
    if (site && !first.has(site)) first.set(site, copy);
    out.push(copy);
  }
  return out;
}

export function ownBangRedirect(q: string): string | null {
  const words = q.trim().split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith("!")) {
      const key = w.slice(1).toLowerCase();
      if (key in BANGS) {
        const rest = [...words.slice(0, i), ...words.slice(i + 1)].join(" ");
        return BANGS[key].replace("{}", encodeURIComponent(rest));
      }
    }
  }
  return null;
}

/* Safe recursive-descent arithmetic evaluator (no eval/Function). */
export function evaluateArithmetic(q: string): string | null {
  const expr = q.trim().replace(/=+$/, "").replaceAll("^", "**").replaceAll("×", "*").replaceAll("÷", "/").replaceAll(",", "");
  if (!/^[\d\s.+\-*/%()]+$/.test(expr) || !/\d\s*(\*\*|[+\-*/%])\s*[\d(. ]/.test(expr)) return null;

  const tokens = expr.match(/\*\*|\/\/|\d+(?:\.\d+)?|[+\-*/%()]/g);
  if (!tokens || tokens.join("") !== expr.replace(/\s+/g, "")) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = take();
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = (): number => {
    let left = parsePow();
    while (peek() === "*" || peek() === "/" || peek() === "//" || peek() === "%") {
      const op = take();
      const right = parsePow();
      if ((op === "/" || op === "//" || op === "%") && right === 0) throw new Error("div0");
      if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else if (op === "//") left = Math.floor(left / right);
      else left %= right;
    }
    return left;
  };
  const parsePow = (): number => {
    const base = parseUnary();
    if (peek() === "**") {
      take();
      const exp = parsePow();
      if (Math.abs(exp) > 1000 || Math.abs(base) > 1e6) throw new Error("overflow");
      return base ** exp;
    }
    return base;
  };
  const parseUnary = (): number => {
    if (peek() === "-") {
      take();
      return -parseUnary();
    }
    if (peek() === "+") {
      take();
      return parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    if (peek() === "(") {
      take();
      const val = parseExpr();
      if (take() !== ")") throw new Error("unclosed");
      return val;
    }
    const tok = take();
    if (!tok || !/^\d/.test(tok)) throw new Error("num");
    return Number(tok);
  };

  try {
    const value = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(value)) return null;
    const pretty = Number.isInteger(value) && Math.abs(value) < 1e15 ? value.toLocaleString("en-US") : Number(value.toPrecision(12)).toString();
    return `${expr.replaceAll("**", "^")} = ${pretty}`;
  } catch {
    return null;
  }
}

const UNITS: Record<string, [string, number | null]> = {
  mm: ["len", 0.001], cm: ["len", 0.01], m: ["len", 1], km: ["len", 1000], in: ["len", 0.0254], ft: ["len", 0.3048], yd: ["len", 0.9144], mi: ["len", 1609.344], nmi: ["len", 1852],
  mg: ["mass", 0.001], g: ["mass", 1], kg: ["mass", 1000], t: ["mass", 1e6], oz: ["mass", 28.349523125], lb: ["mass", 453.59237],
  ml: ["vol", 0.001], l: ["vol", 1], gal: ["vol", 3.785411784], floz: ["vol", 0.0295735295625], cup: ["vol", 0.2365882365],
  kmh: ["speed", 1 / 3.6], mph: ["speed", 0.44704], ms: ["speed", 1], kn: ["speed", 0.514444],
  b: ["data", 1], kb: ["data", 1e3], mb: ["data", 1e6], gb: ["data", 1e9], tb: ["data", 1e12],
  kib: ["data", 1024], mib: ["data", 1024 ** 2], gib: ["data", 1024 ** 3], tib: ["data", 1024 ** 4],
  c: ["temp", null], f: ["temp", null], k: ["temp", null],
};

const UNIT_ALIASES: Record<string, string> = {
  meter: "m", meters: "m", metre: "m", "km/h": "kmh", kph: "kmh", "m/s": "ms", knots: "kn", inch: "in", inches: "in",
  feet: "ft", foot: "ft", miles: "mi", mile: "mi", kilo: "kg", kilos: "kg", pounds: "lb", lbs: "lb",
  ounces: "oz", liter: "l", litre: "l", liters: "l", gallons: "gal", "°c": "c", "°f": "f", celsius: "c",
  fahrenheit: "f", kelvin: "k", grams: "g", gram: "g",
};

export function evaluateUnits(q: string): string | null {
  const m = q.match(/^\s*(-?[\d.,]+)\s*([a-zA-Z°/]+)\s+(?:to|in|as)\s+([a-zA-Z°/]+)\s*$/);
  if (!m) return null;
  const amount = Number(m[1].replaceAll(",", ""));
  if (!Number.isFinite(amount)) return null;
  const a = UNIT_ALIASES[m[2].toLowerCase()] ?? m[2].toLowerCase();
  const b = UNIT_ALIASES[m[3].toLowerCase()] ?? m[3].toLowerCase();
  if (!(a in UNITS) || !(b in UNITS) || UNITS[a][0] !== UNITS[b][0]) return null;
  let out: number;
  if (UNITS[a][0] === "temp") {
    const k = a === "c" ? amount + 273.15 : a === "f" ? ((amount - 32) * 5) / 9 + 273.15 : amount;
    out = b === "c" ? k - 273.15 : b === "f" ? ((k - 273.15) * 9) / 5 + 32 : k;
  } else {
    out = (amount * UNITS[a][1]!) / UNITS[b][1]!;
  }
  const formatted = Number(out.toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 6 });
  return `${m[1]} ${m[2]} = ${formatted} ${m[3]}`;
}

export function evaluateClock(q: string): string | null {
  const m = q.match(/^\s*(?:what\s+)?time\s+(?:is\s+it\s+)?in\s+(.+?)\??\s*$/i);
  if (!m) return null;
  const want = m[1].trim().toLowerCase().replace(/\s+/g, "_");
  const aliases: Record<string, string> = { utc: "UTC", gmt: "UTC", cet: "Europe/Amsterdam", est: "America/New_York", pst: "America/Los_Angeles" };
  let zone = aliases[want];
  if (!zone) {
    const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    zone = zones.find((z) => z.toLowerCase() === want || z.toLowerCase().split("/").pop() === want) ?? "";
  }
  if (!zone) return null;
  try {
    const now = new Date();
    const hm = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(now);
    return `${hm} in ${zone.replaceAll("_", " ")} · ${day}`;
  } catch {
    return null;
  }
}

export function evaluateColour(q: string): string | null {
  const m = q.match(/^\s*#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\s*$/);
  if (!m || (!q.trim().startsWith("#") && (m[1].length === 3 || /^\d+$/.test(m[1])))) return null;
  const h = m[1].length === 6 ? m[1] : m[1].split("").map((c) => c + c).join("");
  const r = Number.parseInt(h.slice(0, 2), 16);
  const g = Number.parseInt(h.slice(2, 4), 16);
  const b = Number.parseInt(h.slice(4, 6), 16);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let hh = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    hh = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    hh /= 6;
  }
  return `<span class=swatch style="background:#${h}"></span>#${h.toLowerCase()} · rgb(${r}, ${g}, ${b}) · hsl(${Math.round(hh * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

export function evaluateDigest(q: string): string | null {
  const m = q.match(/^\s*(md5|sha1|sha256|sha512)\s+([\s\S]+)$/);
  if (!m) return null;
  const digest = createHash(m[1]).update(m[2], "utf8").digest("hex");
  return `${m[1]}: <code>${digest}</code>`;
}

export function localAnswerHtml(q: string): string {
  const checks: [() => string | null, string, boolean][] = [
    [() => evaluateArithmetic(q), "calc", false],
    [() => evaluateUnits(q), "calc", false],
    [() => evaluateClock(q), "clock", false],
    [() => evaluateColour(q), "colour", true],
    [() => evaluateDigest(q), "hash", true],
  ];
  for (const [fn, kind, rawHtml] of checks) {
    const res = fn();
    if (res) return `<div class="answer ${kind}">${rawHtml ? res : escapeHtml(res)}</div>`;
  }
  return "";
}

/* Extracts readable blocks from raw HTML for the side-panel reader. */
export function extractReadable(url: string, rawHtml: string): { title: string; site: string; url: string; blocks: [string, string][] } {
  const cleaned = rawHtml
    .replace(/<(script|style|noscript|nav|footer|header|aside|form|svg|button|template)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const titleMatch = cleaned.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const stripTags = (s: string) =>
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  const title = titleMatch ? stripTags(titleMatch[1]) : url;
  const blocks: [string, string][] = [];
  const re = /<(h[1-4]|p|li|pre|blockquote)[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null && blocks.length < 300) {
    const tag = match[1].toLowerCase();
    const kind = tag.startsWith("h") ? "h" : tag === "blockquote" ? "q" : tag;
    const text = kind === "pre" ? match[2].replace(/<[^>]+>/g, "").trim() : stripTags(match[2]);
    if (text.length > (kind === "h" || kind === "li" || kind === "pre" ? 1 : 40)) {
      blocks.push([kind, text.slice(0, 4000)]);
    }
  }
  return { title: title || url, site: siteOf(url), url, blocks };
}
