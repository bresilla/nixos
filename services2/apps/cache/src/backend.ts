import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyCliError, CliError, runCommand, runJson } from "../../../lib";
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
import { CACHE_NAME_RE, PIN_NAME_RE, PRUNED_CACHES, splitStorePath, STORE_PATH_RE, USER_NAME_RE, VALIDITIES } from "./types";

export interface PathFilter {
  q?: string;
  state?: PathRetentionState | "all";
  system?: string;
}

export interface CacheBackend {
  overview(includePrivate: boolean, signal?: AbortSignal): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }>;
  getCache(name: string, includePrivate: boolean, signal?: AbortSignal): Promise<CacheSummary | null>;
  listPaths(cache: string, filter: PathFilter, signal?: AbortSignal): Promise<PathListResult>;
  listPins(opts?: { cache?: string; source?: string }, signal?: AbortSignal): Promise<PinEntry[]>;
  exportCachixPins(signal?: AbortSignal): Promise<CachixPin[]>;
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

/* Full stateful fixture backend for redesigned cache.bresilla.com local dev and tests. */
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

    return [...cache.objects]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((o) => {
        const { hash, name } = splitStorePath(o.storePath);
        const pHolders = pinnedBy.get(o.storePath) ?? [];
        const nHolders = neededBy.get(o.storePath) ?? [];
        let state: PathRetentionState;
        if (pHolders.length) state = "pinned";
        else if (nHolders.length) state = "needed";
        else if (!pruned) state = "kept";
        else if (Date.parse(o.createdAt) < cutoffMs) state = "unpinned";
        else state = "new";
        return {
          storePath: o.storePath,
          hash,
          name,
          narSizeBytes: o.narSizeBytes,
          createdAt: o.createdAt,
          state,
          heldByPins: pHolders.length ? pHolders : nHolders,
          system: o.system ?? "",
        };
      });
  }

  private toSummary(c: FixtureCacheRecord): CacheSummary {
    const classified = this.classifyObjects(c);
    const pinsInCache = Object.values(this.pins).filter((p) => c.objects.some((o) => o.storePath === p.storePath)).length;
    return {
      name: c.name,
      publicKey: c.publicKey,
      isPublic: c.isPublic,
      pathCount: c.objects.length,
      totalSizeBytes: c.objects.reduce((a, o) => a + o.narSizeBytes, 0),
      pinCount: pinsInCache,
      unpinnedCount: classified.filter((x) => x.state === "unpinned").length,
      newestPush: classified[0]?.createdAt ?? null,
      pruned: PRUNED_CACHES.has(c.name),
    };
  }

  async overview(includePrivate: boolean): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }> {
    const visible = this.caches.filter((c) => includePrivate || c.isPublic).sort((a, b) => a.name.localeCompare(b.name));
    return { caches: visible.map((c) => this.toSummary(c)), storage: { ...this.storage } };
  }

  async getCache(name: string, includePrivate: boolean): Promise<CacheSummary | null> {
    const found = this.caches.find((c) => c.name === name && (includePrivate || c.isPublic));
    return found ? this.toSummary(found) : null;
  }

  async listPaths(cacheName: string, filter: PathFilter): Promise<PathListResult> {
    const cache = this.caches.find((c) => c.name === cacheName);
    if (!cache) throw new CliError(`Cache not found: ${cacheName}`, 404, "not_found");
    const all = this.classifyObjects(cache);
    const counts: Record<"all" | PathRetentionState, number> = {
      all: all.length,
      pinned: 0,
      needed: 0,
      kept: 0,
      unpinned: 0,
      new: 0,
    };
    const systems = new Set<string>();
    for (const item of all) {
      counts[item.state]++;
      if (item.system) systems.add(item.system);
    }
    const q = (filter.q ?? "").trim().toLowerCase();
    const filtered = all.filter(
      (item) =>
        (!filter.state || filter.state === "all" || item.state === filter.state) &&
        (!filter.system || item.system === filter.system) &&
        (!q || item.storePath.toLowerCase().includes(q) || item.heldByPins.some((p) => p.toLowerCase().includes(q))),
    );
    return { items: filtered, total: filtered.length, counts, systems: [...systems].sort() };
  }

  async listPins(opts?: { cache?: string; source?: string }): Promise<PinEntry[]> {
    const out: PinEntry[] = [];
    for (const [name, rec] of Object.entries(this.pins).sort(([a], [b]) => a.localeCompare(b))) {
      const heldCaches = this.caches.filter((c) => c.objects.some((o) => o.storePath === rec.storePath));
      const cacheNames = heldCaches.map((c) => c.name).sort();
      if (opts?.cache && !cacheNames.includes(opts.cache)) continue;
      if (opts?.source && rec.source !== opts.source) continue;
      let closureCount = 1;
      for (const c of heldCaches) {
        const { neededBy } = this.resolveClosure(c);
        closureCount = Math.max(closureCount, 1 + [...neededBy.values()].filter((holders) => holders.includes(name)).length);
      }
      out.push({ name, storePath: rec.storePath, source: rec.source, updated: rec.updated, caches: cacheNames, closureCount });
    }
    return out;
  }

  async exportCachixPins(): Promise<CachixPin[]> {
    const pins = await this.listPins();
    return pins.map((p) => ({ name: p.name, lastRevision: { storePath: p.storePath }, caches: p.caches }));
  }

  async hasStorePath(storePath: string, cacheName?: string): Promise<boolean> {
    if (cacheName) {
      return Boolean(this.caches.find((c) => c.name === cacheName)?.objects.some((o) => o.storePath === storePath));
    }
    return this.caches.some((c) => c.objects.some((o) => o.storePath === storePath));
  }

  async setPin(name: string, storePath: string, cacheName?: string): Promise<void> {
    if (!PIN_NAME_RE.test(name) || !STORE_PATH_RE.test(storePath)) throw new CliError("bad pin name or store path", 400, "invalid_input");
    if (!(await this.hasStorePath(storePath, cacheName))) throw new CliError("path is not in the cache; push it first", 409, "invalid_input");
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
    if (!c) throw new CliError(`no such cache: ${name}`, 404, "not_found");
    c.isPublic = isPublic;
  }

  async destroyCache(name: string): Promise<void> {
    const c = this.caches.find((x) => x.name === name);
    if (!c) throw new CliError(`no such cache: ${name}`, 404, "not_found");
    const held = Object.values(this.pins).some((p) => c.objects.some((o) => o.storePath === p.storePath));
    if (held) throw new CliError("this cache still holds pinned paths; unpin them first", 409, "invalid_input");
    this.caches = this.caches.filter((x) => x.name !== name);
  }

  async deletePath(cacheName: string, storePath: string): Promise<void> {
    if (!STORE_PATH_RE.test(storePath)) throw new CliError("not a store path", 400, "invalid_input");
    const c = this.caches.find((x) => x.name === cacheName);
    if (!c) throw new CliError(`no such cache: ${cacheName}`, 404, "not_found");
    const item = this.classifyObjects(c).find((x) => x.storePath === storePath);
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

export interface CacheCliOptions {
  pinBin: string;
  pinsFile: string;
  atticBin?: string | null;
  atticConfig?: string | null;
  pinToken?: string;
}

/* Pure CLI backend: owns pins via cache-pin CLI and talks to Attic exclusively via `attic admin ... --json`. */
export class CacheCliBackend implements CacheBackend {
  private readonly tokens: IssuedToken[] = [];
  private gcLast = "not run since startup";
  private readonly atticBin: string | null;

  constructor(private readonly opts: CacheCliOptions) {
    this.atticBin = opts.atticBin || Bun.which("attic") || null;
  }

  private async pinJson<T>(args: string[], label: string, signal?: AbortSignal): Promise<T> {
    return runJson<T>(
      { bin: this.opts.pinBin, args: [...args, "--pins-file", this.opts.pinsFile, "--json"], signal },
      `cache-pin ${label}`,
    );
  }

  private atticAdminArgs(rest: string[]): string[] {
    return this.opts.atticConfig ? ["admin", "-f", this.opts.atticConfig, ...rest] : ["admin", ...rest];
  }

  private async atticAdminJson<T>(rest: string[], label: string, signal?: AbortSignal): Promise<T> {
    if (!this.atticBin) {
      throw new CliError("ATTIC_BIN is not configured", 501, "cli_error");
    }
    return runJson<T>(
      { bin: this.atticBin, args: this.atticAdminArgs([...rest, "--json"]), signal },
      `attic admin ${label}`,
    );
  }

  private async atticAdminToken(sub: string, validity: string, perms: string[], signal?: AbortSignal): Promise<string> {
    if (!this.atticBin) {
      throw new CliError("ATTIC_BIN is not configured", 501, "cli_error");
    }
    const args = this.atticAdminArgs(["make-token", "--sub", sub, "--validity", validity, ...perms]);
    const res = await runCommand({ bin: this.atticBin, args, signal });
    if (res.timedOut) throw new CliError("attic admin timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, "attic admin make-token failed");
    return res.stdout.trim();
  }

  async overview(includePrivate: boolean, signal?: AbortSignal): Promise<{ caches: CacheSummary[]; storage: CacheStorageOverview }> {
    const [rawCaches, rawStats, { pins }] = await Promise.all([
      this.atticAdminJson<
        { name: string; public_key: string; is_public: boolean; path_count: number; total_size_bytes: number; newest_push: string | null }[]
      >(["cache", "list"], "cache list", signal),
      this.atticAdminJson<{ stored_bytes: number; valid_chunks: number; deleted_chunks: number }>(["stats"], "stats", signal),
      this.pinJson<{ pins: Record<string, RawPinRecord> }>(["list"], "list", signal),
    ]);

    const visible = rawCaches.filter((c) => includePrivate || c.is_public);
    const caches: CacheSummary[] = visible.map((c) => ({
      name: c.name,
      publicKey: c.public_key,
      isPublic: c.is_public,
      pathCount: c.path_count,
      totalSizeBytes: c.total_size_bytes,
      pinCount: 0,
      unpinnedCount: 0,
      newestPush: c.newest_push,
      pruned: PRUNED_CACHES.has(c.name),
    }));

    return {
      caches,
      storage: {
        storedBytes: rawStats.stored_bytes,
        validChunks: rawStats.valid_chunks,
        deletedChunks: rawStats.deleted_chunks,
        freeDiskBytes: 0,
        gcRunning: false,
        gcLast: `${this.gcLast} · ${Object.keys(pins).length} pins`,
        pinTokenSet: Boolean(this.opts.pinToken),
      },
    };
  }

  async getCache(name: string, includePrivate: boolean, signal?: AbortSignal): Promise<CacheSummary | null> {
    const { caches } = await this.overview(includePrivate, signal);
    return caches.find((c) => c.name === name) ?? null;
  }

  async listPaths(cache: string, filter: PathFilter, signal?: AbortSignal): Promise<PathListResult> {
    const [rawObjects, { pins }] = await Promise.all([
      this.atticAdminJson<
        { store_path: string; store_path_hash: string; nar_size_bytes: number; system: string | null; created_at: string; references: string[] }[]
      >(["object", "list", cache], "object list", signal),
      this.pinJson<{ pins: Record<string, RawPinRecord> }>(["list"], "list", signal),
    ]);

    const byBase = new Map(rawObjects.map((o) => [o.store_path.replace(/^\/nix\/store\//, ""), o]));
    const pinnedBy = new Map<string, string[]>();
    const neededBy = new Map<string, string[]>();
    for (const [pinName, rec] of Object.entries(pins)) {
      if (!rawObjects.some((o) => o.store_path === rec.storePath)) continue;
      pinnedBy.set(rec.storePath, [...(pinnedBy.get(rec.storePath) ?? []), pinName]);
      const seen = new Set<string>();
      const queue = [rec.storePath.replace(/^\/nix\/store\//, "")];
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
        for (const ref of obj.references ?? []) queue.push(ref.replace(/^\/nix\/store\//, ""));
      }
    }

    const pruned = PRUNED_CACHES.has(cache);
    const cutoffMs = Date.now() - 86_400_000;
    const all: StorePathItem[] = rawObjects.map((o) => {
      const { hash, name } = splitStorePath(o.store_path);
      const pHolders = pinnedBy.get(o.store_path) ?? [];
      const nHolders = neededBy.get(o.store_path) ?? [];
      const state: PathRetentionState = pHolders.length
        ? "pinned"
        : nHolders.length
          ? "needed"
          : !pruned
            ? "kept"
            : Date.parse(o.created_at) < cutoffMs
              ? "unpinned"
              : "new";
      return {
        storePath: o.store_path,
        hash,
        name,
        narSizeBytes: o.nar_size_bytes,
        createdAt: o.created_at,
        state,
        heldByPins: pHolders.length ? pHolders : nHolders,
        system: o.system ?? "",
      };
    });

    const counts: Record<"all" | PathRetentionState, number> = { all: all.length, pinned: 0, needed: 0, kept: 0, unpinned: 0, new: 0 };
    const systems = new Set<string>();
    for (const item of all) {
      counts[item.state]++;
      if (item.system) systems.add(item.system);
    }
    const needle = (filter.q ?? "").trim().toLowerCase();
    const items = all.filter(
      (i) =>
        (!needle || i.storePath.toLowerCase().includes(needle) || i.name.toLowerCase().includes(needle)) &&
        (!filter.state || filter.state === "all" || i.state === filter.state) &&
        (!filter.system || i.system === filter.system),
    );
    return { items, total: items.length, counts, systems: [...systems].sort() };
  }

  async listPins(opts?: { cache?: string; source?: string }, signal?: AbortSignal): Promise<PinEntry[]> {
    const { pins } = await this.pinJson<{ pins: Record<string, RawPinRecord> }>(["list"], "list", signal);
    return Object.entries(pins)
      .sort(([a], [b]) => a.localeCompare(b))
      .filter(([, rec]) => !opts?.source || rec.source === opts.source)
      .map(([name, rec]) => ({ name, storePath: rec.storePath, source: rec.source, updated: rec.updated, caches: [], closureCount: 1 }));
  }

  async exportCachixPins(signal?: AbortSignal): Promise<CachixPin[]> {
    return this.pinJson<CachixPin[]>(["export"], "export", signal);
  }

  async hasStorePath(storePath: string, cache?: string, signal?: AbortSignal): Promise<boolean> {
    if (!this.atticBin) return true;
    if (cache) {
      const list = await this.atticAdminJson<{ store_path: string }[]>(["object", "list", cache, "--search", storePath], "object list", signal);
      return list.some((o) => o.store_path === storePath);
    }
    const { caches } = await this.overview(true, signal);
    for (const c of caches) {
      const list = await this.atticAdminJson<{ store_path: string }[]>(["object", "list", c.name, "--search", storePath], "object list", signal);
      if (list.some((o) => o.store_path === storePath)) return true;
    }
    return false;
  }

  async setPin(name: string, storePath: string, _cache?: string, signal?: AbortSignal): Promise<void> {
    await this.pinJson(["set", "--name", name, "--path", storePath, "--source", "api"], "set", signal);
  }

  async unpin(name: string, signal?: AbortSignal): Promise<void> {
    await this.pinJson(["delete", "--name", name], "delete", signal);
  }

  async createCache(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    await this.atticAdminJson(
      [
        "cache",
        "create",
        name,
        `--public=${isPublic ? "true" : "false"}`,
        "--store-dir",
        "/nix/store",
        "--priority",
        "41",
        "--upstream-cache-key-name",
        "cache.nixos.org-1",
      ],
      "cache create",
      signal,
    );
  }

  async setVisibility(name: string, isPublic: boolean, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    await this.atticAdminJson(
      ["cache", "configure", name, `--public=${isPublic ? "true" : "false"}`],
      "cache configure",
      signal,
    );
  }

  async destroyCache(name: string, signal?: AbortSignal): Promise<void> {
    if (!CACHE_NAME_RE.test(name)) throw new CliError("cache names are a-z, 0-9 and -, up to 50", 400, "invalid_input");
    await this.atticAdminJson(["cache", "destroy", name], "cache destroy", signal);
  }

  async deletePath(cache: string, storePath: string, signal?: AbortSignal): Promise<void> {
    if (!STORE_PATH_RE.test(storePath)) throw new CliError("not a store path", 400, "invalid_input");
    const list = await this.listPaths(cache, {}, signal);
    const target = list.items.find((i) => i.storePath === storePath);
    if (target?.state === "pinned") throw new CliError("that path is pinned; unpin it first", 409, "invalid_input");
    if (target?.state === "needed") throw new CliError("a pinned path depends on it; unpin that first", 409, "invalid_input");
    await this.atticAdminJson(["object", "delete", cache, storePath], "object delete", signal);
  }

  async pruneUnpinned(cache?: string, signal?: AbortSignal): Promise<number> {
    const targets = cache ? [cache] : [...PRUNED_CACHES];
    let deleted = 0;
    for (const c of targets) {
      if (!PRUNED_CACHES.has(c)) continue;
      const res = await this.atticAdminJson<{ deleted: number }>(
        ["object", "prune", c, "--pins-file", this.opts.pinsFile],
        "object prune",
        signal,
      );
      deleted += res.deleted;
    }
    return deleted;
  }

  async runGc(signal?: AbortSignal): Promise<string> {
    if (!this.atticBin) throw new CliError("ATTIC_BIN is not configured", 501, "cli_error");
    const args = this.atticAdminArgs(["gc"]);
    const res = await runCommand({ bin: this.atticBin, args, signal, timeoutMs: 120_000 });
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, "attic admin gc failed");
    this.gcLast = `finished at ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
    return this.gcLast;
  }

  async listTokens(cache?: string): Promise<IssuedToken[]> {
    return this.tokens.filter((t) => !cache || t.cache === cache);
  }

  async mintToken(cache: string, sub: string, access: "pull" | "push", validity: string, by: string, signal?: AbortSignal): Promise<string> {
    if (!USER_NAME_RE.test(sub) || !VALIDITIES.includes(validity as (typeof VALIDITIES)[number])) {
      throw new CliError("token names are a-z, 0-9, _ and -", 400, "invalid_input");
    }
    const perms = [`--pull=${cache}`, ...(access === "push" ? [`--push=${cache}`] : [])];
    const token = await this.atticAdminToken(sub, validity, perms, signal);
    this.tokens.unshift({ cache, sub, access: access === "push" ? "pull and push" : "pull", validity, created: new Date().toISOString(), by });
    return token;
  }

  getPinToken(): string {
    return this.opts.pinToken ?? "";
  }
}
