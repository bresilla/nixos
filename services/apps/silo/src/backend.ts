import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../../../lib";
import type {
  AccessGroup,
  AccessKeyEntry,
  AccessPolicy,
  AccessUser,
  AnonymousPolicy,
  BucketConfig,
  BucketSummary,
  ClusterInfo,
  CreatedAccessKey,
  LifecycleRule,
  ObjectEntry,
  ObjectStat,
  PolicyDocument,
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
        { endpoint: "hive:9000", state: "online", uptime: "14d 6h", version: "silo", drivesOnline: 4, drivesOffline: 0 },
      ],
      disks: c.disks ?? [
        { endpoint: "hive:9000", path: "/srv/s3", state: "ok", usedBytes: 51539607552, totalBytes: 214748364800, healing: false },
      ],
      pools: [
        { id: 0, cmdline: "/srv/s3", status: "active", availability: "online", usedBytes: 51539607552, totalBytes: 214748364800, decommissionStatus: "none", rebalanceStatus: "none" },
      ],
      scanner: { health: "healthy", enabled: true, freshness: "fresh", currentCycle: 12, activeScans: 0, queuedScans: 0 },
      heal: { state: "idle", healing: false, itemsScanned: 0, itemsHealed: 0, itemsFailed: 0 },
      idpProviders: [{ name: "gate", type: "openid", enabled: true, endpoint: "https://gate.bresilla.com/oauth2/openid/silo" }],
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
      { name: "silo_admins", status: "enabled", members: ["bresilla"], policy: "consoleAdmin", policies: ["consoleAdmin"] },
      { name: "silo_users", status: "enabled", members: ["backup-reader"], policy: "readonly", policies: ["readonly"] },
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
