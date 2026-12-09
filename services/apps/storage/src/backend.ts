import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyCliError, CliError, pipeCommand, runCommand, streamCommand } from "../../../lib";
import type {
  AccessGroup,
  AccessKeyEntry,
  AccessPolicy,
  AccessUser,
  AnonymousPolicy,
  BucketConfig,
  BucketSummary,
  ClusterInfo,
  CorsRule,
  CreatedAccessKey,
  EventRule,
  HealSummary,
  IdpProvider,
  LifecycleRule,
  ObjectEntry,
  ObjectStat,
  PolicyDocument,
  PoolInfo,
  ScannerSummary,
  ShareLink,
  VersioningState,
} from "./types";
import {
  isValidBucket,
  isValidCliValue,
  isValidExpire,
  isValidIamName,
  isValidKey,
  isValidLifecyclePrefix,
  isValidPrefix,
  isValidQuota,
  isValidSecretKey,
  isValidTagKey,
  isValidTagValue,
  parseQuotaBytes,
} from "./types";

export interface StorageBackend {
  listBuckets(signal?: AbortSignal): Promise<BucketSummary[]>;
  getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig>;
  createBucket(bucket: string, opts?: { versioning?: boolean; objectLock?: boolean }, signal?: AbortSignal): Promise<void>;
  removeBucket(bucket: string, force?: boolean, signal?: AbortSignal): Promise<void>;
  setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void>;
  setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void>;
  addLifecycleRule(bucket: string, rule: { prefix?: string; expiryDays: number }, signal?: AbortSignal): Promise<void>;
  removeLifecycleRule(bucket: string, id: string, signal?: AbortSignal): Promise<void>;
  listObjects(bucket: string, prefix?: string, opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]>;
  statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat>;
  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array>;
  uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void>;
  copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move?: boolean, signal?: AbortSignal): Promise<void>;
  removeObject(bucket: string, key: string, recursive?: boolean, signal?: AbortSignal): Promise<void>;
  setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void>;
  shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink>;
  clusterInfo(signal?: AbortSignal): Promise<ClusterInfo>;
  startHeal(opts?: { bucket?: string; scanMode?: "normal" | "deep" }, signal?: AbortSignal): Promise<void>;
  stopHeal(signal?: AbortSignal): Promise<void>;
  listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]>;
  addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void>;
  setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void>;
  attachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void>;
  detachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void>;
  listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]>;
  getPolicy(name: string, signal?: AbortSignal): Promise<PolicyDocument>;
  createPolicy(name: string, document: string, signal?: AbortSignal): Promise<void>;
  removePolicy(name: string, signal?: AbortSignal): Promise<void>;
  listGroups(signal?: AbortSignal): Promise<AccessGroup[]>;
  addGroup(name: string, members: string[], signal?: AbortSignal): Promise<void>;
  setGroupStatus(name: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  removeGroup(name: string, signal?: AbortSignal): Promise<void>;
  addGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void>;
  removeGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void>;
  listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]>;
  createAccessKey(opts: { accessKey?: string; secretKey?: string; name?: string; description?: string; expiry?: string }, signal?: AbortSignal): Promise<CreatedAccessKey>;
  removeAccessKey(accessKey: string, signal?: AbortSignal): Promise<void>;
}

function generateAccessKey(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = randomBytes(20);
  let out = "";
  for (let i = 0; i < 20; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function generateSecretKey(): string {
  return randomBytes(30).toString("base64url").slice(0, 40);
}

/* Parses a single JSON value from CLI stdout without unwrapping wrapper keys. */
function parseJsonRaw(stdout: string, label: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return parseRcJson(stdout, label);
  }
}

/* Parses JSON arrays/objects, NDJSON, and multi-line concatenated JSON objects (mc --json / rc --json). */
export function parseRcJson(stdout: string, label: string): unknown[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    const whole = JSON.parse(trimmed);
    if (Array.isArray(whole)) return whole;
    if (whole && typeof whole === "object") {
      const obj = whole as Record<string, unknown>;
      for (const k of ["items", "entries", "buckets", "objects", "users", "policies", "groups", "keys", "servers", "disks", "pools", "accounts"]) {
        if (Array.isArray(obj[k])) return obj[k] as unknown[];
      }
      return [whole];
    }
    return [];
  } catch {
    const out: unknown[] = [];
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let start = -1;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "{" || ch === "[") {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0 && start >= 0) {
          try {
            out.push(JSON.parse(trimmed.slice(start, i + 1)));
          } catch {
            throw new CliError(`Invalid JSON from ${label}`, 502, "cli_error");
          }
          start = -1;
        }
      }
    }
    if (depth !== 0 || out.length === 0) {
      throw new CliError(`Invalid JSON from ${label}`, 502, "cli_error");
    }
    return out;
  }
}

function normVersioning(v: unknown): VersioningState {
  const s = String(v ?? "Disabled").toLowerCase();
  if (s === "enabled" || s === "true") return "Enabled";
  if (s === "suspended") return "Suspended";
  return "Disabled";
}

function normAnonymous(v: unknown): AnonymousPolicy {
  const s = String(v ?? "none").toLowerCase();
  if (s === "download" || s === "upload" || s === "public") return s;
  return "none";
}

function formatUptimeSec(sec: unknown): string {
  if (typeof sec === "string" && /[a-zA-Z]/.test(sec)) return sec;
  const n = Number(sec ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function normalizeBucket(raw: Record<string, unknown>): BucketSummary {
  const name = String(raw.name ?? raw.key ?? raw.bucket ?? "").replace(/\/+$/, "");
  return {
    name,
    createdAt:
      raw.lastModified != null
        ? String(raw.lastModified)
        : raw.last_modified != null
          ? String(raw.last_modified)
          : raw.createdAt != null
            ? String(raw.createdAt)
            : raw.creation_date != null
              ? String(raw.creation_date)
              : null,
    objects: typeof raw.objects === "number" ? raw.objects : typeof raw.object_count === "number" ? raw.object_count : null,
    sizeBytes:
      typeof raw.size === "number"
        ? raw.size
        : typeof raw.sizeBytes === "number"
          ? raw.sizeBytes
          : typeof raw.total_bytes === "number"
            ? raw.total_bytes
            : null,
    versioning: raw.versioning != null ? normVersioning(raw.versioning) : null,
    anonymous: raw.anonymous != null ? normAnonymous(raw.anonymous) : null,
    quotaBytes: typeof raw.quotaBytes === "number" ? raw.quotaBytes : null,
  };
}

export function normalizeObject(raw: Record<string, unknown>, prefix = ""): ObjectEntry {
  const rawKey = String(raw.key ?? raw.name ?? "");
  const isDir = raw.type === "folder" || raw.isDir === true || raw.is_dir === true || rawKey.endsWith("/");
  const cleanKey = rawKey.startsWith(prefix) ? rawKey : `${prefix}${rawKey}`;
  const trimmed = cleanKey.replace(/\/+$/, "");
  const name = (trimmed.split("/").pop() || trimmed) + (isDir ? "/" : "");
  return {
    key: isDir ? `${trimmed}/` : cleanKey,
    name,
    isDir,
    sizeBytes: Number(raw.size ?? raw.sizeBytes ?? raw.size_bytes ?? 0),
    lastModified: raw.lastModified != null ? String(raw.lastModified) : raw.last_modified != null ? String(raw.last_modified) : null,
    etag: raw.etag != null ? String(raw.etag).replaceAll('"', "") : null,
    versionId: raw.versionId != null ? String(raw.versionId) : raw.version_id != null ? String(raw.version_id) : null,
    isLatest: raw.isLatest !== false && raw.is_latest !== false,
  };
}

export function normalizeStat(bucket: string, key: string, raw: Record<string, unknown>, tags: Record<string, string> = {}): ObjectStat {
  const metadata: Record<string, string> = {};
  if (raw.metadata && typeof raw.metadata === "object") {
    for (const [k, v] of Object.entries(raw.metadata as Record<string, unknown>)) metadata[k] = String(v);
  }
  return {
    bucket,
    key,
    sizeBytes: Number(raw.size ?? raw.sizeBytes ?? raw.size_bytes ?? 0),
    contentType: String(raw.contentType ?? raw.content_type ?? metadata["content-type"] ?? metadata["Content-Type"] ?? "application/octet-stream"),
    etag: raw.etag != null ? String(raw.etag).replaceAll('"', "") : null,
    lastModified: raw.lastModified != null ? String(raw.lastModified) : raw.last_modified != null ? String(raw.last_modified) : null,
    versionId: raw.versionId != null ? String(raw.versionId) : raw.version_id != null ? String(raw.version_id) : null,
    metadata,
    tags,
  };
}

const DEFAULT_POLICY_DOCS: Record<string, Record<string, unknown>> = {
  consoleAdmin: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["admin:*", "s3:*"], Resource: ["arn:aws:s3:::*"] }] },
  readwrite: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["s3:*"], Resource: ["arn:aws:s3:::*"] }] },
  readonly: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["s3:GetObject", "s3:ListBucket"], Resource: ["arn:aws:s3:::*"] }] },
};

/* Fixture-backed S3 backend for local development and tests. */
export class FixtureStorageBackend implements StorageBackend {
  private buckets: BucketSummary[] = [];
  private objects = new Map<string, Map<string, { meta: ObjectEntry; content: Uint8Array; contentType: string; tags: Record<string, string> }>>();
  private lifecycle = new Map<string, LifecycleRule[]>();
  private cluster: ClusterInfo;
  private users: AccessUser[];
  private policies: AccessPolicy[];
  private policyDocs = new Map<string, string>();
  private groups: AccessGroup[];
  private keys: AccessKeyEntry[];

