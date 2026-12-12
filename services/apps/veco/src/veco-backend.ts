import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../../../lib";
import type { GitBackend } from "./backend";
import {
  encodePathSegments,
  folderSubpathOf,
  normalizeNamespace,
  rootOwnerOf,
  splitNamespace,
  type AccessToken,
  type ActivityEvent,
  type BranchProtection,
  type DeployKey,
  type GitCommit,
  type GitFolder,
  type GitIssue,
  type GitOrg,
  type GitPatch,
  type GitRelease,
  type GitRepo,
  type GitSnapshot,
  type GitUser,
  type GpgKey,
  type IssuedTokenResult,
  type KnownHostEntry,
  type MirrorHealth,
  type MirrorLink,
  type MirrorMode,
  type MirrorProbe,
  type PatchReview,
  type RadicleScope,
  type RepoFile,
  type RepoLabel,
  type RepoMilestone,
  type RepoWebhook,
  type SshKey,
  type WikiPage,
} from "./types";

export interface VecoGitOptions {
  socketPath?: string;
  baseUrl?: string;
  stateDir?: string;
  adminUser?: string;
  adminGroup?: string;
  domain?: string;
  sshDomain?: string;
  ciUrl?: string;
  radicleAlias?: string;
}

interface VecoUserRecord {
  username: string;
  display_name?: string;
  email?: string;
  is_admin?: boolean;
  did?: string | null;
  mirror_namespace?: string | null;
  gpg_keys?: Array<{ id: string; key_id: string; public_key: string; created_at: string }>;
  created_at?: string;
}

interface VecoSshKeyRecord {
  id: string;
  fingerprint: string;
  public_key: string;
  title: string;
  kind: { kind: "user"; username: string } | { kind: "deploy"; repo_uuid: string; writable: boolean };
  created_at: string;
}

interface VecoTokenRecord {
  id: string;
  name: string;
  username: string;
  prefix: string;
  scopes: string[];
  created_at: string;
}

interface VecoOrgRecord {
  name: string;
  display_name?: string;
  description?: string;
  visibility?: "public" | "limited" | "private";
  members?: Array<{ username: string; role: "owner" | "member" }>;
  teams?: Array<{ name: string; description?: string; permission: "read" | "write" | "admin"; members: string[] }>;
}

interface VecoMirrorLink {
  id: string;
  name: string;
  remote_url: string;
  direction: "push" | "pull" | "two_way";
  enabled: boolean;
  state: "idle" | "synced" | "ahead" | "behind" | "diverged" | "error";
  last_sync_at?: string | null;
  last_error?: string | null;
}

interface VecoWebhook {
  id: string;
  url: string;
  events: string[];
  active: boolean;
}

interface VecoRepoRecord {
  uuid: string;
  path: string;
  rid?: string | null;
  private: boolean;
  archived: boolean;
  description: string;
  default_branch: string;
  topics: string[];
  stars: string[];
  watchers: string[];
  webhooks: VecoWebhook[];
  mirrors: VecoMirrorLink[];
  radicle: {
    published: boolean;
    rid?: string | null;
    delegates: string[];
    last_sync_at?: string | null;
  };
  ci_statuses?: Array<{
    commit: string;
    context: string;
    state: string;
    target_url?: string | null;
    description: string;
  }>;
  updated_at: string;
}

interface VecoFolderEntry {
  name: string;
  path: string;
  kind: "folder" | "repo";
}

interface VecoRadStatus {
  enabled: boolean;
  nid?: string;
  node_online?: boolean;
  seeds?: string[];
}

interface VecoSummary {
  repo: VecoRepoRecord;
  languages?: Array<{ language: string; bytes: number }>;
  latest_ci_statuses?: Array<{
    commit: string;
    context: string;
    state: string;
    target_url?: string | null;
    description: string;
  }>;
}

interface VecoBranchInfo {
  name: string;
}

interface VecoTagInfo {
  name: string;
}

interface VecoCommitInfo {
  oid: string;
  author_name: string;
  authored_at: string;
  subject: string;
  message: string;
}

interface VecoTreeEntry {
  name: string;
  path: string;
  kind: "blob" | "tree" | "symlink" | "submodule";
  size?: number | null;
}

interface VecoBlob {
  path: string;
  is_binary: boolean;
  text?: string | null;
}

interface VecoIssue {
  id: string;
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  assignees: string[];
  comments: Array<{ id: string; author: string; body: string; created_at: string }>;
  created_at: string;
  updated_at: string;
}

interface VecoPatch {
  id: string;
  number: number;
  title: string;
  description: string;
  state: "open" | "draft" | "merged" | "archived";
  author: string;
  base_branch: string;
  head_branch: string;
  labels: string[];
  reviews: Array<{
    id: string;
    reviewer: string;
    verdict: "accept" | "reject" | "comment";
    summary: string;
    created_at: string;
  }>;
  comments: Array<{
    id: string;
    author: string;
    body: string;
    location?: { file_path: string; line: number } | null;
    created_at: string;
  }>;
  created_at: string;
  updated_at: string;
}

interface VecoRelease {
  tag: string;
  title: string;
  body: string;
  author: string;
  created_at: string;
  links?: Array<{ name: string; size?: number | null }>;
}

interface VecoWikiInfo {
  slug: string;
  path: string;
}

interface VecoProbeReport {
  remote_url: string;
  reachable: boolean;
  latency_ms: number;
  ref_count: number;
  error?: string | null;
}

const MAX_TREE_ENTRIES = 25_000;
const MAX_BLOB_BYTES = 262_144;
const PRELOAD_ALL_LIMIT = 40;
const README_OR_BOOK_RE = /(?:^|\/)(?:readme(?:\.[a-z0-9]+)?|book\.toml|docs\.toml|summary\.md)$|^(?:book|docs)\/.*\.md$/i;

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function stableId(key: string): number {
  const hex = createHash("sha256").update(key.toLowerCase()).digest("hex").slice(0, 8);
  return (parseInt(hex, 16) % 900_000) + 1;
}

function splitRepoPath(fullPath: string): { owner: string; name: string } {
  const segs = splitNamespace(fullPath);
  if (segs.length < 2) return { owner: segs[0] ?? "", name: "" };
  return {
    owner: segs.slice(0, -1).join("/"),
    name: segs[segs.length - 1]!,
  };
}

