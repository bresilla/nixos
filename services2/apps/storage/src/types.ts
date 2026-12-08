export type AnonymousPolicy = "none" | "download" | "upload" | "public";
export type VersioningState = "Enabled" | "Suspended" | "Disabled";

export interface BucketSummary {
  name: string;
  createdAt: string | null;
  objects: number | null;
  sizeBytes: number | null;
  versioning: VersioningState | null;
  anonymous: AnonymousPolicy | null;
  quotaBytes: number | null;
}

export interface BucketConfig {
  name: string;
  versioning: VersioningState;
  anonymous: AnonymousPolicy;
  quotaBytes: number | null;
  usedBytes: number;
  objects: number;
}

export interface ObjectEntry {
  key: string;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  lastModified: string | null;
  etag: string | null;
  versionId: string | null;
  isLatest: boolean;
}

export interface ObjectStat {
  bucket: string;
  key: string;
  sizeBytes: number;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
  versionId: string | null;
  metadata: Record<string, string>;
  tags: Record<string, string>;
}

export interface ShareLink {
  url: string;
  expires: string;
  method: "GET" | "PUT";
}

export interface ServerNodeInfo {
  endpoint: string;
  state: string;
  uptime: string;
  version: string;
  drivesOnline: number;
  drivesOffline: number;
}

export interface DiskInfo {
  endpoint: string;
  path: string;
  state: string;
  usedBytes: number;
  totalBytes: number;
}

export interface ClusterInfo {
  mode: string;
  status: string;
  latencyMs: number | null;
  serversOnline: number;
  serversOffline: number;
  drivesOnline: number;
  drivesOffline: number;
  usedBytes: number;
  totalBytes: number;
  buckets: number;
  objects: number;
  servers: ServerNodeInfo[];
  disks: DiskInfo[];
}

export interface AccessUser {
  accessKey: string;
  status: "enabled" | "disabled";
  policy: string;
  groups: string[];
}

export interface AccessPolicy {
  name: string;
  summary: string;
}

export interface AccessGroup {
  name: string;
  status: string;
  members: string[];
  policy: string;
}

export interface AccessKeyEntry {
  accessKey: string;
  parentUser: string;
  status: string;
  expiration: string | null;
}

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const EXPIRE_RE = /^[1-9][0-9]{0,3}[smhd]$/;
const QUOTA_RE = /^[1-9][0-9]{0,6}(B|KiB|MiB|GiB|TiB|K|M|G|T)?$/i;

export function isValidBucket(name: string): boolean {
  return BUCKET_RE.test(name) && !name.includes("..");
}

export function isValidKey(key: string): boolean {
  if (!key || key.length > 1024) return false;
  if (key.startsWith("/") || key.includes("\0")) return false;
  return !key.split("/").some((seg) => seg === "..");
}

export function isValidPrefix(prefix: string): boolean {
  if (!prefix) return true;
  if (prefix.length > 1024 || prefix.startsWith("/") || prefix.includes("\0")) return false;
  return !prefix.split("/").some((seg) => seg === "..");
}

export function isValidExpire(expire: string): boolean {
  return EXPIRE_RE.test(expire);
}

export function isValidQuota(quota: string): boolean {
  return QUOTA_RE.test(quota);
}

export function parseQuotaBytes(text: string): number {
  const m = text.trim().match(/^(\d+)(b|k|kib|m|mib|g|gib|t|tib)?$/i);
  if (!m) return 0;
  const n = Number(m[1]);
  const u = (m[2] || "b").toLowerCase();
  if (u === "k" || u === "kib") return n * 1024;
  if (u === "m" || u === "mib") return n * 1024 ** 2;
  if (u === "g" || u === "gib") return n * 1024 ** 3;
  if (u === "t" || u === "tib") return n * 1024 ** 4;
  return n;
}
