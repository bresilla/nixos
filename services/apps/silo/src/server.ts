import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  DEFAULT_PORT,
  hasRole,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  sanitizeDispositionFilename,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import type { StorageBackend } from "./backend";
import { FixtureStorageBackend, McCliBackend, RcCliBackend } from "./backend";
import { SiloBackend } from "./silo-backend";
import type { AnonymousPolicy } from "./types";
import { isValidBucket, isValidExpire, isValidIamName, isValidKey, isValidPrefix } from "./types";
import {
  layout,
  renderAccessPage,
  renderBucketPage,
  renderBucketSettingsPage,
  renderBucketsPage,
  renderClusterPage,
  renderObjectPage,
  renderPolicyDetailPage,
} from "./views";

const ADMINS_ONLY = "only storage admins on gate.bresilla.com may do that";
const WRITERS_ONLY = "readwrite or admin permission required";

export interface StorageAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: StorageBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function redirect(to: string, flash = ""): Response {
  const safeTo = safeRedirectPath(to, "/");
  const sep = safeTo.includes("?") ? "&" : "?";
  const location = flash ? `${safeTo}${sep}m=${encodeURIComponent(flash)}` : safeTo;
  return new Response(null, { status: 303, headers: { location } });
}

function isPreviewableText(contentType: string, key: string): boolean {
  if (contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml") || contentType.includes("yaml")) {
    return true;
  }
  return /\.(txt|md|json|yaml|yml|toml|nix|lua|ts|js|py|rs|sh|log|csv|ini)$/i.test(key);
}

function isPreviewableImage(contentType: string, key: string): boolean {
  return contentType.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(key);
}

function inferRawContentType(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

async function buildPreview(backend: StorageBackend, bucket: string, key: string, contentType: string, sizeBytes: number, signal?: AbortSignal) {
  const encKey = key.split("/").map(encodeURIComponent).join("/");
  if (isPreviewableImage(contentType, key)) {
    return { kind: "image" as const, src: `/-/buckets/${encodeURIComponent(bucket)}/raw/${encKey}` };
  }
  if (isPreviewableText(contentType, key) && sizeBytes <= 256 * 1024) {
    const text = await new Response(backend.downloadObject(bucket, key, signal)).text();
    return { kind: "text" as const, text: text.slice(0, 65_536) };
  }
  return null;
}

async function loadAccessSnapshot(backend: StorageBackend, signal?: AbortSignal) {
  const warnings: string[] = [];
  const capture = <T>(label: string, fallback: T) => (err: unknown): T => {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`${label}: ${msg}`);
    return fallback;
  };
  const [users, policies, groups, keys] = await Promise.all([
    backend.listAccessUsers(signal).catch(capture("users", [])),
    backend.listPolicies(signal).catch(capture("policies", [])),
    backend.listGroups(signal).catch(capture("groups", [])),
    backend.listAccessKeys(signal).catch(capture("access keys", [])),
  ]);
  return { users, policies, groups, keys, warning: warnings.length ? warnings.join(" · ") : null };
}

