import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REPOS_DIR = process.env.VECO_REPOS_DIR || "/srv/gitea/repositories";
const STATE_DIR = process.env.VECO_STATE_DIR || "/var/lib/veco";
const FORGE_DIR = join(REPOS_DIR, ".forge");
const GIT_SSH_DIR = process.env.GIT_SSH_DIR || "/var/lib/git-ssh";
const MIRROR_CONFIG_DIR = process.env.MIRROR_CONFIG || "/var/lib/git-mirror-config";
const VECO_BIN = process.env.VECO_BIN || "veco";
const GIT_BIN = process.env.GIT_BIN || "git";
const DOMAIN = process.env.GIT_DOMAIN || "git.bresilla.com";
const MARKER = join(STATE_DIR, ".migrated-from-forge");

interface LegacyUser {
  username?: string;
  full_name?: string;
  email?: string;
  is_admin?: boolean;
  radicle_did?: string | null;
  mirror_namespace?: string | null;
  created_at?: string;
  ssh_keys?: Array<{ id?: string; title?: string; fingerprint?: string; public_key?: string; created_at?: string }>;
  gpg_keys?: Array<{ id?: string; key_id?: string; email?: string }>;
  tokens?: Array<{ id?: string; name?: string; sha1_last_eight?: string; token_hash?: string; scopes?: string[]; created_at?: string }>;
}

interface LegacyOrg {
  name?: string;
  full_name?: string;
  description?: string;
  visibility?: string;
  mirror_namespace?: string | null;
  members?: string[];
  teams?: Array<{ name?: string; permission?: string; members?: string[] }>;
}

interface LegacyRepoMeta {
  description?: string;
  private?: boolean;
  archived?: boolean;
  topics?: string[];
  stars?: string[];
  watchers?: string[];
  webhooks?: Array<{ id?: string; url?: string; events?: string[]; active?: boolean }>;
  deploy_keys?: Array<{ id?: string; title?: string; fingerprint?: string; public_key?: string; read_only?: boolean; created_at?: string }>;
  mirror_links?: Array<{ url?: string; mode?: string }>;
  radicle?: { publish?: boolean; published?: boolean; rid?: string | null; delegates?: Array<{ did?: string } | string> };
}

function nowIso(): string {
  return new Date().toISOString();
}

function isUuid(s: string | undefined): s is string {
  return Boolean(s && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s));
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(path: string, value: unknown, mode = 0o640): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function sshFingerprint(publicKey: string): string {
  const parts = publicKey.trim().split(/\s+/);
  const body = parts[1] ?? "";
  try {
    const raw = Buffer.from(body, "base64");
    return `SHA256:${createHash("sha256").update(raw).digest("base64").replace(/=+$/, "")}`;
  } catch {
    return `SHA256:${createHash("sha256").update(publicKey).digest("base64").replace(/=+$/, "")}`;
  }
}

function mapDirection(mode: string | undefined): string {
  if (mode === "push") return "push";
  if (mode === "pull") return "pull";
  return "two_way";
}

function mapTokenScope(raw: string): string {
  switch (raw.trim().toLowerCase()) {
    case "admin":
    case "*":
      return "admin";
    case "write":
    case "all:write":
      return "write";
    case "read":
    case "all:read":
      return "read";
    case "repo:read":
    case "repo_read":
      return "repo_read";
    case "repo:write":
    case "repo_write":
      return "repo_write";
    case "issue:write":
    case "issue_write":
      return "issue_write";
    case "patch:write":
    case "patch_write":
      return "patch_write";
    case "org:admin":
    case "org_admin":
      return "org_admin";
    case "mirror:admin":
    case "mirror_admin":
      return "mirror_admin";
    case "radicle:admin":
    case "radicle_admin":
      return "radicle_admin";
    case "webhook:admin":
    case "webhook_admin":
      return "webhook_admin";
    default:
      return "write";
  }
}

