import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { classifyCliError, CliError, runCommand, safeHttpUrl, streamCommand } from "../../../lib";
import type { GitBackend } from "./backend";
import {
  isValidNamespace,
  isValidSegment,
  parseSshUrl,
  repoActionHref,
  repoHref,
  type AccessToken,
  type ActivityEvent,
  type BranchProtection,
  type DeployKey,
  type GitCommit,
  type GitIssue,
  type GitOrg,
  type GitPatch,
  type GitRelease,
  type GitRepo,
  type GitSnapshot,
  type GitUser,
  type GpgKey,
  type IssueComment,
  type IssuedTokenResult,
  type KnownHostEntry,
  type MirrorHealth,
  type MirrorLink,
  type MirrorMode,
  type MirrorProbe,
  type PatchCheck,
  type PatchFileDiff,
  type PatchReview,
  type RadicleDelegate,
  type RadicleRepoState,
  type RadicleScope,
  type RadicleSeedInfo,
  type RepoCollaborator,
  type RepoFile,
  type RepoLabel,
  type RepoMilestone,
  type RepoWebhook,
  type SshKey,
  type WikiPage,
} from "./types";

export interface GiteaServerOptions {
  dbPath?: string;
  reposDir?: string;
  apiUrl?: string;
  tokenFile?: string;
  token?: string;
  giteaBin?: string;
  giteaConfig?: string;
  giteaWorkDir?: string;
  gitBin?: string;
  mirrorConfigDir?: string;
  mirrorStateDir?: string;
  mirrorKnownHosts?: string;
  radicleSyncDir?: string;
  radicleAlias?: string;
  backupsDir?: string;
  domain?: string;
  sshDomain?: string;
  ciUrl?: string;
}

const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,120}$/;
const RADICLE_DID_RE = /^did:key:z[1-9A-HJ-NP-Za-km-z]{20,120}$/;
const HOST_KEY_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);
const HOST_NAME_RE = /^(\[[A-Za-z0-9.-]+\]:\d{1,5}|[A-Za-z0-9][A-Za-z0-9.-]*)$/;
const HOST_KEY_BODY_RE = /^[A-Za-z0-9+/=:-]{8,4096}$/;
const MAX_TEXT_BLOB_BYTES = 131_072;

function isValidGitRef(ref: string): boolean {
  return Boolean(
    ref &&
      BRANCH_RE.test(ref) &&
      !ref.includes("..") &&
      !ref.includes("@{") &&
      !ref.startsWith("/") &&
      !ref.endsWith("/"),
  );
}

function assertWebsite(raw: string): string {
  const clean = raw.trim();
  if (clean && !safeHttpUrl(clean)) {
    throw new CliError("Website must be a valid http:// or https:// URL", 400, "invalid_input");
  }
  return clean;
}
const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".tiff", ".avif",
  ".pdf", ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".zst", ".7z", ".rar",
  ".wasm", ".o", ".a", ".so", ".dylib", ".dll", ".exe", ".bin", ".class", ".jar",
  ".woff", ".woff2", ".ttf", ".otf", ".eot", ".mp3", ".mp4", ".mov", ".avi", ".ogg", ".wav", ".flac",
  ".pyc", ".pyo", ".sqlite", ".db", ".pak",
]);

function unixIso(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return new Date(0).toISOString().replace(/\.\d{3}Z$/, "Z");
  return new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(path: string, data: unknown, mode = 0o664): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  renameSync(tmp, path);
}

function sha256Fingerprint(input: string): string {
  return `SHA256:${createHash("sha256").update(input).digest("base64").replace(/=+$/, "")}`;
}

function mirrorLinkId(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

function hostKeyName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

function parseKnownHostsFile(path: string, pinned: boolean): KnownHostEntry[] {
  if (!path || !existsSync(path)) return [];
  const entries: KnownHostEntry[] = [];
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const host = parts[0]!.split(",")[0]!.replace(/^\[(.+)\]:\d+$/, "$1");
    entries.push({
      host,
      key_type: parts[1]!,
      fingerprint: sha256Fingerprint(parts[2]!),
      pinned,
    });
  }
  return entries;
}

function latestBackupDate(dir: string, pattern: string): string {
  if (!dir || !existsSync(dir)) return "—";
  try {
    const dates = readdirSync(dir)
      .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name) && existsSync(join(dir, name, pattern)))
      .sort()
      .reverse();
    return dates[0] ?? "—";
  } catch {
    return "—";
  }
}

function mapMirrorHealth(raw: string | undefined): MirrorHealth {
  switch ((raw ?? "").toLowerCase()) {
    case "ok":
      return "ok";
    case "diverged":
      return "diverged";
    case "ahead":
      return "ahead";
    case "hostkey":
      return "hostkey";
    case "unreachable":
    case "error":
    case "failed":
      return "unreachable";
    default:
      return "pending";
  }
}

function parseTopics(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseWebhookEvents(raw: string | null | undefined): string[] {
  if (!raw) return ["push"];
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const events: string[] = [];
    if (parsed.push_only) events.push("push");
    if (parsed.send_everything) events.push("all");
    if (parsed.events && typeof parsed.events === "object") {
      for (const [k, v] of Object.entries(parsed.events as Record<string, unknown>)) {
        if (v) events.push(k);
      }
    }
    return events.length ? events : ["push"];
  } catch {
    return ["push"];
  }
}

function parseNumstatDiff(numstatOut: string, fullDiffOut: string): PatchFileDiff[] {
  const sections = new Map<string, string>();
  const chunks = fullDiffOut.split(/^diff --git /m);
  for (const chunk of chunks.slice(1)) {
    const firstLine = chunk.split(/\r?\n/, 1)[0] || "";
    const m = /^a\/(.+?)\s+b\/(.+)$/.exec(firstLine);
    if (m) sections.set(m[2]!, `diff --git ${chunk}`);
  }
  const files: PatchFileDiff[] = [];
  for (const raw of numstatOut.split(/\r?\n/)) {
    const parts = raw.split("\t");
    if (parts.length < 3) continue;
    const additions = parts[0] === "-" ? 0 : Number(parts[0]) || 0;
    const deletions = parts[1] === "-" ? 0 : Number(parts[1]) || 0;
    const filePath = parts[2]!;
    const patch = sections.get(filePath) ?? "";
    const status: PatchFileDiff["status"] = patch.includes("new file mode")
      ? "added"
      : patch.includes("deleted file mode")
        ? "deleted"
        : "modified";
    files.push({ path: filePath, status, additions, deletions, patch });
  }
  return files;
}

interface HydratedGitData {
  sig: string;
  default_branch: string;
  branches: string[];
  tags: string[];
  files: RepoFile[];
  commits: GitCommit[];
  wiki_pages: WikiPage[];
}

/* Gitea-backed forge backend reading gitea.db, git-mirror, radicle-sync, and bare repos. */
export class GiteaServerBackend implements GitBackend {
  private readonly dbPath: string;
  private readonly reposDir: string;
  private readonly apiUrl: string;
  private readonly tokenFile: string;
  private readonly staticToken: string;
  private readonly giteaBin: string;
  private readonly giteaConfig: string;
  private readonly giteaWorkDir: string;
  private readonly gitBin: string;
  private readonly mirrorConfigDir: string;
  private readonly mirrorStateDir: string;
  private readonly mirrorKnownHosts: string;
  private readonly radicleSyncDir: string;
  private readonly radicleAlias: string;
  private readonly backupsDir: string;
  private readonly domain: string;
  private readonly sshDomain: string;
  private readonly ciUrl: string;
  private readonly hydratedCache = new Map<string, HydratedGitData>();

