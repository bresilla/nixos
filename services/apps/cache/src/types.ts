export const PRUNED_CACHES = new Set(["bresilla", "packages"]);
export const VALIDITIES = ["30d", "1y", "5y"] as const;
export const SYSTEMS = ["x86_64-linux", "aarch64-linux", "riscv64-linux"] as const;

export const PIN_NAME_RE = /^[A-Za-z0-9._+-]{1,100}$/;
export const CACHE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;
export const USER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const STORE_PATH_RE = /^\/nix\/store\/[a-z0-9]{32}-[A-Za-z0-9._+?=-]+$/;

export type PathRetentionState = "pinned" | "needed" | "kept" | "unpinned" | "new";
export type PinSource = "api" | "github";

export interface RawPinRecord {
  storePath: string;
  source: PinSource;
  updated: string;
}

export interface CacheSummary {
  name: string;
  publicKey: string;
  isPublic: boolean;
  pathCount: number;
  totalSizeBytes: number;
  pinCount: number;
  unpinnedCount: number;
  newestPush: string | null;
  pruned: boolean;
}

export interface StorePathItem {
  storePath: string;
  hash: string;
  name: string;
  narSizeBytes: number;
  createdAt: string;
  state: PathRetentionState;
  heldByPins: string[];
  system: string;
}

export interface PinEntry {
  name: string;
  storePath: string;
  source: PinSource;
  updated: string;
  caches: string[];
  closureCount: number;
}

export interface CachixPin {
  name: string;
  lastRevision: { storePath: string };
  caches: string[];
}

export interface IssuedToken {
  cache: string;
  sub: string;
  access: "pull" | "pull and push";
  validity: string;
  created: string;
  by: string;
}

export interface CacheStorageOverview {
  storedBytes: number;
  validChunks: number;
  deletedChunks: number;
  freeDiskBytes: number;
  gcRunning: boolean;
  gcLast: string;
  pinTokenSet: boolean;
}

export interface PathListResult {
  items: StorePathItem[];
  total: number;
  page?: number;
  totalPages?: number;
  counts: Record<"all" | PathRetentionState, number>;
  systems: string[];
}

export function splitStorePath(storePath: string): { hash: string; name: string } {
  const base = storePath.replace(/^\/nix\/store\//, "");
  const dash = base.indexOf("-");
  if (dash < 0) return { hash: base.slice(0, 12), name: base };
  return { hash: base.slice(0, dash), name: base.slice(dash + 1) };
}
