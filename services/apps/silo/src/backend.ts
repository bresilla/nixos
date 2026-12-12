import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../../../lib";
import type {
  AccessKeyEntry,
  AnonymousPolicy,
  BucketConfig,
  BucketSummary,
  ClusterInfo,
  CreatedAccessKey,
  LifecycleRule,
  ObjectEntry,
  ObjectStat,
  ShareLink,
  VersioningState,
} from "./types";
import {
  isValidBucket,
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

/* Fixture-backed S3 backend for local development and tests. */
export class FixtureStorageBackend implements StorageBackend {
  private buckets: BucketSummary[] = [];
  private objects = new Map<string, Map<string, { meta: ObjectEntry; content: Uint8Array; contentType: string; tags: Record<string, string> }>>();
  private lifecycle = new Map<string, LifecycleRule[]>();
  private cluster: ClusterInfo;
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
        { endpoint: "hive:9000", state: "online", uptime: "14d 6h", version: "silo", drivesOnline: 4, drivesOffline: 0 },
      ],
      disks: c.disks ?? [
        { endpoint: "hive:9000", path: "/srv/s3", state: "ok", usedBytes: 51539607552, totalBytes: 214748364800, healing: false },
      ],
      pools: [
        { id: 0, cmdline: "/srv/s3", status: "active", availability: "online", usedBytes: 51539607552, totalBytes: 214748364800, decommissionStatus: "none", rebalanceStatus: "none" },
      ],
      scanner: { health: "healthy", enabled: true, freshness: "fresh", currentCycle: 12, activeScans: 0, queuedScans: 0 },
      idpProviders: [{ name: "gate", type: "openid", enabled: true, endpoint: "https://gate.bresilla.com/oauth2/openid/silo" }],
    };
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
      url: `https://silo.bresilla.com/${encodeURIComponent(bucket)}/${key}?X-Amz-Expires=${encodeURIComponent(expire)}&X-Amz-Signature=fixture`,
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