  constructor(opts: GiteaServerOptions = {}) {
    this.dbPath = opts.dbPath ?? process.env.GITEA_DB ?? "/var/lib/gitea/data/gitea.db";
    this.reposDir = opts.reposDir ?? process.env.GIT_REPOS_DIR ?? "/srv/gitea/repositories";
    this.apiUrl = (opts.apiUrl ?? process.env.GITEA_API ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
    this.tokenFile = opts.tokenFile ?? process.env.GITEA_TOKEN_FILE ?? "";
    this.staticToken = opts.token ?? process.env.GITEA_TOKEN ?? "";
    this.giteaBin = opts.giteaBin ?? process.env.GITEA_BIN ?? "";
    this.giteaConfig = opts.giteaConfig ?? process.env.GITEA_CONFIG ?? "/var/lib/gitea/custom/conf/app.ini";
    this.giteaWorkDir = opts.giteaWorkDir ?? process.env.GITEA_WORK_DIR ?? "/var/lib/gitea";
    this.gitBin = opts.gitBin ?? process.env.GIT_BIN ?? Bun.which("git") ?? "/run/current-system/sw/bin/git";
    this.mirrorConfigDir = opts.mirrorConfigDir ?? process.env.MIRROR_CONFIG ?? "/var/lib/git-mirror-config";
    this.mirrorStateDir = opts.mirrorStateDir ?? process.env.MIRROR_STATE ?? "/var/lib/git-mirror";
    this.mirrorKnownHosts = opts.mirrorKnownHosts ?? process.env.MIRROR_KNOWN_HOSTS ?? "";
    this.radicleSyncDir = opts.radicleSyncDir ?? process.env.RADICLE_SYNC_STATE ?? "/var/lib/radicle-sync";
    this.radicleAlias = opts.radicleAlias ?? process.env.RADICLE_ALIAS ?? "bresilla";
    this.backupsDir = opts.backupsDir ?? process.env.GITEA_BACKUPS_DIR ?? "/srv/gitea/backups";
    this.domain = opts.domain ?? process.env.GIT_DOMAIN ?? "git.bresilla.com";
    this.sshDomain = opts.sshDomain ?? process.env.GIT_SSH_DOMAIN ?? this.domain;
    this.ciUrl = opts.ciUrl ?? process.env.GIT_CI_URL ?? "https://build.bresilla.com";
  }

  private openDb(): Database {
    return new Database(this.dbPath, { readonly: true });
  }

  private resolveToken(): string {
    if (this.staticToken) return this.staticToken;
    if (this.tokenFile && existsSync(this.tokenFile)) {
      return readFileSync(this.tokenFile, "utf8").trim();
    }
    const credDir = process.env.CREDENTIALS_DIRECTORY;
    if (credDir) {
      const credToken = join(credDir, "token");
      if (existsSync(credToken)) return readFileSync(credToken, "utf8").trim();
    }
    return "";
  }

  private bareRepoPath(owner: string, name: string): string {
    return join(this.reposDir, owner.toLowerCase(), `${name.toLowerCase()}.git`);
  }

  private bareWikiPath(owner: string, name: string): string {
    return join(this.reposDir, owner.toLowerCase(), `${name.toLowerCase()}.wiki.git`);
  }

  private async runGit(
    args: string[],
    opts: { gitDir?: string; stdin?: string; maxBytes?: number; signal?: AbortSignal; allowFail?: boolean } = {},
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const fullArgs = opts.gitDir ? ["--git-dir", opts.gitDir, ...args] : args;
    const res = await runCommand({
      bin: this.gitBin,
      args: fullArgs,
      stdin: opts.stdin,
      maxBytes: opts.maxBytes,
      timeoutMs: 20_000,
      signal: opts.signal,
    });
    if (res.timedOut) throw new CliError(`git ${args[0] ?? ""} timed out`, 504, "unavailable");
    if (!opts.allowFail && res.exitCode !== 0) {
      throw classifyCliError(res.stderr || res.stdout, `git ${args[0] ?? ""} failed`);
    }
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
  }

  private async api<T = unknown>(
    method: string,
    path: string,
    opts: { body?: unknown; actor?: string; signal?: AbortSignal; allowStatuses?: number[] } = {},
  ): Promise<{ status: number; data: T }> {
    const token = this.resolveToken();
    const headers: Record<string, string> = { accept: "application/json" };
    if (token) headers.authorization = `token ${token}`;
    if (opts.actor) headers.sudo = opts.actor;
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      bodyStr = JSON.stringify(opts.body);
    }
    const res = await fetch(`${this.apiUrl}/api/v1${path}`, {
      method,
      headers,
      body: bodyStr,
      signal: opts.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok && !(opts.allowStatuses ?? []).includes(res.status)) {
      const msg =
        data && typeof data === "object" && "message" in data && typeof (data as { message?: unknown }).message === "string"
          ? (data as { message: string }).message
          : text || `Gitea API ${method} ${path} failed (${res.status})`;
      throw new CliError(msg, res.status >= 400 && res.status < 600 ? res.status : 502, res.status === 404 ? "not_found" : "cli_error");
    }
    return { status: res.status, data: data as T };
  }

  private findRepoRow(owner: string, name: string): { id: number; owner_name: string; lower_name: string; name: string; is_private: number; is_empty: number; is_archived: number; is_mirror: number; visibility: number } | null {
    const db = this.openDb();
    try {
      const row = db
        .query(
          `SELECT r.id, r.owner_name, r.lower_name, r.name, r.is_private, r.is_empty, r.is_archived, r.is_mirror, u.visibility
           FROM repository r JOIN user u ON u.id = r.owner_id
           WHERE lower(r.owner_name) = ? AND r.lower_name = ?`,
        )
        .get(owner.toLowerCase(), name.toLowerCase()) as
        | { id: number; owner_name: string; lower_name: string; name: string; is_private: number; is_empty: number; is_archived: number; is_mirror: number; visibility: number }
        | null;
      return row;
    } finally {
      db.close();
    }
  }

  private readMirrorNamespace(owner: string): string | null {
    const data = readJson<{ namespace?: string }>(join(this.mirrorConfigDir, "owners", `${owner.toLowerCase()}.json`), {});
    return typeof data.namespace === "string" && data.namespace.trim() ? data.namespace.trim() : null;
  }

  private readMirrorLinks(repoId: number): MirrorLink[] {
    const cfg = readJson<{ links?: Array<{ url: string; mode?: string; added?: number }> }>(
      join(this.mirrorConfigDir, "links", `${repoId}.json`),
      {},
    );
    const states = readJson<Record<string, { status?: string; message?: string; last_sync?: number | string; diverged?: string[]; ahead?: string[]; extra?: string[] }>>(
      join(this.mirrorStateDir, "links", `${repoId}.json`),
      {},
    );
    const links = Array.isArray(cfg.links) ? cfg.links : [];
    return links.map((l) => {
      const st = states[mirrorLinkId(l.url)] ?? {};
      const lastSync =
        typeof st.last_sync === "number" ? unixIso(st.last_sync) : typeof st.last_sync === "string" ? st.last_sync : null;
      const mode: MirrorMode = l.mode === "pull" || l.mode === "two-way" ? l.mode : "push";
      return {
        url: l.url,
        mode,
        status: mapMirrorHealth(st.status),
        message: st.message ?? "",
        last_sync: lastSync,
        diverged: Array.isArray(st.diverged) ? st.diverged : [],
        ahead: Array.isArray(st.ahead) ? st.ahead : [],
        extra: Array.isArray(st.extra) ? st.extra : [],
        added_at: typeof l.added === "number" ? unixIso(l.added) : nowIso(),
      };
    });
  }

  private readMirrorProbes(repoKeyById: Map<number, string>): MirrorProbe[] {
    const dir = join(this.mirrorStateDir, "probes");
    if (!existsSync(dir)) return [];
    const out: MirrorProbe[] = [];
    try {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith(".json")) continue;
        const p = readJson<{
          repo?: number;
          url?: string;
          kind?: string;
          read?: boolean;
          write?: boolean;
          modes?: string[];
          reason?: string;
          hostkeys?: Array<{ line?: string }>;
          at?: number;
        }>(join(dir, file), {});
        if (!p.url) continue;
        const id = file.replace(/\.json$/, "");
        const repoKey = p.repo ? (repoKeyById.get(p.repo) ?? String(p.repo)) : "";
        const parsed = parseSshUrl(p.url);
        const kind: MirrorProbe["kind"] = p.kind === "hostkey" ? "hostkey" : p.kind === "ok" || (p.modes?.length ?? 0) > 0 ? "ok" : "error";
        out.push({
          id,
          repo_key: repoKey,
          url: p.url,
          kind,
          read: Boolean(p.read),
          write: Boolean(p.write),
          modes: (p.modes ?? []).filter((m): m is MirrorMode => m === "push" || m === "pull" || m === "two-way"),
          reason: p.reason ?? "",
          hostkey_line: p.hostkeys?.[0]?.line ?? null,
          host_name: parsed ? hostKeyName(parsed.host, parsed.port) : null,
          at: typeof p.at === "number" ? unixIso(p.at) : nowIso(),
        });
      }
    } catch {
      return [];
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
  }

  private readRadicleRepoState(repo: { id: number; owner_name: string; lower_name: string; is_private: number; is_empty: number; visibility: number }): RadicleRepoState {
    const settings = readJson<{ publish?: boolean; scope?: string }>(
      join(this.radicleSyncDir, "settings", `${repo.id}.json`),
      {},
    );
    const ridPath = join(this.radicleSyncDir, "repos", String(repo.id), "rid");
    const ridFromFile = existsSync(ridPath) ? readFileSync(ridPath, "utf8").trim() || null : null;
    const pub = readJson<{
      rid?: string;
      seeds?: Array<{ alias?: string; node?: string; status?: string }>;
      delegates?: Array<{ alias?: string; did?: string }>;
      updated?: string;
    }>(join(this.radicleSyncDir, "public", repo.owner_name.toLowerCase(), `${repo.lower_name}.json`), {});

    const blocked: string[] = [];
    if (repo.is_private) blocked.push("the repository is private");
    if (repo.is_empty) blocked.push("it has no commits yet");
    if (repo.visibility !== 0) blocked.push("its owner is not public");

    const seedStates: RadicleSeedInfo[] = (pub.seeds ?? []).map((s) => ({
      host: s.alias || s.node || "",
      status: s.status === "synced" ? "synced" : "behind",
    })).filter((s) => s.host);
    const delegates: RadicleDelegate[] = (pub.delegates ?? [])
      .filter((d) => d.did)
      .map((d) => ({ alias: d.alias || d.did!, did: d.did! }));

    return {
      publish: typeof settings.publish === "boolean" ? settings.publish : true,
      scope: settings.scope === "followed" ? "followed" : "all",
      rid: pub.rid ?? ridFromFile,
      published: Boolean(pub.rid),
      seeds: seedStates.map((s) => s.host),
      seed_states: seedStates.length ? seedStates : undefined,
      delegates: delegates.length ? delegates : undefined,
      updated: pub.updated ?? null,
      blocked,
    };
  }

  private readUserRadicleDid(username: string): string | null {
    const data = readJson<{ did?: string }>(join(this.radicleSyncDir, "users", `${username.toLowerCase()}.json`), {});
    return typeof data.did === "string" && data.did.trim() ? data.did.trim() : null;
  }