  constructor(private readonly dir: string) {
    const readJson = (name: string) => {
      const f = join(dir, name);
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
    };
    const bucketsRaw = (readJson("buckets.json") as Record<string, unknown>[] | null) ?? [];
    this.buckets = bucketsRaw.map(normalizeBucket);

    for (const b of this.buckets) {
      const map = new Map<string, { meta: ObjectEntry; content: Uint8Array; contentType: string; tags: Record<string, string> }>();
      const objsRaw = (readJson(`objects-${b.name}.json`) as Record<string, unknown>[] | null) ?? [];
      for (const raw of objsRaw) {
        const entry = normalizeObject(raw);
        const sample = typeof raw.sample === "string" ? raw.sample : `fixture content for ${b.name}/${entry.key}\n`;
        const content = new TextEncoder().encode(sample);
        const tags = (raw.tags && typeof raw.tags === "object" ? raw.tags : {}) as Record<string, string>;
        map.set(entry.key, {
          meta: { ...entry, sizeBytes: entry.sizeBytes || content.byteLength },
          content,
          contentType: String(raw.contentType ?? "text/plain; charset=utf-8"),
          tags: { ...tags },
        });
      }
      this.objects.set(b.name, map);
      this.lifecycle.set(b.name, b.name === "backups" ? [{ id: "expire-90d", prefix: "tmp/", status: "Enabled", expiryDays: 90, noncurrentExpiryDays: null, storageClass: null }] : []);
    }

    const c = (readJson("cluster.json") as Partial<ClusterInfo> | null) ?? {};
    this.cluster = {
      mode: c.mode ?? "online",
      status: c.status ?? "healthy",
      deploymentId: c.deploymentId ?? "fixture-deployment-0001",
      version: c.version ?? "@1.0.7",
      region: c.region ?? "us-east-1",
      latencyMs: c.latencyMs ?? 1.4,
      serversOnline: c.serversOnline ?? 1,
      serversOffline: c.serversOffline ?? 0,
      drivesOnline: c.drivesOnline ?? 4,
      drivesOffline: c.drivesOffline ?? 0,
      usedBytes: c.usedBytes ?? 48 * 1024 ** 3,
      totalBytes: c.totalBytes ?? 200 * 1024 ** 3,
      buckets: this.buckets.length,
      objects: [...this.objects.values()].reduce((acc, m) => acc + m.size, 0),
      servers: c.servers ?? [
        { endpoint: "hive:9000", state: "online", uptime: "14d 6h", version: "rustfs 1.0", drivesOnline: 4, drivesOffline: 0 },
      ],
      disks: c.disks ?? [
        { endpoint: "hive:9000", path: "/srv/s3", state: "ok", usedBytes: 51539607552, totalBytes: 214748364800, healing: false },
      ],
      pools: [
        { id: 0, cmdline: "/srv/s3", status: "active", availability: "online", usedBytes: 51539607552, totalBytes: 214748364800, decommissionStatus: "none", rebalanceStatus: "none" },
      ],
      scanner: { health: "healthy", enabled: true, freshness: "fresh", currentCycle: 12, activeScans: 0, queuedScans: 0 },
      heal: { state: "idle", healing: false, itemsScanned: 0, itemsHealed: 0, itemsFailed: 0 },
      idpProviders: [{ name: "kanidm", type: "openid", enabled: true, endpoint: "https://id.bresilla.com/oauth2/openid/s3" }],
    };
    this.users = ((readJson("access.json") as Array<Partial<AccessUser>> | null) ?? []).map((u) => {
      const policy = String(u.policy ?? "");
      const policies = Array.isArray(u.policies) ? [...u.policies] : policy ? policy.split(",").map((s) => s.trim()).filter(Boolean) : [];
      return {
        accessKey: String(u.accessKey ?? ""),
        status: u.status === "disabled" ? "disabled" : "enabled",
        policy: policies.join(", "),
        policies,
        groups: Array.isArray(u.groups) ? [...u.groups] : [],
      };
    });
    this.policies = [
      { name: "consoleAdmin", summary: "Full S3 and admin access" },
      { name: "readwrite", summary: "Read and write objects across allowed buckets" },
      { name: "readonly", summary: "Read-only object access" },
    ];
    for (const [k, v] of Object.entries(DEFAULT_POLICY_DOCS)) this.policyDocs.set(k, JSON.stringify(v, null, 2));
    this.groups = [
      { name: "s3_admins", status: "enabled", members: ["bresilla"], policy: "consoleAdmin", policies: ["consoleAdmin"] },
      { name: "s3_users", status: "enabled", members: ["backup-reader"], policy: "readonly", policies: ["readonly"] },
    ];
    this.keys = [
      { accessKey: "AKIA-BACKUP-01", parentUser: "backup-reader", kind: "service_account", name: "nightly-backup", description: "Backup runner", status: "enabled", expiration: null },
    ];
  }

  async listBuckets(): Promise<BucketSummary[]> {
    return this.buckets.map((b) => {
      const map = this.objects.get(b.name);
      const objects = map ? map.size : b.objects ?? 0;
      const sizeBytes = map ? [...map.values()].reduce((acc, o) => acc + o.meta.sizeBytes, 0) : b.sizeBytes ?? 0;
      return { ...b, objects, sizeBytes };
    });
  }

