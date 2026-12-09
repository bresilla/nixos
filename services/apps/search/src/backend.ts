import { lookup } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { runJson } from "../../../lib";
import type { EngineInfo, ModelResult, OwnItem, PaperResult, QueryPayload, ReadResult, SiteVerdict, UserHistory, UserPrefs, WebResult } from "./types";
import { defaultPrefs, FEATURES } from "./types";

function isIpv4InNetbird(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

export async function validateOllamaAddress(raw: string): Promise<string | null> {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlStr = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !u.hostname || (u.pathname !== "" && u.pathname !== "/")) return null;
  const port = u.port || "11434";
  if (port !== "11434") return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    return isIP(host) === 4 && isIpv4InNetbird(host) ? `http://${host}:11434` : null;
  }
  try {
    const addrs = await lookup(host, { all: true });
    if (!addrs.length || !addrs.every((a) => a.family === 4 && isIpv4InNetbird(a.address))) return null;
    return `http://${host}:11434`;
  } catch {
    return null;
  }
}

export interface SearchBackend {
  query(opts: { q: string; category: string; time: string; page: number; user: string | null }, signal?: AbortSignal): Promise<QueryPayload>;
  autocomplete(q: string, signal?: AbortSignal): Promise<[string, string[]]>;
  listEngines(signal?: AbortSignal): Promise<EngineInfo[]>;
  getSites(user: string | null, signal?: AbortSignal): Promise<Record<string, SiteVerdict>>;
  setSite(user: string, site: string, act: SiteVerdict | "clear", signal?: AbortSignal): Promise<{ site: string; act: SiteVerdict | null }>;
  getPrefs(user: string | null, signal?: AbortSignal): Promise<UserPrefs>;
  savePrefs(user: string, changes: Record<string, unknown>, signal?: AbortSignal): Promise<UserPrefs>;
  getHistory(user: string | null, signal?: AbortSignal): Promise<UserHistory>;
  updateHistory(user: string, act: "on" | "off" | "clear" | "forget" | "add", q?: string, signal?: AbortSignal): Promise<UserHistory>;
  readUrl(url: string, signal?: AbortSignal): Promise<ReadResult>;
  listOllamaModels(address: string, signal?: AbortSignal): Promise<{ models?: string[]; error?: string }>;
  streamQuickAnswer(q: string, address: string, model: string, signal?: AbortSignal): ReadableStream<Uint8Array>;
}

interface SearchFixtureData {
  web: WebResult[];
  images: WebResult[];
  videos: WebResult[];
  forums: WebResult[];
  models: ModelResult[];
  papers: PaperResult[];
  own: OwnItem[];
  infoboxes: QueryPayload["infoboxes"];
  suggestions: string[];
  engines: EngineInfo[];
  ollamaModels: string[];
}

/* Full stateful offline fixture backend for search.bresilla.com. */
export class FixtureSearchBackend implements SearchBackend {
  private readonly data: SearchFixtureData;
  private readonly sitesByUser = new Map<string, Record<string, SiteVerdict>>();
  private readonly prefsByUser = new Map<string, UserPrefs>();
  private readonly historyByUser = new Map<string, UserHistory>();