function readForgeMeta(bareDir: string): LegacyRepoMeta | null {
  const res = Bun.spawnSync([GIT_BIN, "--git-dir", bareDir, "cat-file", "-p", "refs/forge/meta"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) return null;
  try {
    return JSON.parse(res.stdout.toString("utf8")) as LegacyRepoMeta;
  } catch {
    return null;
  }
}

function readLegacyOwnerMirrorNamespace(owner: string): string | null {
  const p = join(MIRROR_CONFIG_DIR, "owners", `${owner.toLowerCase()}.json`);
  const data = readJson<{ namespace?: string }>(p, {});
  return typeof data.namespace === "string" && data.namespace.trim() ? data.namespace.trim() : null;
}

function readLegacyMirrorConfigLinks(repoPath: string): Array<{ url: string; mode: string }> {
  const candidates = [
    join(MIRROR_CONFIG_DIR, "links", `${repoPath}.json`),
    join(MIRROR_CONFIG_DIR, "links", `${repoPath.toLowerCase()}.json`),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    const raw = readJson<unknown>(p, null);
    if (Array.isArray(raw)) {
      return raw
        .filter((e): e is { url: string; mode?: string } => Boolean(e && typeof e === "object" && typeof (e as { url?: unknown }).url === "string"))
        .map((e) => ({ url: e.url, mode: e.mode ?? "two-way" }));
    }
    if (raw && typeof raw === "object" && Array.isArray((raw as { links?: unknown }).links)) {
      return ((raw as { links: unknown[] }).links)
        .filter((e): e is { url: string; mode?: string } => Boolean(e && typeof e === "object" && typeof (e as { url?: unknown }).url === "string"))
        .map((e) => ({ url: e.url, mode: e.mode ?? "two-way" }));
    }
  }
  return [];
}

function mirrorNameForUrl(url: string, idx: number, used: Set<string>): string {
  const hostMatch = /@([^:/]+)|https?:\/\/([^/]+)/.exec(url);
  const rawHost = (hostMatch?.[1] || hostMatch?.[2] || "remote").toLowerCase();
  let base = rawHost.includes("github.com")
    ? "github"
    : rawHost.includes("codeberg.org")
      ? "codeberg"
      : rawHost.includes("gitlab.com")
        ? "gitlab"
        : rawHost.replace(/[^a-z0-9_-]/g, "-") || `mirror-${idx + 1}`;
  let name = base;
  let n = 2;
  while (used.has(name)) {
    name = `${base}-${n++}`;
  }
  used.add(name);
  return name;
}

function copyHostKey(): void {
  const src = join(GIT_SSH_DIR, "ssh_host_ed25519_key");
  const dst = join(STATE_DIR, "ssh_host_ed25519_key");
  if (existsSync(src) && !existsSync(dst)) {
    try {
      mkdirSync(STATE_DIR, { recursive: true });
      copyFileSync(src, dst);
      chmodSync(dst, 0o600);
      console.log(`veco-migrate: preserved SSH host key from ${src}`);
    } catch (err) {
      console.warn(`veco-migrate: skipping host key copy: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function mergeKnownHosts(): void {
  const dst = join(STATE_DIR, "mirror", "known_hosts");
  mkdirSync(dirname(dst), { recursive: true });
  const lines = new Set<string>();
  for (const src of [dst, join(FORGE_DIR, "known_hosts"), join(MIRROR_CONFIG_DIR, "known_hosts")]) {
    if (!existsSync(src)) continue;
    try {
      for (const raw of readFileSync(src, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (line && !line.startsWith("#")) lines.add(line);
      }
    } catch {
      // Skip unreadable legacy known_hosts file.
    }
  }
  if (lines.size > 0) {
    writeFileSync(dst, [...lines].join("\n") + "\n", { mode: 0o640 });
  }
}

function main(): void {
  if (existsSync(MARKER)) {
    return;
  }

  mkdirSync(join(STATE_DIR, "repos"), { recursive: true });
  mkdirSync(join(STATE_DIR, "trash"), { recursive: true });
  mkdirSync(join(STATE_DIR, "logs"), { recursive: true });
  mkdirSync(join(STATE_DIR, "mirror", "work"), { recursive: true });
  mkdirSync(join(STATE_DIR, ".locks"), { recursive: true });

  copyHostKey();
  mergeKnownHosts();

  // Import orgs before `veco maint import-legacy` so org namespaces are not created as users.
  const orgsPath = join(STATE_DIR, "orgs.json");
  const vecoOrgs = readJson<Array<Record<string, unknown>>>(orgsPath, []);
  const orgNames = new Set(vecoOrgs.map((o) => String(o.name ?? "").toLowerCase()));
  const legacyOrgs = readJson<LegacyOrg[]>(join(FORGE_DIR, "orgs.json"), []);
  for (const lo of legacyOrgs) {
    const name = (lo.name ?? "").trim().toLowerCase();
    if (!name || orgNames.has(name)) continue;
    const ownerMembers = new Set<string>();
    const teams = (lo.teams ?? []).map((t) => {
      const perm = t.permission === "admin" || t.permission === "write" ? t.permission : "read";
      const members = (t.members ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean);
      if (perm === "admin" || (t.name ?? "").toLowerCase() === "owners") {
        for (const m of members) ownerMembers.add(m);
      }
      return {
        name: (t.name ?? "members").trim().toLowerCase(),
        description: "",
        permission: perm,
        members,
      };
    });
    const memberSet = new Set<string>((lo.members ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean));
    for (const m of ownerMembers) memberSet.add(m);
    const members = [...memberSet].map((username) => ({
      username,
      role: ownerMembers.has(username) ? "owner" : "member",
    }));
    const vis = lo.visibility === "private" || lo.visibility === "limited" ? lo.visibility : "public";
    vecoOrgs.push({
      name,
      display_name: (lo.full_name ?? name).trim() || name,
      description: lo.description ?? "",
      visibility: vis,
      members,
      teams,
      created_at: nowIso(),
    });
    orgNames.add(name);
  }
  writeJsonAtomic(orgsPath, vecoOrgs);

  // Import users, SSH keys, and tokens from legacy `.forge/users.json` and `authorized_keys`.
  const usersPath = join(STATE_DIR, "users.json");
  const keysPath = join(STATE_DIR, "ssh_keys.json");
  const tokensPath = join(STATE_DIR, "tokens.json");
  const vecoUsers = readJson<Array<Record<string, unknown>>>(usersPath, []);
  const vecoKeys = readJson<Array<Record<string, unknown>>>(keysPath, []);
  const vecoTokens = readJson<Array<Record<string, unknown>>>(tokensPath, []);
  const userMap = new Map<string, Record<string, unknown>>(
    vecoUsers.map((u) => [String(u.username ?? "").toLowerCase(), u]),
  );
  const keyFingerprints = new Set<string>(vecoKeys.map((k) => String(k.fingerprint ?? "")));
  const tokenHashes = new Set<string>(vecoTokens.map((t) => String(t.hash ?? "")));

  const legacyUsers = readJson<LegacyUser[]>(join(FORGE_DIR, "users.json"), []);
  for (const lu of legacyUsers) {
    const username = (lu.username ?? "").trim().toLowerCase();
    if (!username || orgNames.has(username)) continue;
    const mirrorNs = lu.mirror_namespace ?? readLegacyOwnerMirrorNamespace(username);
    if (!userMap.has(username)) {
      const rec: Record<string, unknown> = {
        username,
        display_name: (lu.full_name ?? username).trim() || username,
        email: (lu.email ?? `${username}@${DOMAIN}`).trim(),
        is_admin: Boolean(lu.is_admin),
        external: false,
        did: lu.radicle_did ?? null,
        mirror_namespace: mirrorNs,
        gpg_keys: (lu.gpg_keys ?? []).map((g) => ({
          id: isUuid(g.id) ? g.id : randomUUID(),
          key_id: g.key_id ?? "",
          public_key: g.email ?? "",
          created_at: nowIso(),
        })),
        created_at: lu.created_at || nowIso(),
        updated_at: nowIso(),
      };
      vecoUsers.push(rec);
      userMap.set(username, rec);
    }
    for (const sk of lu.ssh_keys ?? []) {
      const pub = (sk.public_key ?? "").trim();
      if (!pub) continue;
      const fp = sshFingerprint(pub);
      if (keyFingerprints.has(fp)) continue;
      vecoKeys.push({
        id: isUuid(sk.id) ? sk.id : randomUUID(),
        fingerprint: fp,
        public_key: pub,
        title: (sk.title ?? "migrated").trim() || "migrated",
        kind: { kind: "user", username },
        created_at: sk.created_at || nowIso(),
        last_used: null,
      });
      keyFingerprints.add(fp);
    }
    for (const tok of lu.tokens ?? []) {
      if (!tok.token_hash || tokenHashes.has(tok.token_hash)) continue;
      vecoTokens.push({
        id: isUuid(tok.id) ? tok.id : randomUUID(),
        name: (tok.name ?? "migrated").trim() || "migrated",
        username,
        prefix: tok.sha1_last_eight ? `legacy_${tok.sha1_last_eight}` : "legacy",
        hash: tok.token_hash,
        scopes: (tok.scopes ?? ["write"]).map(mapTokenScope),
        expires_at: null,
        created_at: tok.created_at || nowIso(),
        last_used: null,
      });
      tokenHashes.add(tok.token_hash);
    }
  }

  // Fallback import of user SSH keys from `/var/lib/git-ssh/authorized_keys`.
  const authKeysFile = join(GIT_SSH_DIR, "authorized_keys");
  if (existsSync(authKeysFile)) {
    try {
      for (const raw of readFileSync(authKeysFile, "utf8").split(/\r?\n/)) {
        const m = /user\s+([A-Za-z0-9._-]+)"[^\s]*\s+((?:ssh-|ecdsa-|sk-)[^\s]+\s+[A-Za-z0-9+/=]+)/.exec(raw);
        if (!m) continue;
        const username = m[1]!.toLowerCase();
        const pub = m[2]!.trim();
        const fp = sshFingerprint(pub);
        if (keyFingerprints.has(fp)) continue;
        vecoKeys.push({
          id: randomUUID(),
          fingerprint: fp,
          public_key: pub,
          title: "authorized_keys",
          kind: { kind: "user", username },
          created_at: nowIso(),
          last_used: null,
        });
        keyFingerprints.add(fp);
      }
    } catch {
      // Skip unreadable authorized_keys file.
    }
  }

  writeJsonAtomic(usersPath, vecoUsers);
  writeJsonAtomic(keysPath, vecoKeys);
  writeJsonAtomic(tokensPath, vecoTokens);

  // Discover bare repositories and register them into veco state.
  const importRes = Bun.spawnSync([VECO_BIN, "maint", "import-legacy", "--forge-dir", FORGE_DIR], {
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  if (importRes.exitCode !== 0) {
    throw new Error(`veco maint import-legacy failed with exit ${importRes.exitCode}`);
  }

  // Enrich each registered repo record from `refs/forge/meta` and legacy mirror config.
  const reposStateDir = join(STATE_DIR, "repos");
  const updatedKeys = readJson<Array<Record<string, unknown>>>(keysPath, []);
  const updatedKeyFps = new Set<string>(updatedKeys.map((k) => String(k.fingerprint ?? "")));

  for (const file of readdirSync(reposStateDir)) {
    if (!file.endsWith(".json")) continue;
    const recPath = join(reposStateDir, file);
    const rec = readJson<Record<string, unknown> | null>(recPath, null);
    if (!rec || typeof rec.path !== "string" || typeof rec.uuid !== "string") continue;
    const bareDir = join(REPOS_DIR, `${rec.path}.git`);
    const meta = existsSync(bareDir) ? readForgeMeta(bareDir) : null;
    const cfgLinks = readLegacyMirrorConfigLinks(rec.path);
    let dirty = false;

    if (meta) {
      if (typeof meta.private === "boolean" && rec.private !== meta.private) {
        rec.private = meta.private;
        dirty = true;
      }
      if (typeof meta.archived === "boolean" && rec.archived !== meta.archived) {
        rec.archived = meta.archived;
        dirty = true;
      }
      if (typeof meta.description === "string" && meta.description && !rec.description) {
        rec.description = meta.description;
        dirty = true;
      }
      if (Array.isArray(meta.topics) && meta.topics.length > 0) {
        rec.topics = meta.topics;
        dirty = true;
      }
      if (Array.isArray(meta.stars) && meta.stars.length > 0) {
        rec.stars = meta.stars;
        dirty = true;
      }
      if (Array.isArray(meta.watchers) && meta.watchers.length > 0) {
        rec.watchers = meta.watchers;
        dirty = true;
      }
      if (Array.isArray(meta.webhooks) && meta.webhooks.length > 0 && (!Array.isArray(rec.webhooks) || rec.webhooks.length === 0)) {
        rec.webhooks = meta.webhooks
          .filter((w) => w.url)
          .map((w) => ({
            id: isUuid(w.id) ? w.id : randomUUID(),
            url: w.url,
            events: Array.isArray(w.events) && w.events.length ? w.events : ["push"],
            active: w.active !== false,
            content_type: "application/json",
            created_at: nowIso(),
          }));
        dirty = true;
      }
      if (meta.radicle && (meta.radicle.published || meta.radicle.publish || meta.radicle.rid)) {
        const curRad = (rec.radicle as Record<string, unknown>) || {};
        const delegates = (meta.radicle.delegates ?? [])
          .map((d) => (typeof d === "string" ? d : d.did ?? ""))
          .filter(Boolean);
        rec.radicle = {
          published: Boolean(meta.radicle.published || meta.radicle.publish),
          rid: meta.radicle.rid ?? curRad.rid ?? null,
          delegates: delegates.length ? delegates : (curRad.delegates ?? []),
          last_sync_at: curRad.last_sync_at ?? null,
        };
        if (meta.radicle.rid && !rec.rid) rec.rid = meta.radicle.rid;
        dirty = true;
      }
      for (const dk of meta.deploy_keys ?? []) {
        const pub = (dk.public_key ?? "").trim();
        if (!pub) continue;
        const fp = sshFingerprint(pub);
        if (updatedKeyFps.has(fp)) continue;
        updatedKeys.push({
          id: isUuid(dk.id) ? dk.id : randomUUID(),
          fingerprint: fp,
          public_key: pub,
          title: (dk.title ?? "deploy").trim() || "deploy",
          kind: { kind: "deploy", repo_uuid: rec.uuid, writable: !dk.read_only },
          created_at: dk.created_at || nowIso(),
          last_used: null,
        });
        updatedKeyFps.add(fp);
      }
    }

    const mergedMirrorInputs = [
      ...((meta?.mirror_links ?? []).filter((m) => m.url).map((m) => ({ url: m.url!, mode: m.mode ?? "two-way" }))),
      ...cfgLinks,
    ];
    if (mergedMirrorInputs.length > 0) {
      const existingMirrors = Array.isArray(rec.mirrors) ? (rec.mirrors as Array<Record<string, unknown>>) : [];
      const seenUrls = new Set(existingMirrors.map((m) => String(m.remote_url ?? "").trim()));
      const usedNames = new Set(existingMirrors.map((m) => String(m.name ?? "")));
      for (const [idx, m] of mergedMirrorInputs.entries()) {
        const url = m.url.trim();
        if (!url || seenUrls.has(url)) continue;
        existingMirrors.push({
          id: randomUUID(),
          name: mirrorNameForUrl(url, idx, usedNames),
          remote_url: url,
          direction: mapDirection(m.mode),
          enabled: true,
          state: "idle",
          last_synced_refs: {},
          last_sync_at: null,
          last_error: null,
        });
        seenUrls.add(url);
        dirty = true;
      }
      rec.mirrors = existingMirrors;
    }

    if (dirty) {
      rec.updated_at = nowIso();
      writeJsonAtomic(recPath, rec);
    }
  }

  writeJsonAtomic(keysPath, updatedKeys);
  writeFileSync(MARKER, `${nowIso()}\n`, { mode: 0o640 });
  console.log("veco-migrate: migration from legacy .forge state complete");
}

main();