  async getBucketConfig(bucket: string): Promise<BucketConfig> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const found = this.buckets.find((b) => b.name === bucket);
    if (!found) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    const map = this.objects.get(bucket);
    const objects = map ? map.size : 0;
    const usedBytes = map ? [...map.values()].reduce((acc, o) => acc + o.meta.sizeBytes, 0) : 0;
    return {
      name: found.name,
      versioning: found.versioning ?? "Disabled",
      anonymous: found.anonymous ?? "none",
      quotaBytes: found.quotaBytes ?? null,
      usedBytes,
      objects,
      encryption: "Not configured",
      objectLockEnabled: false,
      defaultRetention: null,
      lifecycleRules: [...(this.lifecycle.get(bucket) ?? [])],
      corsRules: [],
      eventRules: [],
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean; objectLock?: boolean }): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (this.buckets.some((b) => b.name === bucket)) throw new CliError(`Bucket already exists: ${bucket}`, 409, "invalid_input");
    this.buckets.push({
      name: bucket,
      createdAt: new Date().toISOString(),
      objects: 0,
      sizeBytes: 0,
      versioning: opts?.versioning || opts?.objectLock ? "Enabled" : "Disabled",
      anonymous: "none",
      quotaBytes: null,
    });
    this.objects.set(bucket, new Map());
    this.lifecycle.set(bucket, []);
  }

  async removeBucket(bucket: string, force = false): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const map = this.objects.get(bucket);
    if (!map) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    if (!force && map.size > 0) throw new CliError("Bucket is not empty", 400, "invalid_input");
    this.objects.delete(bucket);
    this.lifecycle.delete(bucket);
    this.buckets = this.buckets.filter((b) => b.name !== bucket);
  }

  async setVersioning(bucket: string, enabled: boolean): Promise<void> {
    const found = this.buckets.find((b) => b.name === bucket);
    if (!found) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    found.versioning = enabled ? "Enabled" : "Suspended";
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy): Promise<void> {
    const found = this.buckets.find((b) => b.name === bucket);
    if (!found) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    found.anonymous = policy;
  }

  async setQuota(bucket: string, quota: string | null): Promise<void> {
    const found = this.buckets.find((b) => b.name === bucket);
    if (!found) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    if (quota !== null && !isValidQuota(quota)) throw new CliError("Invalid quota size (e.g. 10GiB)", 400, "invalid_input");
    found.quotaBytes = quota ? parseQuotaBytes(quota) : null;
  }

  async addLifecycleRule(bucket: string, rule: { prefix?: string; expiryDays: number }): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!this.objects.has(bucket)) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    if (!Number.isInteger(rule.expiryDays) || rule.expiryDays < 1) throw new CliError("Expiry days must be >= 1", 400, "invalid_input");
    const prefix = rule.prefix?.trim() || "";
    if (!isValidLifecyclePrefix(prefix)) throw new CliError("Invalid lifecycle prefix", 400, "invalid_input");
    const list = this.lifecycle.get(bucket) ?? [];
    list.push({
      id: `rule-${list.length + 1}`,
      prefix,
      status: "Enabled",
      expiryDays: rule.expiryDays,
      noncurrentExpiryDays: null,
      storageClass: null,
    });
    this.lifecycle.set(bucket, list);
  }

  async removeLifecycleRule(bucket: string, id: string): Promise<void> {
    if (!isValidBucket(bucket) || !isValidIamName(id.trim())) throw new CliError("Invalid bucket or rule ID", 400, "invalid_input");
    const list = this.lifecycle.get(bucket);
    if (!list) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    this.lifecycle.set(bucket, list.filter((r) => r.id !== id));
  }

  async listObjects(bucket: string, prefix = "", _opts?: { versions?: boolean }): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!isValidPrefix(prefix)) throw new CliError("Invalid prefix", 400, "invalid_input");
    const map = this.objects.get(bucket);
    if (!map) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");

    const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    const dirs = new Set<string>();
    const files: ObjectEntry[] = [];

    for (const { meta } of map.values()) {
      if (normPrefix && !meta.key.startsWith(normPrefix)) continue;
      const rel = meta.key.slice(normPrefix.length);
      if (!rel) continue;
      const slash = rel.indexOf("/");
      if (slash >= 0) dirs.add(`${normPrefix}${rel.slice(0, slash + 1)}`);
      else files.push({ ...meta, name: rel, isDir: false });
    }

    const dirEntries: ObjectEntry[] = [...dirs].sort().map((key) => ({
      key,
      name: key.slice(normPrefix.length),
      isDir: true,
      sizeBytes: 0,
      lastModified: null,
      etag: null,
      versionId: null,
      isLatest: true,
    }));
    files.sort((a, b) => a.name.localeCompare(b.name));
    return [...dirEntries, ...files];
  }

  async statObject(bucket: string, key: string): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const item = this.objects.get(bucket)?.get(key);
    if (!item) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    return {
      bucket,
      key,
      sizeBytes: item.meta.sizeBytes,
      contentType: item.contentType,
      etag: item.meta.etag,
      lastModified: item.meta.lastModified,
      versionId: item.meta.versionId,
      metadata: { "content-type": item.contentType },
      tags: { ...item.tags },
    };
  }

  downloadObject(bucket: string, key: string): ReadableStream<Uint8Array> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const item = this.objects.get(bucket)?.get(key);
    if (!item) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(item.content);
        controller.close();
      },
    });
  }

  async uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const map = this.objects.get(bucket);
    if (!map) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
    const name = key.split("/").pop() || key;
    map.set(key, {
      meta: { key, name, isDir: false, sizeBytes: bytes.byteLength, lastModified: new Date().toISOString(), etag: "fixture-etag", versionId: "v1", isLatest: true },
      content: bytes,
      contentType: key.endsWith(".json") ? "application/json" : key.endsWith(".txt") || key.endsWith(".md") ? "text/plain; charset=utf-8" : "application/octet-stream",
      tags: {},
    });
  }

  async copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move = false): Promise<void> {
    if (!isValidBucket(srcBucket) || !isValidKey(srcKey) || !isValidBucket(dstBucket) || !isValidKey(dstKey)) {
      throw new CliError("Invalid copy target", 400, "invalid_input");
    }
    const srcMap = this.objects.get(srcBucket);
    const dstMap = this.objects.get(dstBucket);
    const item = srcMap?.get(srcKey);
    if (!item || !dstMap) throw new CliError("Source object or destination bucket not found", 404, "not_found");
    dstMap.set(dstKey, {
      ...item,
      meta: { ...item.meta, key: dstKey, name: dstKey.split("/").pop() || dstKey, lastModified: new Date().toISOString() },
      tags: { ...item.tags },
    });
    if (move) srcMap!.delete(srcKey);
  }

  async removeObject(bucket: string, key: string, recursive = false): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const map = this.objects.get(bucket);
    if (!map) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    if (recursive) {
      for (const k of [...map.keys()]) {
        if (k === key || k.startsWith(key)) map.delete(k);
      }
      return;
    }
    if (!map.delete(key)) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    for (const [k, v] of Object.entries(tags)) {
      if (!isValidTagKey(k) || !isValidTagValue(v)) throw new CliError("Invalid object tag key or value", 400, "invalid_input");
    }
    const item = this.objects.get(bucket)?.get(key);
    if (!item) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    item.tags = { ...tags };
  }

  async shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("Invalid share parameters", 400, "invalid_input");
    }
    if (!opts?.upload && !this.objects.get(bucket)?.has(key)) {
      throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    }
    return {
      url: `https://storage.bresilla.com/${encodeURIComponent(bucket)}/${key}?X-Amz-Expires=${encodeURIComponent(expire)}&X-Amz-Signature=fixture`,
      expires: expire,
      method: opts?.upload ? "PUT" : "GET",
    };
  }

  async clusterInfo(): Promise<ClusterInfo> {
    const buckets = await this.listBuckets();
    return {
      ...this.cluster,
      buckets: buckets.length,
      objects: buckets.reduce((acc, b) => acc + (b.objects ?? 0), 0),
    };
  }

  async startHeal(): Promise<void> {
    if (this.cluster.heal) {
      this.cluster.heal = { ...this.cluster.heal, state: "running", healing: true };
    }
  }

  async stopHeal(): Promise<void> {
    if (this.cluster.heal) {
      this.cluster.heal = { ...this.cluster.heal, state: "idle", healing: false };
    }
  }

  async listAccessUsers(): Promise<AccessUser[]> {
    return this.users.map((u) => ({ ...u, policies: [...u.policies], groups: [...u.groups] }));
  }

  async addAccessUser(accessKey: string, secretKey: string): Promise<void> {
    if (!isValidIamName(accessKey.trim()) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    this.users.push({ accessKey: accessKey.trim(), status: "enabled", policy: "", policies: [], groups: [] });
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean): Promise<void> {
    const u = this.users.find((x) => x.accessKey === accessKey);
    if (!u) throw new CliError(`User not found: ${accessKey}`, 404, "not_found");
    u.status = enabled ? "enabled" : "disabled";
  }

  async removeAccessUser(accessKey: string): Promise<void> {
    this.users = this.users.filter((x) => x.accessKey !== accessKey);
  }

  async attachPolicy(policy: string, target: { user?: string; group?: string }): Promise<void> {
    if (!isValidIamName(policy)) throw new CliError("Invalid policy name", 400, "invalid_input");
    if (target.user) {
      const u = this.users.find((x) => x.accessKey === target.user);
      if (!u) throw new CliError(`User not found: ${target.user}`, 404, "not_found");
      if (!u.policies.includes(policy)) u.policies.push(policy);
      u.policy = u.policies.join(", ");
    } else if (target.group) {
      const g = this.groups.find((x) => x.name === target.group);
      if (!g) throw new CliError(`Group not found: ${target.group}`, 404, "not_found");
      if (!g.policies.includes(policy)) g.policies.push(policy);
      g.policy = g.policies.join(", ");
    }
  }

  async detachPolicy(policy: string, target: { user?: string; group?: string }): Promise<void> {
    if (target.user) {
      const u = this.users.find((x) => x.accessKey === target.user);
      if (u) {
        u.policies = u.policies.filter((p) => p !== policy);
        u.policy = u.policies.join(", ");
      }
    } else if (target.group) {
      const g = this.groups.find((x) => x.name === target.group);
      if (g) {
        g.policies = g.policies.filter((p) => p !== policy);
        g.policy = g.policies.join(", ");
      }
    }
  }

  async listPolicies(): Promise<AccessPolicy[]> {
    return this.policies.map((p) => ({ ...p }));
  }

  async getPolicy(name: string): Promise<PolicyDocument> {
    const doc = this.policyDocs.get(name);
    if (!doc) throw new CliError(`Policy not found: ${name}`, 404, "not_found");
    return { name, document: doc };
  }

  async createPolicy(name: string, document: string): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    let parsed: unknown;
    try {
      parsed = JSON.parse(document);
    } catch {
      throw new CliError("Policy document must be valid JSON", 400, "invalid_input");
    }
    this.policyDocs.set(name, JSON.stringify(parsed, null, 2));
    if (!this.policies.some((p) => p.name === name)) {
      this.policies.push({ name, summary: "Custom IAM policy" });
    }
  }

  async removePolicy(name: string): Promise<void> {
    this.policies = this.policies.filter((p) => p.name !== name);
    this.policyDocs.delete(name);
  }

  async listGroups(): Promise<AccessGroup[]> {
    return this.groups.map((g) => ({ ...g, members: [...g.members], policies: [...g.policies] }));
  }

  async addGroup(name: string, members: string[]): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    if (this.groups.some((g) => g.name === name)) throw new CliError(`Group already exists: ${name}`, 409, "invalid_input");
    this.groups.push({ name, status: "enabled", members: [...members], policy: "", policies: [] });
  }

  async setGroupStatus(name: string, enabled: boolean): Promise<void> {
    const g = this.groups.find((x) => x.name === name);
    if (!g) throw new CliError(`Group not found: ${name}`, 404, "not_found");
    g.status = enabled ? "enabled" : "disabled";
  }

  async removeGroup(name: string): Promise<void> {
    this.groups = this.groups.filter((g) => g.name !== name);
  }

  async addGroupMembers(name: string, members: string[]): Promise<void> {
    const g = this.groups.find((x) => x.name === name);
    if (!g) throw new CliError(`Group not found: ${name}`, 404, "not_found");
    for (const m of members) if (m && !g.members.includes(m)) g.members.push(m);
  }

  async removeGroupMembers(name: string, members: string[]): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    const g = this.groups.find((x) => x.name === name);
    if (!g) throw new CliError(`Group not found: ${name}`, 404, "not_found");
    g.members = g.members.filter((m) => !clean.includes(m));
  }

  async listAccessKeys(): Promise<AccessKeyEntry[]> {
    return this.keys.map((k) => ({ ...k }));
  }

  async createAccessKey(opts: { accessKey?: string; secretKey?: string; name?: string; description?: string; expiry?: string }): Promise<CreatedAccessKey> {
    const accessKey = opts.accessKey?.trim() || generateAccessKey();
    const secretKey = opts.secretKey?.trim() || generateSecretKey();
    if (!isValidIamName(accessKey) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    this.keys.push({
      accessKey,
      parentUser: "root",
      kind: "service_account",
      name: opts.name?.trim() || "",
      description: opts.description?.trim() || "",
      status: "enabled",
      expiration: opts.expiry?.trim() || null,
    });
    return { accessKey, secretKey, name: opts.name?.trim() || "", expiration: opts.expiry?.trim() || null };
  }

  async removeAccessKey(accessKey: string): Promise<void> {
    this.keys = this.keys.filter((k) => k.accessKey !== accessKey);
  }
}

export interface RcCliOptions {
  bin: string;
  alias: string;
  publicAlias?: string | null;
  configDir?: string | null;
  maxUploadBytes?: number;
}

/* Executes pinned rustfs-cli (rc) canonical commands with --json and bounded streaming. */
export class RcCliBackend implements StorageBackend {
  constructor(private readonly opts: RcCliOptions) {}

  private env(): Record<string, string> | undefined {
    if (!this.opts.configDir) return undefined;
    return { ...(process.env as Record<string, string>), HOME: this.opts.configDir, RC_CONFIG_DIR: this.opts.configDir };
  }

  private async callRaw(args: string[], label: string, signal?: AbortSignal, timeoutMs = 25_000, positional?: string[]): Promise<unknown> {
    const fullArgs = [...args, "--json", "--no-color", "--no-progress"];
    if (positional && positional.length > 0) fullArgs.push("--", ...positional);
    const res = await runCommand({
      bin: this.opts.bin,
      args: fullArgs,
      env: this.env(),
      timeoutMs,
      maxBytes: 8 * 1024 * 1024,
      signal,
    });
    if (res.timedOut) throw new CliError(`rc ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr || res.stdout, `rc ${label} failed`);
    return parseJsonRaw(res.stdout, label);
  }

  private async callJson(args: string[], label: string, signal?: AbortSignal, timeoutMs = 25_000): Promise<unknown[]> {
    const res = await runCommand({
      bin: this.opts.bin,
      args: [...args, "--json", "--no-color", "--no-progress"],
      env: this.env(),
      timeoutMs,
      maxBytes: 8 * 1024 * 1024,
      signal,
    });
    if (res.timedOut) throw new CliError(`rc ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr || res.stdout, `rc ${label} failed`);
    return parseRcJson(res.stdout, label);
  }

  async listBuckets(signal?: AbortSignal): Promise<BucketSummary[]> {
    const rows = await this.callJson(["bucket", "list", `${this.opts.alias}/`], "bucket list", signal);
    const buckets = rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map(normalizeBucket)
      .filter((b) => Boolean(b.name));
    await Promise.all(
      buckets.map(async (b) => {
        try {
          const duRaw = (await this.callRaw(["du", `${this.opts.alias}/${b.name}`], "du", signal, 3_000)) as Record<string, unknown> | null;
          const data = (duRaw?.data && typeof duRaw.data === "object" ? duRaw.data : duRaw) as Record<string, unknown> | null;
          if (data) {
            if (typeof data.object_count === "number") b.objects = data.object_count;
            else if (typeof data.objects === "number") b.objects = data.objects;
            if (typeof data.total_bytes === "number") b.sizeBytes = data.total_bytes;
            else if (typeof data.size === "number") b.sizeBytes = data.size;
          }
        } catch {
          // Leave summary metrics null if du fails or times out for a large bucket.
        }
      }),
    );
    return buckets;
  }