  constructor(dir: string) {
    const file = join(dir, "search.json");
    this.data = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as SearchFixtureData)
      : { web: [], images: [], videos: [], forums: [], models: [], papers: [], own: [], infoboxes: [], suggestions: [], engines: [], ollamaModels: [] };
    this.sitesByUser.set("bresilla", { "nixos.org": "raise", "w3schools.com": "lower", "spam.example": "block" });
    this.prefsByUser.set("bresilla", defaultPrefs("http://tron.netbird:11434", "qwen3:8b"));
    this.historyByUser.set("bresilla", { on: true, items: ["nixos flakes", "bun serve streaming"] });
  }

  async query(opts: { q: string; category: string; time: string; page: number; user: string | null }): Promise<QueryPayload> {
    const needle = opts.q.toLowerCase();
    const matchText = (s?: string) => !needle || (s ?? "").toLowerCase().includes(needle);
    if (opts.category === "images") {
      return { status: 200, redirect: null, results: this.data.images, number_of_results: this.data.images.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
    }
    if (opts.category === "videos") {
      return { status: 200, redirect: null, results: this.data.videos, number_of_results: this.data.videos.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
    }
    if (opts.category === "forums") {
      return { status: 200, redirect: null, results: this.data.forums, number_of_results: this.data.forums.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
    }
    if (opts.category === "models") {
      return { status: 200, redirect: null, results: this.data.models, number_of_results: this.data.models.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
    }
    if (opts.category === "science") {
      return { status: 200, redirect: null, results: this.data.papers, number_of_results: this.data.papers.length, answers: [], corrections: [], suggestions: [], infoboxes: [], unresponsive_engines: [], strips: { images: [], videos: [], own: [] } };
    }
    const own = this.data.own.filter((o) => matchText(`${o.title} ${o.note}`));
    return {
      status: 200,
      redirect: null,
      results: this.data.web,
      number_of_results: 4200,
      answers: [],
      corrections: [],
      suggestions: this.data.suggestions,
      infoboxes: this.data.infoboxes,
      unresponsive_engines: [],
      strips: {
        images: this.data.images.slice(0, 6),
        videos: this.data.videos.slice(0, 3),
        own: own.length ? own : this.data.own,
      },
    };
  }

  async autocomplete(q: string): Promise<[string, string[]]> {
    if (q.length < 2) return [q, []];
    const items = [`${q} nixos`, `${q} documentation`, `${q} github`].filter((s) => s.toLowerCase() !== q.toLowerCase());
    return [q, items];
  }

  async listEngines(): Promise<EngineInfo[]> {
    return this.data.engines.map((e) => ({ ...e, categories: [...e.categories] }));
  }

  async getSites(user: string | null): Promise<Record<string, SiteVerdict>> {
    if (!user) return {};
    return { ...(this.sitesByUser.get(user) ?? {}) };
  }

  async setSite(user: string, site: string, act: SiteVerdict | "clear"): Promise<{ site: string; act: SiteVerdict | null }> {
    const cur = { ...(this.sitesByUser.get(user) ?? {}) };
    if (act === "clear") delete cur[site];
    else cur[site] = act;
    this.sitesByUser.set(user, cur);
    return { site, act: cur[site] ?? null };
  }

  async getPrefs(user: string | null): Promise<UserPrefs> {
    if (!user) return defaultPrefs();
    return structuredClone(this.prefsByUser.get(user) ?? defaultPrefs("http://tron.netbird:11434", "qwen3:8b"));
  }

  async savePrefs(user: string, changes: Record<string, unknown>): Promise<UserPrefs> {
    const cur = await this.getPrefs(user);
    for (const [k] of FEATURES) {
      if (typeof changes[k] === "boolean") (cur as Record<string, unknown>)[k] = changes[k];
    }
    if (typeof changes.engine === "string" && typeof changes.on === "boolean") {
      cur.off = [...cur.off.filter((e) => e !== changes.engine), ...(changes.on ? [] : [changes.engine])].sort();
    }
    if (typeof changes.ollama === "string") {
      const raw = changes.ollama.trim();
      cur.ollama = raw ? (raw.startsWith("http://") ? raw : `http://${raw}`) : "";
    }
    if (typeof changes.model === "string") cur.model = changes.model.trim();
    this.prefsByUser.set(user, cur);
    return structuredClone(cur);
  }

  async getHistory(user: string | null): Promise<UserHistory> {
    if (!user) return { on: false, items: [] };
    return structuredClone(this.historyByUser.get(user) ?? { on: false, items: [] });
  }

  async updateHistory(user: string, act: "on" | "off" | "clear" | "forget" | "add", q = ""): Promise<UserHistory> {
    let h = await this.getHistory(user);
    if (act === "on") h.on = true;
    else if (act === "off") h = { on: false, items: [] };
    else if (act === "clear") h.items = [];
    else if (act === "forget") h.items = h.items.filter((x) => x !== q);
    else if (act === "add" && h.on && q) h.items = [q, ...h.items.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 30);
    this.historyByUser.set(user, h);
    return structuredClone(h);
  }

  async readUrl(url: string): Promise<ReadResult> {
    return {
      title: "NixOS Manual — Flakes",
      site: "nixos.org",
      url,
      blocks: [
        ["h", "Overview"],
        ["p", "Flakes provide a standard way to write reproducible Nix expressions with pinned inputs in flake.lock."],
        ["pre", "nix build .#build-web"],
      ],
    };
  }

  async listOllamaModels(address: string): Promise<{ models?: string[]; error?: string }> {
    if (!address.trim()) return { error: "no address" };
    return { models: [...this.data.ollamaModels] };
  }

  streamQuickAnswer(q: string): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    const sources = this.data.web.slice(0, 2).map((r, i) => ({ n: i + 1, title: r.title ?? r.url ?? "", url: r.url ?? "" }));
    const events = [
      `event: sources\ndata: ${JSON.stringify(sources)}\n\n`,
      `event: text\ndata: ${JSON.stringify(`Summary for "${q}" based on top sources [1] and [2].`)}\n\n`,
      `event: done\ndata: ${JSON.stringify("")}\n\n`,
    ];
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of events) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    });
  }
}