  async snapshot(_signal?: AbortSignal): Promise<GitSnapshot> {
    const db = this.openDb();
    try {
      const userRows = db
        .query(
          `SELECT id, lower_name, name, coalesce(full_name, '') as full_name, coalesce(email, '') as email,
                  coalesce(description, '') as description, coalesce(location, '') as location,
                  coalesce(website, '') as website, coalesce(is_admin, 0) as is_admin,
                  coalesce(type, 0) as type, coalesce(visibility, 0) as visibility,
                  coalesce(created_unix, 0) as created_unix
           FROM user ORDER BY lower_name ASC`,
        )
        .all() as Array<{
        id: number;
        lower_name: string;
        name: string;
        full_name: string;
        email: string;
        description: string;
        location: string;
        website: string;
        is_admin: number;
        type: number;
        visibility: number;
        created_unix: number;
      }>;

      const userById = new Map<number, string>();
      for (const u of userRows) userById.set(u.id, u.name);

      const sshRows = db
        .query(`SELECT id, owner_id, name, fingerprint, content, coalesce(created_unix, 0) as created_unix FROM public_key WHERE type = 1 ORDER BY id ASC`)
        .all() as Array<{ id: number; owner_id: number; name: string; fingerprint: string; content: string; created_unix: number }>;
      const sshByUser = new Map<number, SshKey[]>();
      for (const k of sshRows) {
        const list = sshByUser.get(k.owner_id) ?? [];
        list.push({
          id: String(k.id),
          title: k.name,
          fingerprint: k.fingerprint,
          key_type: k.content.trim().split(/\s+/)[0] || "ssh-ed25519",
          created_at: unixIso(k.created_unix),
        });
        sshByUser.set(k.owner_id, list);
      }

      const gpgRows = db
        .query(`SELECT id, owner_id, key_id, coalesce(emails, '') as emails, expired_unix FROM gpg_key ORDER BY id ASC`)
        .all() as Array<{ id: number; owner_id: number; key_id: string; emails: string; expired_unix: number | null }>;
      const gpgByUser = new Map<number, GpgKey[]>();
      for (const g of gpgRows) {
        const list = gpgByUser.get(g.owner_id) ?? [];
        list.push({
          id: String(g.id),
          key_id: g.key_id,
          email: g.emails.split(",")[0]?.trim() || "",
          expires_at: g.expired_unix ? unixIso(g.expired_unix) : null,
        });
        gpgByUser.set(g.owner_id, list);
      }

      const tokRows = db
        .query(`SELECT id, uid, name, coalesce(token_last_eight, '') as token_last_eight, coalesce(scope, '') as scope, coalesce(created_unix, 0) as created_unix FROM access_token ORDER BY id DESC`)
        .all() as Array<{ id: number; uid: number; name: string; token_last_eight: string; scope: string; created_unix: number }>;
      const tokByUser = new Map<number, AccessToken[]>();
      for (const t of tokRows) {
        const list = tokByUser.get(t.uid) ?? [];
        list.push({
          id: String(t.id),
          name: t.name,
          sha1_last_eight: t.token_last_eight,
          scopes: t.scope ? t.scope.split(",").map((s) => s.trim()).filter(Boolean) : [],
          created_at: unixIso(t.created_unix),
        });
        tokByUser.set(t.uid, list);
      }

      const orgUserRows = db.query(`SELECT org_id, uid FROM org_user`).all() as Array<{ org_id: number; uid: number }>;
      const membersByOrg = new Map<number, string[]>();
      for (const ou of orgUserRows) {
        const uname = userById.get(ou.uid);
        if (!uname) continue;
        const list = membersByOrg.get(ou.org_id) ?? [];
        list.push(uname);
        membersByOrg.set(ou.org_id, list);
      }

      const teamRows = db.query(`SELECT id, org_id, name, coalesce(authorize, 1) as authorize FROM team ORDER BY id ASC`).all() as Array<{
        id: number;
        org_id: number;
        name: string;
        authorize: number;
      }>;
      const teamUserRows = db.query(`SELECT team_id, uid FROM team_user`).all() as Array<{ team_id: number; uid: number }>;
      const membersByTeam = new Map<number, string[]>();
      for (const tu of teamUserRows) {
        const uname = userById.get(tu.uid);
        if (!uname) continue;
        const list = membersByTeam.get(tu.team_id) ?? [];
        list.push(uname);
        membersByTeam.set(tu.team_id, list);
      }
      const teamsByOrg = new Map<number, GitOrg["teams"]>();
      for (const t of teamRows) {
        const list = teamsByOrg.get(t.org_id) ?? [];
        const perm: "read" | "write" | "admin" = t.authorize >= 3 ? "admin" : t.authorize === 2 ? "write" : "read";
        list.push({ name: t.name, permission: perm, members: membersByTeam.get(t.id) ?? [] });
        teamsByOrg.set(t.org_id, list);
      }

      const users: GitUser[] = [];
      const orgs: GitOrg[] = [];
      for (const u of userRows) {
        if (u.type === 1) {
          orgs.push({
            name: u.name,
            full_name: u.full_name || u.name,
            description: u.description,
            website: u.website || undefined,
            visibility: u.visibility === 2 ? "private" : u.visibility === 1 ? "limited" : "public",
            mirror_namespace: this.readMirrorNamespace(u.name),
            members: membersByOrg.get(u.id) ?? [],
            teams: teamsByOrg.get(u.id) ?? [],
          });
        } else if (u.type === 0) {
          users.push({
            username: u.name,
            full_name: u.full_name || u.name,
            email: u.email,
            bio: u.description,
            location: u.location || undefined,
            website: u.website || undefined,
            is_admin: Boolean(u.is_admin),
            radicle_did: this.readUserRadicleDid(u.name),
            mirror_namespace: this.readMirrorNamespace(u.name),
            created_at: unixIso(u.created_unix),
            ssh_keys: sshByUser.get(u.id) ?? [],
            gpg_keys: gpgByUser.get(u.id) ?? [],
            tokens: tokByUser.get(u.id) ?? [],
          });
        }
      }

      const repoRows = db
        .query(
          `SELECT r.id, r.owner_id, r.owner_name, r.lower_name, r.name,
                  coalesce(r.description, '') as description, coalesce(r.website, '') as website,
                  coalesce(r.default_branch, 'main') as default_branch,
                  coalesce(r.is_private, 0) as is_private, coalesce(r.is_empty, 0) as is_empty,
                  coalesce(r.is_archived, 0) as is_archived, coalesce(r.topics, '[]') as topics,
                  coalesce(r.num_stars, 0) as num_stars, coalesce(r.num_watches, 0) as num_watches,
                  coalesce(r.num_forks, 0) as num_forks, coalesce(r.updated_unix, r.created_unix, 0) as updated_unix,
                  coalesce(u.visibility, 0) as visibility
           FROM repository r JOIN user u ON u.id = r.owner_id
           ORDER BY r.updated_unix DESC`,
        )
        .all() as Array<{
        id: number;
        owner_id: number;
        owner_name: string;
        lower_name: string;
        name: string;
        description: string;
        website: string;
        default_branch: string;
        is_private: number;
        is_empty: number;
        is_archived: number;
        topics: string;
        num_stars: number;
        num_watches: number;
        num_forks: number;
        updated_unix: number;
        visibility: number;
      }>;

      const langRows = db.query(`SELECT repo_id, language, size FROM language_stat`).all() as Array<{
        repo_id: number;
        language: string;
        size: number;
      }>;
      const langsByRepo = new Map<number, Record<string, number>>();
      for (const l of langRows) {
        const map = langsByRepo.get(l.repo_id) ?? {};
        map[l.language] = l.size;
        langsByRepo.set(l.repo_id, map);
      }

      const labelRows = db
        .query(`SELECT id, repo_id, name, coalesce(color, '#888888') as color, coalesce(description, '') as description FROM label WHERE repo_id > 0`)
        .all() as Array<{ id: number; repo_id: number; name: string; color: string; description: string }>;
      const labelById = new Map<number, RepoLabel>();
      const labelsByRepo = new Map<number, RepoLabel[]>();
      for (const l of labelRows) {
        const entry: RepoLabel = { name: l.name, color: l.color.startsWith("#") ? l.color : `#${l.color}`, description: l.description };
        labelById.set(l.id, entry);
        const list = labelsByRepo.get(l.repo_id) ?? [];
        list.push(entry);
        labelsByRepo.set(l.repo_id, list);
      }

      const msRows = db
        .query(`SELECT id, repo_id, name, coalesce(is_closed, 0) as is_closed, deadline_unix FROM milestone ORDER BY id ASC`)
        .all() as Array<{ id: number; repo_id: number; name: string; is_closed: number; deadline_unix: number | null }>;
      const msById = new Map<number, string>();
      const msByRepo = new Map<number, RepoMilestone[]>();
      for (const m of msRows) {
        msById.set(m.id, m.name);
        const list = msByRepo.get(m.repo_id) ?? [];
        list.push({
          title: m.name,
          state: m.is_closed ? "closed" : "open",
          due_on: m.deadline_unix && m.deadline_unix > 0 ? unixIso(m.deadline_unix).slice(0, 10) : null,
        });
        msByRepo.set(m.repo_id, list);
      }

      const issueLabelRows = db.query(`SELECT issue_id, label_id FROM issue_label`).all() as Array<{ issue_id: number; label_id: number }>;
      const labelsByIssue = new Map<number, string[]>();
      for (const il of issueLabelRows) {
        const lbl = labelById.get(il.label_id);
        if (!lbl) continue;
        const list = labelsByIssue.get(il.issue_id) ?? [];
        list.push(lbl.name);
        labelsByIssue.set(il.issue_id, list);
      }

      const commentRows = db
        .query(`SELECT id, issue_id, poster_id, coalesce(original_author, '') as original_author, coalesce(content, '') as content, coalesce(created_unix, 0) as created_unix FROM comment WHERE type = 0 ORDER BY id ASC`)
        .all() as Array<{ id: number; issue_id: number; poster_id: number; original_author: string; content: string; created_unix: number }>;
      const commentsByIssue = new Map<number, IssueComment[]>();
      for (const c of commentRows) {
        const list = commentsByIssue.get(c.issue_id) ?? [];
        list.push({
          id: String(c.id),
          author: c.original_author || userById.get(c.poster_id) || "unknown",
          body: c.content,
          created_at: unixIso(c.created_unix),
        });
        commentsByIssue.set(c.issue_id, list);
      }

      const reviewRows = db
        .query(`SELECT id, issue_id, reviewer_id, coalesce(original_author, '') as original_author, type, coalesce(content, '') as content, coalesce(created_unix, 0) as created_unix FROM review ORDER BY id ASC`)
        .all() as Array<{ id: number; issue_id: number; reviewer_id: number; original_author: string; type: number; content: string; created_unix: number }>;
      const reviewsByIssue = new Map<number, PatchReview[]>();
      for (const r of reviewRows) {
        const list = reviewsByIssue.get(r.issue_id) ?? [];
        const verdict: PatchReview["verdict"] = r.type === 1 ? "approved" : r.type === 3 ? "changes_requested" : "comment";
        list.push({
          id: String(r.id),
          author: r.original_author || userById.get(r.reviewer_id) || "unknown",
          verdict,
          body: r.content,
          created_at: unixIso(r.created_unix),
        });
        reviewsByIssue.set(r.issue_id, list);
      }

      const prRows = db
        .query(`SELECT issue_id, coalesce(head_branch, '') as head_branch, coalesce(base_branch, 'main') as base_branch, coalesce(has_merged, 0) as has_merged, coalesce(status, 0) as status FROM pull_request`)
        .all() as Array<{ issue_id: number; head_branch: string; base_branch: string; has_merged: number; status: number }>;
      const prByIssue = new Map<number, { head_branch: string; base_branch: string; has_merged: number; status: number }>();
      for (const pr of prRows) prByIssue.set(pr.issue_id, pr);

      const issueRows = db
        .query(
          `SELECT id, repo_id, "index" as num, poster_id, coalesce(original_author, '') as original_author,
                  coalesce(name, '') as title, coalesce(content, '') as body, milestone_id,
                  coalesce(is_closed, 0) as is_closed, coalesce(is_pull, 0) as is_pull,
                  coalesce(created_unix, 0) as created_unix, coalesce(updated_unix, 0) as updated_unix
           FROM issue ORDER BY "index" DESC`,
        )
        .all() as Array<{
        id: number;
        repo_id: number;
        num: number;
        poster_id: number;
        original_author: string;
        title: string;
        body: string;
        milestone_id: number | null;
        is_closed: number;
        is_pull: number;
        created_unix: number;
        updated_unix: number;
      }>;
      const issuesByRepo = new Map<number, GitIssue[]>();
      const patchesByRepo = new Map<number, GitPatch[]>();
      for (const row of issueRows) {
        const author = row.original_author || userById.get(row.poster_id) || "unknown";
        if (row.is_pull) {
          const pr = prByIssue.get(row.id);
          const list = patchesByRepo.get(row.repo_id) ?? [];
          list.push({
            number: row.num,
            title: row.title,
            body: row.body,
            state: pr?.has_merged ? "merged" : row.is_closed ? "closed" : "open",
            author,
            head_branch: pr?.head_branch || "feature",
            base_branch: pr?.base_branch || "main",
            mergeable: !row.is_closed && pr?.status !== 2,
            labels: labelsByIssue.get(row.id) ?? [],
            checks: [],
            reviews: reviewsByIssue.get(row.id) ?? [],
            comments: commentsByIssue.get(row.id) ?? [],
            files: [],
            created_at: unixIso(row.created_unix),
            updated_at: unixIso(row.updated_unix),
          });
          patchesByRepo.set(row.repo_id, list);
        } else {
          const list = issuesByRepo.get(row.repo_id) ?? [];
          list.push({
            number: row.num,
            title: row.title,
            body: row.body,
            state: row.is_closed ? "closed" : "open",
            author,
            labels: labelsByIssue.get(row.id) ?? [],
            milestone: row.milestone_id ? (msById.get(row.milestone_id) ?? null) : null,
            assignees: [],
            comments: commentsByIssue.get(row.id) ?? [],
            created_at: unixIso(row.created_unix),
            updated_at: unixIso(row.updated_unix),
          });
          issuesByRepo.set(row.repo_id, list);
        }
      }

      const relRows = db
        .query(
          `SELECT id, repo_id, publisher_id, coalesce(tag_name, '') as tag_name, coalesce(title, '') as title,
                  coalesce(note, '') as note, coalesce(is_draft, 0) as is_draft, coalesce(is_prerelease, 0) as is_prerelease,
                  coalesce(is_tag, 0) as is_tag, coalesce(created_unix, 0) as created_unix
           FROM release ORDER BY created_unix DESC`,
        )
        .all() as Array<{
        id: number;
        repo_id: number;
        publisher_id: number;
        tag_name: string;
        title: string;
        note: string;
        is_draft: number;
        is_prerelease: number;
        is_tag: number;
        created_unix: number;
      }>;
      const releasesByRepo = new Map<number, GitRelease[]>();
      const tagsByRepo = new Map<number, string[]>();
      for (const r of relRows) {
        if (r.tag_name) {
          const tlist = tagsByRepo.get(r.repo_id) ?? [];
          if (!tlist.includes(r.tag_name)) tlist.push(r.tag_name);
          tagsByRepo.set(r.repo_id, tlist);
        }
        if (r.is_tag) continue;
        const list = releasesByRepo.get(r.repo_id) ?? [];
        list.push({
          id: String(r.id),
          tag_name: r.tag_name,
          title: r.title || r.tag_name,
          body: r.note,
          draft: Boolean(r.is_draft),
          prerelease: Boolean(r.is_prerelease),
          author: userById.get(r.publisher_id) || "unknown",
          published_at: unixIso(r.created_unix),
          assets: [],
        });
        releasesByRepo.set(r.repo_id, list);
      }

      const collabRows = db.query(`SELECT repo_id, user_id, mode FROM collaboration`).all() as Array<{
        repo_id: number;
        user_id: number;
        mode: number;
      }>;
      const collabsByRepo = new Map<number, RepoCollaborator[]>();
      for (const c of collabRows) {
        const uname = userById.get(c.user_id);
        if (!uname) continue;
        const list = collabsByRepo.get(c.repo_id) ?? [];
        list.push({ username: uname, permission: c.mode >= 3 ? "admin" : c.mode === 2 ? "write" : "read" });
        collabsByRepo.set(c.repo_id, list);
      }

      const bpRows = db
        .query(`SELECT id, repo_id, branch_name, coalesce(can_force_push, 0) as can_force_push, coalesce(required_approvals, 0) as required_approvals, coalesce(enable_status_check, 0) as enable_status_check FROM protected_branch`)
        .all() as Array<{
        id: number;
        repo_id: number;
        branch_name: string;
        can_force_push: number;
        required_approvals: number;
        enable_status_check: number;
      }>;
      const bpByRepo = new Map<number, BranchProtection[]>();
      for (const b of bpRows) {
        const list = bpByRepo.get(b.repo_id) ?? [];
        list.push({
          id: String(b.id),
          branch_pattern: b.branch_name,
          block_force_push: !b.can_force_push,
          require_approvals: b.required_approvals,
          require_ci: Boolean(b.enable_status_check),
        });
        bpByRepo.set(b.repo_id, list);
      }

      const hookRows = db
        .query(`SELECT id, repo_id, coalesce(url, '') as url, events, coalesce(is_active, 1) as is_active, last_status FROM webhook WHERE repo_id > 0`)
        .all() as Array<{ id: number; repo_id: number; url: string; events: string | null; is_active: number; last_status: number | null }>;
      const hooksByRepo = new Map<number, RepoWebhook[]>();
      for (const h of hookRows) {
        const list = hooksByRepo.get(h.repo_id) ?? [];
        list.push({
          id: String(h.id),
          url: h.url,
          events: parseWebhookEvents(h.events),
          active: Boolean(h.is_active),
          last_status: h.last_status || null,
        });
        hooksByRepo.set(h.repo_id, list);
      }

      const dkRows = db
        .query(`SELECT id, repo_id, coalesce(name, '') as name, coalesce(fingerprint, '') as fingerprint, coalesce(mode, 1) as mode, coalesce(created_unix, 0) as created_unix FROM deploy_key`)
        .all() as Array<{ id: number; repo_id: number; name: string; fingerprint: string; mode: number; created_unix: number }>;
      const dkByRepo = new Map<number, DeployKey[]>();
      for (const d of dkRows) {
        const list = dkByRepo.get(d.repo_id) ?? [];
        list.push({
          id: String(d.id),
          title: d.name,
          fingerprint: d.fingerprint,
          read_only: d.mode <= 1,
          created_at: unixIso(d.created_unix),
        });
        dkByRepo.set(d.repo_id, list);
      }

      const repoKeyById = new Map<number, string>();
      const repoMetaById = new Map<number, { owner: string; name: string }>();
      const allSeeds = new Set<string>();
      const repos: GitRepo[] = repoRows.map((r) => {
        repoKeyById.set(r.id, `${r.owner_name}/${r.name}`);
        repoMetaById.set(r.id, { owner: r.owner_name, name: r.name });
        const radicle = this.readRadicleRepoState(r);
        for (const s of radicle.seeds) allSeeds.add(s);
        const defBranch = r.default_branch || "main";
        const cached = this.hydratedCache.get(`${r.owner_name.toLowerCase()}/${r.lower_name}`);
        return {
          id: r.id,
          owner: r.owner_name,
          name: r.name,
          description: r.description,
          website: r.website,
          default_branch: cached?.default_branch ?? defBranch,
          private: Boolean(r.is_private),
          archived: Boolean(r.is_archived),
          topics: parseTopics(r.topics),
          stars: r.num_stars,
          watchers: r.num_watches,
          forks: r.num_forks,
          languages: langsByRepo.get(r.id) ?? {},
          branches: cached?.branches ?? (r.is_empty ? [] : [defBranch]),
          tags: cached?.tags ?? (tagsByRepo.get(r.id) ?? []),
          files: cached?.files ?? [],
          commits: cached?.commits ?? [],
          issues: issuesByRepo.get(r.id) ?? [],
          patches: patchesByRepo.get(r.id) ?? [],
          releases: releasesByRepo.get(r.id) ?? [],
          wiki_pages: cached?.wiki_pages ?? [],
          labels: labelsByRepo.get(r.id) ?? [],
          milestones: msByRepo.get(r.id) ?? [],
          collaborators: collabsByRepo.get(r.id) ?? [],
          branch_protections: bpByRepo.get(r.id) ?? [],
          webhooks: hooksByRepo.get(r.id) ?? [],
          deploy_keys: dkByRepo.get(r.id) ?? [],
          mirror_links: this.readMirrorLinks(r.id),
          radicle,
          updated_at: unixIso(r.updated_unix),
        };
      });

      const actRows = db
        .query(
          `SELECT id, op_type, act_user_id, repo_id, coalesce(ref_name, '') as ref_name, coalesce(content, '') as content, coalesce(created_unix, 0) as created_unix
           FROM action WHERE is_deleted = 0 AND is_private = 0 ORDER BY created_unix DESC LIMIT 60`,
        )
        .all() as Array<{ id: number; op_type: number; act_user_id: number; repo_id: number; ref_name: string; content: string; created_unix: number }>;
      const seenAct = new Set<string>();
      const activity: ActivityEvent[] = [];
      for (const a of actRows) {
        const rm = repoMetaById.get(a.repo_id);
        if (!rm) continue;
        const dedupKey = `${a.op_type}:${a.act_user_id}:${a.repo_id}:${a.ref_name}:${a.created_unix}`;
        if (seenAct.has(dedupKey)) continue;
        seenAct.add(dedupKey);
        const actor = userById.get(a.act_user_id) || rm.owner;
        const kind: ActivityEvent["kind"] =
          a.op_type === 6 || a.op_type === 10 || a.op_type === 12
            ? "issue"
            : a.op_type === 7 || a.op_type === 8 || a.op_type === 13
              ? "patch"
              : a.op_type === 16 || a.op_type === 18
                ? "release"
                : "push";
        const refShort = a.ref_name.replace(/^refs\/(heads|tags)\//, "");
        const summary =
          kind === "issue"
            ? `updated issue in ${rm.owner}/${rm.name}`
            : kind === "patch"
              ? `updated pull request in ${rm.owner}/${rm.name}`
              : kind === "release"
                ? `published ${refShort || "release"} in ${rm.owner}/${rm.name}`
                : `pushed to ${refShort || "main"} in ${rm.owner}/${rm.name}`;
        activity.push({
          id: `act-${a.id}`,
          actor,
          kind,
          repo_owner: rm.owner,
          repo_name: rm.name,
          summary,
          detail: refShort || a.content.slice(0, 80),
          href: repoHref(rm.owner, rm.name),
          created_at: unixIso(a.created_unix),
        });
      }

      const knownHosts = [
        ...parseKnownHostsFile(this.mirrorKnownHosts, true),
        ...parseKnownHostsFile(join(this.mirrorConfigDir, "known_hosts"), false),
      ];

      return {
        meta: {
          domain: this.domain,
          ssh_domain: this.sshDomain,
          ci_url: this.ciUrl,
          radicle_alias: this.radicleAlias,
          radicle_seeds: [...allSeeds],
          radicle_last_backup: latestBackupDate(this.backupsDir, "radicle-state.tar.zst"),
          gitea_last_backup: latestBackupDate(this.backupsDir, "gitea.db"),
          known_hosts: knownHosts,
        },
        users,
        orgs,
        repos,
        probes: this.readMirrorProbes(repoKeyById),
        activity,
      };
    } finally {
      db.close();
    }
  }

  private async readFiles(gitDir: string, ref: string, signal?: AbortSignal): Promise<RepoFile[]> {
    if (!isValidGitRef(ref)) return [];
    const ls = await this.runGit(["ls-tree", "-r", "-l", "--full-tree", ref, "--"], {
      gitDir,
      maxBytes: 4_194_304,
      signal,
      allowFail: true,
    });
    if (ls.exitCode !== 0 || !ls.stdout.trim()) return [];
    const entries: Array<{ oid: string; size: number; path: string }> = [];
    for (const line of ls.stdout.split(/\r?\n/)) {
      const m = /^\d+\s+blob\s+([0-9a-f]{40,64})\s+(\d+|-)\t(.+)$/.exec(line);
      if (m) entries.push({ oid: m[1]!, size: Number(m[2]) || 0, path: m[3]! });
    }
    const capped = entries.slice(0, 300);
    const nonce = randomBytes(8).toString("hex");
    const blobTag = `___BLOB_${nonce}___`;
    const commitTag = `___COMMIT_${nonce}___`;
    const fetchable = capped.filter(
      (entry) => entry.size <= MAX_TEXT_BLOB_BYTES && !BINARY_EXTS.has(extname(entry.path).toLowerCase()),
    );
    const uniqueOids = [...new Set(fetchable.map((e) => e.oid))];

    const [batchRes, logRes] = await Promise.all([
      uniqueOids.length
        ? this.runGit(["cat-file", `--batch=${blobTag}%(objectname)`], {
            gitDir,
            stdin: `${uniqueOids.join("\n")}\n`,
            maxBytes: 16_777_216,
            signal,
            allowFail: true,
          })
        : Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }),
      this.runGit(["log", "-n", "80", "--name-only", `--format=${commitTag}%x1f%H%x1f%s%x1f%aI%x1f%an`, ref, "--"], {
        gitDir,
        maxBytes: 4_194_304,
        signal,
        allowFail: true,
      }),
    ]);

