import { existsSync, readFileSync } from "node:fs";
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
  ObjectEntry,
  ObjectStat,
  ShareLink,
  VersioningState,
} from "./types";
import { isValidBucket, isValidExpire, isValidKey, isValidPrefix, isValidQuota, parseQuotaBytes } from "./types";

export interface StorageBackend {
  listBuckets(signal?: AbortSignal): Promise<BucketSummary[]>;
  getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig>;
  createBucket(bucket: string, opts?: { versioning?: boolean }, signal?: AbortSignal): Promise<void>;
  removeBucket(bucket: string, force?: boolean, signal?: AbortSignal): Promise<void>;
  setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void>;
  setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void>;
  listObjects(bucket: string, prefix?: string, opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]>;
  statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat>;
  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array>;
  uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void>;
  copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move?: boolean, signal?: AbortSignal): Promise<void>;
  removeObject(bucket: string, key: string, recursive?: boolean, signal?: AbortSignal): Promise<void>;
  setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void>;
  shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink>;
  clusterInfo(signal?: AbortSignal): Promise<ClusterInfo>;
  listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]>;
  addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void>;
  setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void>;
  listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]>;
  listGroups(signal?: AbortSignal): Promise<AccessGroup[]>;
  listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]>;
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
      for (const k of ["items", "entries", "buckets", "objects", "users", "policies", "groups", "keys"]) {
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
  if (s === "enabled") return "Enabled";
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
    createdAt: raw.lastModified != null ? String(raw.lastModified) : raw.createdAt != null ? String(raw.createdAt) : raw.creation_date != null ? String(raw.creation_date) : null,
    objects: typeof raw.objects === "number" ? raw.objects : null,
    sizeBytes: typeof raw.size === "number" ? raw.size : typeof raw.sizeBytes === "number" ? raw.sizeBytes : null,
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
    sizeBytes: Number(raw.size ?? raw.sizeBytes ?? 0),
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
    sizeBytes: Number(raw.size ?? raw.sizeBytes ?? 0),
    contentType: String(raw.contentType ?? raw.content_type ?? metadata["content-type"] ?? "application/octet-stream"),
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
  private cluster: ClusterInfo;
  private users: AccessUser[];
  private policies: AccessPolicy[];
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
    }

    const c = (readJson("cluster.json") as Partial<ClusterInfo> | null) ?? {};
    this.cluster = {
      mode: c.mode ?? "online",
      status: c.status ?? "healthy",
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
        { endpoint: "hive:9000", path: "/srv/s3", state: "ok", usedBytes: 51539607552, totalBytes: 214748364800 },
      ],
    };
    this.users = ((readJson("access.json") as AccessUser[] | null) ?? []).map((u) => ({ ...u, groups: [...u.groups] }));
    this.policies = [
      { name: "consoleAdmin", summary: "Full S3 and admin access" },
      { name: "readwrite", summary: "Read and write objects across allowed buckets" },
      { name: "readonly", summary: "Read-only object access" },
    ];
    this.groups = [
      { name: "s3_admins", status: "enabled", members: ["bresilla"], policy: "consoleAdmin" },
      { name: "s3_users", status: "enabled", members: ["backup-reader"], policy: "readonly" },
    ];
    this.keys = [
      { accessKey: "AKIA-BACKUP-01", parentUser: "backup-reader", status: "enabled", expiration: null },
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
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean }): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (this.buckets.some((b) => b.name === bucket)) throw new CliError(`Bucket already exists: ${bucket}`, 409, "invalid_input");
    this.buckets.push({
      name: bucket,
      createdAt: new Date().toISOString(),
      objects: 0,
      sizeBytes: 0,
      versioning: opts?.versioning ? "Enabled" : "Disabled",
      anonymous: "none",
      quotaBytes: null,
    });
    this.objects.set(bucket, new Map());
  }

  async removeBucket(bucket: string, force = false): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const map = this.objects.get(bucket);
    if (!map) throw new CliError(`Bucket not found: ${bucket}`, 404, "not_found");
    if (!force && map.size > 0) throw new CliError("Bucket is not empty", 400, "invalid_input");
    this.objects.delete(bucket);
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

  async listAccessUsers(): Promise<AccessUser[]> {
    return this.users.map((u) => ({ ...u, groups: [...u.groups] }));
  }

  async addAccessUser(accessKey: string, secretKey: string): Promise<void> {
    if (!accessKey.trim() || secretKey.length < 8) throw new CliError("Access key and >=8 char secret required", 400, "invalid_input");
    this.users.push({ accessKey: accessKey.trim(), status: "enabled", policy: "", groups: [] });
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean): Promise<void> {
    const u = this.users.find((x) => x.accessKey === accessKey);
    if (!u) throw new CliError(`User not found: ${accessKey}`, 404, "not_found");
    u.status = enabled ? "enabled" : "disabled";
  }

  async removeAccessUser(accessKey: string): Promise<void> {
    this.users = this.users.filter((x) => x.accessKey !== accessKey);
  }

  async listPolicies(): Promise<AccessPolicy[]> {
    return this.policies.map((p) => ({ ...p }));
  }

  async listGroups(): Promise<AccessGroup[]> {
    return this.groups.map((g) => ({ ...g, members: [...g.members] }));
  }

  async listAccessKeys(): Promise<AccessKeyEntry[]> {
    return this.keys.map((k) => ({ ...k }));
  }
}