  async getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    const [verRaw, anonRaw, quotaRaw, duRaw, encRaw, lockRaw, lcRaw, corsRaw, evtRaw] = await Promise.all([
      this.callRaw(["bucket", "version", "info", target], "bucket version info", signal).catch(() => null),
      this.callRaw(["bucket", "anonymous", "get", target], "bucket anonymous get", signal).catch(() => null),
      this.callRaw(["bucket", "quota", "info", target], "bucket quota info", signal).catch(() => null),
      this.callRaw(["du", target], "du", signal, 5_000).catch(() => null),
      this.callRaw(["bucket", "encryption", "info", target], "bucket encryption info", signal).catch(() => null),
      this.callRaw(["bucket", "lock", "info", target], "bucket lock info", signal).catch(() => null),
      this.callRaw(["bucket", "lifecycle", "rule", "list", target], "bucket lifecycle list", signal).catch(() => null),
      this.callRaw(["bucket", "cors", "list", target], "bucket cors list", signal).catch(() => null),
      this.callRaw(["bucket", "event", "list", target], "bucket event list", signal).catch(() => null),
    ]);

    const ver = (verRaw && typeof verRaw === "object" ? verRaw : {}) as Record<string, unknown>;
    const anon = (anonRaw && typeof anonRaw === "object" ? anonRaw : {}) as Record<string, unknown>;
    const quota = (quotaRaw && typeof quotaRaw === "object" ? quotaRaw : {}) as Record<string, unknown>;
    const duWrap = (duRaw && typeof duRaw === "object" ? duRaw : {}) as Record<string, unknown>;
    const du = (duWrap.data && typeof duWrap.data === "object" ? duWrap.data : duWrap) as Record<string, unknown>;
    const enc = (encRaw && typeof encRaw === "object" ? encRaw : {}) as Record<string, unknown>;
    const lockWrap = (lockRaw && typeof lockRaw === "object" ? lockRaw : {}) as Record<string, unknown>;
    const lockData = (lockWrap.data && typeof lockWrap.data === "object" ? lockWrap.data : lockWrap) as Record<string, unknown>;
    const lockItem = Array.isArray(lockData.items) && lockData.items[0] && typeof lockData.items[0] === "object"
      ? (lockData.items[0] as Record<string, unknown>)
      : lockData;