/* Creates the HTTP handler for the standalone storage.bresilla.com web app. */
export function createStorageApp(deps: StorageAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("storage-ui");

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "silo_admin") || isAdmin(identity, "s3_admin") || isAdmin(identity, "consoleAdmin");
      const canWrite = admin || hasRole(identity, "readwrite") || hasRole(identity, "s3_users");
      const canRead = Boolean(identity.user) && (admin || canWrite || hasRole(identity, "readonly") || hasRole(identity, "s3_users"));
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("m") || "";
      const path = url.pathname;
      const parts = path
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .filter(Boolean)
        .map((p) => safeDecodeSegment(p));

      const replyPage = (html: string, status = 200): Response => {
        const state = identity.user ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
        return secureHtmlResponse(csrf.injectForms(html, state.token), status, state.setCookie);
      };

      const forbiddenPage = (msg = ADMINS_ONLY): Response =>
        secureHtmlResponse(
          layout(deps.assets, {
            title: "forbidden",
            body: `<div class="card empty">${msg}</div>`,
            user: identity.user,
            isAdmin: admin,
            here: path,
          }),
          403,
        );

      if (req.method === "GET") {
        if (path === "/healthz") return new Response("ok", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        if (path === "/favicon.svg") return new Response(deps.assets.logo, { status: 200, headers: { "content-type": "image/svg+xml" } });
        if (!identity.user || !canRead) {
          if (path.startsWith("/-/api/")) return jsonResponse({ error: "storage access required" }, 403);
          return forbiddenPage("storage access requires a signed-in storage role");
        }
      }

      /* JSON API endpoints */
      if (req.method === "GET" && path === "/-/api/buckets") {
        return jsonResponse(await deps.backend.listBuckets(req.signal));
      }
      if (req.method === "GET" && path === "/-/api/objects") {
        const bucket = url.searchParams.get("bucket") || "";
        const prefix = url.searchParams.get("prefix") || "";
        const versions = url.searchParams.get("versions") === "1";
        return jsonResponse(await deps.backend.listObjects(bucket, prefix, { versions }, req.signal));
      }
      if (req.method === "GET" && path === "/-/api/cluster") {
        if (!admin) return jsonResponse({ error: ADMINS_ONLY }, 403);
        return jsonResponse(await deps.backend.clusterInfo(req.signal));
      }

      /* GET HTML & stream routes */
      if (req.method === "GET") {
        if (parts.length === 0) {
          const buckets = await deps.backend.listBuckets(req.signal);
          const q = url.searchParams.get("q") || "";
          return replyPage(
            renderBucketsPage(deps.assets, buckets, q, {
              user: identity.user,
              isAdmin: admin,
              canWrite,
              here: path + url.search,
              flash,
              origin: deps.origin,
            }),
          );
        }

        if (parts[0] === "-" && parts[1] === "cluster") {
          if (!admin) return identity.user ? redirect("/", ADMINS_ONLY) : redirect(`/oauth2/start?rd=${encodeURIComponent(path)}`);
          const tab =
            parts[2] === "servers"
              ? "servers"
              : parts[2] === "disks"
                ? "disks"
                : parts[2] === "ops"
                  ? "ops"
                  : "overview";
          const info = await deps.backend.clusterInfo(req.signal);
          return replyPage(renderClusterPage(deps.assets, info, tab, { user: identity.user, isAdmin: admin, here: path, flash }));
        }

        if (parts[0] === "-" && parts[1] === "access") {
          if (!admin) return identity.user ? redirect("/", ADMINS_ONLY) : redirect(`/oauth2/start?rd=${encodeURIComponent(path)}`);
          if (parts[2] === "policies" && parts.length === 4) {
            const name = parts[3];
            if (!isValidIamName(name)) return jsonResponse({ error: "invalid policy name" }, 400);
            const doc = await deps.backend.getPolicy(name, req.signal);
            return replyPage(renderPolicyDetailPage(deps.assets, doc, { user: identity.user, isAdmin: admin, here: path, flash }));
          }
          const tab = parts[2] === "policies" ? "policies" : parts[2] === "groups" ? "groups" : parts[2] === "keys" ? "keys" : "users";
          const snapshot = await loadAccessSnapshot(deps.backend, req.signal);
          return replyPage(renderAccessPage(deps.assets, tab, snapshot, { user: identity.user, isAdmin: admin, here: path, flash }));
        }

        if (parts[0] === "-" && parts[1] === "buckets" && parts.length >= 3) {
          const bucket = parts[2];
          if (!isValidBucket(bucket)) return jsonResponse({ error: "invalid bucket name" }, 400);

          if (parts.length === 3) {
            const prefix = url.searchParams.get("prefix") || "";
            const versions = url.searchParams.get("versions") === "1";
            const query = url.searchParams.get("q") || "";
            if (!isValidPrefix(prefix)) return jsonResponse({ error: "invalid prefix" }, 400);
            const entries = await deps.backend.listObjects(bucket, prefix, { versions }, req.signal);
            return replyPage(
              renderBucketPage(deps.assets, bucket, prefix, entries, { versions, query }, { user: identity.user, isAdmin: admin, canWrite, here: path + url.search, flash }),
            );
          }

          if (parts.length === 4 && parts[3] === "settings") {
            if (!admin) return forbiddenPage();
            const cfg = await deps.backend.getBucketConfig(bucket, req.signal);
            return replyPage(renderBucketSettingsPage(deps.assets, cfg, { user: identity.user, isAdmin: admin, here: path, flash }));
          }

          if (parts.length >= 5 && parts[3] === "object") {
            const key = parts.slice(4).join("/");
            const stat = await deps.backend.statObject(bucket, key, req.signal);
            const preview = await buildPreview(deps.backend, bucket, key, stat.contentType, stat.sizeBytes, req.signal);
            return replyPage(renderObjectPage(deps.assets, stat, preview, null, { user: identity.user, isAdmin: admin, canWrite, here: path, flash }));
          }

          if (parts.length >= 5 && (parts[3] === "download" || parts[3] === "raw")) {
            const key = parts.slice(4).join("/");
            if (!isValidKey(key)) return jsonResponse({ error: "invalid object key" }, 400);
            const filename = sanitizeDispositionFilename(key, "download");
            const stream = deps.backend.downloadObject(bucket, key, req.signal);
            const isRaw = parts[3] === "raw";
            return new Response(stream, {
              status: 200,
              headers: {
                "content-type": isRaw ? inferRawContentType(key) : "application/octet-stream",
                "content-disposition": `${isRaw ? "inline" : "attachment"}; filename="${filename}"`,
                "content-security-policy": "sandbox; default-src 'none'; img-src 'self'",
                "cache-control": "no-store",
              },
            });
          }
        }
      }

      /* POST mutations — same-origin + permission + HMAC CSRF */
      if (req.method === "POST") {
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_origin_rejected" });
          return secureHtmlResponse(
            layout(deps.assets, { title: "refused", body: '<div class="card empty">cross-site request refused</div>', user: null, isAdmin: false, here: path }),
            403,
          );
        }
        if (!canWrite) {
          audit({ action: "post", path, actor: identity.user, outcome: "denied" });
          return redirect("/", WRITERS_ONLY);
        }

        const contentType = req.headers.get("content-type") || "";

        if (parts[0] === "-" && parts[1] === "buckets" && parts.length === 4 && parts[3] === "upload" && contentType.includes("multipart/form-data")) {
          const bucket = parts[2];
          const formData = await req.formData();
          const token = String(formData.get("csrf") || "");
          if (!csrf.verify(req, identity.user, token, secure)) {
            audit({ action: "object.upload", resource: bucket, actor: identity.user, outcome: "csrf_token_rejected" });
            return secureHtmlResponse(
              layout(deps.assets, { title: "refused", body: '<div class="card empty">reload this page and try again</div>', user: identity.user, isAdmin: admin, here: path }),
              403,
            );
          }
          const file = formData.get("file");
          const prefix = String(formData.get("prefix") || "").trim();
          const keyOverride = String(formData.get("key") || "").trim();
          if (!(file instanceof File)) return redirect(`/-/buckets/${encodeURIComponent(bucket)}`, "choose a file to upload");
          const rawName = keyOverride || file.name;
          const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
          const key = normPrefix ? `${normPrefix}${rawName}` : rawName;
          await deps.backend.uploadObject(bucket, key, file.stream(), req.signal);
          audit({ action: "object.upload", resource: `${bucket}/${key}`, bytes: file.size, actor: identity.user, outcome: "ok" });
          const dest = prefix ? `/-/buckets/${encodeURIComponent(bucket)}?prefix=${encodeURIComponent(prefix)}` : `/-/buckets/${encodeURIComponent(bucket)}`;
          return redirect(dest, `uploaded ${key}`);
        }

        const params = new URLSearchParams(await readBoundedText(req, 65_536));
        const form: Record<string, string> = {};
        for (const [k, v] of params.entries()) form[k] = v;

        if (!csrf.verify(req, identity.user, form.csrf || "", secure)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_token_rejected" });
          return secureHtmlResponse(
            layout(deps.assets, { title: "refused", body: '<div class="card empty">reload this page and try again</div>', user: identity.user, isAdmin: admin, here: path }),
            403,
          );
        }

        if (path === "/-/buckets/create") {
          if (!admin) {
            audit({ action: "bucket.create", actor: identity.user, outcome: "denied" });
            return forbiddenPage();
          }
          const bucket = (form.bucket || "").trim();
          await deps.backend.createBucket(bucket, { versioning: form.versioning === "on", objectLock: form.object_lock === "on" }, req.signal);
          audit({ action: "bucket.create", resource: bucket, actor: identity.user, outcome: "ok" });
          return redirect(`/-/buckets/${encodeURIComponent(bucket)}`, `created bucket ${bucket}`);
        }

        /* Cluster heal controls */
        if (parts[0] === "-" && parts[1] === "cluster" && parts[2] === "heal" && parts.length === 4) {
          if (!admin) return redirect("/", ADMINS_ONLY);
          if (parts[3] === "start") {
            const scanMode = form.scan_mode === "deep" ? "deep" : "normal";
            await deps.backend.startHeal({ scanMode }, req.signal);
            audit({ action: "cluster.heal_start", scanMode, actor: identity.user, outcome: "ok" });
            return redirect("/-/cluster/ops", `started ${scanMode} heal`);
          }
          if (parts[3] === "stop") {
            await deps.backend.stopHeal(req.signal);
            audit({ action: "cluster.heal_stop", actor: identity.user, outcome: "ok" });
            return redirect("/-/cluster/ops", "stopped heal");
          }
        }

        /* Access & IAM mutations */
        if (parts[0] === "-" && parts[1] === "access") {
          if (!admin) return redirect("/", ADMINS_ONLY);

          if (parts[2] === "users" && parts.length === 4) {
            const action = parts[3];
            const accessKey = (form.access_key || "").trim();
            if (action === "add") {
              await deps.backend.addAccessUser(accessKey, form.secret_key || "", req.signal);
              audit({ action: "iam.user_add", resource: accessKey, actor: identity.user, outcome: "ok" });
              return redirect("/-/access", `created user ${accessKey}`);
            }
            if (action === "toggle") {
              await deps.backend.setAccessUserStatus(accessKey, form.enabled === "on", req.signal);
              audit({ action: "iam.user_toggle", resource: accessKey, actor: identity.user, outcome: "ok" });
              return redirect("/-/access", `updated user ${accessKey}`);
            }
            if (action === "remove") {
              await deps.backend.removeAccessUser(accessKey, req.signal);
              audit({ action: "iam.user_remove", resource: accessKey, actor: identity.user, outcome: "ok" });
              return redirect("/-/access", `removed user ${accessKey}`);
            }
          }

          if (parts[2] === "keys" && parts.length === 4) {
            if (parts[3] === "create") {
              const created = await deps.backend.createAccessKey(
                {
                  accessKey: form.access_key,
                  secretKey: form.secret_key,
                  name: form.name,
                  description: form.description,
                  expiry: form.expiry,
                },
                req.signal,
              );
              audit({ action: "iam.key_create", resource: created.accessKey, actor: identity.user, outcome: "ok" });
              const snapshot = await loadAccessSnapshot(deps.backend, req.signal);
              return replyPage(
                renderAccessPage(deps.assets, "keys", { ...snapshot, createdKey: created }, {
                  user: identity.user,
                  isAdmin: admin,
                  here: "/-/access/keys",
                  flash: `created access key ${created.accessKey}`,
                }),
              );
            }
            if (parts[3] === "remove") {
              const accessKey = (form.access_key || "").trim();
              await deps.backend.removeAccessKey(accessKey, req.signal);
              audit({ action: "iam.key_remove", resource: accessKey, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/keys", `removed access key ${accessKey}`);
            }
          }

          if (parts[2] === "groups") {
            const name = (form.name || "").trim();
            if (parts.length === 4 && parts[3] === "add") {
              const members = (form.members || "")
                .split(",")
                .map((m) => m.trim())
                .filter(Boolean);
              await deps.backend.addGroup(name, members, req.signal);
              audit({ action: "iam.group_add", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/groups", `created group ${name}`);
            }
            if (parts.length === 4 && parts[3] === "toggle") {
              await deps.backend.setGroupStatus(name, form.enabled === "on", req.signal);
              audit({ action: "iam.group_toggle", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/groups", `updated group ${name}`);
            }
            if (parts.length === 4 && parts[3] === "remove") {
              await deps.backend.removeGroup(name, req.signal);
              audit({ action: "iam.group_remove", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/groups", `removed group ${name}`);
            }
            if (parts.length === 5 && parts[3] === "members") {
              const members = (form.members || "")
                .split(",")
                .map((m) => m.trim())
                .filter(Boolean);
              if (parts[4] === "add") {
                await deps.backend.addGroupMembers(name, members, req.signal);
                audit({ action: "iam.group_members_add", resource: name, actor: identity.user, outcome: "ok" });
                return redirect("/-/access/groups", `added members to ${name}`);
              }
              if (parts[4] === "remove") {
                await deps.backend.removeGroupMembers(name, members, req.signal);
                audit({ action: "iam.group_members_remove", resource: name, actor: identity.user, outcome: "ok" });
                return redirect("/-/access/groups", `removed members from ${name}`);
              }
            }
          }

          if (parts[2] === "policies" && parts.length === 4) {
            const action = parts[3];
            if (action === "create") {
              const name = (form.name || "").trim();
              await deps.backend.createPolicy(name, form.document || "", req.signal);
              audit({ action: "iam.policy_create", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/policies", `created policy ${name}`);
            }
            if (action === "remove") {
              const name = (form.name || "").trim();
              await deps.backend.removePolicy(name, req.signal);
              audit({ action: "iam.policy_remove", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/access/policies", `removed policy ${name}`);
            }
            if (action === "attach" || action === "detach") {
              const policy = (form.policy || "").trim();
              const user = (form.user || "").trim() || undefined;
              const group = (form.group || "").trim() || undefined;
              if (action === "attach") {
                await deps.backend.attachPolicy(policy, { user, group }, req.signal);
              } else {
                await deps.backend.detachPolicy(policy, { user, group }, req.signal);
              }
              audit({ action: `iam.policy_${action}`, resource: `${policy}:${user || group || ""}`, actor: identity.user, outcome: "ok" });
              return redirect(group ? "/-/access/groups" : "/-/access", `${action}ed policy ${policy}`);
            }
          }
        }

        if (parts[0] === "-" && parts[1] === "buckets" && parts.length >= 4) {
          const bucket = parts[2];
          const base = `/-/buckets/${encodeURIComponent(bucket)}`;
          if (parts.length === 4 && parts[3] === "folder") {
            const prefix = (form.prefix || "").trim();
            const folder = (form.folder || "").trim().replace(/^\/+|\/+$/g, "");
            if (!folder) return redirect(base, "folder name required");
            const normPrefix = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
            const key = `${normPrefix}${folder}/.keep`;
            await deps.backend.uploadObject(bucket, key, new Uint8Array(0), req.signal);
            audit({ action: "folder.create", resource: `${bucket}/${key}`, actor: identity.user, outcome: "ok" });
            return redirect(prefix ? `${base}?prefix=${encodeURIComponent(prefix)}` : base, `created folder ${folder}/`);
          }
          if (parts.length === 4 && parts[3] === "versioning") {
            if (!admin) {
              audit({ action: "bucket.versioning", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            await deps.backend.setVersioning(bucket, form.enabled === "on", req.signal);
            audit({ action: "bucket.versioning", resource: bucket, enabled: form.enabled === "on", actor: identity.user, outcome: "ok" });
            return redirect(`${base}/settings`, "versioning updated");
          }
          if (parts.length === 4 && parts[3] === "anonymous") {
            if (!admin) {
              audit({ action: "bucket.anonymous", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            const p = (form.policy || "none").trim();
            const policy: AnonymousPolicy = p === "download" || p === "upload" || p === "public" ? p : "none";
            await deps.backend.setAnonymous(bucket, policy, req.signal);
            audit({ action: "bucket.anonymous", resource: bucket, policy, actor: identity.user, outcome: "ok" });
            return redirect(`${base}/settings`, `anonymous policy set to ${policy}`);
          }
          if (parts.length === 4 && parts[3] === "quota") {
            if (!admin) {
              audit({ action: "bucket.quota", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            const quota = (form.quota || "").trim() || null;
            await deps.backend.setQuota(bucket, quota, req.signal);
            audit({ action: "bucket.quota", resource: bucket, quota, actor: identity.user, outcome: "ok" });
            return redirect(`${base}/settings`, quota ? `quota set to ${quota}` : "quota cleared");
          }
          if (parts.length === 5 && parts[3] === "lifecycle") {
            if (!admin) {
              audit({ action: "bucket.lifecycle", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            if (parts[4] === "add") {
              const expiryDays = Number(form.expiry_days || "0");
              const prefix = (form.prefix || "").trim() || undefined;
              await deps.backend.addLifecycleRule(bucket, { prefix, expiryDays }, req.signal);
              audit({ action: "bucket.lifecycle_add", resource: bucket, prefix, expiryDays, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, `added lifecycle rule (${expiryDays}d)`);
            }
            if (parts[4] === "remove") {
              const id = (form.id || "").trim();
              await deps.backend.removeLifecycleRule(bucket, id, req.signal);
              audit({ action: "bucket.lifecycle_remove", resource: `${bucket}/${id}`, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, `removed lifecycle rule ${id}`);
            }
          }
          if (parts.length === 4 && parts[3] === "remove") {
            if (!admin) {
              audit({ action: "bucket.remove", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            await deps.backend.removeBucket(bucket, form.force === "on", req.signal);
            audit({ action: "bucket.remove", resource: bucket, actor: identity.user, outcome: "ok" });
            return redirect("/", `removed bucket ${bucket}`);
          }
          if (parts.length === 4 && parts[3] === "delete") {
            const key = (form.key || "").trim();
            const prefix = (form.prefix || "").trim();
            await deps.backend.removeObject(bucket, key, form.recursive === "1", req.signal);
            audit({ action: "object.delete", resource: `${bucket}/${key}`, actor: identity.user, outcome: "ok" });
            return redirect(prefix ? `${base}?prefix=${encodeURIComponent(prefix)}` : base, `deleted ${key}`);
          }
          if (parts.length >= 5 && parts[3] === "tags") {
            const key = parts.slice(4).join("/");
            const tags: Record<string, string> = {};
            for (const line of (form.tags || "").split(/\r?\n/)) {
              const idx = line.indexOf("=");
              if (idx > 0) tags[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
            }
            await deps.backend.setObjectTags(bucket, key, tags, req.signal);
            audit({ action: "object.tags", resource: `${bucket}/${key}`, actor: identity.user, outcome: "ok" });
            return redirect(`${base}/object/${key.split("/").map(encodeURIComponent).join("/")}`, "tags saved");
          }
          if (parts.length >= 5 && parts[3] === "copy") {
            const key = parts.slice(4).join("/");
            const dstBucket = (form.dest_bucket || bucket).trim();
            const dstKey = (form.dest_key || "").trim();
            const move = form.move === "on";
            await deps.backend.copyObject(bucket, key, dstBucket, dstKey, move, req.signal);
            audit({ action: move ? "object.move" : "object.copy", from: `${bucket}/${key}`, to: `${dstBucket}/${dstKey}`, actor: identity.user, outcome: "ok" });
            return redirect(`/-/buckets/${encodeURIComponent(dstBucket)}/object/${dstKey.split("/").map(encodeURIComponent).join("/")}`, move ? `moved to ${dstKey}` : `copied to ${dstKey}`);
          }
          if (parts.length >= 5 && parts[3] === "share") {
            if (!admin) {
              audit({ action: "object.share", resource: bucket, actor: identity.user, outcome: "denied" });
              return forbiddenPage();
            }
            const key = parts.slice(4).join("/");
            const expire = (form.expire || "1h").trim();
            const upload = form.mode === "upload";
            if (!isValidExpire(expire)) {
              return redirect(`${base}/object/${key.split("/").map(encodeURIComponent).join("/")}`, "invalid expiry");
            }
            const [stat, link] = await Promise.all([
              deps.backend.statObject(bucket, key, req.signal),
              deps.backend.shareObject(bucket, key, expire, { upload }, req.signal),
            ]);
            const preview = await buildPreview(deps.backend, bucket, key, stat.contentType, stat.sizeBytes, req.signal);
            audit({ action: "object.share", resource: `${bucket}/${key}`, expire, upload, actor: identity.user, outcome: "ok" });
            return replyPage(
              renderObjectPage(deps.assets, stat, preview, link, {
                user: identity.user,
                isAdmin: admin,
                canWrite,
                here: path,
                flash: `${upload ? "upload" : "download"} link valid for ${expire}`,
              }),
            );
          }
        }
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("storage", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: StorageBackend =
    config.mode === "live"
      ? process.env.SILO_S3_URL || process.env.SILO_CONTROL_URL
        ? new SiloBackend({
            s3Url: process.env.SILO_S3_URL || "http://127.0.0.1:9000",
            controlUrl: process.env.SILO_CONTROL_URL || "http://127.0.0.1:9001",
            publicUrl: process.env.STORAGE_ORIGIN || "https://silo.bresilla.com",
            token: process.env.SILO_TOKEN || undefined,
            tokenFile: process.env.SILO_TOKEN_FILE || undefined,
            idpEndpoint: process.env.SILO_IDP_ENDPOINT || "https://gate.bresilla.com/oauth2/openid/s3",
          })
        : process.env.RC_BIN && (process.env.RC_CONFIG_DIR || !process.env.MC_BIN)
          ? new RcCliBackend({
              bin: process.env.RC_BIN,
              alias: process.env.RC_ALIAS || "storage",
              publicAlias: process.env.RC_PUBLIC_ALIAS || null,
              configDir: process.env.RC_CONFIG_DIR || null,
            })
          : new McCliBackend({
              bin: process.env.MC_BIN || "",
              alias: process.env.MC_ALIAS || "storage",
              publicAlias: process.env.MC_PUBLIC_ALIAS || null,
              configDir: process.env.MC_CONFIG_DIR || null,
            })
      : new FixtureStorageBackend(config.fixturesDir);
  serveWebApp(config, createStorageApp({ config, assets, backend, origin: process.env.STORAGE_ORIGIN || undefined }));
}