export interface HiveSearchCliOptions {
  bin: string;
  stateDir?: string;
  engineHost?: string;
}

/* Executes pinned hive-search CLI commands with fixed argv arrays and JSON output. */
export class HiveSearchCliBackend implements SearchBackend {
  constructor(private readonly opts: HiveSearchCliOptions) {}

  private baseArgs(): string[] {
    const args: string[] = [];
    if (this.opts.stateDir) args.push("--state-dir", this.opts.stateDir);
    if (this.opts.engineHost) args.push("--engine", this.opts.engineHost);
    return args;
  }

  async query(opts: { q: string; category: string; time: string; page: number; user: string | null }, signal?: AbortSignal): Promise<QueryPayload> {
    const args = ["query", "--q", opts.q, "--category", opts.category, "--page", String(opts.page), "--json", ...this.baseArgs()];
    if (opts.time) args.push("--time", opts.time);
    if (opts.user) args.push("--user", opts.user);
    return runJson<QueryPayload>(
      { bin: this.opts.bin, args, timeoutMs: 25_000, maxBytes: 8 * 1024 * 1024, signal },
      "hive-search query",
    );
  }

  async autocomplete(q: string, signal?: AbortSignal): Promise<[string, string[]]> {
    return runJson<[string, string[]]>(
      { bin: this.opts.bin, args: ["ac", "--q", q, "--json", ...this.baseArgs()], timeoutMs: 8_000, signal },
      "hive-search ac",
    );
  }

  async listEngines(signal?: AbortSignal): Promise<EngineInfo[]> {
    return runJson<EngineInfo[]>(
      { bin: this.opts.bin, args: ["engines", "--json", ...this.baseArgs()], timeoutMs: 12_000, maxBytes: 4 * 1024 * 1024, signal },
      "hive-search engines",
    );
  }

  async getSites(user: string | null, signal?: AbortSignal): Promise<Record<string, SiteVerdict>> {
    if (!user) return {};
    return runJson<Record<string, SiteVerdict>>(
      { bin: this.opts.bin, args: ["sites", "list", "--user", user, "--json", ...this.baseArgs()], signal },
      "hive-search sites list",
    );
  }

  async setSite(user: string, site: string, act: SiteVerdict | "clear", signal?: AbortSignal): Promise<{ site: string; act: SiteVerdict | null }> {
    return runJson<{ site: string; act: SiteVerdict | null }>(
      { bin: this.opts.bin, args: ["sites", "set", "--user", user, "--site", site, "--act", act, "--json", ...this.baseArgs()], signal },
      "hive-search sites set",
    );
  }