    const lcWrap = (lcRaw && typeof lcRaw === "object" ? lcRaw : {}) as Record<string, unknown>;
    const lcData = (lcWrap.data && typeof lcWrap.data === "object" ? lcWrap.data : lcWrap) as Record<string, unknown>;
    const rawLc = Array.isArray(lcData.rules) ? lcData.rules : Array.isArray(lcData.items) ? lcData.items : Array.isArray(lcRaw) ? lcRaw : [];
    const lifecycleRules: LifecycleRule[] = rawLc
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        id: String(r.id ?? r.ID ?? ""),
        prefix: String(r.prefix ?? (r.filter as { prefix?: string } | undefined)?.prefix ?? ""),
        status: String(r.status ?? "Enabled"),
        expiryDays: typeof r.expiry_days === "number" ? r.expiry_days : typeof r.expiration_days === "number" ? r.expiration_days : typeof r.days === "number" ? r.days : null,
        noncurrentExpiryDays: typeof r.noncurrent_expiry_days === "number" ? r.noncurrent_expiry_days : null,
        storageClass: r.storage_class != null ? String(r.storage_class) : null,
      }));

    const corsWrap = (corsRaw && typeof corsRaw === "object" ? corsRaw : {}) as Record<string, unknown>;
    const rawCors = Array.isArray(corsWrap.rules) ? corsWrap.rules : [];
    const corsRules: CorsRule[] = rawCors
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        origins: Array.isArray(r.allowed_origins ?? r.allowedOrigins) ? ((r.allowed_origins ?? r.allowedOrigins) as unknown[]).map(String) : [],
        methods: Array.isArray(r.allowed_methods ?? r.allowedMethods) ? ((r.allowed_methods ?? r.allowedMethods) as unknown[]).map(String) : [],
        headers: Array.isArray(r.allowed_headers ?? r.allowedHeaders) ? ((r.allowed_headers ?? r.allowedHeaders) as unknown[]).map(String) : [],
        maxAgeSeconds: typeof r.max_age_seconds === "number" ? r.max_age_seconds : null,
      }));

    const evtWrap = (evtRaw && typeof evtRaw === "object" ? evtRaw : {}) as Record<string, unknown>;
    const rawEvts = Array.isArray(evtWrap.notifications) ? evtWrap.notifications : [];
    const eventRules: EventRule[] = rawEvts
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        id: String(r.id ?? ""),
        arn: String(r.arn ?? r.target_arn ?? ""),
        events: Array.isArray(r.events) ? r.events.map(String) : [],
        prefix: String(r.prefix ?? ""),
        suffix: String(r.suffix ?? ""),
      }));

    const retObj = lockItem.default_retention as { mode?: string; days?: number; years?: number } | null | undefined;
    const defaultRetention = retObj
      ? `${retObj.mode ?? "GOVERNANCE"} (${retObj.days ? `${retObj.days}d` : retObj.years ? `${retObj.years}y` : ""})`
      : null;

    return {
      name: bucket,
      versioning: normVersioning(ver.status ?? ver.versioning ?? ver.enabled),
      anonymous: normAnonymous(anon.permission ?? anon.policy ?? anon.access),
      quotaBytes: typeof quota.quota === "number" && quota.quota > 0 ? quota.quota : typeof quota.size === "number" && quota.size > 0 ? quota.size : null,
      usedBytes: Number(du.total_bytes ?? du.size ?? du.usedBytes ?? 0),
      objects: Number(du.object_count ?? du.objects ?? du.count ?? 0),
      encryption: String(enc.algorithm ?? enc.status ?? "Not configured"),
      objectLockEnabled: Boolean(lockItem.object_lock_enabled),
      defaultRetention,
      lifecycleRules,
      corsRules,
      eventRules,
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean; objectLock?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["bucket", "create", `${this.opts.alias}/${bucket}`];
    if (opts?.versioning) args.push("--with-versioning");
    if (opts?.objectLock) args.push("--with-lock");
    await this.callRaw(args, "bucket create", signal);
  }

  async removeBucket(bucket: string, force = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["bucket", "remove", `${this.opts.alias}/${bucket}`];
    if (force) args.push("--force");
    await this.callRaw(args, "bucket remove", signal);
  }

  async setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callRaw(["bucket", "version", enabled ? "enable" : "suspend", `${this.opts.alias}/${bucket}`], "bucket version", signal);
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const rcPolicy = policy === "none" ? "private" : policy;
    await this.callRaw(["bucket", "anonymous", "set", rcPolicy, `${this.opts.alias}/${bucket}`], "bucket anonymous set", signal);
  }

  async setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    if (!quota) {
      await this.callRaw(["bucket", "quota", "clear", target], "bucket quota clear", signal);
      return;
    }
    if (!isValidQuota(quota)) throw new CliError("Invalid quota size", 400, "invalid_input");
    await this.callRaw(["bucket", "quota", "set", target, "--size", quota], "bucket quota set", signal);
  }

  async addLifecycleRule(bucket: string, rule: { prefix?: string; expiryDays: number }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!Number.isInteger(rule.expiryDays) || rule.expiryDays < 1) throw new CliError("Expiry days must be >= 1", 400, "invalid_input");
    const prefix = rule.prefix?.trim() || "";
    if (!isValidLifecyclePrefix(prefix)) throw new CliError("Invalid lifecycle prefix", 400, "invalid_input");
    const args = ["bucket", "lifecycle", "rule", "add", `${this.opts.alias}/${bucket}`, "--expiry-days", String(rule.expiryDays)];
    if (prefix) args.push("--prefix", prefix);
    await this.callRaw(args, "bucket lifecycle rule add", signal);
  }

  async removeLifecycleRule(bucket: string, id: string, signal?: AbortSignal): Promise<void> {
    const cleanId = id.trim();
    if (!isValidBucket(bucket) || !isValidIamName(cleanId)) throw new CliError("Invalid bucket or rule ID", 400, "invalid_input");
    await this.callRaw(["bucket", "lifecycle", "rule", "remove", `${this.opts.alias}/${bucket}`, "--id", cleanId], "bucket lifecycle rule remove", signal);
  }

  async listObjects(bucket: string, prefix = "", opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!isValidPrefix(prefix)) throw new CliError("Invalid prefix", 400, "invalid_input");
    const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    const target = normPrefix ? `${this.opts.alias}/${bucket}/${normPrefix}` : `${this.opts.alias}/${bucket}/`;
    const args = ["object", "list", target];
    if (opts?.versions) args.push("--versions");
    const rows = await this.callJson(args, "object list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => normalizeObject(r, normPrefix));
  }

  async statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const [raw, tagRaw] = await Promise.all([
      this.callRaw(["object", "stat", target], "object stat", signal),
      this.callRaw(["tag", "list", target], "tag list", signal).catch(() => null),
    ]);
    const first = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
    if (!first || typeof first !== "object") throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    const tags: Record<string, string> = {};
    const t0 = (Array.isArray(tagRaw) ? tagRaw[0] : tagRaw) as Record<string, unknown> | undefined;
    const tagMap = (t0?.tags && typeof t0.tags === "object" ? t0.tags : t0?.tagset && typeof t0.tagset === "object" ? t0.tagset : null) as
      | Record<string, unknown>
      | null;
    if (tagMap) {
      for (const [k, v] of Object.entries(tagMap)) tags[k] = String(v);
    }
    return normalizeStat(bucket, key, first, tags);
  }

  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    return streamCommand({
      bin: this.opts.bin,
      args: ["object", "show", `${this.opts.alias}/${bucket}/${key}`, "--no-color", "--no-progress"],
      env: this.env(),
      maxBytes: 100 * 1024 * 1024,
      signal,
    });
  }

  async uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const res = await pipeCommand({
      bin: this.opts.bin,
      args: ["pipe", `${this.opts.alias}/${bucket}/${key}`, "--no-color", "--no-progress"],
      env: this.env(),
      body,
      maxInputBytes: this.opts.maxUploadBytes ?? 50 * 1024 * 1024,
      signal,
    });
    if (res.timedOut) throw new CliError("rc pipe timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr || res.stdout, "rc pipe upload failed");
  }

  async copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(srcBucket) || !isValidKey(srcKey) || !isValidBucket(dstBucket) || !isValidKey(dstKey)) {
      throw new CliError("Invalid copy target", 400, "invalid_input");
    }
    await this.callRaw(
      ["object", move ? "move" : "copy", `${this.opts.alias}/${srcBucket}/${srcKey}`, `${this.opts.alias}/${dstBucket}/${dstKey}`],
      move ? "object move" : "object copy",
      signal,
    );
  }

  async removeObject(bucket: string, key: string, recursive = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const args = ["object", "remove", `${this.opts.alias}/${bucket}/${key}`];
    if (recursive) args.push("--recursive", "--force");
    await this.callRaw(args, "object remove", signal);
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    for (const [k, v] of Object.entries(tags)) {
      if (!isValidTagKey(k) || !isValidTagValue(v)) throw new CliError("Invalid object tag key or value", 400, "invalid_input");
    }
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const pairs = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
    if (!pairs.length) {
      await this.callRaw(["tag", "remove", target], "tag remove", signal);
      return;
    }
    await this.callRaw(["tag", "set", target, pairs.join("&")], "tag set", signal);
  }

  async shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("Invalid share parameters", 400, "invalid_input");
    }
    const runShare = (alias: string) => {
      const args = ["object", "share", `${alias}/${bucket}/${key}`, "--expire", expire];
      if (opts?.upload) args.push("--upload");
      if (opts?.contentType) args.push("--content-type", opts.contentType);
      return this.callRaw(args, "object share", signal);
    };
    let raw: unknown;
    if (this.opts.publicAlias && this.opts.publicAlias !== this.opts.alias) {
      try {
        raw = await runShare(this.opts.publicAlias);
      } catch {
        raw = await runShare(this.opts.alias);
      }
    } else {
      raw = await runShare(this.opts.alias);
    }
    const first = ((Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined) ?? {};
    const url = String(first.url ?? first.share ?? first.presigned_url ?? "");
    if (!url) throw new CliError("rc object share returned no URL", 502, "cli_error");
    return { url, expires: expire, method: opts?.upload ? "PUT" : "GET" };
  }

  async clusterInfo(signal?: AbortSignal): Promise<ClusterInfo> {
    const [clusterRaw, serverRows, diskRows, poolRows, scannerRaw, healRaw, readyRaw, idpRaw] = await Promise.all([
      this.callRaw(["admin", "info", "cluster", this.opts.alias], "admin info cluster", signal),
      this.callJson(["admin", "info", "server", this.opts.alias], "admin info server", signal).catch(() => []),
      this.callJson(["admin", "info", "disk", this.opts.alias], "admin info disk", signal).catch(() => []),
      this.callJson(["admin", "pool", "list", this.opts.alias], "admin pool list", signal).catch(() => []),
      this.callRaw(["admin", "scanner", "status", this.opts.alias], "admin scanner status", signal).catch(() => null),
      this.callRaw(["admin", "heal", "status", this.opts.alias], "admin heal status", signal).catch(() => null),
      this.callRaw(["ready", this.opts.alias], "ready", signal).catch(() => null),
      this.callRaw(["admin", "idp", "openid", "list", this.opts.alias], "admin idp openid list", signal).catch(() => null),
    ]);

    const raw = ((Array.isArray(clusterRaw) ? clusterRaw[0] : clusterRaw) as Record<string, unknown> | undefined) ?? {};
    const servers = serverRows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((s) => ({
        endpoint: String(s.endpoint ?? s.name ?? ""),
        state: String(s.state ?? "online"),
        uptime: formatUptimeSec(s.uptime),
        version: String(s.version ?? "—"),
        drivesOnline: Number(s.onlineDisks ?? s.drivesOnline ?? s.drives_online ?? 0),
        drivesOffline: Number(s.offlineDisks ?? s.drivesOffline ?? s.drives_offline ?? 0),
      }));

    const disks = diskRows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((d) => ({
        endpoint: String(d.endpoint ?? ""),
        path: String(d.path ?? d.drivePath ?? ""),
        state: String(d.state ?? "ok"),
        usedBytes: Number(d.usedSpace ?? d.usedBytes ?? d.usedspace ?? 0),
        totalBytes: Number(d.totalSpace ?? d.totalBytes ?? d.totalspace ?? 0),
        healing: Boolean(d.healing),
      }));

    const pools: PoolInfo[] = poolRows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((p) => ({
        id: Number(p.id ?? 0),
        cmdline: String(p.cmdline ?? ""),
        status: String(p.status ?? "active"),
        availability: String(p.availability ?? "online"),
        usedBytes: Number(p.usedSize ?? p.usedBytes ?? 0),
        totalBytes: Number(p.totalSize ?? p.totalBytes ?? 0),
        decommissionStatus: String(p.decommissionStatus ?? "none"),
        rebalanceStatus: String(p.rebalanceStatus ?? "none"),
      }));

    let scanner: ScannerSummary | null = null;
    if (scannerRaw && typeof scannerRaw === "object") {
      const sw = scannerRaw as Record<string, unknown>;
      const sd = (sw.data && typeof sw.data === "object" ? sw.data : sw) as Record<string, unknown>;
      const freshness = (sd.freshness && typeof sd.freshness === "object" ? sd.freshness : {}) as Record<string, unknown>;
      const metrics = (sd.metrics && typeof sd.metrics === "object" ? sd.metrics : {}) as Record<string, unknown>;
      const pacing = (metrics.pacing_pressure && typeof metrics.pacing_pressure === "object" ? metrics.pacing_pressure : {}) as Record<string, unknown>;
      if (sd.health || typeof sd.enabled === "boolean") {
        scanner = {
          health: String(sd.health ?? "unknown"),
          enabled: sd.enabled !== false,
          freshness: String(freshness.state ?? "unknown"),
          currentCycle: Number(metrics.current_cycle ?? 0),
          activeScans: Number(pacing.current_active_scans ?? 0),
          queuedScans: Number(pacing.current_queued_scans ?? 0),
        };
      }
    }

    let heal: HealSummary | null = null;
    if (healRaw && typeof healRaw === "object") {
      const h = healRaw as Record<string, unknown>;
      if ("state" in h || "healing" in h) {
        heal = {
          state: String(h.state ?? (h.healing ? "running" : "idle")),
          healing: Boolean(h.healing),
          itemsScanned: Number(h.itemsScanned ?? 0),
          itemsHealed: Number(h.itemsHealed ?? 0),
          itemsFailed: Number(h.itemsFailed ?? 0),
        };
      }
    }

    let latencyMs: number | null = null;
    if (readyRaw && typeof readyRaw === "object") {
      const rw = readyRaw as Record<string, unknown>;
      const rd = (rw.data && typeof rw.data === "object" ? rw.data : rw) as Record<string, unknown>;
      if (typeof rd.latency_ms === "number") latencyMs = rd.latency_ms;
      else if (typeof rd.latencyMs === "number") latencyMs = rd.latencyMs;
    }

    const idpProviders: IdpProvider[] = [];
    if (idpRaw && typeof idpRaw === "object") {
      const iw = idpRaw as Record<string, unknown>;
      const idata = (iw.data && typeof iw.data === "object" ? iw.data : iw) as Record<string, unknown>;
      if (Array.isArray(idata.providers)) {
        for (const p of idata.providers as Record<string, unknown>[]) {
          if (!p || typeof p !== "object") continue;
          idpProviders.push({
            name: String(p.name ?? p.id ?? "openid"),
            type: "openid",
            enabled: p.enabled !== false,
            endpoint: String(p.config_url ?? p.issuer ?? p.endpoint ?? ""),
          });
        }
      }
    }

    const serversOnline =
      typeof raw.serversOnline === "number"
        ? raw.serversOnline
        : servers.length > 0
          ? servers.filter((s) => s.state === "online").length
          : Number(raw.servers ?? 0);
    const serversOffline =
      typeof raw.serversOffline === "number"
        ? raw.serversOffline
        : servers.filter((s) => s.state !== "online").length;
    const drivesOnline = Number(raw.onlineDisks ?? raw.drivesOnline ?? raw.drives_online ?? disks.filter((d) => d.state === "ok").length);
    const drivesOffline = Number(raw.offlineDisks ?? raw.drivesOffline ?? raw.drives_offline ?? disks.filter((d) => d.state !== "ok").length);

    return {
      mode: String(raw.mode ?? "online"),
      status: String(raw.status ?? (serversOffline > 0 || drivesOffline > 0 ? "degraded" : "healthy")),
      deploymentId: raw.deploymentId != null ? String(raw.deploymentId) : undefined,
      version: raw.rustfsVersion != null ? String(raw.rustfsVersion) : servers[0]?.version,
      region: raw.region != null ? String(raw.region) : undefined,
      latencyMs,
      serversOnline,
      serversOffline,
      drivesOnline,
      drivesOffline,
      usedBytes: Number(raw.usedCapacity ?? raw.usedBytes ?? raw.used_bytes ?? disks.reduce((a, d) => a + d.usedBytes, 0)),
      totalBytes: Number(raw.totalCapacity ?? raw.totalBytes ?? raw.total_bytes ?? disks.reduce((a, d) => a + d.totalBytes, 0)),
      buckets: Number(raw.buckets ?? 0),
      objects: Number(raw.objects ?? 0),
      servers,
      disks,
      pools,
      scanner,
      heal,
      idpProviders,
    };
  }

  async startHeal(opts?: { bucket?: string; scanMode?: "normal" | "deep" }, signal?: AbortSignal): Promise<void> {
    const args = ["admin", "heal", "start", this.opts.alias];
    if (opts?.bucket && isValidBucket(opts.bucket)) args.push("--bucket", opts.bucket);
    if (opts?.scanMode === "deep") args.push("--scan-mode", "deep");
    await this.callRaw(args, "admin heal start", signal);
  }

  async stopHeal(signal?: AbortSignal): Promise<void> {
    await this.callRaw(["admin", "heal", "stop", this.opts.alias], "admin heal stop", signal);
  }

  async listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]> {
    const rows = await this.callJson(["admin", "user", "list", this.opts.alias], "admin user list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((u) => {
        const policies = Array.isArray(u.policies)
          ? u.policies.map(String).filter(Boolean)
          : String(u.policyName ?? u.policy ?? "")
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
        return {
          accessKey: String(u.accessKey ?? u.access_key ?? u.name ?? ""),
          status: String(u.status ?? "enabled").toLowerCase() === "disabled" ? "disabled" : "enabled",
          policy: policies.join(", "),
          policies,
          groups: Array.isArray(u.memberOf) ? u.memberOf.map(String).filter(Boolean) : Array.isArray(u.groups) ? u.groups.map(String).filter(Boolean) : [],
        };
      })
      .filter((u) => Boolean(u.accessKey));
  }

  async addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey.trim()) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    await this.callRaw(["admin", "user", "add"], "admin user add", signal, 25_000, [this.opts.alias, accessKey.trim(), secretKey]);
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid user name", 400, "invalid_input");
    await this.callRaw(["admin", "user", enabled ? "enable" : "disable"], "admin user status", signal, 25_000, [this.opts.alias, accessKey]);
  }

  async removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid user name", 400, "invalid_input");
    await this.callRaw(["admin", "user", "remove"], "admin user remove", signal, 25_000, [this.opts.alias, accessKey]);
  }

  async attachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(policy)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const args = ["admin", "policy", "attach", this.opts.alias, policy];
    if (target.user) {
      if (!isValidIamName(target.user)) throw new CliError("Invalid user name", 400, "invalid_input");
      args.push("--user", target.user);
    } else if (target.group) {
      if (!isValidIamName(target.group)) throw new CliError("Invalid group name", 400, "invalid_input");
      args.push("--group", target.group);
    } else {
      throw new CliError("Target user or group required", 400, "invalid_input");
    }
    await this.callRaw(args, "admin policy attach", signal);
  }

  async detachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(policy)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const args = ["admin", "policy", "detach", this.opts.alias, policy];
    if (target.user) {
      if (!isValidIamName(target.user)) throw new CliError("Invalid user name", 400, "invalid_input");
      args.push("--user", target.user);
    } else if (target.group) {
      if (!isValidIamName(target.group)) throw new CliError("Invalid group name", 400, "invalid_input");
      args.push("--group", target.group);
    } else {
      throw new CliError("Target user or group required", 400, "invalid_input");
    }
    await this.callRaw(args, "admin policy detach", signal);
  }

  async listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]> {
    const rows = await this.callJson(["admin", "policy", "list", this.opts.alias], "admin policy list", signal);
    return rows
      .map((p): AccessPolicy | null => {
        if (typeof p === "string" && p.trim()) return { name: p.trim(), summary: "" };
        if (p && typeof p === "object") {
          const rec = p as Record<string, unknown>;
          const name = String(rec.name ?? rec.policy ?? "").trim();
          if (name) return { name, summary: String(rec.summary ?? "") };
        }
        return null;
      })
      .filter((p): p is AccessPolicy => p !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getPolicy(name: string, signal?: AbortSignal): Promise<PolicyDocument> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const raw = (await this.callRaw(["admin", "policy", "info"], "admin policy info", signal, 25_000, [this.opts.alias, name])) as Record<string, unknown> | null;
    if (!raw) throw new CliError(`Policy not found: ${name}`, 404, "not_found");
    const inner = (raw.policy && typeof raw.policy === "object" ? (raw.policy as Record<string, unknown>).policy ?? raw.policy : raw) as unknown;
    return { name, document: JSON.stringify(inner, null, 2) };
  }

  async createPolicy(name: string, document: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    try {
      JSON.parse(document);
    } catch {
      throw new CliError("Policy document must be valid JSON", 400, "invalid_input");
    }
    const dir = mkdtempSync(join(tmpdir(), "storage-policy-"));
    const file = join(dir, `${name}.json`);
    try {
      writeFileSync(file, document, "utf8");
      await this.callRaw(["admin", "policy", "create"], "admin policy create", signal, 25_000, [this.opts.alias, name, file]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async removePolicy(name: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    await this.callRaw(["admin", "policy", "remove"], "admin policy remove", signal, 25_000, [this.opts.alias, name]);
  }

  async listGroups(signal?: AbortSignal): Promise<AccessGroup[]> {
    const rows = await this.callJson(["admin", "group", "list", this.opts.alias], "admin group list", signal);
    const out: AccessGroup[] = [];
    const stringNames: string[] = [];
    for (const r of rows) {
      if (typeof r === "string" && r.trim()) {
        stringNames.push(r.trim());
      } else if (r && typeof r === "object") {
        const g = r as Record<string, unknown>;
        const name = String(g.name ?? g.group ?? "").trim();
        if (!name) continue;
        const policies = Array.isArray(g.policies)
          ? g.policies.map(String).filter(Boolean)
          : String(g.policy ?? "")
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
        out.push({
          name,
          status: String(g.status ?? "enabled"),
          members: Array.isArray(g.members) ? g.members.map(String).filter(Boolean) : [],
          policy: policies.join(", "),
          policies,
        });
      }
    }
    if (stringNames.length > 0) {
      const detailed = await Promise.all(
        stringNames.map(async (name): Promise<AccessGroup> => {
          try {
            const info = (await this.callRaw(["admin", "group", "info", this.opts.alias, name], "admin group info", signal, 5_000)) as Record<
              string,
              unknown
            > | null;
            const policies = Array.isArray(info?.policies) ? info.policies.map(String).filter(Boolean) : [];
            return {
              name,
              status: String(info?.status ?? "enabled"),
              members: Array.isArray(info?.members) ? info.members.map(String).filter(Boolean) : [],
              policy: policies.join(", "),
              policies,
            };
          } catch {
            return { name, status: "enabled", members: [], policy: "", policies: [] };
          }
        }),
      );
      out.push(...detailed);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async addGroup(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    const args = ["admin", "group", "add"];
    if (clean.length > 0) args.push("--members", clean.join(","));
    await this.callRaw(args, "admin group add", signal, 25_000, [this.opts.alias, name]);
  }

  async setGroupStatus(name: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    await this.callRaw(["admin", "group", enabled ? "enable" : "disable"], "admin group status", signal, 25_000, [this.opts.alias, name]);
  }

  async removeGroup(name: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    await this.callRaw(["admin", "group", "rm"], "admin group rm", signal, 25_000, [this.opts.alias, name]);
  }

  async addGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    if (!clean.length) throw new CliError("At least one member required", 400, "invalid_input");
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    await this.callRaw(["admin", "group", "add-members"], "admin group add-members", signal, 25_000, [this.opts.alias, name, clean.join(",")]);
  }

  async removeGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    if (!clean.length) throw new CliError("At least one member required", 400, "invalid_input");
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    await this.callRaw(["admin", "group", "rm-members"], "admin group rm-members", signal, 25_000, [this.opts.alias, name, clean.join(",")]);
  }

  async listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]> {
    const raw = await this.callRaw(["admin", "access-key", "list", this.opts.alias], "admin access-key list", signal);
    let items: unknown[] = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (raw && typeof raw === "object") {
      const rec = raw as Record<string, unknown>;
      const data = (rec.data && typeof rec.data === "object" ? rec.data : rec) as Record<string, unknown>;
      if (Array.isArray(data.keys)) items = data.keys;
      else if (Array.isArray(data.accounts)) items = data.accounts;
    }
    return items
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((k) => {
        const expRaw = k.expiration ?? k.expiry;
        const exp = expRaw != null && String(expRaw) !== "1970-01-01T00:00:00Z" ? String(expRaw) : null;
        const stRaw = String(k.account_status ?? k.accountStatus ?? k.status ?? "enabled").toLowerCase();
        const status = stRaw === "off" || stRaw === "disabled" ? "disabled" : "enabled";
        return {
          accessKey: String(k.access_key ?? k.accessKey ?? ""),
          parentUser: String(k.parent_user ?? k.parentUser ?? ""),
          kind: String(k.kind ?? "service_account"),
          name: String(k.name ?? ""),
          description: String(k.description ?? ""),
          status,
          expiration: exp,
        };
      })
      .filter((k) => Boolean(k.accessKey));
  }

  async createAccessKey(
    opts: { accessKey?: string; secretKey?: string; name?: string; description?: string; expiry?: string },
    signal?: AbortSignal,
  ): Promise<CreatedAccessKey> {
    const accessKey = opts.accessKey?.trim() || generateAccessKey();
    const secretKey = opts.secretKey?.trim() || generateSecretKey();
    if (!isValidIamName(accessKey) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    const args = ["admin", "service-account", "create"];
    const name = opts.name?.trim() || "";
    const description = opts.description?.trim() || "";
    const expiry = opts.expiry?.trim() || "";
    if (name && !isValidCliValue(name)) throw new CliError("Invalid access key name", 400, "invalid_input");
    if (description && !isValidCliValue(description)) throw new CliError("Invalid access key description", 400, "invalid_input");
    if (expiry && !isValidCliValue(expiry)) throw new CliError("Invalid access key expiry", 400, "invalid_input");
    if (name) args.push("--name", name);
    if (description) args.push("--description", description);
    if (expiry) args.push("--expiry", expiry);
    await this.callRaw(args, "admin service-account create", signal, 25_000, [this.opts.alias, accessKey, secretKey]);
    return { accessKey, secretKey, name, expiration: expiry || null };
  }

  async removeAccessKey(accessKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid access key", 400, "invalid_input");
    await this.callRaw(["admin", "service-account", "rm"], "admin service-account rm", signal, 25_000, [this.opts.alias, accessKey]);
  }
}

export interface McCliOptions {
  bin: string;
  alias: string;
  publicAlias?: string | null;
  configDir?: string | null;
  maxUploadBytes?: number;
}

function parseMcError(stdout: string, stderr: string, fallback: string): CliError {
  const raw = (stderr || stdout).trim();
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string; cause?: { message?: string } } };
      const msg = parsed.error?.cause?.message || parsed.error?.message;
      if (msg) return classifyCliError(msg, fallback);
    } catch {
      // Fall through to raw text classification.
    }
  }
  return classifyCliError(raw, fallback);
}