    const blobMap = new Map<string, string>();
    if (batchRes.exitCode === 0 && batchRes.stdout) {
      const parts = batchRes.stdout.split(blobTag);
      for (let i = 1; i < parts.length; i++) {
        const chunk = parts[i]!;
        const nl = chunk.indexOf("\n");
        if (nl < 0) continue;
        const oid = chunk.slice(0, nl).trim();
        let body = chunk.slice(nl + 1);
        if (body.endsWith("\n")) body = body.slice(0, -1);
        if (!body.includes("\0")) blobMap.set(oid, body);
      }
    }

    const fileMeta = new Map<string, { sha: string; msg: string; date: string; author: string }>();
    let tipMeta: { sha: string; msg: string; date: string; author: string } | null = null;
    let curMeta: { sha: string; msg: string; date: string; author: string } | null = null;
    if (logRes.exitCode === 0 && logRes.stdout) {
      for (const line of logRes.stdout.split(/\r?\n/)) {
        if (line.startsWith(commitTag)) {
          const [, sha = "", msg = "", date = nowIso(), author = ""] = line.split("\x1f");
          curMeta = { sha, msg, date: date || nowIso(), author };
          if (!tipMeta) tipMeta = curMeta;
        } else if (curMeta && line.trim()) {
          const p = line.trim();
          if (!fileMeta.has(p)) fileMeta.set(p, curMeta);
        }
      }
    }