  async getPrefs(user: string | null, signal?: AbortSignal): Promise<UserPrefs> {
    const args = ["prefs", "get", "--json", ...this.baseArgs()];
    if (user) args.push("--user", user);
    return runJson<UserPrefs>({ bin: this.opts.bin, args, signal }, "hive-search prefs get");
  }

  async savePrefs(user: string, changes: Record<string, unknown>, signal?: AbortSignal): Promise<UserPrefs> {
    return runJson<UserPrefs>(
      { bin: this.opts.bin, args: ["prefs", "set", "--user", user, "--patch", JSON.stringify(changes), "--json", ...this.baseArgs()], signal },
      "hive-search prefs set",
    );
  }

  async getHistory(user: string | null, signal?: AbortSignal): Promise<UserHistory> {
    if (!user) return { on: false, items: [] };
    return runJson<UserHistory>(
      { bin: this.opts.bin, args: ["history", "get", "--user", user, "--json", ...this.baseArgs()], signal },
      "hive-search history get",
    );
  }

  async updateHistory(user: string, act: "on" | "off" | "clear" | "forget" | "add", q = "", signal?: AbortSignal): Promise<UserHistory> {
    const args = ["history", "update", "--user", user, "--act", act, "--json", ...this.baseArgs()];
    if (q) args.push("--q", q);
    return runJson<UserHistory>({ bin: this.opts.bin, args, signal }, "hive-search history update");
  }

  async readUrl(url: string, signal?: AbortSignal): Promise<ReadResult> {
    return runJson<ReadResult>({ bin: this.opts.bin, args: ["read", "--url", url, "--json", ...this.baseArgs()], signal }, "hive-search read");
  }

  async listOllamaModels(address: string, signal?: AbortSignal): Promise<{ models?: string[]; error?: string }> {
    return runJson<{ models?: string[]; error?: string }>(
      { bin: this.opts.bin, args: ["models", "--address", address, "--json", ...this.baseArgs()], signal },
      "hive-search models",
    );
  }

  streamQuickAnswer(q: string, address: string, model: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    const self = this;
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        try {
          const payload = await self.query({ q, category: "general", time: "", page: 1, user: null }, signal);
          const found = (payload.results as WebResult[]).filter((r) => r.url).slice(0, 6);
          emit("sources", found.map((r, i) => ({ n: i + 1, title: r.title || r.url!, url: r.url! })));
          if (!found.length) {
            emit("done", "Nothing to answer from.");
            controller.close();
            return;
          }
          const validAddress = await validateOllamaAddress(address);
          if (!validAddress) {
            emit("done", "Invalid Ollama address.");
            controller.close();
            return;
          }
          const listing = found.map((r, i) => `[${i + 1}] ${r.title ?? ""} (${r.url})\n${r.content ?? ""}`).join("\n\n");
          const res = await fetch(`${validAddress}/api/chat`, {
            method: "POST",
            redirect: "error",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model,
              stream: true,
              think: false,
              options: { num_predict: 450, temperature: 0.2 },
              messages: [
                { role: "system", content: "You answer a web search. Use only the numbered sources given. Cite them inline as [1], [2]. Be direct and short: at most about 120 words, plain text, no headings." },
                { role: "user", content: `Question: ${q}\n\nSources:\n${listing}` },
              ],
            }),
            signal,
          });
          if (!res.ok || !res.body) {
            emit("done", `The model did not answer (${res.status}).`);
            controller.close();
            return;
          }
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() ?? "";
            for (const line of lines) {
              if (!line.trim()) continue;
              try {
                const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
                if (chunk.message?.content) emit("text", chunk.message.content);
              } catch {
                // Ignore partial line.
              }
            }
          }
          emit("done", "");
        } catch (err) {
          emit("done", `The model could not be reached (${err instanceof Error ? err.name : "Error"}).`);
        } finally {
          controller.close();
        }
      },
    });
  }
}