function repoApiPath(owner: string, name: string, op: string): string {
  const full = `${normalizeNamespace(owner)}/${name.trim()}`;
  return `/api/v1/veco/repo/${encodePathSegments(full)}/-/${op}`;
}

function mapMirrorMode(dir: VecoMirrorLink["direction"]): MirrorMode {
  if (dir === "push") return "push";
  if (dir === "pull") return "pull";
  return "two-way";
}

function mapMirrorHealth(st: VecoMirrorLink["state"]): MirrorHealth {
  switch (st) {
    case "synced":
      return "ok";
    case "ahead":
      return "ahead";
    case "diverged":
      return "diverged";
    case "error":
      return "unreachable";
    default:
      return "pending";
  }
}

function mapIssue(raw: VecoIssue): GitIssue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.description,
    state: raw.state,
    author: raw.author,
    radicle_id: raw.id,
    labels: raw.labels ?? [],
    milestone: null,
    assignees: raw.assignees ?? [],
    comments: (raw.comments ?? []).map((c) => ({
      id: c.id,
      author: c.author,
      body: c.body,
      created_at: c.created_at,
    })),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

function mapPatch(raw: VecoPatch): GitPatch {
  const state: GitPatch["state"] =
    raw.state === "merged" ? "merged" : raw.state === "archived" ? "closed" : "open";
  const reviews: PatchReview[] = (raw.reviews ?? []).map((r) => ({
    id: r.id,
    author: r.reviewer,
    verdict: r.verdict === "accept" ? "approved" : r.verdict === "reject" ? "changes_requested" : "comment",
    body: r.summary,
    created_at: r.created_at,
  }));
  for (const c of raw.comments ?? []) {
    if (c.location) {
      reviews.push({
        id: c.id,
        author: c.author,
        verdict: "comment",
        body: c.body,
        path: c.location.file_path,
        line: c.location.line,
        created_at: c.created_at,
      });
    }
  }
  return {
    number: raw.number,
    title: raw.title,
    body: raw.description,
    state,
    author: raw.author,
    radicle_patch_id: raw.id,
    head_branch: raw.head_branch,
    base_branch: raw.base_branch,
    mergeable: state === "open",
    labels: raw.labels ?? [],
    checks: [],
    reviews,
    comments: (raw.comments ?? [])
      .filter((c) => !c.location)
      .map((c) => ({
        id: c.id,
        author: c.author,
        body: c.body,
        created_at: c.created_at,
      })),
    files: [],
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

function parseKnownHostsFile(path: string): KnownHostEntry[] {
  if (!path || !existsSync(path)) return [];
  const entries: KnownHostEntry[] = [];
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const host = parts[0]!.split(",")[0]!.replace(/^\[(.+)\]:\d+$/, "$1");
    const keyType = parts[1]!;
    const keyBody = parts[2]!;
    entries.push({
      host,
      key_type: keyType,
      fingerprint: `SHA256:${createHash("sha256").update(keyBody).digest("base64").replace(/=+$/, "")}`,
      pinned: true,
    });
  }
  return entries;
}

function mirrorNameForUrl(url: string, existing: VecoMirrorLink[]): string {
  const used = new Set(existing.map((m) => m.name));
  const m = /@([^:/]+)|https?:\/\/([^/]+)/.exec(url);
  const host = (m?.[1] || m?.[2] || "remote").toLowerCase();
  const base = host.includes("github.com")
    ? "github"
    : host.includes("codeberg.org")
      ? "codeberg"
      : host.includes("gitlab.com")
        ? "gitlab"
        : host.replace(/[^a-z0-9_-]/g, "-") || "mirror";
  let name = base;
  let i = 2;
  while (used.has(name)) name = `${base}-${i++}`;
  return name;
}

function mapRepoRecord(rec: VecoRepoRecord): GitRepo {
  const { owner, name } = splitRepoPath(rec.path);
  return {
    id: stableId(rec.path),
    owner,
    name,
    description: rec.description ?? "",
    website: "",
    default_branch: rec.default_branch || "main",
    private: Boolean(rec.private),
    archived: Boolean(rec.archived),
    topics: rec.topics ?? [],
    stars: rec.stars?.length ?? 0,
    watchers: rec.watchers?.length ?? 0,
    forks: 0,
    languages: {},
    branches: [rec.default_branch || "main"],
    tags: [],
    files: [],
    commits: [],
    issues: [],
    patches: [],
    releases: [],
    wiki_pages: [],
    labels: [],
    milestones: [],
    collaborators: [],
    branch_protections: [],
    webhooks: (rec.webhooks ?? []).map((w) => ({
      id: w.id,
      url: w.url,
      events: w.events ?? [],
      active: w.active !== false,
      last_status: null,
    })),
    deploy_keys: [],
    mirror_links: (rec.mirrors ?? []).map((m) => ({
      url: m.remote_url,
      mode: mapMirrorMode(m.direction),
      status: mapMirrorHealth(m.state),
      message: m.last_error || (m.state === "synced" ? "synced" : m.state),
      last_sync: m.last_sync_at ?? null,
      diverged: [],
      ahead: [],
      extra: [],
      added_at: m.last_sync_at ?? rec.updated_at,
    })),
    radicle: {
      publish: Boolean(rec.radicle?.published),
      scope: "all",
      rid: rec.rid ?? rec.radicle?.rid ?? null,
      published: Boolean(rec.radicle?.published),
      seeds: [],
      delegates: (rec.radicle?.delegates ?? []).map((did) => ({ alias: did, did })),
      updated: rec.radicle?.last_sync_at ?? null,
      blocked: [],
    },
    updated_at: rec.updated_at || nowIso(),
  };
}

export class VecoGitBackend implements GitBackend {
  private readonly socketPath: string;
  private readonly baseUrl: string;
  private readonly stateDir: string;
  private readonly adminUser: string;
  private readonly adminGroup: string;
  private readonly domain: string;
  private readonly sshDomain: string;
  private readonly ciUrl: string;
  private readonly radicleAlias: string;
  private readonly adminUsers = new Set<string>();
  private readonly probes: MirrorProbe[] = [];
  private readonly activity: ActivityEvent[] = [];

  constructor(opts: VecoGitOptions = {}) {
    this.socketPath = opts.socketPath ?? process.env.VECO_SOCKET ?? "";
    this.baseUrl = (opts.baseUrl ?? process.env.VECO_API ?? "http://veco").replace(/\/+$/, "");
    this.stateDir = opts.stateDir ?? process.env.VECO_STATE_DIR ?? "";
    this.adminUser = opts.adminUser ?? process.env.VECO_ADMIN_USER ?? this.detectInitialAdmin();
    this.adminGroup = opts.adminGroup ?? process.env.VECO_ADMIN_GROUP ?? "veco_admin";
    this.domain = opts.domain ?? process.env.GIT_DOMAIN ?? "veco.bresilla.com";
    this.sshDomain = opts.sshDomain ?? process.env.GIT_SSH_DOMAIN ?? this.domain;
    this.ciUrl = opts.ciUrl ?? process.env.GIT_CI_URL ?? "https://cast.bresilla.com";
    this.radicleAlias = opts.radicleAlias ?? process.env.RADICLE_ALIAS ?? "bresilla";
    this.adminUsers.add(this.adminUser.toLowerCase());
  }

  private detectInitialAdmin(): string {
    if (this.stateDir) {
      try {
        const users = JSON.parse(readFileSync(join(this.stateDir, "users.json"), "utf8")) as VecoUserRecord[];
        const firstAdmin = users.find((u) => u.is_admin && u.username);
        if (firstAdmin) return firstAdmin.username;
      } catch {
        // Fall through to default admin username.
      }
    }
    return "bresilla";
  }

  private buildHeaders(actor?: string, forceAdmin = false): Record<string, string> {
    const user = (actor || this.adminUser).trim();
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-forwarded-preferred-username": user,
    };
    if (forceAdmin || this.adminUsers.has(user.toLowerCase())) {
      headers["x-forwarded-groups"] = this.adminGroup;
    }
    return headers;
  }

  private async rawFetch(
    path: string,
    opts: { method?: string; body?: unknown; actor?: string; forceAdmin?: boolean; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const headers = this.buildHeaders(opts.actor, opts.forceAdmin);
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const init: RequestInit & { unix?: string } = {
      method: opts.method ?? "GET",
      headers,
      body,
      signal: opts.signal,
    };
    if (this.socketPath) {
      init.unix = this.socketPath;
    }
    return fetch(`${this.baseUrl}${path}`, init);
  }

  private async request<T>(
    path: string,
    opts: { method?: string; body?: unknown; actor?: string; forceAdmin?: boolean; signal?: AbortSignal } = {},
  ): Promise<T> {
    const res = await this.rawFetch(path, opts);
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `veco API ${res.status}: ${text || res.statusText}`;
      const code =
        res.status === 404
          ? "not_found"
          : res.status === 403 || res.status === 401
            ? "forbidden"
            : res.status === 400 || res.status === 409
              ? "invalid_input"
              : "unavailable";
      throw new CliError(errMsg, res.status, code);
    }
    return parsed as T;
  }

  async ensureSignedInUser(username: string, isAdmin: boolean, signal?: AbortSignal): Promise<void> {
    const lower = username.trim().toLowerCase();
    if (!lower) return;
    if (isAdmin) this.adminUsers.add(lower);
    else this.adminUsers.delete(lower);
    try {
      await this.request("/api/v1/veco/whoami", { actor: lower, forceAdmin: isAdmin, signal });
    } catch {
      // Ignore transient startup failure so rendering still proceeds.
    }
  }

  private recordActivity(ev: Omit<ActivityEvent, "id" | "created_at">): void {
    this.activity.unshift({
      ...ev,
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      created_at: nowIso(),
    });
    if (this.activity.length > 100) this.activity.length = 100;
  }

  private async discoverFolders(repos: GitRepo[], rootNamespaces: string[], signal?: AbortSignal): Promise<GitFolder[]> {
    const seen = new Map<string, GitFolder>();
    const addChain = (full: string) => {
      const segs = splitNamespace(full);
      if (segs.length < 2) return;
      const root = segs[0]!;
      for (let i = 1; i < segs.length; i++) {
        const rel = segs.slice(1, i + 1).join("/");
        const fp = `${root}/${rel}`;
        if (!seen.has(fp.toLowerCase())) {
          seen.set(fp.toLowerCase(), { root, path: rel, full_path: fp });
        }
      }
    };
    for (const r of repos) {
      if (folderSubpathOf(r.owner)) addChain(r.owner);
    }
    const walk = async (ns: string, depth: number): Promise<void> => {
      if (depth > 4) return;
      try {
        const entries = await this.request<VecoFolderEntry[]>(
          `/api/v1/veco/folders?path=${encodeURIComponent(ns)}`,
          { forceAdmin: true, signal },
        );
        for (const e of entries) {
          if (e.kind === "folder") {
            addChain(e.path);
            await walk(e.path, depth + 1);
          }
        }
      } catch {
        // Ignore folders not present on disk.
      }
    };
    await Promise.all(rootNamespaces.map((ns) => walk(ns, 0)));
    return [...seen.values()].sort((a, b) => a.full_path.localeCompare(b.full_path));
  }

  async snapshot(signal?: AbortSignal): Promise<GitSnapshot> {
    const [rawUsers, rawOrgs, rawRepos, rawTokens, radStatus] = await Promise.all([
      this.request<VecoUserRecord[]>("/api/v1/veco/users", { forceAdmin: true, signal }),
      this.request<VecoOrgRecord[]>("/api/v1/veco/orgs", { forceAdmin: true, signal }),
      this.request<VecoRepoRecord[]>("/api/v1/veco/repos", { forceAdmin: true, signal }),
      this.request<VecoTokenRecord[]>("/api/v1/veco/tokens", { forceAdmin: true, signal }).catch(() => [] as VecoTokenRecord[]),
      this.request<VecoRadStatus>("/api/v1/veco/rad/status", { forceAdmin: true, signal }).catch(
        () => ({ enabled: false, seeds: [] }) as VecoRadStatus,
      ),
    ]);

    for (const u of rawUsers) {
      if (u.is_admin) this.adminUsers.add(u.username.toLowerCase());
    }

    const keysByUser = new Map<string, SshKey[]>();
    await Promise.all(
      rawUsers.map(async (u) => {
        try {
          const keys = await this.request<VecoSshKeyRecord[]>(
            `/api/v1/veco/users/${encodeURIComponent(u.username)}/keys`,
            { forceAdmin: true, signal },
          );
          keysByUser.set(
            u.username.toLowerCase(),
            keys.map((k) => ({
              id: k.id,
              title: k.title,
              fingerprint: k.fingerprint,
              key_type: k.public_key.split(/\s+/)[0] ?? "ssh-ed25519",
              public_key: k.public_key,
              created_at: k.created_at,
            })),
          );
        } catch {
          keysByUser.set(u.username.toLowerCase(), []);
        }
      }),
    );

    const tokensByUser = new Map<string, AccessToken[]>();
    for (const t of rawTokens) {
      const key = t.username.toLowerCase();
      const arr = tokensByUser.get(key) ?? [];
      arr.push({
        id: t.id,
        name: t.name,
        sha1_last_eight: t.prefix,
        scopes: t.scopes ?? [],
        created_at: t.created_at,
      });
      tokensByUser.set(key, arr);
    }

    const users: GitUser[] = rawUsers.map((u) => ({
      username: u.username,
      full_name: u.display_name || u.username,
      email: u.email || `${u.username}@${this.domain}`,
      bio: "",
      is_admin: Boolean(u.is_admin),
      radicle_did: u.did ?? null,
      mirror_namespace: u.mirror_namespace ?? null,
      created_at: u.created_at ?? nowIso(),
      ssh_keys: keysByUser.get(u.username.toLowerCase()) ?? [],
      gpg_keys: (u.gpg_keys ?? []).map((g) => ({
        id: g.id,
        key_id: g.key_id,
        email: g.public_key,
        expires_at: null,
      })),
      tokens: tokensByUser.get(u.username.toLowerCase()) ?? [],
    }));

    const orgs: GitOrg[] = rawOrgs.map((o) => {
      const members = (o.members ?? []).map((m) => m.username);
      const owners = (o.members ?? []).filter((m) => m.role === "owner").map((m) => m.username);
      const teams = (o.teams ?? []).map((t) => ({
        name: t.name,
        permission: t.permission,
        members: t.members ?? [],
      }));
      if (owners.length > 0 && !teams.some((t) => t.permission === "admin" || t.name.toLowerCase() === "owners")) {
        teams.unshift({ name: "Owners", permission: "admin", members: owners });
      }
      return {
        name: o.name,
        full_name: o.display_name || o.name,
        description: o.description ?? "",
        visibility: o.visibility ?? "public",
        mirror_namespace: null,
        members,
        teams,
      };
    });

    const repos = rawRepos.map(mapRepoRecord);
    const seeds = radStatus.seeds ?? [];
    for (const r of repos) {
      if (r.radicle.published && seeds.length > 0) {
        r.radicle.seeds = seeds;
      }
    }

    const rootNamespaces = [
      ...new Set([
        ...users.map((u) => u.username),
        ...orgs.map((o) => o.name),
        ...repos.map((r) => rootOwnerOf(r.owner)),
      ]),
    ];
    const folders = await this.discoverFolders(repos, rootNamespaces, signal);

    const knownHostsPath = this.stateDir ? join(this.stateDir, "mirror", "known_hosts") : "";

    return {
      meta: {
        domain: this.domain,
        ssh_domain: this.sshDomain,
        ci_url: this.ciUrl,
        radicle_alias: this.radicleAlias,
        radicle_seeds: seeds,
        radicle_last_backup: nowIso(),
        veco_last_backup: nowIso(),
        known_hosts: parseKnownHostsFile(knownHostsPath),
      },
      users,
      orgs,
      folders,
      repos,
      probes: [...this.probes],
      activity: [...this.activity],
    };
  }

  async readFileContent(owner: string, name: string, ref: string, filePath: string, signal?: AbortSignal): Promise<string> {
    const qs = new URLSearchParams({ path: filePath });
    if (ref) qs.set("rev", ref);
    const blob = await this.request<VecoBlob>(
      `${repoApiPath(owner, name, "blob")}?${qs.toString()}`,
      { forceAdmin: true, signal },
    ).catch(() => null);
    if (!blob || blob.is_binary) return "";
    return blob.text ?? "";
  }

  async readFilesAtRef(owner: string, name: string, ref: string, signal?: AbortSignal): Promise<RepoFile[]> {
    const discovered: VecoTreeEntry[] = [];
    let queue: string[] = [""];
    const dirBatch = 16;

    while (queue.length > 0 && discovered.length < MAX_TREE_ENTRIES) {
      const nextQueue: string[] = [];
      for (let i = 0; i < queue.length && discovered.length < MAX_TREE_ENTRIES; i += dirBatch) {
        const slice = queue.slice(i, i + dirBatch);
        const results = await Promise.all(
          slice.map(async (dirPath) => {
            const qs = new URLSearchParams();
            if (ref) qs.set("rev", ref);
            if (dirPath) qs.set("path", dirPath);
            return this.request<VecoTreeEntry[]>(
              `${repoApiPath(owner, name, "tree")}?${qs.toString()}`,
              { forceAdmin: true, signal },
            ).catch(() => [] as VecoTreeEntry[]);
          }),
        );
        for (const entries of results) {
          for (const e of entries) {
            if (discovered.length >= MAX_TREE_ENTRIES) break;
            if (e.kind === "tree") {
              nextQueue.push(e.path);
            } else if (e.kind === "blob" || e.kind === "symlink") {
              discovered.push(e);
            }
          }
        }
      }
      queue = nextQueue;
    }

    discovered.sort((a, b) => a.path.localeCompare(b.path));
    const preloadAll = discovered.length <= PRELOAD_ALL_LIMIT;
    const toFetch = discovered.filter(
      (e) =>
        e.kind === "blob" &&
        (e.size ?? 0) <= MAX_BLOB_BYTES &&
        (preloadAll || README_OR_BOOK_RE.test(e.path)),
    );

    const contentByPath = new Map<string, string>();
    const blobBatch = 12;
    for (let i = 0; i < toFetch.length; i += blobBatch) {
      const slice = toFetch.slice(i, i + blobBatch);
      const loaded = await Promise.all(
        slice.map(async (entry) => ({
          path: entry.path,
          content: await this.readFileContent(owner, name, ref, entry.path, signal),
        })),
      );
      for (const item of loaded) {
        contentByPath.set(item.path, item.content);
      }
    }

    return discovered.map((entry) => ({
      path: entry.path,
      content: contentByPath.get(entry.path) ?? "",
      last_commit_sha: "",
      last_commit_msg: "",
      last_commit_at: "",
      last_author: "",
    }));
  }

  async hydrateRepo(repo: GitRepo, signal?: AbortSignal): Promise<GitRepo> {
    const { owner, name } = repo;
    const [summary, branches, tags, commits, issues, patches, releases, wikiList, deployKeys, files] = await Promise.all([
      this.request<VecoSummary>(repoApiPath(owner, name, "summary"), { forceAdmin: true, signal }).catch(() => null),
      this.request<VecoBranchInfo[]>(repoApiPath(owner, name, "branches"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoTagInfo[]>(repoApiPath(owner, name, "tags"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoCommitInfo[]>(`${repoApiPath(owner, name, "commits")}?limit=30`, { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoIssue[]>(repoApiPath(owner, name, "issues"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoPatch[]>(repoApiPath(owner, name, "patches"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoRelease[]>(repoApiPath(owner, name, "releases"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoWikiInfo[]>(repoApiPath(owner, name, "wiki"), { forceAdmin: true, signal }).catch(() => []),
      this.request<VecoSshKeyRecord[]>(repoApiPath(owner, name, "deploy-keys"), { forceAdmin: true, signal }).catch(() => []),
      this.readFilesAtRef(owner, name, repo.default_branch, signal).catch(() => []),
    ]);

    const base = summary?.repo ? mapRepoRecord(summary.repo) : { ...repo };
    const languages: Record<string, number> = {};
    for (const l of summary?.languages ?? []) {
      languages[l.language] = l.bytes;
    }

    const mappedCommits: GitCommit[] = commits.map((c) => ({
      sha: c.oid,
      branch: base.default_branch,
      message: c.subject || c.message,
      author: c.author_name,
      date: c.authored_at,
      files_changed: 0,
      additions: 0,
      deletions: 0,
      diff: "",
    }));
    const latest = mappedCommits[0];
    if (latest) {
      for (const f of files) {
        if (!f.last_commit_sha) {
          f.last_commit_sha = latest.sha;
          f.last_commit_msg = latest.message;
          f.last_commit_at = latest.date;
          f.last_author = latest.author;
        }
      }
    }

    const wikiPages: WikiPage[] = await Promise.all(
      wikiList.slice(0, 30).map(async (w) => {
        const detail = await this.request<{ slug: string; content: string }>(
          `${repoApiPath(owner, name, "wiki")}?path=${encodeURIComponent(w.slug)}`,
          { forceAdmin: true, signal },
        ).catch(() => ({ slug: w.slug, content: "" }));
        return {
          slug: detail.slug,
          title: detail.slug.replaceAll("-", " "),
          content: detail.content,
          updated_by: rootOwnerOf(owner),
          updated_at: base.updated_at,
        };
      }),
    );

    const mappedReleases: GitRelease[] = releases.map((r) => ({
      id: r.tag,
      tag_name: r.tag,
      title: r.title,
      body: r.body,
      draft: false,
      prerelease: r.tag.includes("-"),
      author: r.author,
      published_at: r.created_at,
      assets: (r.links ?? []).map((l, idx) => ({
        id: `${r.tag}-${idx}`,
        name: l.name,
        size_bytes: l.size ?? 0,
        download_count: 0,
      })),
    }));

    const mappedDeployKeys: DeployKey[] = deployKeys.map((dk) => ({
      id: dk.id,
      title: dk.title,
      fingerprint: dk.fingerprint,
      public_key: dk.public_key,
      read_only: dk.kind.kind === "deploy" ? !dk.kind.writable : true,
      created_at: dk.created_at,
    }));

    return {
      ...base,
      languages,
      branches: branches.length ? branches.map((b) => b.name) : [base.default_branch],
      tags: tags.map((t) => t.name),
      files,
      commits: mappedCommits,
      issues: issues.map(mapIssue),
      patches: patches.map(mapPatch),
      releases: mappedReleases,
      wiki_pages: wikiPages,
      deploy_keys: mappedDeployKeys,
      radicle: {
        ...base.radicle,
        seeds: repo.radicle.seeds,
      },
    };
  }

  archiveRepo(
    owner: string,
    name: string,
    ref: string,
    format: "tar.gz" | "zip",
    _prefix: string,
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array> {
    const qs = new URLSearchParams({ rev: ref, format });
    const urlPath = `${repoApiPath(owner, name, "archive")}?${qs.toString()}`;
    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        try {
          const res = await this.rawFetch(urlPath, { forceAdmin: true, signal });
          if (!res.ok || !res.body) {
            controller.error(new Error(`archive failed: HTTP ${res.status}`));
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

  // Folders & Repositories
  async createFolder(rootOwner: string, folderPath: string, actor: string, signal?: AbortSignal): Promise<void> {
    const full = `${normalizeNamespace(rootOwner)}/${normalizeNamespace(folderPath)}`;
    await this.request("/api/v1/veco/folders", { method: "POST", body: { path: full }, actor, signal });
  }

  async renameFolder(rootOwner: string, oldPath: string, newPath: string, actor: string, signal?: AbortSignal): Promise<void> {
    const root = normalizeNamespace(rootOwner);
    await this.request("/api/v1/veco/folders/mv", {
      method: "POST",
      body: { src: `${root}/${normalizeNamespace(oldPath)}`, dst: `${root}/${normalizeNamespace(newPath)}` },
      actor,
      signal,
    });
  }

  async deleteFolder(rootOwner: string, folderPath: string, actor: string, signal?: AbortSignal): Promise<void> {
    const full = `${normalizeNamespace(rootOwner)}/${normalizeNamespace(folderPath)}`;
    await this.request(`/api/v1/veco/folders?path=${encodeURIComponent(full)}`, { method: "DELETE", actor, signal });
  }

  async moveRepo(
    owner: string,
    name: string,
    targetOwner: string,
    targetName: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const dst = `${normalizeNamespace(targetOwner)}/${targetName.trim()}`;
    const rec = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "mv"), {
      method: "POST",
      body: { dst },
      actor,
      signal,
    });
    return mapRepoRecord(rec);
  }

  async createRepo(
    owner: string,
    name: string,
    description: string,
    isPrivate: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const path = `${normalizeNamespace(owner)}/${name.trim()}`;
    const rec = await this.request<VecoRepoRecord>("/api/v1/veco/repos", {
      method: "POST",
      body: { path, description, private: isPrivate },
      actor,
      signal,
    });
    return mapRepoRecord(rec);
  }

  async updateRepo(
    owner: string,
    name: string,
    patch: { description?: string; website?: string; default_branch?: string; private?: boolean; archived?: boolean; topics?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(repoApiPath(owner, name, "settings"), {
      method: "POST",
      body: {
        description: patch.description,
        default_branch: patch.default_branch,
        private: patch.private,
        topics: patch.topics,
      },
      actor,
      signal,
    });
    if (patch.archived !== undefined) {
      await this.request(repoApiPath(owner, name, "archive-toggle"), {
        method: "POST",
        body: { archived: patch.archived },
        actor,
        signal,
      });
    }
  }

  async deleteRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "trash"), { method: "POST", body: {}, actor, signal });
  }

  async forkRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<GitRepo> {
    const rec = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "fork"), {
      method: "POST",
      body: { dst: `${actor}/${name}` },
      actor,
      signal,
    });
    return mapRepoRecord(rec);
  }

  async saveFile(
    owner: string,
    name: string,
    filePath: string,
    content: string,
    commitMsg: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const info = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "info"), { actor, signal });
    await this.request(repoApiPath(owner, name, "file"), {
      method: "POST",
      body: { branch: info.default_branch || "main", path: filePath, content, message: commitMsg },
      actor,
      signal,
    });
  }

  async deleteFile(
    owner: string,
    name: string,
    filePath: string,
    _commitMsg: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const info = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "info"), { actor, signal });
    const qs = new URLSearchParams({ rev: info.default_branch || "main", path: filePath });
    await this.request(`${repoApiPath(owner, name, "file")}?${qs.toString()}`, { method: "DELETE", actor, signal });
  }

  async toggleStar(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const info = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "info"), { actor, signal });
    const currently = (info.stars ?? []).some((s) => s.toLowerCase() === actor.toLowerCase());
    await this.request(repoApiPath(owner, name, "star"), {
      method: "POST",
      body: { starred: !currently },
      actor,
      signal,
    });
    return !currently;
  }

  async toggleWatch(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const info = await this.request<VecoRepoRecord>(repoApiPath(owner, name, "info"), { actor, signal });
    const currently = (info.watchers ?? []).some((w) => w.toLowerCase() === actor.toLowerCase());
    await this.request(repoApiPath(owner, name, "watch"), {
      method: "POST",
      body: { watching: !currently },
      actor,
      signal,
    });
    return !currently;
  }

  async createBranch(owner: string, name: string, branchName: string, fromRef: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "branch"), {
      method: "POST",
      body: { name: branchName, target: fromRef },
      actor,
      signal,
    });
  }

  async deleteBranch(owner: string, name: string, branchName: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`${repoApiPath(owner, name, "branch")}?rev=${encodeURIComponent(branchName)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  async createLabel(
    _owner: string,
    _name: string,
    labelName: string,
    color: string,
    description: string,
  ): Promise<RepoLabel> {
    return { name: labelName, color, description };
  }

  async deleteLabel(): Promise<void> {}

  async createMilestone(_owner: string, _name: string, title: string, dueOn: string | null): Promise<RepoMilestone> {
    return { title, state: "open", due_on: dueOn };
  }

  async deleteMilestone(): Promise<void> {}

  // Issues (native Radicle COBs)
  async createIssue(
    owner: string,
    name: string,
    title: string,
    body: string,
    labels: string[],
    _milestone: string | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitIssue> {
    const issue = await this.request<VecoIssue>(repoApiPath(owner, name, "issues"), {
      method: "POST",
      body: { title, body, labels, assignees: [] },
      actor,
      signal,
    });
    this.recordActivity({
      actor,
      kind: "issue",
      repo_owner: owner,
      repo_name: name,
      summary: `Opened issue #${issue.number}: ${issue.title}`,
      detail: body.slice(0, 140),
      href: `/${encodePathSegments(owner)}/${encodeURIComponent(name)}/-/issues/${issue.number}`,
    });
    return mapIssue(issue);
  }

  async commentIssue(owner: string, name: string, num: number, body: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "issues/comment"), {
      method: "POST",
      body: { id: String(num), body },
      actor,
      signal,
    });
  }

  async setIssueState(owner: string, name: string, num: number, state: "open" | "closed", actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "issues/state"), {
      method: "POST",
      body: { id: String(num), state },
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
    const current = await this.request<VecoIssue>(`${repoApiPath(owner, name, "issues")}?id=${num}`, { actor, signal });
    if (patch.title !== undefined && patch.title !== current.title) {
      await this.request(repoApiPath(owner, name, "issues/edit"), {
        method: "POST",
        body: { id: String(num), title: patch.title },
        actor,
        signal,
      });
    }
    if (patch.labels !== undefined) {
      const next = new Set(patch.labels);
      const prev = new Set(current.labels ?? []);
      const add = [...next].filter((x) => !prev.has(x));
      const remove = [...prev].filter((x) => !next.has(x));
      if (add.length || remove.length) {
        await this.request(repoApiPath(owner, name, "issues/label"), {
          method: "POST",
          body: { id: String(num), add, remove },
          actor,
          signal,
        });
      }
    }
    if (patch.assignees !== undefined) {
      const next = new Set(patch.assignees);
      const prev = new Set(current.assignees ?? []);
      const add = [...next].filter((x) => !prev.has(x));
      const remove = [...prev].filter((x) => !next.has(x));
      if (add.length || remove.length) {
        await this.request(repoApiPath(owner, name, "issues/assign"), {
          method: "POST",
          body: { id: String(num), add, remove },
          actor,
          signal,
        });
      }
    }
  }

  // Patches (native Radicle COBs)
  async createPatch(
    owner: string,
    name: string,
    title: string,
    body: string,
    headBranch: string,
    baseBranch: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitPatch> {
    const patch = await this.request<VecoPatch>(repoApiPath(owner, name, "patches"), {
      method: "POST",
      body: { title, body, head: headBranch, base: baseBranch },
      actor,
      signal,
    });
    return mapPatch(patch);
  }

  async reviewPatch(
    owner: string,
    name: string,
    num: number,
    verdict: "approved" | "changes_requested" | "comment",
    body: string,
    path: string | null,
    line: number | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (path && line) {
      await this.request(repoApiPath(owner, name, "patches/comment"), {
        method: "POST",
        body: { id: String(num), body, file_path: path, line },
        actor,
        signal,
      });
      return;
    }
    const mapped = verdict === "approved" ? "accept" : verdict === "changes_requested" ? "reject" : "comment";
    await this.request(repoApiPath(owner, name, "patches/review"), {
      method: "POST",
      body: { id: String(num), verdict: mapped, summary: body },
      actor,
      signal,
    });
  }

  async mergePatch(
    owner: string,
    name: string,
    num: number,
    method: "merge" | "squash" | "rebase",
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(repoApiPath(owner, name, "patches/merge"), {
      method: "POST",
      body: { id: String(num), strategy: method },
      actor,
      signal,
    });
  }

  async closePatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "patches/state"), {
      method: "POST",
      body: { id: String(num), state: "archived" },
      actor,
      signal,
    });
  }

  async reopenPatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "patches/state"), {
      method: "POST",
      body: { id: String(num), state: "open" },
      actor,
      signal,
    });
  }

  async updatePatchMeta(): Promise<void> {}

  // Releases & Wiki
  async createRelease(
    owner: string,
    name: string,
    tagName: string,
    title: string,
    body: string,
    prerelease: boolean,
    draft: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRelease> {
    const rel = await this.request<VecoRelease>(repoApiPath(owner, name, "release"), {
      method: "POST",
      body: { tag: tagName, title: title || tagName, body },
      actor,
      signal,
    });
    return {
      id: rel.tag,
      tag_name: rel.tag,
      title: rel.title,
      body: rel.body,
      draft,
      prerelease,
      author: rel.author,
      published_at: rel.created_at,
      assets: [],
    };
  }

  async deleteRelease(owner: string, name: string, releaseId: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`${repoApiPath(owner, name, "release")}?rev=${encodeURIComponent(releaseId)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  async saveWikiPage(
    owner: string,
    name: string,
    slug: string,
    title: string,
    content: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<WikiPage> {
    await this.request(repoApiPath(owner, name, "wiki"), {
      method: "POST",
      body: { slug, content, message: `update wiki: ${title || slug}` },
      actor,
      signal,
    });
    return { slug, title: title || slug, content, updated_by: actor, updated_at: nowIso() };
  }

  async deleteWikiPage(owner: string, name: string, slug: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`${repoApiPath(owner, name, "wiki")}?path=${encodeURIComponent(slug)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  // Two-Way Mirror
  async probeMirror(owner: string, name: string, url: string, signal?: AbortSignal): Promise<MirrorProbe> {
    const rep = await this.request<VecoProbeReport>(repoApiPath(owner, name, "mirrors/probe"), {
      method: "POST",
      body: { url },
      forceAdmin: true,
      signal,
    });
    const probe: MirrorProbe = {
      id: `probe-${Date.now()}`,
      repo_key: `${owner}/${name}`.toLowerCase(),
      url: rep.remote_url,
      kind: rep.reachable ? "ok" : rep.error?.toLowerCase().includes("host key") ? "hostkey" : "error",
      read: rep.reachable,
      write: rep.reachable,
      modes: rep.reachable ? ["pull", "push", "two-way"] : [],
      reason: rep.reachable ? `${rep.ref_count} refs (${rep.latency_ms}ms)` : (rep.error || "unreachable"),
      at: nowIso(),
    };
    this.probes.unshift(probe);
    if (this.probes.length > 40) this.probes.length = 40;
    return probe;
  }

  async saveMirrorLink(owner: string, name: string, url: string, mode: MirrorMode, actor: string, signal?: AbortSignal): Promise<void> {
    const existing = await this.request<Array<[string, VecoMirrorLink]>>(repoApiPath(owner, name, "mirrors"), {
      actor,
      signal,
    }).catch(() => []);
    const links = existing.map(([, m]) => m);
    const match = links.find((m) => m.remote_url === url.trim());
    if (match) {
      await this.request(`${repoApiPath(owner, name, "mirrors")}?id=${encodeURIComponent(match.id)}`, {
        method: "DELETE",
        actor,
        signal,
      });
    }
    const mirrorName = match?.name ?? mirrorNameForUrl(url, links);
    await this.request(repoApiPath(owner, name, "mirrors"), {
      method: "POST",
      body: {
        name: mirrorName,
        url: url.trim(),
        direction: mode === "two-way" ? "both" : mode,
      },
      actor,
      signal,
    });
  }

  async removeMirrorLink(owner: string, name: string, url: string, actor: string, signal?: AbortSignal): Promise<void> {
    const existing = await this.request<Array<[string, VecoMirrorLink]>>(repoApiPath(owner, name, "mirrors"), {
      actor,
      signal,
    });
    const match = existing.map(([, m]) => m).find((m) => m.remote_url === url.trim() || m.id === url || m.name === url);
    if (!match) throw new CliError(`Mirror not found: ${url}`, 404, "not_found");
    await this.request(`${repoApiPath(owner, name, "mirrors")}?id=${encodeURIComponent(match.id)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  async syncMirror(owner: string, name: string, signal?: AbortSignal): Promise<void> {
    await this.request(repoApiPath(owner, name, "mirrors/sync"), { method: "POST", body: {}, forceAdmin: true, signal });
  }

  async setOwnerMirrorNamespace(): Promise<void> {
    throw new CliError("Set user mirror namespaces with: veco mirror namespace <user> <ns>", 400, "invalid_input");
  }

  async trustMirrorHostkey(host: string, keyType: string, fingerprint: string): Promise<void> {
    if (!this.stateDir) {
      throw new CliError("Use veco mirror trust-hostkey to pin SSH host keys", 400, "invalid_input");
    }
    const path = join(this.stateDir, "mirror", "known_hosts");
    mkdirSync(dirname(path), { recursive: true });
    const line = `${host.trim()} ${keyType.trim()} ${fingerprint.trim()}`;
    const prev = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (!prev.split(/\r?\n/).includes(line)) {
      const next = prev && !prev.endsWith("\n") ? `${prev}\n${line}\n` : `${prev}${line}\n`;
      writeFileSync(path, next, { mode: 0o640 });
    }
  }

  // Radicle P2P
  async updateRadicleSettings(owner: string, name: string, publish: boolean, _scope: RadicleScope, signal?: AbortSignal): Promise<void> {
    const op = publish ? "rad/publish" : "rad/unpublish";
    await this.request(repoApiPath(owner, name, op), { method: "POST", body: {}, forceAdmin: true, signal });
  }

  // Repo Settings: Webhooks, Deploy Keys, Policy-backed ACL
  async addBranchProtection(): Promise<BranchProtection> {
    throw new CliError("Configure branch protection rules in veco ACL policy (/api/v1/veco/acl/policy)", 400, "invalid_input");
  }

  async deleteBranchProtection(): Promise<void> {
    throw new CliError("Configure branch protection rules in veco ACL policy (/api/v1/veco/acl/policy)", 400, "invalid_input");
  }

  async addCollaborator(): Promise<void> {
    throw new CliError("Configure repository access rules in veco ACL policy (/api/v1/veco/acl/policy)", 400, "invalid_input");
  }

  async removeCollaborator(): Promise<void> {
    throw new CliError("Configure repository access rules in veco ACL policy (/api/v1/veco/acl/policy)", 400, "invalid_input");
  }

  async addWebhook(owner: string, name: string, url: string, events: string[], actor: string, signal?: AbortSignal): Promise<RepoWebhook> {
    const wh = await this.request<VecoWebhook>(repoApiPath(owner, name, "webhooks"), {
      method: "POST",
      body: { url, events: events.length ? events : ["push"] },
      actor,
      signal,
    });
    return { id: wh.id, url: wh.url, events: wh.events, active: wh.active, last_status: null };
  }

  async deleteWebhook(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`${repoApiPath(owner, name, "webhooks")}?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  async addDeployKey(
    owner: string,
    name: string,
    title: string,
    key: string,
    readOnly: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<DeployKey> {
    const dk = await this.request<VecoSshKeyRecord>(repoApiPath(owner, name, "deploy-keys"), {
      method: "POST",
      body: { title, key, writable: !readOnly },
      actor,
      signal,
    });
    return {
      id: dk.id,
      title: dk.title,
      fingerprint: dk.fingerprint,
      public_key: dk.public_key,
      read_only: readOnly,
      created_at: dk.created_at,
    };
  }

  async deleteDeployKey(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`${repoApiPath(owner, name, "deploy-keys")}?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      actor,
      signal,
    });
  }

  // User Settings & Orgs
  async updateUserProfile(): Promise<void> {
    throw new CliError("User profiles are synced from gate.bresilla.com OIDC", 400, "invalid_input");
  }

  async addSshKey(username: string, title: string, key: string, signal?: AbortSignal): Promise<SshKey> {
    const rec = await this.request<VecoSshKeyRecord>(`/api/v1/veco/users/${encodeURIComponent(username)}/keys`, {
      method: "POST",
      body: { title, key },
      actor: username,
      signal,
    });
    return {
      id: rec.id,
      title: rec.title,
      fingerprint: rec.fingerprint,
      key_type: rec.public_key.split(/\s+/)[0] ?? "ssh-ed25519",
      public_key: rec.public_key,
      created_at: rec.created_at,
    };
  }

  async deleteSshKey(username: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/api/v1/veco/users/${encodeURIComponent(username)}/keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
      actor: username,
      signal,
    });
  }

  async addGpgKey(): Promise<GpgKey> {
    throw new CliError("Add GPG keys via veco user gpg add", 400, "invalid_input");
  }

  async deleteGpgKey(): Promise<void> {
    throw new CliError("Remove GPG keys via veco user gpg rm", 400, "invalid_input");
  }

  async createAccessToken(username: string, name: string, scopes: string[], signal?: AbortSignal): Promise<IssuedTokenResult> {
    const res = await this.request<{ token: string; record: VecoTokenRecord }>("/api/v1/veco/tokens", {
      method: "POST",
      body: { name, scopes: scopes.length ? scopes : ["write"] },
      actor: username,
      signal,
    });
    return {
      label: `Personal access token "${res.record.name}"`,
      token: res.token,
      command: `git clone https://${username}:${res.token}@${this.domain}/${username}/<repo>.git`,
    };
  }

  async revokeAccessToken(username: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/api/v1/veco/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
      actor: username,
      signal,
    });
  }

  async createOrg(name: string, fullName: string, description: string, actor: string, signal?: AbortSignal): Promise<GitOrg> {
    const org = await this.request<VecoOrgRecord>("/api/v1/veco/orgs", {
      method: "POST",
      body: { name, display_name: fullName || name, description },
      actor,
      signal,
    });
    return {
      name: org.name,
      full_name: org.display_name || org.name,
      description: org.description ?? "",
      visibility: org.visibility ?? "public",
      mirror_namespace: null,
      members: (org.members ?? []).map((m) => m.username),
      teams: (org.teams ?? []).map((t) => ({ name: t.name, permission: t.permission, members: t.members })),
    };
  }

  async updateOrg(): Promise<void> {
    throw new CliError("Update organization metadata with veco org", 400, "invalid_input");
  }

  async addOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/api/v1/veco/orgs/${encodeURIComponent(orgName)}/members`, {
      method: "POST",
      body: { username, role: "member" },
      actor,
      forceAdmin: true,
      signal,
    });
  }

  async removeOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/api/v1/veco/orgs/${encodeURIComponent(orgName)}/members/${encodeURIComponent(username)}`, {
      method: "DELETE",
      actor,
      forceAdmin: true,
      signal,
    });
  }
}