    const fallback = tipMeta ?? { sha: "", msg: "", date: nowIso(), author: "" };
    return capped.map((entry) => {
      const meta = fileMeta.get(entry.path) ?? fallback;
      return {
        path: entry.path,
        content: blobMap.get(entry.oid) ?? "",
        last_commit_sha: meta.sha,
        last_commit_msg: meta.msg,
        last_commit_at: meta.date,
        last_author: meta.author,
      };
    });
  }

  private async readCommits(gitDir: string, ref: string, signal?: AbortSignal): Promise<GitCommit[]> {
    if (!isValidGitRef(ref)) return [];
    const nonce = randomBytes(8).toString("hex");
    const commitTag = `___COMMIT_${nonce}___`;
    const patchTag = `___PATCH_${nonce}___`;
    const [logRes, patchRes] = await Promise.all([
      this.runGit(["log", "-n", "30", "--numstat", `--format=${commitTag}%x1f%H%x1f%s%x1f%an%x1f%aI`, ref, "--"], {
        gitDir,
        maxBytes: 2_097_152,
        signal,
        allowFail: true,
      }),
      this.runGit(["log", "-n", "12", "--patch", `--format=${patchTag}%H`, ref, "--"], {
        gitDir,
        maxBytes: 4_194_304,
        signal,
        allowFail: true,
      }),
    ]);
    if (logRes.exitCode !== 0 || !logRes.stdout.trim()) return [];

    const patchMap = new Map<string, string>();
    if (patchRes.exitCode === 0 && patchRes.stdout) {
      const sections = patchRes.stdout.split(patchTag);
      for (let i = 1; i < sections.length; i++) {
        const chunk = sections[i]!;
        const nl = chunk.indexOf("\n");
        if (nl < 0) continue;
        patchMap.set(chunk.slice(0, nl).trim(), chunk.slice(nl + 1).trimStart().slice(0, 32_768));
      }
    }

    const commits: GitCommit[] = [];
    let current: GitCommit | null = null;
    for (const line of logRes.stdout.split(/\r?\n/)) {
      if (line.startsWith(commitTag)) {
        const [, sha = "", message = "", author = "", date = nowIso()] = line.split("\x1f");
        if (!sha) continue;
        current = {
          sha,
          branch: ref,
          message,
          author,
          date: date || nowIso(),
          files_changed: 0,
          additions: 0,
          deletions: 0,
          diff: patchMap.get(sha) ?? "",
        };
        commits.push(current);
      } else if (current && line.includes("\t")) {
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        current.files_changed++;
        if (parts[0] !== "-") current.additions += Number(parts[0]) || 0;
        if (parts[1] !== "-") current.deletions += Number(parts[1]) || 0;
      }
    }
    return commits;
  }

  private async readWikiPages(owner: string, name: string, signal?: AbortSignal): Promise<WikiPage[]> {
    const wdir = this.bareWikiPath(owner, name);
    if (!existsSync(wdir)) return [];
    const sym = await this.runGit(["symbolic-ref", "--short", "HEAD"], { gitDir: wdir, signal, allowFail: true });
    const branch = sym.exitCode === 0 && sym.stdout.trim() ? sym.stdout.trim() : "master";
    const files = await this.readFiles(wdir, branch, signal);
    return files
      .filter((f) => f.path.endsWith(".md"))
      .map((f) => {
        const slug = f.path.replace(/\.md$/i, "");
        const firstHeading = /^#\s+(.+)$/m.exec(f.content)?.[1]?.trim() || slug;
        return {
          slug,
          title: firstHeading,
          content: f.content,
          updated_by: f.last_author || owner,
          updated_at: f.last_commit_at,
        };
      });
  }

  /* Hydrates bare git data on demand for a single viewed repository, cached by show-ref signature. */
  async hydrateRepo(repo: GitRepo, signal?: AbortSignal): Promise<GitRepo> {
    const gitDir = this.bareRepoPath(repo.owner, repo.name);
    if (!existsSync(gitDir)) return repo;
    const key = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
    const refsRes = await this.runGit(["show-ref"], { gitDir, signal, allowFail: true });
    const wdir = this.bareWikiPath(repo.owner, repo.name);
    const wRefs = existsSync(wdir) ? (await this.runGit(["show-ref"], { gitDir: wdir, signal, allowFail: true })).stdout : "";
    let headTxt = "";
    try {
      headTxt = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    } catch {
      headTxt = "";
    }
    const sig = `${headTxt}\n${refsRes.stdout}\n${wRefs}`;
    let data = this.hydratedCache.get(key);
    if (!data || data.sig !== sig) {
      const [branchesRes, tagsRes] = await Promise.all([
        this.runGit(["for-each-ref", "--format=%(refname:short)", "refs/heads"], { gitDir, signal, allowFail: true }),
        this.runGit(["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)", "refs/tags"], { gitDir, signal, allowFail: true }),
      ]);
      const branches = branchesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const tags = tagsRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const activeBranch = branches.includes(repo.default_branch) ? repo.default_branch : branches[0] ?? repo.default_branch;
      const [files, commits, wiki_pages] = await Promise.all([
        branches.length ? this.readFiles(gitDir, activeBranch, signal) : Promise.resolve([]),
        branches.length ? this.readCommits(gitDir, activeBranch, signal) : Promise.resolve([]),
        this.readWikiPages(repo.owner, repo.name, signal),
      ]);
      data = { sig, default_branch: activeBranch, branches, tags, files, commits, wiki_pages };
      this.hydratedCache.set(key, data);
    }

    const hydratedPatches = await Promise.all(
      repo.patches.map(async (p) => {
        if (p.files.length || !data!.branches.includes(p.base_branch)) return p;
        const headRef = data!.branches.includes(p.head_branch) ? p.head_branch : `refs/pull/${p.number}/head`;
        if (!isValidGitRef(p.base_branch) || !isValidGitRef(headRef)) return p;
        const [numstat, fullDiff] = await Promise.all([
          this.runGit(["diff", "--numstat", `${p.base_branch}...${headRef}`, "--"], { gitDir, signal, allowFail: true }),
          this.runGit(["diff", `${p.base_branch}...${headRef}`, "--"], { gitDir, maxBytes: 2_097_152, signal, allowFail: true }),
        ]);
        const checks = this.readCommitChecks(repo.id, headRef, gitDir);
        return {
          ...p,
          files: numstat.exitCode === 0 ? parseNumstatDiff(numstat.stdout, fullDiff.stdout) : [],
          checks,
        };
      }),
    );

    return {
      ...repo,
      default_branch: data.default_branch,
      branches: data.branches,
      tags: data.tags,
      files: data.files,
      commits: data.commits,
      wiki_pages: data.wiki_pages,
      patches: hydratedPatches,
    };
  }

  private readCommitChecks(repoId: number, _headRef: string, _gitDir: string): PatchCheck[] {
    const db = this.openDb();
    try {
      const rows = db
        .query(`SELECT context, state, coalesce(description, '') as description, coalesce(target_url, '') as target_url FROM commit_status WHERE repo_id = ? ORDER BY id DESC LIMIT 10`)
        .all(repoId) as Array<{ context: string; state: string; description: string; target_url: string }>;
      const seen = new Set<string>();
      const out: PatchCheck[] = [];
      for (const r of rows) {
        if (seen.has(r.context)) continue;
        seen.add(r.context);
        const state: PatchCheck["state"] = r.state === "success" ? "success" : r.state === "pending" ? "pending" : "failure";
        out.push({ context: r.context, state, description: r.description, target_url: r.target_url });
      }
      return out;
    } finally {
      db.close();
    }
  }

  async readFilesAtRef(owner: string, name: string, ref: string, signal?: AbortSignal): Promise<RepoFile[]> {
    const gitDir = this.bareRepoPath(owner, name);
    if (!existsSync(gitDir)) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    const cleanRef = ref.trim();
    if (!isValidGitRef(cleanRef)) throw new CliError("Invalid git ref", 400, "invalid_input");
    return this.readFiles(gitDir, cleanRef, signal);
  }

  archiveRepo(
    owner: string,
    name: string,
    ref: string,
    format: "tar.gz" | "zip",
    prefix: string,
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array> {
    const gitDir = this.bareRepoPath(owner, name);
    if (!existsSync(gitDir)) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    const cleanRef = ref.trim();
    if (!isValidGitRef(cleanRef)) throw new CliError("Invalid archive ref", 400, "invalid_input");
    const safePrefix = prefix.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+/, "") || "archive";
    return streamCommand({
      bin: this.gitBin,
      args: ["--git-dir", gitDir, "archive", `--format=${format}`, `--prefix=${safePrefix}/`, cleanRef, "--"],
      maxBytes: 100 * 1024 * 1024,
      signal,
    });
  }

  async createFolder(): Promise<void> {
    throw new CliError("Gitea namespaces are flat (owner/repo); create an organization instead.", 400, "invalid_input");
  }
  async renameFolder(): Promise<void> {
    throw new CliError("Nested folders are not supported in Gitea mode.", 400, "invalid_input");
  }
  async deleteFolder(): Promise<void> {
    throw new CliError("Nested folders are not supported in Gitea mode.", 400, "invalid_input");
  }

  async moveRepo(owner: string, name: string, targetOwner: string, targetName: string, actor: string, signal?: AbortSignal): Promise<GitRepo> {
    const cleanOwner = targetOwner.split("/")[0]!;
    if (cleanOwner.toLowerCase() !== owner.toLowerCase()) {
      await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/transfer`, {
        body: { new_owner: cleanOwner },
        actor,
        signal,
      });
    }
    if (targetName && targetName !== name) {
      await this.api("PATCH", `/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(name)}`, {
        body: { name: targetName },
        actor,
        signal,
      });
    }
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
    const snap = await this.snapshot(signal);
    const repo = snap.repos.find((r) => r.owner.toLowerCase() === cleanOwner.toLowerCase() && r.name.toLowerCase() === (targetName || name).toLowerCase());
    if (!repo) throw new CliError("Moved repository not found", 404, "not_found");
    return repo;
  }

  async createRepo(owner: string, name: string, description: string, isPrivate: boolean, actor: string, signal?: AbortSignal): Promise<GitRepo> {
    const cleanOwner = owner.split("/")[0] || actor;
    if (!isValidSegment(name)) throw new CliError("Invalid repository name", 400, "invalid_input");
    const isSelf = cleanOwner.toLowerCase() === actor.toLowerCase();
    const endpoint = isSelf ? "/user/repos" : `/orgs/${encodeURIComponent(cleanOwner)}/repos`;
    await this.api("POST", endpoint, {
      body: { name, description, private: isPrivate, auto_init: false, default_branch: "main" },
      actor,
      signal,
    });
    const snap = await this.snapshot(signal);
    const created = snap.repos.find((r) => r.owner.toLowerCase() === cleanOwner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase());
    if (!created) throw new CliError(`Repository ${cleanOwner}/${name} not found after creation`, 500, "cli_error");
    return created;
  }

  async updateRepo(
    owner: string,
    name: string,
    patch: { description?: string; website?: string; default_branch?: string; private?: boolean; archived?: boolean; topics?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const body: Record<string, unknown> = {};
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.website !== undefined) body.website = assertWebsite(patch.website);
    if (patch.default_branch !== undefined) body.default_branch = patch.default_branch;
    if (patch.private !== undefined) body.private = patch.private;
    if (patch.archived !== undefined) body.archived = patch.archived;
    if (Object.keys(body).length) {
      await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { body, actor, signal });
    }
    if (patch.topics !== undefined) {
      await this.api("PUT", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/topics`, {
        body: { topics: patch.topics },
        actor,
        signal,
      });
    }
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async deleteRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { actor, signal });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async forkRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<GitRepo> {
    const { data } = await this.api<{ owner?: { login?: string }; name?: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/forks`,
      { body: {}, actor, signal },
    );
    const snap = await this.snapshot(signal);
    const forkOwner = data.owner?.login || actor;
    const forkName = data.name || name;
    const found = snap.repos.find((r) => r.owner.toLowerCase() === forkOwner.toLowerCase() && r.name.toLowerCase() === forkName.toLowerCase());
    if (!found) throw new CliError("Forked repository not found", 500, "cli_error");
    return found;
  }

  async saveFile(owner: string, name: string, filePath: string, content: string, commitMsg: string, actor: string, signal?: AbortSignal): Promise<void> {
    const cleanPath = filePath.replace(/^\/+/, "");
    const encPath = cleanPath.split("/").map(encodeURIComponent).join("/");
    const existing = await this.api<{ sha?: string }>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encPath}`, {
      actor,
      signal,
      allowStatuses: [404],
    });
    const b64 = Buffer.from(content, "utf8").toString("base64");
    const method = existing.status === 200 && existing.data?.sha ? "PUT" : "POST";
    const body: Record<string, unknown> = { content: b64, message: commitMsg || `Update ${cleanPath}` };
    if (method === "PUT") body.sha = existing.data.sha;
    await this.api(method, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encPath}`, { body, actor, signal });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async deleteFile(owner: string, name: string, filePath: string, commitMsg: string, actor: string, signal?: AbortSignal): Promise<void> {
    const cleanPath = filePath.replace(/^\/+/, "");
    const encPath = cleanPath.split("/").map(encodeURIComponent).join("/");
    const existing = await this.api<{ sha?: string }>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encPath}`, {
      actor,
      signal,
    });
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${encPath}`, {
      body: { sha: existing.data?.sha, message: commitMsg || `Delete ${cleanPath}` },
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async toggleStar(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const check = await this.api("GET", `/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
      actor,
      signal,
      allowStatuses: [404],
    });
    if (check.status === 204 || check.status === 200) {
      await this.api("DELETE", `/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { actor, signal });
      return false;
    }
    await this.api("PUT", `/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { actor, signal });
    return true;
  }

  async toggleWatch(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const check = await this.api<{ subscribed?: boolean }>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/subscription`, {
      actor,
      signal,
      allowStatuses: [404],
    });
    if (check.status === 200 && check.data?.subscribed) {
      await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/subscription`, { actor, signal });
      return false;
    }
    await this.api("PUT", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/subscription`, { actor, signal });
    return true;
  }

  async createBranch(owner: string, name: string, branchName: string, fromRef: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches`, {
      body: { new_branch_name: branchName, old_ref_name: fromRef || undefined },
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async deleteBranch(owner: string, name: string, branchName: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches/${encodeURIComponent(branchName)}`, {
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async createLabel(owner: string, name: string, labelName: string, color: string, description: string, actor: string, signal?: AbortSignal): Promise<RepoLabel> {
    const hex = color.startsWith("#") ? color : `#${color}`;
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`, {
      body: { name: labelName, color: hex, description },
      actor,
      signal,
    });
    return { name: labelName, color: hex, description };
  }

  async deleteLabel(owner: string, name: string, labelName: string, actor: string, signal?: AbortSignal): Promise<void> {
    const { data } = await this.api<Array<{ id: number; name: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`, {
      actor,
      signal,
    });
    const found = data.find((l) => l.name.toLowerCase() === labelName.toLowerCase());
    if (found) {
      await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels/${found.id}`, { actor, signal });
    }
  }

  async createMilestone(owner: string, name: string, title: string, dueOn: string | null, actor: string, signal?: AbortSignal): Promise<RepoMilestone> {
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/milestones`, {
      body: { title, due_on: dueOn ? `${dueOn}T00:00:00Z` : undefined },
      actor,
      signal,
    });
    return { title, state: "open", due_on: dueOn };
  }

  async deleteMilestone(owner: string, name: string, title: string, actor: string, signal?: AbortSignal): Promise<void> {
    const { data } = await this.api<Array<{ id: number; title: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/milestones?state=all`, {
      actor,
      signal,
    });
    const found = data.find((m) => m.title.toLowerCase() === title.toLowerCase());
    if (found) {
      await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/milestones/${found.id}`, { actor, signal });
    }
  }

  async createIssue(owner: string, name: string, title: string, body: string, labels: string[], milestone: string | null, actor: string, signal?: AbortSignal): Promise<GitIssue> {
    const labelIds: number[] = [];
    if (labels.length) {
      const { data } = await this.api<Array<{ id: number; name: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`, { actor, signal });
      for (const l of labels) {
        const hit = data.find((x) => x.name.toLowerCase() === l.toLowerCase());
        if (hit) labelIds.push(hit.id);
      }
    }
    let milestoneId: number | undefined;
    if (milestone) {
      const { data } = await this.api<Array<{ id: number; title: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/milestones?state=all`, { actor, signal });
      milestoneId = data.find((m) => m.title.toLowerCase() === milestone.toLowerCase())?.id;
    }
    const { data } = await this.api<{ number: number; title: string; body: string; created_at: string; updated_at: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`,
      { body: { title, body, labels: labelIds.length ? labelIds : undefined, milestone: milestoneId }, actor, signal },
    );
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? body,
      state: "open",
      author: actor,
      labels,
      milestone,
      assignees: [],
      comments: [],
      created_at: data.created_at ?? nowIso(),
      updated_at: data.updated_at ?? nowIso(),
    };
  }

  async commentIssue(owner: string, name: string, num: number, body: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}/comments`, {
      body: { body },
      actor,
      signal,
    });
  }

  async setIssueState(owner: string, name: string, num: number, state: "open" | "closed", actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}`, {
      body: { state },
      actor,
      signal,
    });
  }

  async updateIssueMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[]; milestone?: string | null; assignees?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.assignees !== undefined) body.assignees = patch.assignees;
    if (patch.milestone !== undefined) {
      if (!patch.milestone) {
        body.milestone = 0;
      } else {
        const { data } = await this.api<Array<{ id: number; title: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/milestones?state=all`, { actor, signal });
        const hit = data.find((m) => m.title.toLowerCase() === patch.milestone!.toLowerCase());
        if (hit) body.milestone = hit.id;
      }
    }
    if (Object.keys(body).length) {
      await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}`, { body, actor, signal });
    }
    if (patch.labels !== undefined) {
      const { data } = await this.api<Array<{ id: number; name: string }>>("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`, { actor, signal });
      const ids = patch.labels
        .map((l) => data.find((x) => x.name.toLowerCase() === l.toLowerCase())?.id)
        .filter((x): x is number => typeof x === "number");
      await this.api("PUT", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}/labels`, {
        body: { labels: ids },
        actor,
        signal,
      });
    }
  }

  async createPatch(owner: string, name: string, title: string, body: string, headBranch: string, baseBranch: string, actor: string, signal?: AbortSignal): Promise<GitPatch> {
    const { data } = await this.api<{ number: number; title: string; body: string; created_at: string; updated_at: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls`,
      { body: { title, body, head: headBranch, base: baseBranch }, actor, signal },
    );
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? body,
      state: "open",
      author: actor,
      head_branch: headBranch,
      base_branch: baseBranch,
      mergeable: true,
      labels: [],
      checks: [],
      reviews: [],
      comments: [],
      files: [],
      created_at: data.created_at ?? nowIso(),
      updated_at: data.updated_at ?? nowIso(),
    };
  }

  async reviewPatch(owner: string, name: string, num: number, verdict: "approved" | "changes_requested" | "comment", body: string, path: string | null, line: number | null, actor: string, signal?: AbortSignal): Promise<void> {
    const event = verdict === "approved" ? "APPROVED" : verdict === "changes_requested" ? "REQUEST_CHANGES" : "COMMENT";
    const payload: Record<string, unknown> = { body, event };
    if (path && line) {
      payload.comments = [{ body, path, new_position: line }];
    }
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${num}/reviews`, {
      body: payload,
      actor,
      signal,
    });
  }

  async mergePatch(owner: string, name: string, num: number, method: "merge" | "squash" | "rebase", actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${num}/merge`, {
      body: { Do: method },
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async closePatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${num}`, {
      body: { state: "closed" },
      actor,
      signal,
    });
  }

  async reopenPatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${num}`, {
      body: { state: "open" },
      actor,
      signal,
    });
  }

  async updatePatchMeta(owner: string, name: string, num: number, patch: { title?: string; labels?: string[] }, actor: string, signal?: AbortSignal): Promise<void> {
    await this.updateIssueMeta(owner, name, num, patch, actor, signal);
  }

  async createRelease(owner: string, name: string, tagName: string, title: string, body: string, prerelease: boolean, draft: boolean, actor: string, signal?: AbortSignal): Promise<GitRelease> {
    const { data } = await this.api<{ id: number; tag_name: string; name: string; body: string; published_at: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases`,
      { body: { tag_name: tagName, name: title || tagName, body, prerelease, draft }, actor, signal },
    );
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
    return {
      id: String(data.id),
      tag_name: data.tag_name ?? tagName,
      title: data.name || title || tagName,
      body: data.body ?? body,
      draft,
      prerelease,
      author: actor,
      published_at: data.published_at ?? nowIso(),
      assets: [],
    };
  }

  async deleteRelease(owner: string, name: string, releaseId: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/${encodeURIComponent(releaseId)}`, {
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async saveWikiPage(owner: string, name: string, slug: string, title: string, content: string, actor: string, signal?: AbortSignal): Promise<WikiPage> {
    const b64 = Buffer.from(content, "utf8").toString("base64");
    const check = await this.api("GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/wiki/page/${encodeURIComponent(slug)}`, {
      actor,
      signal,
      allowStatuses: [404],
    });
    if (check.status === 200) {
      await this.api("PATCH", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/wiki/page/${encodeURIComponent(slug)}`, {
        body: { title: title || slug, content_base64: b64, message: `Update ${slug}` },
        actor,
        signal,
      });
    } else {
      await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/wiki/new`, {
        body: { title: title || slug, content_base64: b64, message: `Create ${slug}` },
        actor,
        signal,
      });
    }
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
    return { slug, title: title || slug, content, updated_by: actor, updated_at: nowIso() };
  }

  async deleteWikiPage(owner: string, name: string, slug: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/wiki/page/${encodeURIComponent(slug)}`, {
      actor,
      signal,
    });
    this.hydratedCache.delete(`${owner.toLowerCase()}/${name.toLowerCase()}`);
  }

  async probeMirror(owner: string, name: string, url: string): Promise<MirrorProbe> {
    const parsed = parseSshUrl(url);
    if (!parsed) throw new CliError("Not an SSH URL such as git@github.com:owner/repo.git", 400, "invalid_input");
    const row = this.findRepoRow(owner, name);
    if (!row) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    const probeId = randomBytes(16).toString("hex");
    const spoolFile = join(this.mirrorConfigDir, "spool", "probe", `${probeId}.json`);
    writeJsonAtomic(spoolFile, { url: url.trim(), repo: row.id });
    return {
      id: probeId,
      repo_key: `${row.owner_name}/${row.name}`,
      url: url.trim(),
      kind: "ok",
      read: true,
      write: true,
      modes: ["push", "pull", "two-way"],
      reason: "Probe queued for git-mirror-probe",
      host_name: hostKeyName(parsed.host, parsed.port),
      at: nowIso(),
    };
  }

  async saveMirrorLink(owner: string, name: string, url: string, mode: MirrorMode, actor: string): Promise<void> {
    if (!parseSshUrl(url)) throw new CliError("Not an SSH URL such as git@github.com:owner/repo.git", 400, "invalid_input");
    const row = this.findRepoRow(owner, name);
    if (!row) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    if (row.is_private || row.visibility !== 0) {
      throw new CliError("Mirrors carry only public repositories", 400, "invalid_input");
    }
    const cfgPath = join(this.mirrorConfigDir, "links", `${row.id}.json`);
    const existing = readJson<{ links?: Array<{ url: string; mode: string; by?: string; added?: number; probe?: unknown }> }>(cfgPath, {});
    const links = Array.isArray(existing.links) ? [...existing.links] : [];
    const cleanUrl = url.trim();
    const cur = links.find((l) => l.url === cleanUrl);
    if (cur) {
      cur.mode = mode;
    } else {
      links.push({ url: cleanUrl, mode, by: actor, added: Math.floor(Date.now() / 1000) });
    }
    writeJsonAtomic(cfgPath, { owner: row.owner_name.toLowerCase(), repo: row.lower_name, links });
    this.kickMirrorSync(row.id);
  }

  async removeMirrorLink(owner: string, name: string, url: string): Promise<void> {
    const row = this.findRepoRow(owner, name);
    if (!row) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    const cfgPath = join(this.mirrorConfigDir, "links", `${row.id}.json`);
    const existing = readJson<{ links?: Array<{ url: string; mode: string }> }>(cfgPath, {});
    const next = (existing.links ?? []).filter((l) => l.url !== url.trim());
    writeJsonAtomic(cfgPath, { owner: row.owner_name.toLowerCase(), repo: row.lower_name, links: next });
    this.kickMirrorSync(row.id);
  }

  async syncMirror(owner: string, name: string): Promise<void> {
    const row = this.findRepoRow(owner, name);
    if (!row) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    this.kickMirrorSync(row.id);
  }

  private kickMirrorSync(repoId: number): void {
    const dir = join(this.mirrorConfigDir, "spool", "sync");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, String(repoId)), "", { mode: 0o664 });
  }

  async setOwnerMirrorNamespace(owner: string, namespace: string): Promise<void> {
    const cleanOwner = owner.trim();
    if (!isValidSegment(cleanOwner)) {
      throw new CliError("Invalid owner name", 400, "invalid_input");
    }
    const ownersDir = resolve(this.mirrorConfigDir, "owners");
    const path = resolve(ownersDir, `${cleanOwner.toLowerCase()}.json`);
    if (!path.startsWith(`${ownersDir}/`)) {
      throw new CliError("Invalid owner path", 400, "invalid_input");
    }
    const clean = namespace.trim().replace(/\/+$/, "");
    if (!clean) {
      if (existsSync(path)) unlinkSync(path);
      return;
    }
    if (!isValidNamespace(clean)) {
      throw new CliError("Not an SSH namespace such as git@github.com:my-org", 400, "invalid_input");
    }
    writeJsonAtomic(path, { namespace: clean, by: "page", at: Math.floor(Date.now() / 1000) });
  }

  async trustMirrorHostkey(host: string, keyType: string, keyBody: string): Promise<void> {
    const cleanHost = host.trim();
    const cleanType = keyType.trim();
    const cleanKey = keyBody.trim();
    if (!cleanHost || !cleanType || !cleanKey) throw new CliError("Host, key type, and key are required", 400, "invalid_input");
    if (/[\r\n\s\0]/.test(cleanHost) || /[\r\n\s\0]/.test(cleanType) || /[\r\n\s\0]/.test(cleanKey)) {
      throw new CliError("Host key fields must not contain whitespace or control characters", 400, "invalid_input");
    }
    if (cleanHost.startsWith("@") || !HOST_NAME_RE.test(cleanHost)) {
      throw new CliError("Invalid SSH host name", 400, "invalid_input");
    }
    if (!HOST_KEY_TYPES.has(cleanType)) {
      throw new CliError("Unsupported SSH host key type", 400, "invalid_input");
    }
    if (!HOST_KEY_BODY_RE.test(cleanKey)) {
      throw new CliError("Invalid SSH host key payload", 400, "invalid_input");
    }
    const khPath = join(this.mirrorConfigDir, "known_hosts");
    const lines = existsSync(khPath) ? readFileSync(khPath, "utf8").split(/\r?\n/).filter(Boolean) : [];
    const line = `${cleanHost} ${cleanType} ${cleanKey}`;
    if (!lines.includes(line)) {
      lines.push(line);
      mkdirSync(this.mirrorConfigDir, { recursive: true });
      const tmp = `${khPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, `${lines.join("\n")}\n`, { mode: 0o664 });
      renameSync(tmp, khPath);
    }
  }

  async updateRadicleSettings(owner: string, name: string, publish: boolean, scope: RadicleScope): Promise<void> {
    const row = this.findRepoRow(owner, name);
    if (!row) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    const path = join(this.radicleSyncDir, "settings", `${row.id}.json`);
    writeJsonAtomic(path, { publish, scope });
  }

  async addBranchProtection(owner: string, name: string, pattern: string, blockForcePush: boolean, requireApprovals: number, requireCi: boolean, actor: string, signal?: AbortSignal): Promise<BranchProtection> {
    await this.api("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branch_protections`, {
      body: {
        rule_name: pattern,
        branch_name: pattern,
        enable_push: true,
        required_approvals: requireApprovals,
        enable_status_check: requireCi,
      },
      actor,
      signal,
    });
    return { id: pattern, branch_pattern: pattern, block_force_push: blockForcePush, require_approvals: requireApprovals, require_ci: requireCi };
  }

  async deleteBranchProtection(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void> {
    const snap = await this.snapshot(signal);
    const repo = snap.repos.find((r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase());
    const bp = repo?.branch_protections.find((b) => b.id === id || b.branch_pattern === id);
    const target = bp?.branch_pattern ?? id;
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branch_protections/${encodeURIComponent(target)}`, {
      actor,
      signal,
    });
  }

  async addCollaborator(owner: string, name: string, username: string, permission: "read" | "write" | "admin", actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("PUT", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(username)}`, {
      body: { permission },
      actor,
      signal,
    });
  }

  async removeCollaborator(owner: string, name: string, username: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(username)}`, {
      actor,
      signal,
    });
  }

  async addWebhook(owner: string, name: string, url: string, events: string[], actor: string, signal?: AbortSignal): Promise<RepoWebhook> {
    const { data } = await this.api<{ id: number }>("POST", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/hooks`, {
      body: { type: "gitea", active: true, events: events.length ? events : ["push"], config: { url, content_type: "json" } },
      actor,
      signal,
    });
    return { id: String(data.id), url, events: events.length ? events : ["push"], active: true, last_status: null };
  }

  async deleteWebhook(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/hooks/${encodeURIComponent(id)}`, { actor, signal });
  }

  async addDeployKey(owner: string, name: string, title: string, key: string, readOnly: boolean, actor: string, signal?: AbortSignal): Promise<DeployKey> {
    const { data } = await this.api<{ id: number; fingerprint?: string; created_at?: string }>(
      "POST",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/keys`,
      { body: { title, key, read_only: readOnly }, actor, signal },
    );
    return { id: String(data.id), title, fingerprint: data.fingerprint ?? sha256Fingerprint(key), read_only: readOnly, created_at: data.created_at ?? nowIso() };
  }

  async deleteDeployKey(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/keys/${encodeURIComponent(id)}`, { actor, signal });
  }

  async updateUserProfile(
    username: string,
    patch: { full_name?: string; bio?: string; location?: string; website?: string; radicle_did?: string | null },
    signal?: AbortSignal,
  ): Promise<void> {
    const cleanUser = username.trim();
    if (!isValidSegment(cleanUser)) throw new CliError("Invalid username", 400, "invalid_input");
    const body: Record<string, unknown> = {};
    if (patch.full_name !== undefined) body.full_name = patch.full_name;
    if (patch.bio !== undefined) body.description = patch.bio;
    if (patch.location !== undefined) body.location = patch.location;
    if (patch.website !== undefined) body.website = assertWebsite(patch.website);
    if (Object.keys(body).length) {
      await this.api("PATCH", `/admin/users/${encodeURIComponent(cleanUser)}`, { body, signal });
    }
    if (patch.radicle_did !== undefined) {
      const cleanDid = (patch.radicle_did ?? "").trim();
      if (cleanDid && !RADICLE_DID_RE.test(cleanDid)) {
        throw new CliError("Invalid Radicle DID", 400, "invalid_input");
      }
      const usersDir = resolve(this.radicleSyncDir, "users");
      const path = resolve(usersDir, `${cleanUser.toLowerCase()}.json`);
      if (!path.startsWith(`${usersDir}/`)) throw new CliError("Invalid user path", 400, "invalid_input");
      if (cleanDid) writeJsonAtomic(path, { did: cleanDid });
      else if (existsSync(path)) unlinkSync(path);
    }
  }

  async addSshKey(username: string, title: string, key: string, signal?: AbortSignal): Promise<SshKey> {
    const { data } = await this.api<{ id: number; fingerprint?: string; key_type?: string; created_at?: string }>("POST", "/user/keys", {
      body: { title, key },
      actor: username,
      signal,
    });
    return {
      id: String(data.id),
      title,
      fingerprint: data.fingerprint ?? sha256Fingerprint(key),
      key_type: data.key_type || key.trim().split(/\s+/)[0] || "ssh-ed25519",
      created_at: data.created_at ?? nowIso(),
    };
  }

  async deleteSshKey(username: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/user/keys/${encodeURIComponent(id)}`, { actor: username, signal });
  }

  async addGpgKey(username: string, armoredKey: string, email: string, signal?: AbortSignal): Promise<GpgKey> {
    const { data } = await this.api<{ id: number; key_id?: string }>("POST", "/user/gpg_keys", {
      body: { armored_public_key: armoredKey },
      actor: username,
      signal,
    });
    return { id: String(data.id), key_id: data.key_id ?? armoredKey.slice(0, 16), email, expires_at: null };
  }

  async deleteGpgKey(username: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/user/gpg_keys/${encodeURIComponent(id)}`, { actor: username, signal });
  }

  async createAccessToken(username: string, name: string, scopes: string[], signal?: AbortSignal): Promise<IssuedTokenResult> {
    const cleanUser = username.trim();
    if (!isValidSegment(cleanUser)) throw new CliError("Invalid username", 400, "invalid_input");
    const cleanName = name.trim() || `token-${Date.now()}`;
    if (cleanName.startsWith("-") || /[\r\n\0]/.test(cleanName)) {
      throw new CliError("Invalid token name", 400, "invalid_input");
    }
    const cleanScopes = scopes.map((s) => s.trim()).filter(Boolean);
    if (cleanScopes.some((s) => !/^[a-z0-9:._-]+$/i.test(s))) {
      throw new CliError("Invalid token scope", 400, "invalid_input");
    }
    if (!this.giteaBin) {
      throw new CliError("GITEA_BIN is not configured for token generation", 503, "unavailable");
    }
    const args = ["--config", this.giteaConfig, "admin", "user", "generate-access-token", "--username", cleanUser, "--raw", "--token-name", cleanName];
    if (cleanScopes.length) args.push("--scopes", cleanScopes.join(","));
    const res = await runCommand({
      bin: this.giteaBin,
      args,
      env: { GITEA_WORK_DIR: this.giteaWorkDir, HOME: this.giteaWorkDir },
      timeoutMs: 15_000,
      signal,
    });
    if (res.exitCode !== 0) {
      throw classifyCliError(res.stderr || res.stdout, "gitea token generation failed");
    }
    const token = res.stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
    return {
      label: `Access token "${cleanName}" (shown once)`,
      token,
      command: token,
    };
  }

  async revokeAccessToken(username: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/users/${encodeURIComponent(username)}/tokens/${encodeURIComponent(id)}`, { actor: username, signal });
  }

  async createOrg(name: string, fullName: string, description: string, actor: string, signal?: AbortSignal): Promise<GitOrg> {
    await this.api("POST", "/orgs", {
      body: { username: name, full_name: fullName || name, description, visibility: "public" },
      actor,
      signal,
    });
    return { name, full_name: fullName || name, description, visibility: "public", mirror_namespace: null, members: [actor], teams: [] };
  }

  async updateOrg(orgName: string, patch: { full_name?: string; description?: string; website?: string; visibility?: "public" | "limited" | "private" }, actor: string, signal?: AbortSignal): Promise<void> {
    const body = { ...patch };
    if (body.website !== undefined) body.website = assertWebsite(body.website);
    await this.api("PATCH", `/orgs/${encodeURIComponent(orgName)}`, { body, actor, signal });
  }

  async addOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void> {
    const { data } = await this.api<Array<{ id: number; name: string }>>("GET", `/orgs/${encodeURIComponent(orgName)}/teams`, { actor, signal });
    const owners = data.find((t) => t.name.toLowerCase() === "owners") ?? data[0];
    if (!owners) throw new CliError(`No team found in organization ${orgName}`, 404, "not_found");
    await this.api("PUT", `/teams/${owners.id}/members/${encodeURIComponent(username)}`, { actor, signal });
  }

  async removeOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/orgs/${encodeURIComponent(orgName)}/members/${encodeURIComponent(username)}`, { actor, signal });
  }
}
