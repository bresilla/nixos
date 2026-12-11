import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { classifyCliError, CliError, runCommand } from "../../../lib";
import type {
  CacheStorageOverview,
  CacheSummary,
  CachixPin,
  IssuedToken,
  PathListResult,
  PathRetentionState,
  PinEntry,
  RawPinRecord,
  StorePathItem,
} from "./types";
import { CACHE_NAME_RE, PIN_NAME_RE, PRUNED_CACHES, splitStorePath, STORE_PATH_RE, SYSTEMS, USER_NAME_RE, VALIDITIES } from "./types";

export interface PathFilter {
  q?: string;
  state?: PathRetentionState | "all";
  system?: string;
  page?: number;
  pageSize?: number;
}

export interface CacheBackend {
  overview(includePrivate: boolean, signal?: AbortSignal): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }>;
  getCache(name: string, includePrivate: boolean, signal?: AbortSignal): Promise<CacheSummary | null>;
  listPaths(cache: string, filter: PathFilter, signal?: AbortSignal): Promise<PathListResult>;
  listPins(opts?: { cache?: string; source?: string; includePrivate?: boolean }, signal?: AbortSignal): Promise<PinEntry[]>;
  exportCachixPins(includePrivate?: boolean, signal?: AbortSignal): Promise<CachixPin[]>;
  hasStorePath(storePath: string, cache?: string, signal?: AbortSignal): Promise<boolean>;
  setPin(name: string, storePath: string, cache?: string, signal?: AbortSignal): Promise<void>;
  unpin(name: string, signal?: AbortSignal): Promise<void>;
  createCache(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void>;
  setVisibility(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void>;
  destroyCache(name: string, signal?: AbortSignal): Promise<void>;
  deletePath(cache: string, storePath: string, signal?: AbortSignal): Promise<void>;
  pruneUnpinned(cache?: string, signal?: AbortSignal): Promise<number>;
  runGc(signal?: AbortSignal): Promise<string>;
  listTokens(cache?: string, signal?: AbortSignal): Promise<IssuedToken[]>;
  mintToken(cache: string, sub: string, access: "pull" | "push", validity: string, by: string, signal?: AbortSignal): Promise<string>;
  getPinToken(): string;
}

const DEFAULT_PAGE_SIZE = 100;
const LEGACY_PIN_SOURCES: ReadonlyArray<{ url: string; groups: string[]; suffix: boolean }> = [
  { url: "https://raw.githubusercontent.com/bresilla/devices/main/pins.json", groups: ["aarch64-linux", "kernels"], suffix: false },
];

export function extractPublicKey(keypair: string): string {
  const idx = keypair.indexOf(":");
  if (idx < 0) return keypair;
  const name = keypair.slice(0, idx);
  const raw = Buffer.from(keypair.slice(idx + 1), "base64");
  if (raw.length <= 32) return keypair;
  return `${name}:${raw.subarray(32).toString("base64")}`;
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const norm = raw.trim().replace(" ", "T");
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(norm) ? norm : `${norm}Z`;
  const ms = Date.parse(withZone);
  return Number.isNaN(ms) ? 0 : ms;
}

function parseRefs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function splitCmd(cmd: string): string[] {
  return cmd.trim().split(/\s+/).filter(Boolean);
}

interface FixtureObject {
  storePath: string;
  narSizeBytes: number;
  createdAt: string;
  references: string[];
  system?: string;
}

interface FixtureCacheRecord {
  name: string;
  publicKey: string;
  isPublic: boolean;
  objects: FixtureObject[];
}

interface FixtureData {
  caches: FixtureCacheRecord[];
  pins: Record<string, RawPinRecord>;
  tokens: IssuedToken[];
  storage: Partial<CacheStorageOverview>;
  pinToken?: string;
}

/* Stateful fixture backend for cache.bresilla.com local dev and route tests. */
export class FixtureCacheBackend implements CacheBackend {
  private caches: FixtureCacheRecord[] = [];
  private pins: Record<string, RawPinRecord> = {};
  private tokens: IssuedToken[] = [];
  private storage: CacheStorageOverview;
  private pinToken: string;

  constructor(dir: string) {
    const file = join(dir, "cache.json");
    const raw: FixtureData = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as FixtureData)
      : { caches: [], pins: {}, tokens: [], storage: {} };
    this.caches = structuredClone(raw.caches ?? []);
    this.pins = structuredClone(raw.pins ?? {});
    this.tokens = structuredClone(raw.tokens ?? []);
    this.pinToken = raw.pinToken ?? "fixture-pin-token-secret";
    this.storage = {
      storedBytes: raw.storage?.storedBytes ?? 68_719_476_736,
      validChunks: raw.storage?.validChunks ?? 48_210,
      deletedChunks: raw.storage?.deletedChunks ?? 14,
      freeDiskBytes: raw.storage?.freeDiskBytes ?? 280_000_000_000,
      gcRunning: false,
      gcLast: raw.storage?.gcLast ?? "pass 1 at 2026-12-07 03:32: 0 deleted chunks left",
      pinTokenSet: true,
    };
  }

  private resolveClosure(cache: FixtureCacheRecord): { pinnedBy: Map<string, string[]>; neededBy: Map<string, string[]> } {
    const byBase = new Map(cache.objects.map((o) => [o.storePath.replace(/^\/nix\/store\//, ""), o]));
    const pinnedBy = new Map<string, string[]>();
    const neededBy = new Map<string, string[]>();

    for (const [pinName, rec] of Object.entries(this.pins)) {
      if (!cache.objects.some((o) => o.storePath === rec.storePath)) continue;
      const list = pinnedBy.get(rec.storePath) ?? [];
      list.push(pinName);
      pinnedBy.set(rec.storePath, list);

      const seen = new Set<string>();
      const queue = [rec.storePath.replace(/^\/nix\/store\//, "")];
      while (queue.length) {
        const cur = queue.pop()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        const obj = byBase.get(cur);
        if (!obj) continue;
        if (obj.storePath !== rec.storePath) {
          const holders = neededBy.get(obj.storePath) ?? [];
          if (!holders.includes(pinName)) holders.push(pinName);
          neededBy.set(obj.storePath, holders);
        }
        for (const ref of obj.references ?? []) {
          queue.push(ref.replace(/^\/nix\/store\//, ""));
        }
      }
    }
    return { pinnedBy, neededBy };
  }

  private classifyObjects(cache: FixtureCacheRecord): StorePathItem[] {
    const { pinnedBy, neededBy } = this.resolveClosure(cache);
    const pruned = PRUNED_CACHES.has(cache.name);
    const cutoffMs = Date.now() - 86_400_000;

    return cache.objects
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((obj) => {
        const { hash, name } = splitStorePath(obj.storePath);
        const pHolders = pinnedBy.get(obj.storePath) ?? [];
        const nHolders = neededBy.get(obj.storePath) ?? [];
        let state: PathRetentionState;
        if (pHolders.length) state = "pinned";
        else if (nHolders.length) state = "needed";
        else if (!pruned) state = "kept";
        else if (parseTimestampMs(obj.createdAt) < cutoffMs) state = "unpinned";
        else state = "new";
        return {
          storePath: obj.storePath,
          hash,
          name,
          narSizeBytes: obj.narSizeBytes,
          createdAt: obj.createdAt,
          state,
          heldByPins: pHolders.length ? pHolders : nHolders,
          system: obj.system ?? "",
        };
      });
  }

  private summarize(cache: FixtureCacheRecord): CacheSummary {
    const items = this.classifyObjects(cache);
    const pinCount = Object.values(this.pins).filter((p) => cache.objects.some((o) => o.storePath === p.storePath)).length;
    const unpinnedCount = items.filter((i) => i.state === "unpinned").length;
    const newestPush = items[0]?.createdAt ?? null;
    const totalSizeBytes = cache.objects.reduce((acc, o) => acc + o.narSizeBytes, 0);
    return {
      name: cache.name,
      publicKey: cache.publicKey,
      isPublic: cache.isPublic,
      pathCount: cache.objects.length,
      totalSizeBytes,
      pinCount,
      unpinnedCount,
      newestPush,
      pruned: PRUNED_CACHES.has(cache.name),
    };
  }

  async overview(includePrivate: boolean): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }> {
    const visible = this.caches.filter((c) => includePrivate || c.isPublic).sort((a, b) => a.name.localeCompare(b.name));
    return { caches: visible.map((c) => this.summarize(c)), storage: { ...this.storage } };
  }

  async getCache(name: string, includePrivate: boolean): Promise<CacheSummary | null> {
    const found = this.caches.find((c) => c.name === name && (includePrivate || c.isPublic));
    return found ? this.summarize(found) : null;
  }

  async listPaths(cacheName: string, filter: PathFilter): Promise<PathListResult> {
    const found = this.caches.find((c) => c.name === cacheName);
    if (!found) throw new CliError("cache not found", 404, "not_found");
    const all = this.classifyObjects(found);
    const counts: Record<"all" | PathRetentionState, number> = { all: all.length, pinned: 0, needed: 0, kept: 0, unpinned: 0, new: 0 };
    const systems = new Set<string>();
    for (const item of all) {
      counts[item.state]++;
      if (item.system) systems.add(item.system);
    }
    const needle = (filter.q ?? "").trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (needle && !item.storePath.toLowerCase().includes(needle) && !item.name.toLowerCase().includes(needle) && !item.heldByPins.some((p) => p.toLowerCase().includes(needle))) {
        return false;
      }
      if (filter.state && filter.state !== "all" && item.state !== filter.state) return false;
      if (filter.system && item.system !== filter.system) return false;
      return true;
    });
    const pageSize = Math.max(1, filter.pageSize ?? DEFAULT_PAGE_SIZE);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(Math.max(0, filter.page ?? 0), totalPages - 1);
    const items = filtered.slice(page * pageSize, (page + 1) * pageSize);
    return { items, total: filtered.length, page, totalPages, counts, systems: [...systems].sort() };
  }

  async listPins(opts?: { cache?: string; source?: string; includePrivate?: boolean }): Promise<PinEntry[]> {
    const includePrivate = opts?.includePrivate ?? false;
    const visibleCaches = this.caches.filter((c) => includePrivate || c.isPublic);
    const entries: PinEntry[] = [];
    for (const [name, rec] of Object.entries(this.pins).sort(([a], [b]) => a.localeCompare(b))) {
      const caches = visibleCaches.filter((c) => c.objects.some((o) => o.storePath === rec.storePath)).map((c) => c.name);
      if (!includePrivate && caches.length === 0) continue;
      if (opts?.cache && !caches.includes(opts.cache)) continue;
      if (opts?.source && rec.source !== opts.source) continue;
      let closureCount = 1;
      for (const c of visibleCaches) {
        if (!c.objects.some((o) => o.storePath === rec.storePath)) continue;
        const { neededBy } = this.resolveClosure(c);
        const deps = [...neededBy.values()].filter((holders) => holders.includes(name)).length;
        closureCount = Math.max(closureCount, 1 + deps);
      }
      entries.push({ name, storePath: rec.storePath, source: rec.source, updated: rec.updated, caches, closureCount });
    }
    return entries;
  }

  async exportCachixPins(includePrivate = false): Promise<CachixPin[]> {
    const visibleCaches = this.caches.filter((c) => includePrivate || c.isPublic);
    return Object.entries(this.pins)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rec]) => ({
        name,
        lastRevision: { storePath: rec.storePath },
        caches: visibleCaches.filter((c) => c.objects.some((o) => o.storePath === rec.storePath)).map((c) => c.name).sort(),
      }))
      .filter((p) => includePrivate || p.caches.length > 0);
  }

  async hasStorePath(storePath: string, cacheName?: string): Promise<boolean> {
    const targets = cacheName ? this.caches.filter((c) => c.name === cacheName) : this.caches;
    return targets.some((c) => c.objects.some((o) => o.storePath === storePath));
  }

  async setPin(name: string, storePath: string, cacheName?: string): Promise<void> {
    if (!PIN_NAME_RE.test(name) || !STORE_PATH_RE.test(storePath)) {
      throw new CliError("bad pin name or store path", 400, "invalid_input");
    }
    if (!(await this.hasStorePath(storePath, cacheName))) {
      throw new CliError("path is not in the cache; push it first", 409, "invalid_input");
    }
    this.pins[name] = { storePath, source: "api", updated: new Date().toISOString() };
  }

  async unpin(name: string): Promise<void> {
    delete this.pins[name];
  }

  async createCache(name: string, isPublic: boolean): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    if (this.caches.some((c) => c.name === name)) throw new CliError(`${name} already exists`, 409, "invalid_input");
    this.caches.push({
      name,
      publicKey: `${name}:${randomBytes(32).toString("base64")}`,
      isPublic,
      objects: [],
    });
  }

  async setVisibility(name: string, isPublic: boolean): Promise<void> {
    const c = this.caches.find((x) => x.name === name);
    if (!c) throw new CliError("no such cache", 404, "not_found");
    c.isPublic = isPublic;
  }

  async destroyCache(name: string): Promise<void> {
    const c = this.caches.find((x) => x.name === name);
    if (!c) throw new CliError("no such cache", 404, "not_found");
    const held = Object.values(this.pins).some((p) => c.objects.some((o) => o.storePath === p.storePath));
    if (held) throw new CliError("this cache still holds pinned paths; unpin them first", 409, "invalid_input");
    this.caches = this.caches.filter((x) => x.name !== name);
  }

  async deletePath(cacheName: string, storePath: string): Promise<void> {
    const c = this.caches.find((x) => x.name === cacheName);
    if (!c) throw new CliError("no such cache", 404, "not_found");
    const items = this.classifyObjects(c);
    const item = items.find((i) => i.storePath === storePath);
    if (!item) throw new CliError("store path not found", 404, "not_found");
    if (item.state === "pinned") throw new CliError("that path is pinned; unpin it first", 409, "invalid_input");
    if (item.state === "needed") throw new CliError("a pinned path depends on it; unpin that first", 409, "invalid_input");
    c.objects = c.objects.filter((o) => o.storePath !== storePath);
    this.storage.deletedChunks += 3;
  }

  async pruneUnpinned(cacheName?: string): Promise<number> {
    const targets = cacheName ? this.caches.filter((c) => c.name === cacheName) : this.caches.filter((c) => PRUNED_CACHES.has(c.name));
    let removed = 0;
    for (const c of targets) {
      if (!PRUNED_CACHES.has(c.name)) continue;
      const doomed = new Set(this.classifyObjects(c).filter((x) => x.state === "unpinned").map((x) => x.storePath));
      c.objects = c.objects.filter((o) => !doomed.has(o.storePath));
      removed += doomed.size;
    }
    this.storage.deletedChunks += removed * 4;
    return removed;
  }

  async runGc(): Promise<string> {
    const freed = this.storage.deletedChunks;
    this.storage.deletedChunks = 0;
    this.storage.gcLast = `pass 1 at ${new Date().toISOString().slice(0, 16).replace("T", " ")}: freed ${freed} chunks, 0 left`;
    return this.storage.gcLast;
  }

  async listTokens(cache?: string): Promise<IssuedToken[]> {
    return this.tokens.filter((t) => !cache || t.cache === cache).map((t) => ({ ...t }));
  }

  async mintToken(cache: string, sub: string, access: "pull" | "push", validity: string, by: string): Promise<string> {
    if (cache !== "*" && !CACHE_NAME_RE.test(cache)) {
      throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    }
    if (!USER_NAME_RE.test(sub) || !VALIDITIES.includes(validity as (typeof VALIDITIES)[number])) {
      throw new CliError("token names are a-z, 0-9, _ and -", 400, "invalid_input");
    }
    const label = access === "push" ? "pull and push" : "pull";
    this.tokens.unshift({ cache, sub, access: label, validity, created: new Date().toISOString(), by });
    return `eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub, cache, access, validity })).toString("base64url")}.${randomBytes(16).toString("base64url")}`;
  }

  getPinToken(): string {
    return this.pinToken;
  }
}

export interface AtticServerOptions {
  dbPath: string;
  uiDbPath: string;
  pinsFile: string;
  apiUrl: string;
  atticadmCmd: string;
  gcCmd: string;
  pinToken?: string;
  checkUpstream?: boolean;
  legacyPinSources?: ReadonlyArray<{ url: string; groups: string[]; suffix: boolean }>;
}

interface RawObjectRow {
  id: number;
  cache_id: number;
  store_path: string;
  references_json: string;
  system: string | null;
  nar_size: number;
  created_at: string;
}

/* Live backend talking directly to atticd's SQLite DB, loopback API, atticadm, GC, and pins.json. */
export class AtticServerBackend implements CacheBackend {
  private readonly atticadmParts: string[];
  private readonly gcParts: string[];
  private readonly apiUrl: string;
  private readonly checkUpstream: boolean;
  private gcRunning = false;
  private gcLast = "not run since startup";
  private pinWriteChain: Promise<void> = Promise.resolve();
  private mirrorTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: AtticServerOptions) {
    this.atticadmParts = splitCmd(opts.atticadmCmd);
    this.gcParts = splitCmd(opts.gcCmd);
    this.apiUrl = opts.apiUrl.replace(/\/+$/, "");
    this.checkUpstream = opts.checkUpstream ?? true;
    this.ensureUiDb();
  }

  private openServerDb(readonly = true): Database {
    const db = new Database(this.opts.dbPath, readonly ? { readonly: true } : { readwrite: true });
    db.exec("PRAGMA busy_timeout = 15000");
    if (!readonly) db.exec("PRAGMA foreign_keys = ON");
    return db;
  }

  private ensureUiDb(): void {
    mkdirSync(dirname(this.opts.uiDbPath), { recursive: true });
    const db = new Database(this.opts.uiDbPath, { create: true });
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.exec("CREATE TABLE IF NOT EXISTS tokens (cache TEXT, sub TEXT, access TEXT, validity TEXT, created TEXT, by TEXT)");
    } finally {
      db.close();
    }
  }

  private readPins(): Record<string, RawPinRecord> {
    const out: Record<string, RawPinRecord> = Object.create(null);
    if (!existsSync(this.opts.pinsFile)) return out;
    try {
      const parsed = JSON.parse(readFileSync(this.opts.pinsFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, RawPinRecord>)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          out[k] = v;
        }
      }
      return out;
    } catch {
      return out;
    }
  }

  private async mutatePins(change: (pins: Record<string, RawPinRecord>) => void): Promise<void> {
    const run = this.pinWriteChain.then(() => {
      const pins = this.readPins();
      change(pins);
      mkdirSync(dirname(this.opts.pinsFile), { recursive: true });
      const sorted: Record<string, RawPinRecord> = Object.create(null);
      for (const k of Object.keys(pins).sort()) sorted[k] = pins[k];
      const tmp = `${this.opts.pinsFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
      renameSync(tmp, this.opts.pinsFile);
    });
    this.pinWriteChain = run.catch(() => {});
    await run;
  }

  startPinMirror(intervalMs = 300_000): void {
    if (this.mirrorTimer) return;
    const tick = () => {
      void this.mirrorLegacyPins().catch((err) => {
        console.error("pins mirror:", err instanceof Error ? err.message : String(err));
      });
    };
    tick();
    this.mirrorTimer = setInterval(tick, intervalMs);
  }

  stopPinMirror(): void {
    if (this.mirrorTimer) {
      clearInterval(this.mirrorTimer);
      this.mirrorTimer = null;
    }
  }

  async mirrorLegacyPins(): Promise<void> {
    const found: Record<string, string> = Object.create(null);
    const sources = this.opts.legacyPinSources ?? LEGACY_PIN_SOURCES;
    for (const src of sources) {
      const res = await fetch(src.url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) continue;
      const doc = (await res.json()) as Record<string, Record<string, string>>;
      if (!doc || typeof doc !== "object" || Array.isArray(doc)) continue;
      for (const [group, entries] of Object.entries(doc)) {
        if (!src.groups.includes(group) || !entries || typeof entries !== "object" || Array.isArray(entries)) continue;
        for (const [rawName, storePath] of Object.entries(entries)) {
          if (typeof storePath !== "string") continue;
          const name = src.suffix ? `${rawName}-${group}` : rawName;
          if (!PIN_NAME_RE.test(name) || !STORE_PATH_RE.test(storePath)) continue;
          if (!(await this.hasStorePath(storePath))) continue;
          found[name] = storePath;
        }
      }
    }
    if (!Object.keys(found).length) return;
    await this.mutatePins((pins) => {
      const now = new Date().toISOString();
      for (const [name, storePath] of Object.entries(found)) {
        const old = pins[name];
        if (!old || (old.source === "github" && old.storePath !== storePath)) {
          pins[name] = { storePath, source: "github", updated: now };
        }
      }
    });
  }

  private inferSystems(db: Database, pins: Record<string, RawPinRecord>): Map<string, string> {
    const found = new Map<string, string>();
    for (const [pinName, rec] of Object.entries(pins)) {
      for (const sys of SYSTEMS) {
        if (pinName.endsWith(`-${sys}`)) {
          found.set(basename(rec.storePath), sys);
        }
      }
    }
    const rows = db.query('SELECT store_path, "references" AS refs FROM object').all() as { store_path: string; refs: string }[];
    for (const row of rows) {
      const sys = found.get(basename(row.store_path));
      if (!sys) continue;
      for (const ref of parseRefs(row.refs)) {
        const refBase = basename(ref);
        if (!found.has(refBase)) found.set(refBase, sys);
      }
    }
    return found;
  }

  private resolveClosure(objects: RawObjectRow[], pins: Record<string, RawPinRecord>): { pinnedBy: Map<string, string[]>; neededBy: Map<string, string[]> } {
    const byBase = new Map(objects.map((o) => [basename(o.store_path), o]));
    const pinnedBy = new Map<string, string[]>();
    const neededBy = new Map<string, string[]>();

    for (const [pinName, rec] of Object.entries(pins)) {
      const rootBase = basename(rec.storePath);
      if (!byBase.has(rootBase)) continue;
      const list = pinnedBy.get(rec.storePath) ?? [];
      list.push(pinName);
      pinnedBy.set(rec.storePath, list);

      const seen = new Set<string>();
      const queue = [rootBase];
      while (queue.length) {
        const cur = queue.pop()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        const obj = byBase.get(cur);
        if (!obj) continue;
        if (obj.store_path !== rec.storePath) {
          const holders = neededBy.get(obj.store_path) ?? [];
          if (!holders.includes(pinName)) holders.push(pinName);
          neededBy.set(obj.store_path, holders);
        }
        for (const ref of parseRefs(obj.references_json)) {
          queue.push(basename(ref));
        }
      }
    }
    return { pinnedBy, neededBy };
  }

  private freeDiskBytes(): number {
    try {
      const st = statfsSync(dirname(this.opts.dbPath));
      return Number(st.bavail) * Number(st.bsize);
    } catch {
      return 0;
    }
  }

  private async mintRawToken(sub: string, validity: string, perms: string[], signal?: AbortSignal): Promise<string> {
    if (!this.atticadmParts.length) {
      throw new CliError("CACHE_ATTICADM is not configured", 501, "cli_error");
    }
    const [bin, ...prefix] = this.atticadmParts;
    const args = [...prefix, "make-token", "--sub", sub, "--validity", validity, ...perms];
    const res = await runCommand({ bin, args, signal });
    if (res.timedOut) throw new CliError("atticadm timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, "atticadm make-token failed");
    return res.stdout.trim();
  }

  private async atticApi(method: string, apiPath: string, body?: unknown, signal?: AbortSignal): Promise<void> {
    const perms = ["pull", "push", "delete", "create-cache", "configure-cache", "configure-cache-retention", "destroy-cache"].map(
      (p) => `--${p}=*`,
    );
    const token = await this.mintRawToken("cache-ui", "5m", perms, signal);
    const res = await fetch(`${this.apiUrl}${apiPath}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const detail = (await res.text()).trim();
      throw new CliError(detail || `atticd ${method} ${apiPath} failed (${res.status})`, res.status >= 400 && res.status < 500 ? res.status : 502, "cli_error");
    }
  }

  async overview(includePrivate: boolean): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }> {
    const pins = this.readPins();
    const db = this.openServerDb(true);
    try {
      const rows = db
        .query(
          `SELECT c.id, c.name, c.keypair, c.is_public,
                  COUNT(o.id) AS path_count,
                  COALESCE(SUM(n.nar_size), 0) AS total_size,
                  MAX(o.created_at) AS newest_push
           FROM cache c
           LEFT JOIN object o ON o.cache_id = c.id
           LEFT JOIN nar n ON n.id = o.nar_id
           WHERE c.deleted_at IS NULL ${includePrivate ? "" : "AND c.is_public = 1"}
           GROUP BY c.id
           ORDER BY c.name`,
        )
        .all() as {
        id: number;
        name: string;
        keypair: string;
        is_public: number;
        path_count: number;
        total_size: number;
        newest_push: string | null;
      }[];

      const chunkRow = db
        .query(
          `SELECT COALESCE(SUM(CASE WHEN state = 'V' THEN file_size ELSE 0 END), 0) AS stored,
                  COALESCE(SUM(CASE WHEN state = 'V' THEN 1 ELSE 0 END), 0) AS valid_count,
                  COALESCE(SUM(CASE WHEN state = 'D' THEN 1 ELSE 0 END), 0) AS deleted_count
           FROM chunk`,
        )
        .get() as { stored: number; valid_count: number; deleted_count: number } | null;

      const cutoffMs = Date.now() - 86_400_000;
      const objStmt = db.query(
        'SELECT o.id, o.cache_id, o.store_path, o."references" AS references_json, o.system, COALESCE(n.nar_size, 0) AS nar_size, o.created_at FROM object o LEFT JOIN nar n ON n.id = o.nar_id WHERE o.cache_id = ?',
      );

      const caches: CacheSummary[] = rows.map((r) => {
        const objects = objStmt.all(r.id) as RawObjectRow[];
        const { pinnedBy, neededBy } = this.resolveClosure(objects, pins);
        const pruned = PRUNED_CACHES.has(r.name);
        let pinCount = 0;
        for (const list of pinnedBy.values()) pinCount += list.length;
        let unpinnedCount = 0;
        if (pruned) {
          for (const o of objects) {
            if (!pinnedBy.has(o.store_path) && !neededBy.has(o.store_path) && parseTimestampMs(o.created_at) < cutoffMs) {
              unpinnedCount++;
            }
          }
        }
        return {
          name: r.name,
          publicKey: extractPublicKey(r.keypair),
          isPublic: Boolean(r.is_public),
          pathCount: Number(r.path_count),
          totalSizeBytes: Number(r.total_size),
          pinCount,
          unpinnedCount,
          newestPush: r.newest_push,
          pruned,
        };
      });

      return {
        caches,
        storage: {
          storedBytes: Number(chunkRow?.stored ?? 0),
          validChunks: Number(chunkRow?.valid_count ?? 0),
          deletedChunks: Number(chunkRow?.deleted_count ?? 0),
          freeDiskBytes: this.freeDiskBytes(),
          gcRunning: this.gcRunning,
          gcLast: this.gcLast,
          pinTokenSet: Boolean(this.opts.pinToken),
        },
      };
    } finally {
      db.close();
    }
  }

  async getCache(name: string, includePrivate: boolean): Promise<CacheSummary | null> {
    const { caches } = await this.overview(includePrivate);
    return caches.find((c) => c.name === name) ?? null;
  }

  async listPaths(cacheName: string, filter: PathFilter): Promise<PathListResult> {
    const pins = this.readPins();
    const db = this.openServerDb(true);
    try {
      const cacheRow = db.query("SELECT id, name FROM cache WHERE name = ? AND deleted_at IS NULL").get(cacheName) as {
        id: number;
        name: string;
      } | null;
      if (!cacheRow) throw new CliError("cache not found", 404, "not_found");

      const objects = db
        .query(
          `SELECT o.id, o.cache_id, o.store_path, o."references" AS references_json, o.system,
                  COALESCE(n.nar_size, 0) AS nar_size, o.created_at
           FROM object o
           LEFT JOIN nar n ON n.id = o.nar_id
           WHERE o.cache_id = ?
           ORDER BY o.created_at DESC`,
        )
        .all(cacheRow.id) as RawObjectRow[];

      const inferredSys = this.inferSystems(db, pins);
      const { pinnedBy, neededBy } = this.resolveClosure(objects, pins);
      const pruned = PRUNED_CACHES.has(cacheName);
      const cutoffMs = Date.now() - 86_400_000;

      const all: StorePathItem[] = objects.map((o) => {
        const { hash, name } = splitStorePath(o.store_path);
        const pHolders = pinnedBy.get(o.store_path) ?? [];
        const nHolders = neededBy.get(o.store_path) ?? [];
        const state: PathRetentionState = pHolders.length
          ? "pinned"
          : nHolders.length
            ? "needed"
            : !pruned
              ? "kept"
              : parseTimestampMs(o.created_at) < cutoffMs
                ? "unpinned"
                : "new";
        const sys = o.system || inferredSys.get(basename(o.store_path)) || "";
        return {
          storePath: o.store_path,
          hash,
          name,
          narSizeBytes: Number(o.nar_size),
          createdAt: o.created_at,
          state,
          heldByPins: pHolders.length ? pHolders : nHolders,
          system: sys,
        };
      });

      const counts: Record<"all" | PathRetentionState, number> = { all: all.length, pinned: 0, needed: 0, kept: 0, unpinned: 0, new: 0 };
      const systems = new Set<string>();
      for (const item of all) {
        counts[item.state]++;
        if (item.system) systems.add(item.system);
      }

      const needle = (filter.q ?? "").trim().toLowerCase();
      const filtered = all.filter(
        (i) =>
          (!needle ||
            i.storePath.toLowerCase().includes(needle) ||
            i.name.toLowerCase().includes(needle) ||
            i.heldByPins.some((h) => h.toLowerCase().includes(needle))) &&
          (!filter.state || filter.state === "all" || i.state === filter.state) &&
          (!filter.system || i.system === filter.system),
      );

      const pageSize = Math.max(1, filter.pageSize ?? DEFAULT_PAGE_SIZE);
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(Math.max(0, filter.page ?? 0), totalPages - 1);
      const items = filtered.slice(page * pageSize, (page + 1) * pageSize);
      return { items, total: filtered.length, page, totalPages, counts, systems: [...systems].sort() };
    } finally {
      db.close();
    }
  }

  async listPins(opts?: { cache?: string; source?: string; includePrivate?: boolean }): Promise<PinEntry[]> {
    const includePrivate = opts?.includePrivate ?? false;
    const pins = this.readPins();
    const db = this.openServerDb(true);
    try {
      const rows = db
        .query(
          `SELECT c.name AS cache_name, o.id, o.cache_id, o.store_path, o."references" AS references_json,
                  o.system, 0 AS nar_size, o.created_at
           FROM object o
           JOIN cache c ON c.id = o.cache_id
           WHERE c.deleted_at IS NULL ${includePrivate ? "" : "AND c.is_public = 1"}`,
        )
        .all() as (RawObjectRow & { cache_name: string })[];

      const byCache = new Map<string, RawObjectRow[]>();
      const cachesByPath = new Map<string, Set<string>>();
      const pushedByCachePath = new Map<string, string>();
      for (const row of rows) {
        const list = byCache.get(row.cache_name) ?? [];
        list.push(row);
        byCache.set(row.cache_name, list);
        const set = cachesByPath.get(row.store_path) ?? new Set<string>();
        set.add(row.cache_name);
        cachesByPath.set(row.store_path, set);
        pushedByCachePath.set(`${row.cache_name}\0${row.store_path}`, row.created_at);
      }

      const closuresByCache = new Map<string, Map<string, string[]>>();
      for (const [cacheName, objs] of byCache) {
        closuresByCache.set(cacheName, this.resolveClosure(objs, pins).neededBy);
      }

      const entries: PinEntry[] = [];
      for (const [name, rec] of Object.entries(pins).sort(([a], [b]) => a.localeCompare(b))) {
        const caches = [...(cachesByPath.get(rec.storePath) ?? [])].sort();
        if (!includePrivate && caches.length === 0) continue;
        if (opts?.cache && !caches.includes(opts.cache)) continue;
        if (opts?.source && rec.source !== opts.source) continue;
        let closureCount = 1;
        for (const c of caches) {
          const neededBy = closuresByCache.get(c);
          if (!neededBy) continue;
          let deps = 0;
          for (const holders of neededBy.values()) {
            if (holders.includes(name)) deps++;
          }
          closureCount = Math.max(closureCount, 1 + deps);
        }
        const updated = rec.updated || (opts?.cache ? pushedByCachePath.get(`${opts.cache}\0${rec.storePath}`) : "") || "";
        entries.push({ name, storePath: rec.storePath, source: rec.source, updated, caches, closureCount });
      }
      return entries;
    } finally {
      db.close();
    }
  }

  async exportCachixPins(includePrivate = false): Promise<CachixPin[]> {
    const pins = this.readPins();
    const paths = [...new Set(Object.values(pins).map((p) => p.storePath))];
    const held = new Map<string, string[]>();
    if (paths.length) {
      const db = this.openServerDb(true);
      try {
        const placeholders = paths.map(() => "?").join(",");
        const rows = db
          .query(
            `SELECT c.name AS cache_name, o.store_path
             FROM object o
             JOIN cache c ON c.id = o.cache_id
             WHERE c.deleted_at IS NULL ${includePrivate ? "" : "AND c.is_public = 1"} AND o.store_path IN (${placeholders})`,
          )
          .all(...paths) as { cache_name: string; store_path: string }[];
        for (const r of rows) {
          const list = held.get(r.store_path) ?? [];
          if (!list.includes(r.cache_name)) list.push(r.cache_name);
          held.set(r.store_path, list);
        }
      } finally {
        db.close();
      }
    }
    return Object.entries(pins)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rec]) => ({
        name,
        lastRevision: { storePath: rec.storePath },
        caches: (held.get(rec.storePath) ?? []).slice().sort(),
      }))
      .filter((p) => includePrivate || p.caches.length > 0);
  }

  async hasStorePath(storePath: string, cacheName?: string): Promise<boolean> {
    const db = this.openServerDb(true);
    try {
      const row = cacheName
        ? db
            .query("SELECT 1 FROM object o JOIN cache c ON c.id = o.cache_id WHERE c.deleted_at IS NULL AND c.name = ? AND o.store_path = ? LIMIT 1")
            .get(cacheName, storePath)
        : db
            .query("SELECT 1 FROM object o JOIN cache c ON c.id = o.cache_id WHERE c.deleted_at IS NULL AND o.store_path = ? LIMIT 1")
            .get(storePath);
      return Boolean(row);
    } finally {
      db.close();
    }
  }

  async setPin(name: string, storePath: string, cacheName?: string): Promise<void> {
    if (!PIN_NAME_RE.test(name) || !STORE_PATH_RE.test(storePath)) {
      throw new CliError("bad pin name or store path", 400, "invalid_input");
    }
    if (!(await this.hasStorePath(storePath, cacheName))) {
      throw new CliError(cacheName ? "that path is not in this cache" : "path is not in the cache; push it first", 409, "invalid_input");
    }
    await this.mutatePins((pins) => {
      pins[name] = { storePath, source: "api", updated: new Date().toISOString() };
    });
  }

  async unpin(name: string): Promise<void> {
    if (!PIN_NAME_RE.test(name)) throw new CliError("invalid pin name", 400, "invalid_input");
    await this.mutatePins((pins) => {
      delete pins[name];
    });
  }

  async createCache(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    const db = this.openServerDb(true);
    try {
      if (db.query("SELECT 1 FROM cache WHERE name = ?").get(name)) {
        throw new CliError(`${name} already exists`, 409, "invalid_input");
      }
    } finally {
      db.close();
    }
    await this.atticApi(
      "POST",
      `/_api/v1/cache-config/${encodeURIComponent(name)}`,
      {
        keypair: "Generate",
        is_public: isPublic,
        store_dir: "/nix/store",
        priority: 41,
        upstream_cache_key_names: ["cache.nixos.org-1"],
      },
      signal,
    );
  }

  async setVisibility(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    await this.atticApi("PATCH", `/_api/v1/cache-config/${encodeURIComponent(name)}`, { is_public: isPublic }, signal);
  }

  async destroyCache(name: string, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    const pins = new Set(Object.values(this.readPins()).map((p) => p.storePath));
    const db = this.openServerDb(true);
    try {
      const held = db
        .query("SELECT o.store_path FROM object o JOIN cache c ON c.id = o.cache_id WHERE c.name = ? AND c.deleted_at IS NULL")
        .all(name) as { store_path: string }[];
      if (held.some((r) => pins.has(r.store_path))) {
        throw new CliError("this cache still holds pinned paths; unpin them first", 409, "invalid_input");
      }
    } finally {
      db.close();
    }
    await this.atticApi("DELETE", `/_api/v1/cache-config/${encodeURIComponent(name)}`, undefined, signal);
    this.triggerGcBackground();
  }

  async deletePath(cacheName: string, storePath: string): Promise<void> {
    if (!STORE_PATH_RE.test(storePath)) throw new CliError("not a store path", 400, "invalid_input");
    const list = await this.listPaths(cacheName, { pageSize: 100_000 });
    const target = list.items.find((i) => i.storePath === storePath);
    if (!target) throw new CliError("store path not found", 404, "not_found");
    if (target.state === "pinned") throw new CliError("that path is pinned; unpin it first", 409, "invalid_input");
    if (target.state === "needed") throw new CliError("a pinned path depends on it; unpin that first", 409, "invalid_input");
    const db = this.openServerDb(false);
    try {
      db.query("DELETE FROM object WHERE store_path = ? AND cache_id = (SELECT id FROM cache WHERE name = ? AND deleted_at IS NULL)").run(
        storePath,
        cacheName,
      );
    } finally {
      db.close();
    }
    this.triggerGcBackground();
  }

  private async onNixosOrg(storePath: string): Promise<boolean> {
    const hash = basename(storePath).split("-")[0];
    if (!hash) return false;
    try {
      const res = await fetch(`https://cache.nixos.org/${hash}.narinfo`, { method: "HEAD", signal: AbortSignal.timeout(15_000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async pruneUnpinned(cacheName?: string): Promise<number> {
    const targets = cacheName ? [cacheName] : [...PRUNED_CACHES];
    const pins = this.readPins();
    const keepPaths = new Set(Object.values(pins).map((p) => p.storePath));
    if (!keepPaths.size) return 0;

    let deleted = 0;
    const cutoffMs = Date.now() - 86_400_000;

    for (const target of targets) {
      if (!PRUNED_CACHES.has(target)) continue;
      const db = this.openServerDb(true);
      let rows: RawObjectRow[];
      try {
        rows = db
          .query(
            `SELECT o.id, o.cache_id, o.store_path, o."references" AS references_json, o.system, 0 AS nar_size, o.created_at
             FROM object o JOIN cache c ON c.id = o.cache_id
             WHERE c.name = ? AND c.deleted_at IS NULL`,
          )
          .all(target) as RawObjectRow[];
      } finally {
        db.close();
      }

      const { pinnedBy, neededBy } = this.resolveClosure(rows, pins);
      if (!pinnedBy.size) continue;

      const upstream = new Set<string>();
      if (this.checkUpstream) {
        const unpinnedPaths = rows.filter((r) => !pinnedBy.has(r.store_path)).map((r) => r.store_path);
        const queue = [...unpinnedPaths];
        const workers = Array.from({ length: Math.min(16, queue.length) }, async () => {
          while (queue.length) {
            const p = queue.pop()!;
            if (await this.onNixosOrg(p)) upstream.add(p);
          }
        });
        await Promise.all(workers);
      }

      const doomed = rows
        .filter(
          (r) =>
            upstream.has(r.store_path) ||
            (!pinnedBy.has(r.store_path) && !neededBy.has(r.store_path) && parseTimestampMs(r.created_at) < cutoffMs),
        )
        .map((r) => r.id);

      if (doomed.length) {
        const wdb = this.openServerDb(false);
        try {
          const stmt = wdb.query("DELETE FROM object WHERE id = ?");
          for (const id of doomed) stmt.run(id);
        } finally {
          wdb.close();
        }
        deleted += doomed.length;
      }
    }
    return deleted;
  }

  private async executeGcPasses(signal?: AbortSignal): Promise<string> {
    if (!this.gcParts.length) {
      throw new CliError("CACHE_GC is not configured", 501, "cli_error");
    }
    const [bin, ...args] = this.gcParts;
    this.gcRunning = true;
    try {
      for (let pass = 1; pass <= 200; pass++) {
        const res = await runCommand({ bin, args, signal, timeoutMs: 120_000 });
        if (res.timedOut) throw new CliError("attic gc timed out", 504, "unavailable");
        if (res.exitCode !== 0) throw classifyCliError(res.stderr, "attic gc failed");
        const db = this.openServerDb(true);
        let left = 0;
        try {
          const row = db.query("SELECT COUNT(*) AS n FROM chunk WHERE state = 'D'").get() as { n: number } | null;
          left = Number(row?.n ?? 0);
        } finally {
          db.close();
        }
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
        this.gcLast = `pass ${pass} at ${stamp}: ${left} deleted chunks left`;
        if (left === 0) break;
      }
      return this.gcLast;
    } catch (err) {
      this.gcLast = `failed: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    } finally {
      this.gcRunning = false;
    }
  }

  triggerGcBackground(): void {
    if (this.gcRunning || !this.gcParts.length) return;
    void this.executeGcPasses().catch((err) => {
      console.error("attic gc:", err instanceof Error ? err.message : String(err));
    });
  }

  async runGc(signal?: AbortSignal): Promise<string> {
    if (this.gcRunning) return "garbage collection already running";
    return this.executeGcPasses(signal);
  }

  async listTokens(cache?: string): Promise<IssuedToken[]> {
    const db = new Database(this.opts.uiDbPath, { readonly: true });
    try {
      const rows = (
        cache
          ? db.query("SELECT cache, sub, access, validity, created, by FROM tokens WHERE cache = ? ORDER BY created DESC").all(cache)
          : db.query("SELECT cache, sub, access, validity, created, by FROM tokens ORDER BY created DESC").all()
      ) as IssuedToken[];
      return rows;
    } catch {
      return [];
    } finally {
      db.close();
    }
  }

  async mintToken(cache: string, sub: string, access: "pull" | "push", validity: string, by: string, signal?: AbortSignal): Promise<string> {
    if (cache !== "*" && !CACHE_NAME_RE.test(cache)) {
      throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    }
    if (!USER_NAME_RE.test(sub) || !VALIDITIES.includes(validity as (typeof VALIDITIES)[number])) {
      throw new CliError("token names are a-z, 0-9, _ and -", 400, "invalid_input");
    }
    const perms = [`--pull=${cache}`, ...(access === "push" ? [`--push=${cache}`] : [])];
    const token = await this.mintRawToken(sub, validity, perms, signal);
    const label = access === "push" ? "pull and push" : "pull";
    const db = new Database(this.opts.uiDbPath, { create: true });
    try {
      db.exec("PRAGMA busy_timeout = 10000");
      db.query("INSERT INTO tokens (cache, sub, access, validity, created, by) VALUES (?, ?, ?, ?, ?, ?)").run(
        cache,
        sub,
        label,
        validity,
        new Date().toISOString(),
        by,
      );
    } finally {
      db.close();
    }
    return token;
  }

  getPinToken(): string {
    return this.opts.pinToken ?? "";
  }
}