export interface RcCliOptions {
  bin: string;
  alias: string;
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

  private async callJson(args: string[], label: string, signal?: AbortSignal): Promise<unknown[]> {
    const res = await runCommand({
      bin: this.opts.bin,
      args: [...args, "--json", "--no-color", "--no-progress"],
      env: this.env(),
      signal,
    });
    if (res.timedOut) throw new CliError(`rc ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, `rc ${label} failed`);
    return parseRcJson(res.stdout, label);
  }

  async listBuckets(signal?: AbortSignal): Promise<BucketSummary[]> {
    const rows = await this.callJson(["bucket", "list", `${this.opts.alias}/`], "bucket list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map(normalizeBucket)
      .filter((b) => Boolean(b.name));
  }

  async getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    const [verRows, anonRows, quotaRows, duRows] = await Promise.all([
      this.callJson(["bucket", "version", "info", target], "bucket version info", signal).catch(() => []),
      this.callJson(["bucket", "anonymous", "get", target], "bucket anonymous get", signal).catch(() => []),
      this.callJson(["bucket", "quota", "info", target], "bucket quota info", signal).catch(() => []),
      this.callJson(["du", target], "du", signal).catch(() => []),
    ]);
    const ver = (verRows[0] as Record<string, unknown> | undefined) ?? {};
    const anon = (anonRows[0] as Record<string, unknown> | undefined) ?? {};
    const quota = (quotaRows[0] as Record<string, unknown> | undefined) ?? {};
    const du = (duRows[0] as Record<string, unknown> | undefined) ?? {};
    return {
      name: bucket,
      versioning: normVersioning(ver.status ?? ver.versioning),
      anonymous: normAnonymous(anon.permission ?? anon.policy ?? anon.access),
      quotaBytes: typeof quota.quota === "number" ? quota.quota : typeof quota.size === "number" ? quota.size : null,
      usedBytes: Number(du.size ?? du.usedBytes ?? 0),
      objects: Number(du.objects ?? du.count ?? 0),
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["bucket", "create", `${this.opts.alias}/${bucket}`];
    if (opts?.versioning) args.push("--with-versioning");
    await this.callJson(args, "bucket create", signal);
  }

  async removeBucket(bucket: string, force = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["bucket", "remove", `${this.opts.alias}/${bucket}`];
    if (force) args.push("--force");
    await this.callJson(args, "bucket remove", signal);
  }

  async setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["bucket", "version", enabled ? "enable" : "suspend", `${this.opts.alias}/${bucket}`], "bucket version", signal);
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["bucket", "anonymous", "set", policy, `${this.opts.alias}/${bucket}`], "bucket anonymous set", signal);
  }

  async setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    if (!quota) {
      await this.callJson(["bucket", "quota", "clear", target], "bucket quota clear", signal);
      return;
    }
    if (!isValidQuota(quota)) throw new CliError("Invalid quota size", 400, "invalid_input");
    await this.callJson(["bucket", "quota", "set", target, "--size", quota], "bucket quota set", signal);
  }

  async listObjects(bucket: string, prefix = "", opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!isValidPrefix(prefix)) throw new CliError("Invalid prefix", 400, "invalid_input");
    const target = prefix ? `${this.opts.alias}/${bucket}/${prefix}` : `${this.opts.alias}/${bucket}/`;
    const args = ["object", "list", target];
    if (opts?.versions) args.push("--versions");
    const rows = await this.callJson(args, "object list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => normalizeObject(r, prefix));
  }

  async statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const [rows, tagRows] = await Promise.all([
      this.callJson(["object", "stat", target], "object stat", signal),
      this.callJson(["tag", "list", target], "tag list", signal).catch(() => []),
    ]);
    const first = rows[0] as Record<string, unknown> | undefined;
    if (!first) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    const tags: Record<string, string> = {};
    const t0 = tagRows[0] as Record<string, unknown> | undefined;
    if (t0?.tags && typeof t0.tags === "object") {
      for (const [k, v] of Object.entries(t0.tags as Record<string, unknown>)) tags[k] = String(v);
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
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, "rc pipe upload failed");
  }

  async copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(srcBucket) || !isValidKey(srcKey) || !isValidBucket(dstBucket) || !isValidKey(dstKey)) {
      throw new CliError("Invalid copy target", 400, "invalid_input");
    }
    await this.callJson(
      ["object", move ? "move" : "copy", `${this.opts.alias}/${srcBucket}/${srcKey}`, `${this.opts.alias}/${dstBucket}/${dstKey}`],
      move ? "object move" : "object copy",
      signal,
    );
  }

  async removeObject(bucket: string, key: string, recursive = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const args = ["object", "remove", `${this.opts.alias}/${bucket}/${key}`];
    if (recursive) args.push("--recursive", "--force");
    await this.callJson(args, "object remove", signal);
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const pairs = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
    if (!pairs.length) {
      await this.callJson(["tag", "remove", target], "tag remove", signal);
      return;
    }
    await this.callJson(["tag", "set", target, pairs.join("&")], "tag set", signal);
  }

  async shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("Invalid share parameters", 400, "invalid_input");
    }
    const args = ["object", "share", `${this.opts.alias}/${bucket}/${key}`, "--expire", expire];
    if (opts?.upload) args.push("--upload");
    if (opts?.contentType) args.push("--content-type", opts.contentType);
    const rows = await this.callJson(args, "object share", signal);
    const first = (rows[0] as Record<string, unknown> | undefined) ?? {};
    const url = String(first.url ?? first.share ?? first.presigned_url ?? "");
    if (!url) throw new CliError("rc object share returned no URL", 502, "cli_error");
    return { url, expires: expire, method: opts?.upload ? "PUT" : "GET" };
  }

  async clusterInfo(signal?: AbortSignal): Promise<ClusterInfo> {
    const [clusterRows, serverRows, diskRows, pingRows] = await Promise.all([
      this.callJson(["admin", "info", "cluster", this.opts.alias], "admin info cluster", signal),
      this.callJson(["admin", "info", "server", this.opts.alias], "admin info server", signal).catch(() => []),
      this.callJson(["admin", "info", "disk", this.opts.alias], "admin info disk", signal).catch(() => []),
      this.callJson(["ping", this.opts.alias, "--count", "1"], "ping", signal).catch(() => []),
    ]);
    const raw = (clusterRows[0] as Record<string, unknown> | undefined) ?? {};
    const ping = (pingRows[0] as Record<string, unknown> | undefined) ?? {};
    return {
      mode: String(raw.mode ?? "online"),
      status: String(raw.status ?? "healthy"),
      latencyMs: typeof ping.latencyMs === "number" ? ping.latencyMs : typeof ping.latency_ms === "number" ? ping.latency_ms : null,
      serversOnline: Number(raw.serversOnline ?? raw.servers_online ?? 0),
      serversOffline: Number(raw.serversOffline ?? raw.servers_offline ?? 0),
      drivesOnline: Number(raw.drivesOnline ?? raw.drives_online ?? 0),
      drivesOffline: Number(raw.drivesOffline ?? raw.drives_offline ?? 0),
      usedBytes: Number(raw.usedBytes ?? raw.used_bytes ?? 0),
      totalBytes: Number(raw.totalBytes ?? raw.total_bytes ?? 0),
      buckets: Number(raw.buckets ?? 0),
      objects: Number(raw.objects ?? 0),
      servers: serverRows
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((s) => ({
          endpoint: String(s.endpoint ?? s.name ?? ""),
          state: String(s.state ?? "online"),
          uptime: String(s.uptime ?? "—"),
          version: String(s.version ?? "—"),
          drivesOnline: Number(s.drivesOnline ?? s.drives_online ?? 0),
          drivesOffline: Number(s.drivesOffline ?? s.drives_offline ?? 0),
        })),
      disks: diskRows
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((d) => ({
          endpoint: String(d.endpoint ?? ""),
          path: String(d.path ?? d.drivePath ?? ""),
          state: String(d.state ?? "ok"),
          usedBytes: Number(d.usedSpace ?? d.usedBytes ?? 0),
          totalBytes: Number(d.totalSpace ?? d.totalBytes ?? 0),
        })),
    };
  }

  async listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]> {
    const rows = await this.callJson(["admin", "user", "list", this.opts.alias], "admin user list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((u) => ({
        accessKey: String(u.accessKey ?? u.access_key ?? u.name ?? ""),
        status: String(u.status ?? "enabled").toLowerCase() === "disabled" ? "disabled" : "enabled",
        policy: String(u.policyName ?? u.policy ?? ""),
        groups: Array.isArray(u.memberOf) ? u.memberOf.map(String) : Array.isArray(u.groups) ? u.groups.map(String) : [],
      }));
  }

  async addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void> {
    const res = await pipeCommand({
      bin: this.opts.bin,
      args: ["admin", "user", "add", this.opts.alias, accessKey, "--no-color", "--no-progress"],
      env: this.env(),
      body: new TextEncoder().encode(`${secretKey}\n`),
      signal,
    });
    if (res.timedOut) throw new CliError("rc admin user add timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, "rc admin user add failed");
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    await this.callJson(["admin", "user", enabled ? "enable" : "disable", this.opts.alias, accessKey], "admin user status", signal);
  }

  async removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void> {
    await this.callJson(["admin", "user", "remove", this.opts.alias, accessKey], "admin user remove", signal);
  }

  async listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]> {
    const rows = await this.callJson(["admin", "policy", "list", this.opts.alias], "admin policy list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((p) => ({ name: String(p.name ?? p.policy ?? ""), summary: String(p.summary ?? "") }));
  }

  async listGroups(signal?: AbortSignal): Promise<AccessGroup[]> {
    const rows = await this.callJson(["admin", "group", "list", this.opts.alias], "admin group list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((g) => ({
        name: String(g.name ?? g.group ?? ""),
        status: String(g.status ?? "enabled"),
        members: Array.isArray(g.members) ? g.members.map(String) : [],
        policy: String(g.policy ?? ""),
      }));
  }

  async listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]> {
    const rows = await this.callJson(["admin", "access-key", "list", this.opts.alias], "admin access-key list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((k) => ({
        accessKey: String(k.accessKey ?? k.access_key ?? ""),
        parentUser: String(k.parentUser ?? k.parent_user ?? ""),
        status: String(k.status ?? "enabled"),
        expiration: k.expiration != null ? String(k.expiration) : null,
      }));
  }
}

export interface McCliOptions {
  bin: string;
  alias: string;
  publicAlias?: string | null;
  configDir?: string | null;
  maxUploadBytes?: number;
}

function formatUptimeSec(sec: unknown): string {
  const n = Number(sec ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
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

/* Executes pinned minio-client (mc) commands against RustFS S3 and Admin APIs. */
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
          const duRows = await this.callJson(["du", `${this.opts.alias}/${b.name}`], "du", signal, 3_500);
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
      this.callJson(["du", target], "du", signal).catch(() => []),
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
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["mb", `${this.opts.alias}/${bucket}`];
    if (opts?.versioning) args.push("--with-versioning");
    await this.callJson(args, "mb", signal);
  }

  async removeBucket(bucket: string, force = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const args = ["rb", `${this.opts.alias}/${bucket}`];
    if (force) args.push("--force");
    await this.callJson(args, "rb", signal);
  }

  async setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["version", enabled ? "enable" : "suspend", `${this.opts.alias}/${bucket}`], "version", signal);
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    await this.callJson(["anonymous", "set", policy, `${this.opts.alias}/${bucket}`], "anonymous set", signal);
  }

  async setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}`;
    if (!quota) {
      await this.callJson(["quota", "clear", target], "quota clear", signal);
      return;
    }
    if (!isValidQuota(quota)) throw new CliError("Invalid quota size", 400, "invalid_input");
    await this.callJson(["quota", "set", target, "--size", quota], "quota set", signal);
  }

  async listObjects(bucket: string, prefix = "", opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError(`Invalid bucket name: ${bucket}`, 400, "invalid_input");
    if (!isValidPrefix(prefix)) throw new CliError("Invalid prefix", 400, "invalid_input");
    const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    const target = normPrefix ? `${this.opts.alias}/${bucket}/${normPrefix}` : `${this.opts.alias}/${bucket}/`;
    const args = ["ls", target];
    if (opts?.versions) args.push("--versions");
    const rows = await this.callJson(args, "ls", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).status === "success"))
      .map((r) => normalizeObject(r, normPrefix));
  }

  async statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const [rows, tagRows] = await Promise.all([
      this.callJson(["stat", target], "stat", signal),
      this.callJson(["tag", "list", target], "tag list", signal).catch(() => []),
    ]);
    const first = rows[0] as Record<string, unknown> | undefined;
    if (!first) throw new CliError(`Object not found: ${bucket}/${key}`, 404, "not_found");
    const tags: Record<string, string> = {};
    const t0 = tagRows[0] as Record<string, unknown> | undefined;
    const tagMap = (t0?.tagset && typeof t0.tagset === "object" ? t0.tagset : t0?.tags) as Record<string, unknown> | undefined;
    if (tagMap && typeof tagMap === "object") {
      for (const [k, v] of Object.entries(tagMap)) tags[k] = String(v);
    }
    const stat = normalizeStat(bucket, key, first, tags);
    if (stat.contentType === "application/octet-stream" && stat.metadata["Content-Type"]) {
      stat.contentType = stat.metadata["Content-Type"];
    }
    return stat;
  }

  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    return streamCommand({
      bin: this.opts.bin,
      args: [...this.baseFlags(), "cat", `${this.opts.alias}/${bucket}/${key}`],
      env: this.env(),
      maxBytes: 100 * 1024 * 1024,
      signal,
    });
  }

  async uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const res = await pipeCommand({
      bin: this.opts.bin,
      args: [...this.baseFlags(), "--quiet", "pipe", `${this.opts.alias}/${bucket}/${key}`],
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
      [move ? "mv" : "cp", `${this.opts.alias}/${srcBucket}/${srcKey}`, `${this.opts.alias}/${dstBucket}/${dstKey}`],
      move ? "mv" : "cp",
      signal,
    );
  }

  async removeObject(bucket: string, key: string, recursive = false, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const args = ["rm", `${this.opts.alias}/${bucket}/${key}`];
    if (recursive) args.push("--recursive", "--force");
    await this.callJson(args, "rm", signal);
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("Invalid bucket or object key", 400, "invalid_input");
    const target = `${this.opts.alias}/${bucket}/${key}`;
    const pairs = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
    if (!pairs.length) {
      await this.callJson(["tag", "remove", target], "tag remove", signal);
      return;
    }
    await this.callJson(["tag", "set", target, pairs.join("&")], "tag set", signal);
  }

  async shareObject(bucket: string, key: string, expire: string, opts?: { upload?: boolean; contentType?: string }, signal?: AbortSignal): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("Invalid share parameters", 400, "invalid_input");
    }
    const sub = opts?.upload ? "upload" : "download";
    const runShare = async (alias: string) => {
      const args = ["share", sub, "--expire", expire];
      if (opts?.upload && opts?.contentType) args.push("--content-type", opts.contentType);
      args.push(`${alias}/${bucket}/${key}`);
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
    const usedBytes = disks.reduce((acc, d) => acc + d.usedBytes, 0);
    const totalBytes = disks.reduce((acc, d) => acc + d.totalBytes, 0);
    return {
      mode: String(info.mode ?? "online"),
      status: servers.every((s) => s.state === "online") ? "healthy" : "degraded",
      latencyMs,
      serversOnline: servers.filter((s) => s.state === "online").length,
      serversOffline: servers.filter((s) => s.state !== "online").length,
      drivesOnline: Number(backend.onlineDisks ?? disks.filter((d) => d.state === "ok").length),
      drivesOffline: Number(backend.offlineDisks ?? disks.filter((d) => d.state !== "ok").length),
      usedBytes,
      totalBytes,
      buckets: Number(bucketsObj?.count ?? 0),
      objects: Number(objectsObj?.count ?? 0),
      servers,
      disks,
    };
  }

  async listAccessUsers(signal?: AbortSignal): Promise<AccessUser[]> {
    const rows = await this.callJson(["admin", "user", "list", this.opts.alias], "admin user list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).accessKey))
      .map((u) => ({
        accessKey: String(u.accessKey ?? ""),
        status: String(u.userStatus ?? u.status ?? "enabled").toLowerCase() === "disabled" ? "disabled" : "enabled",
        policy: String(u.policyName ?? u.policy ?? ""),
        groups: Array.isArray(u.memberOf) ? u.memberOf.map((g) => (typeof g === "string" ? g : String((g as { name?: string }).name ?? ""))).filter(Boolean) : [],
      }));
  }

  async addAccessUser(accessKey: string, secretKey: string, signal?: AbortSignal): Promise<void> {
    if (!accessKey.trim() || secretKey.length < 8) {
      throw new CliError("Access key and >=8 char secret required", 400, "invalid_input");
    }
    await this.callJson(["admin", "user", "add", this.opts.alias, accessKey.trim(), secretKey], "admin user add", signal);
  }

  async setAccessUserStatus(accessKey: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    await this.callJson(["admin", "user", enabled ? "enable" : "disable", this.opts.alias, accessKey], "admin user status", signal);
  }

  async removeAccessUser(accessKey: string, signal?: AbortSignal): Promise<void> {
    await this.callJson(["admin", "user", "remove", this.opts.alias, accessKey], "admin user remove", signal);
  }

  async listPolicies(signal?: AbortSignal): Promise<AccessPolicy[]> {
    const rows = await this.callJson(["admin", "policy", "list", this.opts.alias], "admin policy list", signal);
    return rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && (r as Record<string, unknown>).policy))
      .map((p) => ({ name: String(p.policy ?? p.name ?? ""), summary: "" }));
  }

  async listGroups(signal?: AbortSignal): Promise<AccessGroup[]> {
    const rows = await this.callJson(["admin", "group", "list", this.opts.alias], "admin group list", signal);
    const names = rows.flatMap((r) => {
      if (!r || typeof r !== "object") return [];
      const rec = r as Record<string, unknown>;
      if (Array.isArray(rec.groups)) return rec.groups.map(String);
      if (typeof rec.group === "string" && rec.group) return [rec.group];
      return [];
    });
    return names.map((name) => ({ name, status: "enabled", members: [], policy: "" }));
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
          out.push({
            accessKey: String(item.accessKey ?? ""),
            parentUser: String(item.parentUser ?? parentUser),
            status: String(item.accountStatus ?? item.status ?? "enabled"),
            expiration: item.expiration != null ? String(item.expiration) : null,
          });
        }
      }
    }
    return out;
  }
}
