import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { CliError } from "../../../lib";
import type { StorageBackend } from "./backend";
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
  isValidKey,
  isValidLifecyclePrefix,
  isValidPrefix,
  isValidQuota,
  isValidTagKey,
  isValidTagValue,
  parseQuotaBytes,
} from "./types";

export interface SiloBackendOptions {
  s3Url: string;
  controlUrl: string;
  publicUrl: string;
  token?: string;
  tokenFile?: string;
  region?: string;
  idpEndpoint?: string;
}

function encodeS3Key(key: string): string {
  return key
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function xmlUnescape(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? xmlUnescape(m[1]!.trim()) : null;
}

function xmlBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(m[1]!);
  return out;
}

function parseExpireSeconds(expire: string): number {
  const m = /^(\d+)([smhd])$/.exec(expire.trim());
  if (!m) return 3600;
  const n = Number(m[1]);
  const unit = m[2];
  if (unit === "s") return n;
  if (unit === "m") return n * 60;
  if (unit === "h") return n * 3600;
  return n * 86400;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function presignS3Url(opts: {
  publicUrl: string;
  method: "GET" | "PUT";
  bucket: string;
  key: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiresSec: number;
}): string {
  const base = new URL(opts.publicUrl.replace(/\/+$/, ""));
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${opts.region}/s3/aws4_request`;
  const canonicalUri = `/${encodeURIComponent(opts.bucket)}/${encodeS3Key(opts.key)}`;

  const params: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.max(60, Math.min(604800, Math.floor(opts.expiresSec))))],
    ["X-Amz-SignedHeaders", "host"],
  ];
  if (opts.sessionToken) params.push(["X-Amz-Security-Token", opts.sessionToken]);
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const enc = (s: string) =>
    encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalQuery = params.map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&");
  const canonicalHeaders = `host:${base.host}\n`;
  const canonicalRequest = [
    opts.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${opts.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, opts.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, stringToSign).toString("hex");

  return `${base.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

interface SiloBucketRow {
  name: string;
  owner_sub?: string | null;
  public_read?: boolean;
  quota_bytes?: number | null;
  used_bytes?: number;
  created_at?: number | string | null;
}

interface SiloKeyRow {
  access_key_id: string;
  subject?: string;
  name?: string;
  is_ephemeral?: boolean;
  revoked_at?: number | null;
  expires_at?: number | null;
}

function isoFromEpoch(v: number | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (!Number.isFinite(v) || v <= 0) return null;
  return new Date(v * 1000).toISOString();
}

export class SiloBackend implements StorageBackend {
  private readonly s3Url: string;
  private readonly controlUrl: string;
  private readonly publicUrl: string;
  private readonly region: string;
  private readonly idpEndpoint: string;
  private readonly tokenFile?: string;
  private cachedToken: string;

  constructor(opts: SiloBackendOptions) {
    this.s3Url = opts.s3Url.replace(/\/+$/, "");
    this.controlUrl = opts.controlUrl.replace(/\/+$/, "");
    this.publicUrl = opts.publicUrl.replace(/\/+$/, "");
    this.region = opts.region || "us-east-1";
    this.idpEndpoint = opts.idpEndpoint || "https://gate.bresilla.com/oauth2/openid/s3";
    this.tokenFile = opts.tokenFile;
    this.cachedToken = (opts.token || "").trim();
  }

  private token(): string {
    if (this.cachedToken) return this.cachedToken;
    if (this.tokenFile) {
      try {
        this.cachedToken = readFileSync(this.tokenFile, "utf8").trim();
      } catch {
        // Retry on next call if token file is not yet ready.
      }
    }
    return this.cachedToken;
  }

  private authHeaders(extra?: Record<string, string>): Headers {
    const h = new Headers(extra);
    const tok = this.token();
    if (tok) h.set("authorization", `Bearer ${tok}`);
    return h;
  }

  private async controlJson<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers = this.authHeaders(body !== undefined ? { "content-type": "application/json" } : undefined);
    const res = await fetch(`${this.controlUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!res.ok) {
      let msg = text.trim() || `silo control API ${res.status}`;
      try {
        const j = JSON.parse(text) as { error?: string; message?: string };
        if (j.error || j.message) msg = j.error || j.message || msg;
      } catch {
        // Use plain response text.
      }
      throw new CliError(msg, res.status === 404 ? 404 : res.status === 403 ? 403 : res.status >= 500 ? 502 : 400, "silo_error");
    }
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  private async s3Request(
    method: string,
    path: string,
    opts?: { headers?: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal; allow404?: boolean },
  ): Promise<Response> {
    const res = await fetch(`${this.s3Url}${path}`, {
      method,
      headers: this.authHeaders(opts?.headers),
      body: opts?.body ?? undefined,
      signal: opts?.signal,
    });
    if (opts?.allow404 && res.status === 404) return res;
    if (!res.ok) {
      const text = await res.text();
      const msg = xmlTag(text, "Message") || xmlTag(text, "Code") || text.trim() || `silo S3 ${res.status}`;
      throw new CliError(msg, res.status === 404 ? 404 : res.status === 403 ? 403 : res.status >= 500 ? 502 : 400, "s3_error");
    }
    return res;
  }

  private async getVersioning(bucket: string, signal?: AbortSignal): Promise<VersioningState> {
    try {
      const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?versioning`, { signal, allow404: true });
      if (res.status === 404) return "Disabled";
      const status = xmlTag(await res.text(), "Status");
      if (status === "Enabled" || status === "Suspended") return status;
      return "Disabled";
    } catch {
      return "Disabled";
    }
  }

  private async getLifecycle(bucket: string, signal?: AbortSignal): Promise<LifecycleRule[]> {
    try {
      const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?lifecycle`, { signal, allow404: true });
      if (res.status === 404) return [];
      const xml = await res.text();
      return xmlBlocks(xml, "Rule").map((block) => {
        const expBlock = xmlTag(block, "Expiration") || "";
        const noncurBlock = xmlTag(block, "NoncurrentVersionExpiration") || "";
        const filterBlock = xmlTag(block, "Filter") || block;
        const days = xmlTag(expBlock, "Days");
        const ncDays = xmlTag(noncurBlock, "NoncurrentDays");
        return {
          id: xmlTag(block, "ID") || "",
          prefix: xmlTag(filterBlock, "Prefix") || "",
          status: xmlTag(block, "Status") || "Enabled",
          expiryDays: days ? Number(days) : null,
          noncurrentExpiryDays: ncDays ? Number(ncDays) : null,
          storageClass: null,
        };
      });
    } catch {
      return [];
    }
  }

  private async getCors(bucket: string, signal?: AbortSignal): Promise<CorsRule[]> {
    try {
      const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?cors`, { signal, allow404: true });
      if (res.status === 404) return [];
      const xml = await res.text();
      return xmlBlocks(xml, "CORSRule").map((block) => ({
        origins: xmlBlocks(block, "AllowedOrigin").map(xmlUnescape),
        methods: xmlBlocks(block, "AllowedMethod").map(xmlUnescape),
        headers: xmlBlocks(block, "AllowedHeader").map(xmlUnescape),
        maxAgeSeconds: xmlTag(block, "MaxAgeSeconds") ? Number(xmlTag(block, "MaxAgeSeconds")) : null,
      }));
    } catch {
      return [];
    }
  }

  private async countBucketObjects(bucket: string, signal?: AbortSignal): Promise<{ count: number; bytes: number }> {
    let count = 0;
    let bytes = 0;
    let token: string | null = null;
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({ "list-type": "2", "max-keys": "1000" });
      if (token) qs.set("continuation-token", token);
      const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?${qs.toString()}`, { signal, allow404: true });
      if (res.status === 404) break;
      const xml = await res.text();
      for (const c of xmlBlocks(xml, "Contents")) {
        count += 1;
        bytes += Number(xmlTag(c, "Size") || 0);
      }
      if (xmlTag(xml, "IsTruncated") !== "true") break;
      token = xmlTag(xml, "NextContinuationToken");
      if (!token) break;
    }
    return { count, bytes };
  }

  async listBuckets(signal?: AbortSignal): Promise<BucketSummary[]> {
    const data = await this.controlJson<{ buckets?: SiloBucketRow[] }>("GET", "/api/v1/buckets", undefined, signal);
    const rows = data?.buckets ?? [];
    const results = await Promise.all(
      rows.map(async (row) => {
        const [detail, counts, versioning] = await Promise.all([
          this.controlJson<SiloBucketRow>("GET", `/api/v1/buckets/${encodeURIComponent(row.name)}`, undefined, signal).catch(() => row),
          this.countBucketObjects(row.name, signal).catch(() => ({ count: 0, bytes: 0 })),
          this.getVersioning(row.name, signal),
        ]);
        return {
          name: row.name,
          createdAt: isoFromEpoch(detail.created_at ?? row.created_at),
          objects: counts.count,
          sizeBytes: typeof detail.used_bytes === "number" ? detail.used_bytes : counts.bytes,
          versioning,
          anonymous: (detail.public_read ?? row.public_read) ? ("download" as const) : ("none" as const),
          quotaBytes: detail.quota_bytes ?? row.quota_bytes ?? null,
        };
      }),
    );
    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getBucketConfig(bucket: string, signal?: AbortSignal): Promise<BucketConfig> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    const [detail, versioning, lifecycleRules, corsRules, counts] = await Promise.all([
      this.controlJson<SiloBucketRow>("GET", `/api/v1/buckets/${encodeURIComponent(bucket)}`, undefined, signal),
      this.getVersioning(bucket, signal),
      this.getLifecycle(bucket, signal),
      this.getCors(bucket, signal),
      this.countBucketObjects(bucket, signal).catch(() => ({ count: 0, bytes: 0 })),
    ]);
    return {
      name: bucket,
      versioning,
      anonymous: detail.public_read ? "download" : "none",
      quotaBytes: detail.quota_bytes ?? null,
      usedBytes: typeof detail.used_bytes === "number" ? detail.used_bytes : counts.bytes,
      objects: counts.count,
      encryption: "none",
      objectLockEnabled: false,
      defaultRetention: null,
      lifecycleRules,
      corsRules,
      eventRules: [],
    };
  }

  async createBucket(bucket: string, opts?: { versioning?: boolean; objectLock?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    await this.s3Request("PUT", `/${encodeURIComponent(bucket)}`, { signal });
    if (opts?.versioning) {
      await this.setVersioning(bucket, true, signal);
    }
  }

  async removeBucket(bucket: string, force?: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    if (force) {
      let token: string | null = null;
      for (let page = 0; page < 50; page++) {
        const qs = new URLSearchParams({ "list-type": "2", "max-keys": "1000" });
        if (token) qs.set("continuation-token", token);
        const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?${qs.toString()}`, { signal, allow404: true });
        if (res.status === 404) break;
        const xml = await res.text();
        for (const c of xmlBlocks(xml, "Contents")) {
          const key = xmlTag(c, "Key");
          if (key) await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}`, { signal });
        }
        if (xmlTag(xml, "IsTruncated") !== "true") break;
        token = xmlTag(xml, "NextContinuationToken");
        if (!token) break;
      }
    }
    await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}`, { signal });
  }

  async setVersioning(bucket: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    const status = enabled ? "Enabled" : "Suspended";
    const body = `<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>${status}</Status></VersioningConfiguration>`;
    await this.s3Request("PUT", `/${encodeURIComponent(bucket)}?versioning`, {
      headers: { "content-type": "application/xml" },
      body,
      signal,
    });
  }

  async setAnonymous(bucket: string, policy: AnonymousPolicy, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    if (policy === "upload") {
      throw new CliError("silo supports private (none) or public-read (download) buckets", 400);
    }
    await this.controlJson("PATCH", `/api/v1/buckets/${encodeURIComponent(bucket)}`, {
      public_read: policy === "download" || policy === "public",
    }, signal);
  }

  async setQuota(bucket: string, quota: string | null, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    if (quota && !isValidQuota(quota)) throw new CliError("invalid quota size", 400);
    await this.controlJson("PATCH", `/api/v1/buckets/${encodeURIComponent(bucket)}`, {
      quota_bytes: quota ? parseQuotaBytes(quota) : null,
    }, signal);
  }

  async addLifecycleRule(bucket: string, rule: { prefix?: string; expiryDays: number }, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    if (rule.prefix && !isValidLifecyclePrefix(rule.prefix)) throw new CliError("invalid lifecycle prefix", 400);
    if (!Number.isInteger(rule.expiryDays) || rule.expiryDays < 1 || rule.expiryDays > 36500) {
      throw new CliError("expiry days must be 1..36500", 400);
    }
    const existing = await this.getLifecycle(bucket, signal);
    const next: LifecycleRule[] = [
      ...existing,
      {
        id: `rule-${Date.now()}`,
        prefix: rule.prefix || "",
        status: "Enabled",
        expiryDays: rule.expiryDays,
        noncurrentExpiryDays: null,
        storageClass: null,
      },
    ];
    await this.putLifecycle(bucket, next, signal);
  }

  async removeLifecycleRule(bucket: string, id: string, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    const remaining = (await this.getLifecycle(bucket, signal)).filter((r) => r.id !== id);
    if (remaining.length === 0) {
      await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}?lifecycle`, { signal, allow404: true });
    } else {
      await this.putLifecycle(bucket, remaining, signal);
    }
  }

  private async putLifecycle(bucket: string, rules: LifecycleRule[], signal?: AbortSignal): Promise<void> {
    const items = rules
      .map(
        (r) =>
          `<Rule><ID>${xmlEscape(r.id)}</ID><Filter><Prefix>${xmlEscape(r.prefix)}</Prefix></Filter>` +
          `<Status>${xmlEscape(r.status || "Enabled")}</Status>` +
          (r.expiryDays ? `<Expiration><Days>${r.expiryDays}</Days></Expiration>` : "") +
          `</Rule>`,
      )
      .join("");
    const body = `<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${items}</LifecycleConfiguration>`;
    await this.s3Request("PUT", `/${encodeURIComponent(bucket)}?lifecycle`, {
      headers: { "content-type": "application/xml" },
      body,
      signal,
    });
  }

  async listObjects(bucket: string, prefix = "", opts?: { versions?: boolean }, signal?: AbortSignal): Promise<ObjectEntry[]> {
    if (!isValidBucket(bucket)) throw new CliError("invalid bucket name", 400);
    if (!isValidPrefix(prefix)) throw new CliError("invalid prefix", 400);
    const qs = new URLSearchParams();
    if (opts?.versions) {
      qs.set("versions", "");
    } else {
      qs.set("list-type", "2");
      qs.set("delimiter", "/");
    }
    if (prefix) qs.set("prefix", prefix);
    const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?${qs.toString()}`, { signal });
    const xml = await res.text();
    const out: ObjectEntry[] = [];

    for (const cp of xmlBlocks(xml, "CommonPrefixes")) {
      const p = xmlTag(cp, "Prefix");
      if (!p || p === prefix) continue;
      const trimmed = p.endsWith("/") ? p.slice(0, -1) : p;
      const name = `${trimmed.slice(prefix.length)}/`;
      out.push({ key: p, name, isDir: true, sizeBytes: 0, lastModified: null, etag: null, versionId: null, isLatest: true });
    }

    const tag = opts?.versions ? "Version" : "Contents";
    for (const c of xmlBlocks(xml, tag)) {
      const key = xmlTag(c, "Key");
      if (!key || key === prefix) continue;
      const name = key.startsWith(prefix) ? key.slice(prefix.length) : key;
      out.push({
        key,
        name,
        isDir: false,
        sizeBytes: Number(xmlTag(c, "Size") || 0),
        lastModified: xmlTag(c, "LastModified"),
        etag: xmlTag(c, "ETag")?.replaceAll('"', "") ?? null,
        versionId: xmlTag(c, "VersionId"),
        isLatest: xmlTag(c, "IsLatest") !== "false",
      });
    }
    return out;
  }

  async statObject(bucket: string, key: string, signal?: AbortSignal): Promise<ObjectStat> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("invalid bucket or key", 400);
    const [headRes, tagRes] = await Promise.all([
      this.s3Request("HEAD", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}`, { signal }),
      this.s3Request("GET", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}?tagging`, { signal, allow404: true }).catch(() => null),
    ]);
    const metadata: Record<string, string> = {};
    headRes.headers.forEach((v, k) => {
      if (k.startsWith("x-amz-meta-")) metadata[k.slice("x-amz-meta-".length)] = v;
    });
    const tags: Record<string, string> = {};
    if (tagRes && tagRes.ok) {
      const xml = await tagRes.text();
      for (const block of xmlBlocks(xml, "Tag")) {
        const k = xmlTag(block, "Key");
        const v = xmlTag(block, "Value") ?? "";
        if (k) tags[k] = v;
      }
    }
    return {
      bucket,
      key,
      sizeBytes: Number(headRes.headers.get("content-length") || 0),
      contentType: headRes.headers.get("content-type") || "application/octet-stream",
      etag: headRes.headers.get("etag")?.replaceAll('"', "") ?? null,
      lastModified: headRes.headers.get("last-modified"),
      versionId: headRes.headers.get("x-amz-version-id"),
      metadata,
      tags,
    };
  }

  downloadObject(bucket: string, key: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("invalid bucket or key", 400);
    const self = this;
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const res = await self.s3Request("GET", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}`, { signal });
          if (!res.body) {
            controller.close();
            return;
          }
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) controller.enqueue(value);
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
  }

  async uploadObject(bucket: string, key: string, body: ReadableStream<Uint8Array> | Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("invalid bucket or key", 400);
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
    await this.s3Request("PUT", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}`, {
      headers: { "content-length": String(bytes.byteLength) },
      body: bytes,
      signal,
    });
  }

  async copyObject(srcBucket: string, srcKey: string, dstBucket: string, dstKey: string, move?: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(srcBucket) || !isValidBucket(dstBucket) || !isValidKey(srcKey) || !isValidKey(dstKey)) {
      throw new CliError("invalid source or destination", 400);
    }
    await this.s3Request("PUT", `/${encodeURIComponent(dstBucket)}/${encodeS3Key(dstKey)}`, {
      headers: { "x-amz-copy-source": `/${encodeURIComponent(srcBucket)}/${encodeS3Key(srcKey)}` },
      signal,
    });
    if (move && (srcBucket !== dstBucket || srcKey !== dstKey)) {
      await this.s3Request("DELETE", `/${encodeURIComponent(srcBucket)}/${encodeS3Key(srcKey)}`, { signal });
    }
  }

  async removeObject(bucket: string, key: string, recursive?: boolean, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("invalid bucket or key", 400);
    if (recursive) {
      let token: string | null = null;
      for (let page = 0; page < 50; page++) {
        const qs = new URLSearchParams({ "list-type": "2", prefix: key, "max-keys": "1000" });
        if (token) qs.set("continuation-token", token);
        const res = await this.s3Request("GET", `/${encodeURIComponent(bucket)}?${qs.toString()}`, { signal, allow404: true });
        if (res.status === 404) break;
        const xml = await res.text();
        for (const c of xmlBlocks(xml, "Contents")) {
          const k = xmlTag(c, "Key");
          if (k) await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}/${encodeS3Key(k)}`, { signal });
        }
        if (xmlTag(xml, "IsTruncated") !== "true") break;
        token = xmlTag(xml, "NextContinuationToken");
        if (!token) break;
      }
      return;
    }
    await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}`, { signal });
  }

  async setObjectTags(bucket: string, key: string, tags: Record<string, string>, signal?: AbortSignal): Promise<void> {
    if (!isValidBucket(bucket) || !isValidKey(key)) throw new CliError("invalid bucket or key", 400);
    const entries = Object.entries(tags);
    for (const [k, v] of entries) {
      if (!isValidTagKey(k) || !isValidTagValue(v)) throw new CliError("invalid tag key or value", 400);
    }
    if (entries.length === 0) {
      await this.s3Request("DELETE", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}?tagging`, { signal, allow404: true });
      return;
    }
    const items = entries.map(([k, v]) => `<Tag><Key>${xmlEscape(k)}</Key><Value>${xmlEscape(v)}</Value></Tag>`).join("");
    const body = `<Tagging xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><TagSet>${items}</TagSet></Tagging>`;
    await this.s3Request("PUT", `/${encodeURIComponent(bucket)}/${encodeS3Key(key)}?tagging`, {
      headers: { "content-type": "application/xml" },
      body,
      signal,
    });
  }

  async shareObject(
    bucket: string,
    key: string,
    expire: string,
    opts?: { upload?: boolean; contentType?: string },
    signal?: AbortSignal,
  ): Promise<ShareLink> {
    if (!isValidBucket(bucket) || !isValidKey(key) || !isValidExpire(expire)) {
      throw new CliError("invalid share parameters", 400);
    }
    const ttl = Math.max(60, Math.min(43200, parseExpireSeconds(expire)));
    const creds = await this.controlJson<{
      access_key_id: string;
      secret_access_key: string;
      session_token?: string;
      region?: string;
    }>("POST", "/api/v1/auth/s3-credentials", { ttl_seconds: ttl }, signal);
    const method: "GET" | "PUT" = opts?.upload ? "PUT" : "GET";
    const url = presignS3Url({
      publicUrl: this.publicUrl,
      method,
      bucket,
      key,
      region: creds.region || this.region,
      accessKeyId: creds.access_key_id,
      secretAccessKey: creds.secret_access_key,
      sessionToken: creds.session_token,
      expiresSec: ttl,
    });
    return { url, expires: expire, method };
  }

  async clusterInfo(signal?: AbortSignal): Promise<ClusterInfo> {
    const start = performance.now();
    let ready = false;
    try {
      const res = await fetch(`${this.controlUrl}/readyz`, { signal });
      ready = res.ok;
    } catch {
      ready = false;
    }
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;
    const buckets = await this.listBuckets(signal).catch(() => [] as BucketSummary[]);
    const usedBytes = buckets.reduce((s, b) => s + (b.sizeBytes ?? 0), 0);
    const objects = buckets.reduce((s, b) => s + (b.objects ?? 0), 0);
    return {
      mode: "fs",
      status: ready ? "online" : "degraded",
      version: "silo",
      region: this.region,
      latencyMs,
      serversOnline: ready ? 1 : 0,
      serversOffline: ready ? 0 : 1,
      drivesOnline: ready ? 1 : 0,
      drivesOffline: ready ? 0 : 1,
      usedBytes,
      totalBytes: 0,
      buckets: buckets.length,
      objects,
      servers: [
        {
          endpoint: new URL(this.s3Url).host,
          state: ready ? "online" : "offline",
          uptime: "—",
          version: "silo",
          drivesOnline: ready ? 1 : 0,
          drivesOffline: ready ? 0 : 1,
        },
      ],
      disks: [
        {
          endpoint: new URL(this.s3Url).host,
          path: "/srv/s3",
          state: ready ? "ok" : "offline",
          usedBytes,
          totalBytes: 0,
        },
      ],
      pools: [],
      scanner: null,
      heal: null,
      idpProviders: [{ name: "gate", type: "openid", enabled: true, endpoint: this.idpEndpoint }],
    };
  }

  async startHeal(): Promise<void> {
    throw new CliError("Heal is managed via `silo admin heal` (ecstore mode only)", 501, "unavailable");
  }

  async stopHeal(): Promise<void> {
    throw new CliError("Heal is managed via `silo admin heal` (ecstore mode only)", 501, "unavailable");
  }

  async listAccessUsers(): Promise<AccessUser[]> {
    return [];
  }
  async addAccessUser(): Promise<void> {
    throw new CliError("Users are managed on gate.bresilla.com; mint S3 access keys below", 501, "unavailable");
  }
  async setAccessUserStatus(): Promise<void> {
    throw new CliError("Users are managed on gate.bresilla.com", 501, "unavailable");
  }
  async removeAccessUser(): Promise<void> {
    throw new CliError("Users are managed on gate.bresilla.com", 501, "unavailable");
  }
  async attachPolicy(): Promise<void> {
    throw new CliError("Policies are managed on gate.bresilla.com", 501, "unavailable");
  }
  async detachPolicy(): Promise<void> {
    throw new CliError("Policies are managed on gate.bresilla.com", 501, "unavailable");
  }
  async listPolicies(): Promise<AccessPolicy[]> {
    return [];
  }
  async getPolicy(): Promise<PolicyDocument> {
    throw new CliError("Policies are managed on gate.bresilla.com", 404, "not_found");
  }
  async createPolicy(): Promise<void> {
    throw new CliError("Policies are managed on gate.bresilla.com", 501, "unavailable");
  }
  async removePolicy(): Promise<void> {
    throw new CliError("Policies are managed on gate.bresilla.com", 501, "unavailable");
  }
  async listGroups(): Promise<AccessGroup[]> {
    return [];
  }
  async addGroup(): Promise<void> {
    throw new CliError("Groups are managed on gate.bresilla.com", 501, "unavailable");
  }
  async setGroupStatus(): Promise<void> {
    throw new CliError("Groups are managed on gate.bresilla.com", 501, "unavailable");
  }
  async removeGroup(): Promise<void> {
    throw new CliError("Groups are managed on gate.bresilla.com", 501, "unavailable");
  }
  async addGroupMembers(): Promise<void> {
    throw new CliError("Groups are managed on gate.bresilla.com", 501, "unavailable");
  }
  async removeGroupMembers(): Promise<void> {
    throw new CliError("Groups are managed on gate.bresilla.com", 501, "unavailable");
  }

  async listAccessKeys(signal?: AbortSignal): Promise<AccessKeyEntry[]> {
    const data = await this.controlJson<{ keys?: SiloKeyRow[] }>("GET", "/api/v1/keys?all=true", undefined, signal);
    return (data?.keys ?? [])
      .filter((k) => !k.revoked_at && !k.is_ephemeral)
      .map((k) => ({
        accessKey: k.access_key_id,
        parentUser: k.subject || "admin",
        kind: "silo",
        name: k.name || k.access_key_id,
        description: "",
        status: k.revoked_at ? "disabled" : "enabled",
        expiration: isoFromEpoch(k.expires_at),
      }));
  }

  async createAccessKey(
    opts: { accessKey?: string; secretKey?: string; name?: string; description?: string; expiry?: string },
    signal?: AbortSignal,
  ): Promise<CreatedAccessKey> {
    const body: Record<string, unknown> = {
      name: (opts.name || opts.description || "ui-key").trim().slice(0, 128),
    };
    if (opts.expiry && isValidExpire(opts.expiry)) {
      body.ttl_seconds = parseExpireSeconds(opts.expiry);
    }
    const res = await this.controlJson<{
      access_key_id: string;
      secret_access_key: string;
      name?: string;
      expires_at?: number | null;
    }>("POST", "/api/v1/keys", body, signal);
    return {
      accessKey: res.access_key_id,
      secretKey: res.secret_access_key,
      name: res.name || String(body.name),
      expiration: isoFromEpoch(res.expires_at),
    };
  }

  async removeAccessKey(accessKey: string, signal?: AbortSignal): Promise<void> {
    await this.controlJson("DELETE", `/api/v1/keys/${encodeURIComponent(accessKey)}`, undefined, signal);
  }
}