/* Executes pinned minio-client (mc) commands against S3 and Admin APIs as fallback. */
export class McCliBackend implements StorageBackend {
  constructor(private readonly opts: McCliOptions) {}

  private env(): Record<string, string> {
    const out: Record<string, string> = { ...(process.env as Record<string, string>) };
    if (this.opts.configDir) {
      out.MC_CONFIG_DIR = this.opts.configDir;
      out.HOME = this.opts.configDir;
    }
    return out;
  }

  private baseFlags(): string[] {
    const flags = ["--no-color"];
    if (this.opts.configDir) flags.push("--config-dir", this.opts.configDir);
    return flags;
  }

  private async callJson(args: string[], label: string, signal?: AbortSignal, timeoutMs = 25_000): Promise<unknown[]> {
    const res = await runCommand({
      bin: this.opts.bin,
      args: [...this.baseFlags(), "--json", ...args],
      env: this.env(),
      timeoutMs,
      maxBytes: 8 * 1024 * 1024,
      signal,
    });
    if (res.timedOut) throw new CliError(`mc ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw parseMcError(res.stdout, res.stderr, `mc ${label} failed`);
    return parseRcJson(res.stdout, `mc ${label}`);
  }

  async listBuckets(signal?: AbortSignal): Promise<BucketSummary[]> {
    const rows = await this.callJson(["ls", `${this.opts.alias}/`], "ls", signal);
    const buckets = rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).status === "success"))
      .map(normalizeBucket)
      .filter((b) => Boolean(b.name));
    await Promise.all(
      buckets.map(async (b) => {
        try {
          const duRows = await this.callJson(["du", `${this.opts.alias}/${b.name}`], "du", signal, 3_000);
          const du = duRows[0] as Record<string, unknown> | undefined;
          if (du) {
            if (typeof du.objects === "number") b.objects = du.objects;
            if (typeof du.size === "number") b.sizeBytes = du.size;
          }
        } catch {
          // Leave summary metrics null if du fails for a bucket.
        }
      }),
    );
    return buckets;
  }

  async getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    const [verRows, anonRows, quotaRows, duRows] = await Promise.all([
      this.callJson(["version", "info", target], "version info", signal).catch(() => []),
      this.callJson(["anonymous", "get", target], "anonymous get", signal).catch(() => []),
      this.callJson(["quota", "info", target], "quota info", signal).catch(() => []),
      this.callJson(["du", target], "du", signal, 5_000).catch(() => []),
    ]);
    const ver = (verRows[0] as Record<string, unknown> | undefined) ?? {};
    const verObj = (ver.versioning && typeof ver.versioning === "object" ? ver.versioning : ver) as Record<string, unknown>;
    const anon = (anonRows[0] as Record<string, unknown> | undefined) ?? {};
    const quota = (quotaRows[0] as Record<string, unknown> | undefined) ?? {};
    const du = (duRows[0] as Record<string, unknown> | undefined) ?? {};
    return {
      name: bucket,
      versioning: normVersioning(verObj.status ?? ver.versioning),
      anonymous: normAnonymous(anon.permission ?? anon.policy ?? anon.access),
      quotaBytes: typeof quota.quota === "number" && quota.quota > 0 ? quota.quota : typeof quota.size === "number" && quota.size > 0 ? quota.size : null,
      usedBytes: Number(du.size ?? du.usedBytes ?? 0),
      objects: Number(du.objects ?? du.count ?? 0),
      encryption: "Not configured",
      objectLockEnabled: false,
      defaultRetention: null,
      lifecycleRules: [],
      corsRules: [],
      eventRules: [],
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean; objectLock?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["mb"];
    if (opts?.versioning) args.push("--with-versioning");
    if (opts?.objectLock) args.push("--with-lock");
    args.push("--", `${this.opts.alias}/${bucket}`);
    await this.callJson(args, "mb", signal);
  }

  async removeBucket(bucket: string, force = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["rb"];
    if (force) args.push("--force");
    args.push("--", `${this.opts.alias}/${bucket}`);
    await this.callJson(args, "rb", signal);
  }

  async setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["version", enabled ? "enable" : "suspend", "--", `${this.opts.alias}/${bucket}`], "version", signal);
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["anonymous", "set", "--", policy, `${this.opts.alias}/${bucket}`], "anonymous set", signal);
  }

  async setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    if (!quota) {
      await this.callJson(["quota", "clear", "--", target], "quota clear", signal);
      return;
    }
    if (!isValidQuota(quota)) throw new CliError("Invalid quota size", 400, "invalid_input");
    await this.callJson(["quota", "set", "--size", quota, "--", target], "quota set", signal);
  }

  async addLifecycleRule(bucket: string, rule: { prefix?: string; expiryDays: number }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!Number.isInteger(rule.expiryDays) || rule.expiryDays < 1) throw new CliError("Expiry days must be >= 1", 400, "invalid_input");
    const prefix = rule.prefix?.trim() || "";
    if (!isValidLifecyclePrefix(prefix)) throw new CliError("Invalid lifecycle prefix", 400, "invalid_input");
    const args = ["ilm", "rule", "add", "--expire-days", String(rule.expiryDays)];
    if (prefix) args.push("--prefix", prefix);
    args.push("--", `${this.opts.alias}/${bucket}`);
    await this.callJson(args, "ilm rule add", signal);
  }

  async removeLifecycleRule(bucket: string, id: string, signal?: AbortSignal): Promise<void> {
    const cleanId = id.trim();
    if (!isValidBucket(bucket) || !isValidIamName(cleanId)) throw new CliError("Invalid bucket or rule ID", 400, "invalid_input");
    await this.callJson(["ilm", "rule", "rm", "--id", cleanId, "--", `${this.opts.alias}/${bucket}`], "ilm rule rm", signal);
  }

  async listObjects(bucket: string, prefix = "", opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!isValidPrefix(prefix)) throw new CliError("Invalid prefix", 400, "invalid_input");
    const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    const target = normPrefix ? `${this.opts.alias}/${bucket}/${normPrefix}` : `${this.opts.alias}/${bucket}/`;
    const args = ["ls"];
    if (opts?.versions) args.push("--versions");
    args.push("--", target);
    const rows = await this.callJson(args, "ls", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).status === "success"))
      .map((r) => normalizeObject(r, normPrefix));
  }

  async statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const [rows, tagRows] = await Promise.all([
      this.callJson(["stat", "--", target], "stat", signal),
      this.callJson(["tag", "list", "--", target], "tag list", signal).catch(() => []),
    ]);
    const first = rows[0] as Record<string, unknown> | undefined;
    if (!first) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    const tags: Record<string, string> = {};
    const t0 = tagRows[0] as Record<string, unknown> | undefined;
    const tagMap = (t0?.tagset && typeof t0.tagset === "object" ? t0.tagset : t0?.tags) as Record<string, unknown> | undefined;
    if (tagMap && typeof tagMap === "object") {
      for (const [k, v] of Object.entries(tagMap)) tags[k] = String(v);
    }
    return normalizeStat(bucket, key, first, tags);
  }

  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    return streamCommand({
      bin: this.opts.bin,
      args: [...this.baseFlags(), "cat", "--", `${this.opts.alias}/${bucket}/${key}`],
      env: this.env(),
      maxBytes: 100 * 1024 * 1024,
      signal,
    });
  }

  async uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const res = await pipeCommand({
      bin: this.opts.bin,
      args: [...this.baseFlags(), "--quiet", "pipe", "--", `${this.opts.alias}/${bucket}/${key}`],
      env: this.env(),
      body,
      maxInputBytes: this.opts.maxUploadBytes ?? 50 * 1024 * 1024,
      signal,
    });
    if (res.timedOut) throw new CliError("mc pipe timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw parseMcError(res.stdout, res.stderr, "mc pipe upload failed");
  }

  async copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(srcBucket) || !isValidKey(srcKey) || !isValidBucket(dstBucket) || !isValidKey(dstKey)) {
      throw new CliError("Invalid copy target", 400, "invalid_input");
    }
    await this.callJson(
      [move ? "mv" : "cp", "--", `${this.opts.alias}/${srcBucket}/${srcKey}`, `${this.opts.alias}/${dstBucket}/${dstKey}`],
      move ? "mv" : "cp",
      signal,
    );
  }

  async removeObject(bucket: string, key: string, recursive = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const args = ["rm"];
    if (recursive) args.push("--recursive", "--force");
    args.push("--", `${this.opts.alias}/${bucket}/${key}`);
    await this.callJson(args, "rm", signal);
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    for (const [k, v] of Object.entries(tags)) {
      if (!isValidTagKey(k) || !isValidTagValue(v)) throw new CliError("Invalid object tag key or value", 400, "invalid_input");
    }
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const pairs = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
    if (!pairs.length) {
      await this.callJson(["tag", "remove", "--", target], "tag remove", signal);
      return;
    }
    await this.callJson(["tag", "set", "--", target, pairs.join("&")], "tag set", signal);
  }

  async shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("Invalid share parameters", 400, "invalid_input");
    }
    const sub = opts?.upload ? "upload" : "download";
    const runShare = async (alias: string) => {
      const args = ["share", sub, "--expire", expire];
      if (opts?.upload && opts?.contentType) args.push("--content-type", opts.contentType);
      args.push("--", `${alias}/${bucket}/${key}`);
      return this.callJson(args, `share ${sub}`, signal);
    };
    let rows: unknown[];
    if (this.opts.publicAlias && this.opts.publicAlias !== this.opts.alias) {
      try {
        rows = await runShare(this.opts.publicAlias);
      } catch {
        rows = await runShare(this.opts.alias);
      }
    } else {
      rows = await runShare(this.opts.alias);
    }
    const first = (rows[0] as Record<string, unknown> | undefined) ?? {};
    const url = String(first.share ?? first.url ?? first.presigned_url ?? "");
    if (!url) throw new CliError("mc share returned no URL", 502, "cli_error");
    return { url, expires: expire, method: opts?.upload ? "PUT" : "GET" };
  }

  async clusterInfo(signal?: AbortSignal): Promise<ClusterInfo> {
    const [infoRows, pingRows] = await Promise.all([
      this.callJson(["admin", "info", this.opts.alias], "admin info", signal),
      this.callJson(["ping", "--count", "1", this.opts.alias], "ping", signal).catch(() => []),
    ]);
    const wrap = (infoRows[0] as Record<string, unknown> | undefined) ?? {};
    const info = (wrap.info && typeof wrap.info === "object" ? wrap.info : wrap) as Record<string, unknown>;
    const backend = (info.backend && typeof info.backend === "object" ? info.backend : {}) as Record<string, unknown>;
    const rawServers = Array.isArray(info.servers) ? (info.servers as Record<string, unknown>[]) : [];
    const servers = rawServers.map((s) => {
      const drives = Array.isArray(s.drives) ? (s.drives as Record<string, unknown>[]) : [];
      return {
        endpoint: String(s.endpoint ?? ""),
        state: String(s.state ?? "online"),
        uptime: formatUptimeSec(s.uptime),
        version: String(s.version ?? "—"),
        drivesOnline: drives.filter((d) => String(d.state ?? "ok") === "ok").length,
        drivesOffline: drives.filter((d) => String(d.state ?? "ok") !== "ok").length,
      };
    });
    const disks = rawServers.flatMap((s) =>
      (Array.isArray(s.drives) ? (s.drives as Record<string, unknown>[]) : []).map((d) => ({
        endpoint: String(s.endpoint ?? d.endpoint ?? ""),
        path: String(d.path ?? d.drivePath ?? ""),
        state: String(d.state ?? "ok"),
        usedBytes: Number(d.usedspace ?? d.usedSpace ?? 0),
        totalBytes: Number(d.totalspace ?? d.totalSpace ?? 0),
      })),
    );
    let latencyMs: number | null = null;
    for (const pr of pingRows) {
      if (!pr || typeof pr !== "object") continue;
      const rec = pr as Record<string, unknown>;
      if (rec.serverMap && typeof rec.serverMap === "object") {
        const first = Object.values(rec.serverMap as Record<string, { avg?: number }>)[0];
        if (first && typeof first.avg === "number" && first.avg > 0) latencyMs = Number((first.avg / 1e6).toFixed(2));
      }
    }
    const bucketsObj = info.buckets as { count?: number } | undefined;
    const objectsObj = info.objects as { count?: number } | undefined;
    return {
      mode: String(info.mode ?? "online"),
      status: servers.every((s) => s.state === "online") ? "healthy" : "degraded",
      deploymentId: info.deploymentID != null ? String(info.deploymentID) : undefined,
      version: servers[0]?.version,
      latencyMs,
      serversOnline: servers.filter((s) => s.state === "online").length,
      serversOffline: servers.filter((s) => s.state !== "online").length,
      drivesOnline: Number(backend.onlineDisks ?? disks.filter((d) => d.state === "ok").length),
      drivesOffline: Number(backend.offlineDisks ?? disks.filter((d) => d.state !== "ok").length),
      usedBytes: disks.reduce((acc, d) => acc + d.usedBytes, 0),
      totalBytes: disks.reduce((acc, d) => acc + d.totalBytes, 0),
      buckets: Number(bucketsObj?.count ?? 0),
      objects: Number(objectsObj?.count ?? 0),
      servers,
      disks,
      pools: [],
      scanner: null,
      heal: null,
      idpProviders: [],
    };
  }

  async startHeal(): Promise<void> {
    throw new CliError("Heal controls require rustfs-cli (rc)", 501, "unavailable");
  }

  async stopHeal(): Promise<void> {
    throw new CliError("Heal controls require rustfs-cli (rc)", 501, "unavailable");
  }

  async listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]> {
    const rows = await this.callJson(["admin", "user", "list", this.opts.alias], "admin user list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).accessKey))
      .map((u) => {
        const policies = String(u.policyName ?? u.policy ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        return {
          accessKey: String(u.accessKey ?? ""),
          status: String(u.userStatus ?? u.status ?? "enabled").toLowerCase() === "disabled" ? "disabled" : "enabled",
          policy: policies.join(", "),
          policies,
          groups: Array.isArray(u.memberOf) ? u.memberOf.map((g) => (typeof g === "string" ? g : String((g as { name?: string }).name ?? ""))).filter(Boolean) : [],
        };
      });
  }

  async addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey.trim()) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    await this.callJson(["admin", "user", "add", "--", this.opts.alias, accessKey.trim(), secretKey], "admin user add", signal);
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid user name", 400, "invalid_input");
    await this.callJson(["admin", "user", enabled ? "enable" : "disable", "--", this.opts.alias, accessKey], "admin user status", signal);
  }

  async removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid user name", 400, "invalid_input");
    await this.callJson(["admin", "user", "remove", "--", this.opts.alias, accessKey], "admin user remove", signal);
  }

  async attachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(policy)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const args = ["admin", "policy", "attach"];
    if (target.user) {
      if (!isValidIamName(target.user)) throw new CliError("Invalid user name", 400, "invalid_input");
      args.push("--user", target.user);
    } else if (target.group) {
      if (!isValidIamName(target.group)) throw new CliError("Invalid group name", 400, "invalid_input");
      args.push("--group", target.group);
    } else {
      throw new CliError("Target user or group required", 400, "invalid_input");
    }
    args.push("--", this.opts.alias, policy);
    await this.callJson(args, "admin policy attach", signal);
  }

  async detachPolicy(policy: string, target: { user?: string; group?: string }, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(policy)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const args = ["admin", "policy", "detach"];
    if (target.user) {
      if (!isValidIamName(target.user)) throw new CliError("Invalid user name", 400, "invalid_input");
      args.push("--user", target.user);
    } else if (target.group) {
      if (!isValidIamName(target.group)) throw new CliError("Invalid group name", 400, "invalid_input");
      args.push("--group", target.group);
    } else {
      throw new CliError("Target user or group required", 400, "invalid_input");
    }
    args.push("--", this.opts.alias, policy);
    await this.callJson(args, "admin policy detach", signal);
  }

  async listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]> {
    const rows = await this.callJson(["admin", "policy", "list", this.opts.alias], "admin policy list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).policy))
      .map((p) => ({ name: String(p.policy ?? p.name ?? ""), summary: "" }));
  }

  async getPolicy(name: string, signal?: AbortSignal): Promise<PolicyDocument> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    const rows = await this.callJson(["admin", "policy", "info", "--", this.opts.alias, name], "admin policy info", signal);
    return { name, document: JSON.stringify(rows[0] ?? {}, null, 2) };
  }

  async createPolicy(name: string, document: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    try {
      JSON.parse(document);
    } catch {
      throw new CliError("Policy document must be valid JSON", 400, "invalid_input");
    }
    const dir = mkdtempSync(join(tmpdir(), "storage-policy-"));
    const file = join(dir, `${name}.json`);
    try {
      writeFileSync(file, document, "utf8");
      await this.callJson(["admin", "policy", "create", "--", this.opts.alias, name, file], "admin policy create", signal);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async removePolicy(name: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid policy name", 400, "invalid_input");
    await this.callJson(["admin", "policy", "remove", "--", this.opts.alias, name], "admin policy remove", signal);
  }

  async listGroups(signal?: AbortSignal): Promise<AccessGroup[]> {
    const rows = await this.callJson(["admin", "group", "list", this.opts.alias], "admin group list", signal);
    const names = rows.flatMap((r) => {
      if (typeof r === "string" && r.trim()) return [r.trim()];
      if (!r || typeof r !== "object") return [];
      const rec = r as Record<string, unknown>;
      if (Array.isArray(rec.groups)) return rec.groups.map(String);
      if (typeof rec.group === "string" && rec.group) return [rec.group];
      return [];
    });
    return names.map((name) => ({ name, status: "enabled", members: [], policy: "", policies: [] }));
  }

  async addGroup(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    await this.callJson(["admin", "group", "add", "--", this.opts.alias, name, ...clean], "admin group add", signal);
  }

  async setGroupStatus(name: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    await this.callJson(["admin", "group", enabled ? "enable" : "disable", "--", this.opts.alias, name], "admin group status", signal);
  }

  async removeGroup(name: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    await this.callJson(["admin", "group", "remove", "--", this.opts.alias, name], "admin group remove", signal);
  }

  async addGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    if (!clean.length) throw new CliError("At least one member required", 400, "invalid_input");
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    await this.callJson(["admin", "group", "add", "--", this.opts.alias, name, ...clean], "admin group add", signal);
  }

  async removeGroupMembers(name: string, members: string[], signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(name)) throw new CliError("Invalid group name", 400, "invalid_input");
    const clean = members.map((m) => m.trim()).filter(Boolean);
    if (!clean.length) throw new CliError("At least one member required", 400, "invalid_input");
    for (const m of clean) if (!isValidIamName(m)) throw new CliError(`Invalid member name: ${m}`, 400, "invalid_input");
    await this.callJson(["admin", "group", "remove", "--", this.opts.alias, name, ...clean], "admin group remove", signal);
  }

  async listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]> {
    const rows = await this.callJson(["admin", "accesskey", "list", this.opts.alias], "admin accesskey list", signal);
    const out: AccessKeyEntry[] = [];
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const rec = r as Record<string, unknown>;
      const parentUser = String(rec.user ?? "");
      for (const list of [rec.svcaccs, rec.stsKeys]) {
        if (!Array.isArray(list)) continue;
        for (const item of list as Record<string, unknown>[]) {
          if (!item || typeof item !== "object") continue;
          const exp = item.expiration != null && String(item.expiration) !== "1970-01-01T00:00:00Z" ? String(item.expiration) : null;
          out.push({
            accessKey: String(item.accessKey ?? ""),
            parentUser: String(item.parentUser ?? parentUser),
            kind: "service_account",
            name: String(item.name ?? ""),
            description: String(item.description ?? ""),
            status: String(item.accountStatus ?? item.status ?? "enabled") || "enabled",
            expiration: exp,
          });
        }
      }
    }
    return out;
  }

  async createAccessKey(
    opts: { accessKey?: string; secretKey?: string; name?: string; description?: string; expiry?: string },
    signal?: AbortSignal,
  ): Promise<CreatedAccessKey> {
    const accessKey = opts.accessKey?.trim() || generateAccessKey();
    const secretKey = opts.secretKey?.trim() || generateSecretKey();
    if (!isValidIamName(accessKey) || !isValidSecretKey(secretKey)) {
      throw new CliError("Access key and valid >=8 char secret required", 400, "invalid_input");
    }
    const name = opts.name?.trim() || "";
    const description = opts.description?.trim() || "";
    const expiry = opts.expiry?.trim() || "";
    if (name && !isValidCliValue(name)) throw new CliError("Invalid access key name", 400, "invalid_input");
    if (description && !isValidCliValue(description)) throw new CliError("Invalid access key description", 400, "invalid_input");
    if (expiry && !isValidCliValue(expiry)) throw new CliError("Invalid access key expiry", 400, "invalid_input");
    const args = ["admin", "accesskey", "create", "--access-key", accessKey, "--secret-key", secretKey];
    if (name) args.push("--name", name);
    if (description) args.push("--description", description);
    if (expiry) args.push("--expiry", expiry);
    args.push("--", this.opts.alias);
    await this.callJson(args, "admin accesskey create", signal);
    return { accessKey, secretKey, name, expiration: expiry || null };
  }

  async removeAccessKey(accessKey: string, signal?: AbortSignal): Promise<void> {
    if (!isValidIamName(accessKey)) throw new CliError("Invalid access key", 400, "invalid_input");
    await this.callJson(["admin", "accesskey", "remove", "--", this.opts.alias, accessKey], "admin accesskey remove", signal);
  }
}
