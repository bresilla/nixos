import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { classifyCliError, CliError, runCommand, safeHttpUrl, streamCommand } from "../../../lib";
import type { GitBackend } from "./backend";
import {
  isValidFolderSubpath,
  isValidNamespace,
  isValidNamespacePath,
  isValidSegment,
  NAME_RE,
  normalizeNamespace,
  parseSshUrl,
  repoHref,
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
  type MirrorLink,
  type MirrorMode,
  type MirrorProbe,
  type PatchFileDiff,
  type RadicleScope,
  type RepoCollaborator,
  type RepoFile,
  type RepoLabel,
  type RepoMilestone,
  type RepoWebhook,
  type SshKey,
  type WikiPage,
} from "./types";

export interface LiveGitOptions {
  reposDir?: string;
  stateDir?: string;
  hooksDir?: string;
  authorizedKeysPath?: string;
  sshServeBin?: string;
  gitBin?: string;
  radBin?: string;
  sshKeyscanBin?: string;
  domain?: string;
  sshDomain?: string;
  ciUrl?: string;
}

interface RepoForgeMeta {
  id: number;
  uuid?: string;
  owner: string;
  name: string;
  description: string;
  website: string;
  private: boolean;
  archived: boolean;
  topics: string[];
  stars: string[];
  watchers: string[];
  forks: number;
  next_issue_number: number;
  issues: GitIssue[];
  patches: GitPatch[];
  releases_meta: Record<string, { id: string; title: string; body: string; draft: boolean; prerelease: boolean; author: string; published_at: string }>;
  labels: RepoLabel[];
  milestones: RepoMilestone[];
  collaborators: RepoCollaborator[];
  branch_protections: BranchProtection[];
  webhooks: RepoWebhook[];
  deploy_keys: DeployKey[];
  mirror_links: MirrorLink[];
  radicle: {
    publish: boolean;
    scope: RadicleScope;
    rid: string | null;
    published: boolean;
    seeds: string[];
    updated: string | null;
    blocked: string[];
  };
}

const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,120}$/;
const WIKI_SLUG_RE = /^(?!-)[A-Za-z0-9._-]{1,120}$/;
const HEX_COLOR_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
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
const FORGE_REF = "refs/forge/meta";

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

function assertWikiSlug(raw: string): string {
  const clean = raw.trim();
  if (!clean || !WIKI_SLUG_RE.test(clean) || clean === "." || clean === ".." || clean.includes("..") || clean.includes("/")) {
    throw new CliError("Invalid wiki slug", 400, "invalid_input");
  }
  return clean;
}

function assertWebsite(raw: string): string {
  const clean = raw.trim();
  if (clean && !safeHttpUrl(clean)) {
    throw new CliError("Website must be a valid http:// or https:// URL", 400, "invalid_input");
  }
  return clean;
}
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const MAX_TEXT_BLOB_BYTES = 131_072;
const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".tiff", ".avif",
  ".pdf", ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".zst", ".7z", ".rar",
  ".wasm", ".o", ".a", ".so", ".dylib", ".dll", ".exe", ".bin", ".class", ".jar",
  ".woff", ".woff2", ".ttf", ".otf", ".eot", ".mp3", ".mp4", ".mov", ".avi", ".ogg", ".wav", ".flac",
  ".pyc", ".pyo", ".sqlite", ".db", ".pak",
]);

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function sha256Fingerprint(input: string): string {
  return `SHA256:${createHash("sha256").update(input).digest("base64").replace(/=+$/, "")}`;
}

function stableRepoId(owner: string, name: string): number {
  const hex = createHash("sha256").update(`${owner.toLowerCase()}/${name.toLowerCase()}`).digest("hex").slice(0, 8);
  return (parseInt(hex, 16) % 900_000) + 1;
}

function remoteNameForUrl(url: string): string {
  return `mirror-${createHash("sha256").update(url.trim()).digest("hex").slice(0, 10)}`;
}

function readJsonFile<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

function detectLanguage(path: string): string | null {
  const ext = extname(path).toLowerCase();
  const map: Record<string, string> = {
    ".rs": "Rust",
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
    ".js": "TypeScript",
    ".nix": "Nix",
    ".lua": "Lua",
    ".go": "Go",
    ".zig": "Zig",
    ".py": "Python",
    ".sh": "Shell",
    ".bash": "Shell",
    ".css": "CSS",
    ".md": "Markdown",
    ".fol": "FOL",
  };
  return map[ext] ?? null;
}

function normalizeSshPublicKey(raw: string): { keyType: string; publicKey: string } {
  const cleaned = raw.trim().replace(/\r?\n/g, "");
  const parts = cleaned.split(/\s+/);
  const keyType = parts[0] ?? "";
  const keyBody = parts[1] ?? "";
  if (!HOST_KEY_TYPES.has(keyType) || !/^[A-Za-z0-9+/=]{16,8192}$/.test(keyBody)) {
    throw new CliError("Invalid SSH public key", 400, "invalid_input");
  }
  return { keyType, publicKey: `${keyType} ${keyBody}` };
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function defaultRepoMeta(owner: string, name: string): RepoForgeMeta {
  return {
    id: stableRepoId(owner, name),
    uuid: randomUUID(),
    owner,
    name,
    description: "",
    website: "",
    private: false,
    archived: false,
    topics: [],
    stars: [],
    watchers: [],
    forks: 0,
    next_issue_number: 1,
    issues: [],
    patches: [],
    releases_meta: {},
    labels: [
      { name: "bug", color: "#d73a4a", description: "Something isn't working" },
      { name: "enhancement", color: "#0e8a16", description: "New feature or request" },
    ],
    milestones: [],
    collaborators: [],
    branch_protections: [],
    webhooks: [],
    deploy_keys: [],
    mirror_links: [],
    radicle: {
      publish: false,
      scope: "all",
      rid: null,
      published: false,
      seeds: [],
      updated: null,
      blocked: [],
    },
  };
}

function parseRadSeeds(stdout: string): string[] {
  try {
    const parsed = JSON.parse(stdout) as { preferredSeeds?: unknown[]; node?: { preferredSeeds?: unknown[] } };
    const raw = Array.isArray(parsed.preferredSeeds)
      ? parsed.preferredSeeds
      : Array.isArray(parsed.node?.preferredSeeds)
        ? parsed.node.preferredSeeds
        : [];
    return raw
      .map((entry) => {
        const str = String(entry ?? "").trim();
        const at = str.indexOf("@");
        return (at >= 0 ? str.slice(at + 1) : str).replace(/:\d+$/, "");
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function parseRadIssueList(stdout: string): Array<{ id: string; title: string; author: string; state: "open" | "closed" }> {
  const out: Array<{ id: string; title: string; author: string; state: "open" | "closed" }> = [];
  for (const raw of stdout.replace(ANSI_RE, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("─") || line.startsWith("│ ID") || line.startsWith("ID")) continue;
    const idMatch = /\b([0-9a-f]{7,40})\b/i.exec(line);
    if (!idMatch) continue;
    const id = idMatch[1]!;
    const cols = line
      .split(/[│|]/)
      .map((c) => c.trim())
      .filter(Boolean);
    const idCol = cols.findIndex((c) => c.includes(id));
    const title = (idCol >= 0 ? cols[idCol + 1] : cols[1]) ?? id;
    const author = (idCol >= 0 ? cols[idCol + 2] : cols[2]) ?? "radicle";
    const state: "open" | "closed" = /\b(closed|solved)\b/i.test(line) ? "closed" : "open";
    out.push({ id, title: title.trim() || id, author: author.trim() || "radicle", state });
  }
  return out;
}

function parseRadPatchList(stdout: string): Array<{ id: string; title: string; author: string; state: "open" | "merged" | "closed" }> {
  const out: Array<{ id: string; title: string; author: string; state: "open" | "merged" | "closed" }> = [];
  for (const raw of stdout.replace(ANSI_RE, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("─") || line.startsWith("│ ID") || line.startsWith("ID")) continue;
    const idMatch = /\b([0-9a-f]{7,40})\b/i.exec(line);
    if (!idMatch) continue;
    const id = idMatch[1]!;
    const cols = line
      .split(/[│|]/)
      .map((c) => c.trim())
      .filter(Boolean);
    const idCol = cols.findIndex((c) => c.includes(id));
    const title = (idCol >= 0 ? cols[idCol + 1] : cols[1]) ?? id;
    const author = (idCol >= 0 ? cols[idCol + 2] : cols[2]) ?? "radicle";
    const state: "open" | "merged" | "closed" = /\bmerged\b/i.test(line)
      ? "merged"
      : /\barchived\b/i.test(line)
        ? "closed"
        : "open";
    out.push({ id, title: title.trim() || id, author: author.trim() || "radicle", state });
  }
  return out;
}

function parseRadLs(stdout: string): Map<string, { rid: string; visibility: "public" | "private"; description: string }> {
  const out = new Map<string, { rid: string; visibility: "public" | "private"; description: string }>();
  for (const raw of stdout.replace(ANSI_RE, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("─") || line.startsWith("│ Name") || line.startsWith("Name")) continue;
    const ridMatch = /(rad:z[1-9A-HJ-NP-Za-km-z]+)/.exec(line);
    if (!ridMatch) continue;
    const rid = ridMatch[1]!;
    const before = line.slice(0, ridMatch.index).replace(/[│|]/g, " ").trim();
    const name = before.split(/\s+/).filter(Boolean).pop();
    if (!name) continue;
    const after = line.slice(ridMatch.index + rid.length).replace(/[│|]/g, " ").trim();
    const visibility = /\bprivate\b/i.test(after) ? "private" : "public";
    const description = after.replace(/\b(public|private)\b/i, "").trim();
    out.set(name.toLowerCase(), { rid, visibility, description });
  }
  return out;
}

function parseKnownHosts(path: string): KnownHostEntry[] {
  if (!existsSync(path)) return [];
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
      fingerprint: sha256Fingerprint(keyBody),
      pinned: true,
    });
  }
  return entries;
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

/* Sovereign forge backend backed directly by bare `git`, `rad` (Radicle), and `ssh-keyscan`. */
export class LiveGitBackend implements GitBackend {
  private readonly reposDir: string;
  private readonly stateDir: string;
  private readonly hooksDir: string | null;
  private readonly authorizedKeysPath: string | null;
  private readonly sshServeBin: string | null;
  private readonly gitBin: string;
  private readonly radBin: string;
  private readonly sshKeyscanBin: string;
  private readonly domain: string;
  private readonly sshDomain: string;
  private readonly ciUrl: string;
  private readonly repoCache = new Map<string, { sig: string; repo: GitRepo }>();
  private radMetaCache: {
    at: number;
    alias: string;
    did: string | null;
    radMap: Map<string, { rid: string; visibility: "public" | "private"; description: string }>;
    seeds: string[];
  } | null = null;

  constructor(opts: LiveGitOptions = {}) {
    this.reposDir = opts.reposDir ?? process.env.GIT_REPOS_DIR ?? "/srv/git";
    this.stateDir = opts.stateDir ?? process.env.GIT_STATE_DIR ?? join(this.reposDir, ".forge");
    this.hooksDir = opts.hooksDir ?? (process.env.GIT_HOOKS_DIR || null);
    this.authorizedKeysPath = opts.authorizedKeysPath ?? (process.env.GIT_AUTHORIZED_KEYS || null);
    this.sshServeBin = opts.sshServeBin ?? (process.env.GIT_SSH_SERVE_BIN || null);
    this.gitBin = opts.gitBin ?? process.env.GIT_BIN ?? Bun.which("git") ?? "/run/current-system/sw/bin/git";
    this.radBin = opts.radBin ?? process.env.RAD_BIN ?? Bun.which("rad") ?? "/run/current-system/sw/bin/rad";
    this.sshKeyscanBin =
      opts.sshKeyscanBin ?? process.env.SSH_KEYSCAN_BIN ?? Bun.which("ssh-keyscan") ?? "/run/current-system/sw/bin/ssh-keyscan";
    this.domain = opts.domain ?? process.env.GIT_DOMAIN ?? "veco.bresilla.com";
    this.sshDomain = opts.sshDomain ?? process.env.GIT_SSH_DOMAIN ?? this.domain;
    this.ciUrl = opts.ciUrl ?? process.env.GIT_CI_URL ?? "https://cast.bresilla.com";
  }

  getReposDir(): string {
    return this.reposDir;
  }

  getStateDir(): string {
    return this.stateDir;
  }

  getGitBin(): string {
    return this.gitBin;
  }

  installHooks(gitDir: string): void {
    if (!this.hooksDir || !existsSync(this.hooksDir)) return;
    const dstHooks = join(gitDir, "hooks");
    mkdirSync(dstHooks, { recursive: true });
    for (const stale of ["update", "proc-receive"]) {
      const p = join(dstHooks, stale);
      if (existsSync(p)) {
        try {
          const body = readFileSync(p, "utf8");
          if (body.includes("gitea") || body.includes(`${stale}.d`)) rmSync(p, { force: true });
        } catch {}
      }
    }
    for (const dir of ["pre-receive.d", "update.d", "post-receive.d", "proc-receive.d"]) {
      const g = join(dstHooks, dir, "gitea");
      if (existsSync(g)) {
        try { rmSync(g, { force: true }); } catch {}
      }
    }
    for (const hook of ["pre-receive", "post-receive"]) {
      const src = join(this.hooksDir, hook);
      if (!existsSync(src)) continue;
      const dst = join(dstHooks, hook);
      const srcBuf = readFileSync(src);
      let same = false;
      if (existsSync(dst)) {
        try {
          same = Buffer.compare(readFileSync(dst), srcBuf) === 0;
        } catch {}
      }
      if (!same) {
        const tmp = `${dst}.tmp.${process.pid}`;
        writeFileSync(tmp, srcBuf, { mode: 0o775 });
        chmodSync(tmp, 0o775);
        renameSync(tmp, dst);
      }
    }
  }

  async syncAuthorizedKeys(signal?: AbortSignal): Promise<void> {
    if (!this.authorizedKeysPath || !this.sshServeBin) return;
    const lines: string[] = [];
    const opts = "no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty";
    for (const user of this.readUsers()) {
      for (const k of user.ssh_keys) {
        if (!k.public_key) continue;
        lines.push(`command="${this.sshServeBin} user ${user.username}",${opts} ${k.public_key}`);
      }
    }
    const walkDeployKeys = async (relOwner: string, dirPath: string): Promise<void> => {
      if (!existsSync(dirPath)) return;
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.endsWith(".wiki.git")) continue;
        const full = join(dirPath, entry.name);
        if (entry.name.endsWith(".git")) {
          const rName = entry.name.slice(0, -4);
          const meta = await this.readRepoMeta(full, relOwner, rName, signal);
          for (const dk of meta.deploy_keys) {
            if (!dk.public_key) continue;
            const perm = dk.read_only ? "ro" : "rw";
            lines.push(`command="${this.sshServeBin} deploy ${relOwner}/${rName} ${perm}",${opts} ${dk.public_key}`);
          }
          continue;
        }
        await walkDeployKeys(relOwner ? `${relOwner}/${entry.name}` : entry.name, full);
      }
    };
    await walkDeployKeys("", this.reposDir);
    mkdirSync(dirname(this.authorizedKeysPath), { recursive: true });
    const tmp = `${this.authorizedKeysPath}.tmp.${process.pid}`;
    writeFileSync(tmp, lines.length ? `${lines.join("\n")}\n` : "", { encoding: "utf8", mode: 0o640 });
    renameSync(tmp, this.authorizedKeysPath);
  }

  ensureSignedInUser(username: string, isAdmin: boolean): void {
    const users = this.readUsers();
    const existing = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (existing) {
      if (isAdmin && !existing.is_admin) {
        existing.is_admin = true;
        this.writeUsers(users);
      }
      return;
    }
    const created: GitUser = {
      username,
      full_name: username,
      email: `${username}@${this.domain}`,
      bio: "",
      is_admin: isAdmin || users.length === 0,
      radicle_did: null,
      mirror_namespace: null,
      created_at: nowIso(),
      ssh_keys: [],
      gpg_keys: [],
      tokens: [],
    };
    users.push(created);
    this.writeUsers(users);
  }

  verifyAccessToken(rawToken: string): { username: string; scopes: string[]; is_admin: boolean } | null {
    const candidate = rawToken.trim();
    if (!candidate) return null;
    const candidateBuf = Buffer.from(sha256Hex(candidate), "utf8");
    for (const user of this.readUsers()) {
      for (const tok of user.tokens) {
        if (!tok.token_hash) continue;
        const expectedBuf = Buffer.from(tok.token_hash, "utf8");
        if (expectedBuf.length === candidateBuf.length && timingSafeEqual(expectedBuf, candidateBuf)) {
          return { username: user.username, scopes: tok.scopes, is_admin: user.is_admin };
        }
      }
    }
    return null;
  }

  private assertSegment(value: string, label: string): string {
    const clean = value.trim();
    if (!isValidSegment(clean)) {
      throw new CliError(`Invalid ${label}`, 400, "invalid_input");
    }
    return clean;
  }

  private assertOwnerPath(owner: string): string {
    const clean = normalizeNamespace(owner);
    if (!isValidNamespacePath(clean)) {
      throw new CliError("Invalid owner or folder path", 400, "invalid_input");
    }
    return clean;
  }

  private assertFolderSubpath(folderPath: string): string {
    const clean = normalizeNamespace(folderPath);
    if (!clean || !isValidFolderSubpath(clean)) {
      throw new CliError("Invalid folder path", 400, "invalid_input");
    }
    return clean;
  }

  private ownerDir(owner: string): string {
    const segs = splitNamespace(this.assertOwnerPath(owner));
    return join(this.reposDir, ...segs);
  }

  private assertNoGitAncestor(segs: string[]): void {
    for (let i = 1; i <= segs.length; i++) {
      const candidate = join(this.reposDir, ...segs.slice(0, i - 1), `${segs[i - 1]!}.git`);
      if (existsSync(candidate)) {
        throw new CliError(`Repository already exists at ${segs.slice(0, i).join("/")}`, 409, "invalid_input");
      }
    }
  }

  private repoPath(owner: string, name: string): string {
    const segs = splitNamespace(this.assertOwnerPath(owner));
    const cleanName = this.assertSegment(name, "repository name");
    return join(this.reposDir, ...segs, `${cleanName}.git`);
  }

  private wikiPath(owner: string, name: string): string {
    const segs = splitNamespace(this.assertOwnerPath(owner));
    const cleanName = this.assertSegment(name, "repository name");
    return join(this.reposDir, ...segs, `${cleanName}.wiki.git`);
  }

  private knownHostsPath(): string {
    return join(this.stateDir, "known_hosts");
  }

  private usersPath(): string {
    return join(this.stateDir, "users.json");
  }

  private orgsPath(): string {
    return join(this.stateDir, "orgs.json");
  }

  private probesPath(): string {
    return join(this.stateDir, "probes.json");
  }

  private activityPath(): string {
    return join(this.stateDir, "activity.json");
  }

  private sshEnv(): Record<string, string> {
    const kh = this.knownHostsPath();
    return {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_TERMINAL_PROMPT: "0",
      GIT_SSH_COMMAND: `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${kh}`,
    };
  }

  private async runGit(
    args: string[],
    opts: { gitDir?: string; cwd?: string; env?: Record<string, string>; stdin?: string; maxBytes?: number; signal?: AbortSignal; allowFail?: boolean } = {},
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const fullArgs = opts.gitDir ? ["--git-dir", opts.gitDir, ...args] : args;
    const res = await runCommand({
      bin: this.gitBin,
      args: fullArgs,
      cwd: opts.cwd,
      env: opts.env,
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

  private async runRad(
    args: string[],
    opts: { cwd?: string; signal?: AbortSignal; allowFail?: boolean } = {},
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    try {
      const res = await runCommand({
        bin: this.radBin,
        args,
        cwd: opts.cwd,
        timeoutMs: 15_000,
        signal: opts.signal,
      });
      if (res.timedOut) throw new CliError(`rad ${args[0] ?? ""} timed out`, 504, "unavailable");
      if (!opts.allowFail && res.exitCode !== 0) {
        throw classifyCliError(res.stderr || res.stdout, `rad ${args[0] ?? ""} failed`);
      }
      return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
    } catch (err) {
      if (opts.allowFail) return { exitCode: 127, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  }

  private ensureRepoExists(owner: string, name: string): string {
    const dir = this.repoPath(owner, name);
    if (!existsSync(dir)) throw new CliError(`Repository ${owner}/${name} not found`, 404, "not_found");
    return dir;
  }

  private async readRepoMeta(gitDir: string, owner: string, name: string, signal?: AbortSignal): Promise<RepoForgeMeta> {
    const base = defaultRepoMeta(owner, name);
    const res = await this.runGit(["cat-file", "-p", FORGE_REF], { gitDir, signal, allowFail: true });
    if (res.exitCode === 0 && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout) as Partial<RepoForgeMeta>;
        return {
          ...base,
          ...parsed,
          owner,
          name,
          description: typeof parsed.description === "string" ? parsed.description : base.description,
          website: typeof parsed.website === "string" ? parsed.website : base.website,
          topics: Array.isArray(parsed.topics) ? parsed.topics.filter((t): t is string => typeof t === "string") : [],
          stars: Array.isArray(parsed.stars) ? parsed.stars : [],
          watchers: Array.isArray(parsed.watchers) ? parsed.watchers : [],
          issues: Array.isArray(parsed.issues) ? parsed.issues : [],
          patches: Array.isArray(parsed.patches) ? parsed.patches : [],
          labels: Array.isArray(parsed.labels) ? parsed.labels : base.labels,
          milestones: Array.isArray(parsed.milestones) ? parsed.milestones : [],
          collaborators: Array.isArray(parsed.collaborators) ? parsed.collaborators : [],
          branch_protections: Array.isArray(parsed.branch_protections) ? parsed.branch_protections : [],
          webhooks: Array.isArray(parsed.webhooks) ? parsed.webhooks : [],
          deploy_keys: Array.isArray(parsed.deploy_keys) ? parsed.deploy_keys : [],
          mirror_links: Array.isArray(parsed.mirror_links) ? parsed.mirror_links : [],
          releases_meta: parsed.releases_meta && typeof parsed.releases_meta === "object" ? parsed.releases_meta : {},
          radicle: {
            ...base.radicle,
            ...(parsed.radicle && typeof parsed.radicle === "object" ? parsed.radicle : {}),
            seeds: Array.isArray(parsed.radicle?.seeds) ? parsed.radicle.seeds : [],
            blocked: Array.isArray(parsed.radicle?.blocked) ? parsed.radicle.blocked : [],
          },
        };
      } catch {
        // Fall through to git config defaults.
      }
    }
    const descPath = join(gitDir, "description");
    if (existsSync(descPath)) {
      const raw = readFileSync(descPath, "utf8").trim();
      if (raw && !raw.startsWith("Unnamed repository")) base.description = raw;
    }
    return base;
  }

  private async writeRepoMeta(gitDir: string, meta: RepoForgeMeta, signal?: AbortSignal): Promise<void> {
    if (!meta.uuid) meta.uuid = randomUUID();
    const curRef = await this.runGit(["rev-parse", "--verify", "--quiet", FORGE_REF], { gitDir, signal, allowFail: true });
    const oldOid = curRef.exitCode === 0 ? curRef.stdout.trim() : "";
    const hashRes = await this.runGit(["hash-object", "-w", "--stdin"], {
      gitDir,
      stdin: JSON.stringify(meta, null, 2),
      signal,
    });
    const oid = hashRes.stdout.trim();
    const refArgs = oldOid ? ["update-ref", FORGE_REF, oid, oldOid] : ["update-ref", FORGE_REF, oid];
    const upd = await this.runGit(refArgs, { gitDir, signal, allowFail: true });
    if (upd.exitCode !== 0) {
      await this.runGit(["update-ref", FORGE_REF, oid], { gitDir, signal });
    }
    if (meta.description) writeFileSync(join(gitDir, "description"), `${meta.description}\n`, "utf8");
    await this.runGit(["config", "--", "forge.description", meta.description], { gitDir, signal, allowFail: true });
    await this.runGit(["config", "--", "forge.private", meta.private ? "true" : "false"], { gitDir, signal, allowFail: true });
    if (meta.radicle.rid) {
      await this.runGit(["config", "--", "forge.radicleRid", meta.radicle.rid], { gitDir, signal, allowFail: true });
    }
  }

  private readUsers(): GitUser[] {
    return readJsonFile<GitUser[]>(this.usersPath(), []);
  }

  private writeUsers(users: GitUser[]): void {
    writeJsonAtomic(this.usersPath(), users);
  }

  private ensureUser(username: string): GitUser {
    const users = this.readUsers();
    const existing = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (existing) return existing;
    const created: GitUser = {
      username,
      full_name: username,
      email: `${username}@${this.domain}`,
      bio: "",
      is_admin: users.length === 0,
      radicle_did: null,
      mirror_namespace: null,
      created_at: nowIso(),
      ssh_keys: [],
      gpg_keys: [],
      tokens: [],
    };
    users.push(created);
    this.writeUsers(users);
    return created;
  }

  private readOrgs(): GitOrg[] {
    return readJsonFile<GitOrg[]>(this.orgsPath(), []);
  }

  private writeOrgs(orgs: GitOrg[]): void {
    writeJsonAtomic(this.orgsPath(), orgs);
  }

  private readProbes(): MirrorProbe[] {
    return readJsonFile<MirrorProbe[]>(this.probesPath(), []);
  }

  private writeProbes(probes: MirrorProbe[]): void {
    writeJsonAtomic(this.probesPath(), probes.slice(0, 50));
  }

  private recordActivity(event: Omit<ActivityEvent, "id" | "created_at">): void {
    const list = readJsonFile<ActivityEvent[]>(this.activityPath(), []);
    list.unshift({ ...event, id: `act-${randomBytes(6).toString("hex")}`, created_at: nowIso() });
    writeJsonAtomic(this.activityPath(), list.slice(0, 100));
  }

  private async commitBareTreeMutation(
    gitDir: string,
    branch: string,
    actor: string,
    message: string,
    mutate: (indexFile: string, workTree: string) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<string> {
    const tmp = mkdtempSync(join(tmpdir(), "git-idx-"));
    const indexFile = join(tmp, "index");
    const env = {
      GIT_INDEX_FILE: indexFile,
      GIT_WORK_TREE: tmp,
      GIT_AUTHOR_NAME: actor,
      GIT_AUTHOR_EMAIL: `${actor}@${this.domain}`,
      GIT_COMMITTER_NAME: actor,
      GIT_COMMITTER_EMAIL: `${actor}@${this.domain}`,
    };
    try {
      const refRes = await this.runGit(["rev-parse", "--verify", `refs/heads/${branch}`], {
        gitDir,
        signal,
        allowFail: true,
      });
      const parent = refRes.exitCode === 0 ? refRes.stdout.trim() : "";
      if (parent) {
        await this.runGit(["read-tree", parent], { gitDir, env, signal });
      }
      await mutate(indexFile, tmp);
      const treeOid = (await this.runGit(["write-tree"], { gitDir, env, signal })).stdout.trim();
      const commitArgs = ["commit-tree", treeOid];
      if (parent) commitArgs.push("-p", parent);
      commitArgs.push("-m", message);
      const commitOid = (await this.runGit(commitArgs, { gitDir, env, signal })).stdout.trim();
      await this.runGit(["update-ref", `refs/heads/${branch}`, commitOid], { gitDir, signal });
      return commitOid;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  private async defaultBranchOf(gitDir: string, signal?: AbortSignal): Promise<string> {
    const sym = await this.runGit(["symbolic-ref", "--short", "HEAD"], { gitDir, signal, allowFail: true });
    if (sym.exitCode === 0 && sym.stdout.trim()) return sym.stdout.trim();
    return "main";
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
    const capped = entries.slice(0, 200);
    const nonce = randomBytes(8).toString("hex");
    const blobTag = `___BLOB_${nonce}___`;
    const commitTag = `___COMMIT_${nonce}___`;

    const fetchable = capped.filter((entry) => entry.size <= MAX_TEXT_BLOB_BYTES && !BINARY_EXTS.has(extname(entry.path).toLowerCase()));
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

  private async readCommits(gitDir: string, defaultBranch: string, signal?: AbortSignal): Promise<GitCommit[]> {
    if (!isValidGitRef(defaultBranch)) return [];
    const nonce = randomBytes(8).toString("hex");
    const commitTag = `___COMMIT_${nonce}___`;
    const patchTag = `___PATCH_${nonce}___`;
    const [logRes, patchRes] = await Promise.all([
      this.runGit(["log", "-n", "30", "--numstat", `--format=${commitTag}%x1f%H%x1f%s%x1f%an%x1f%aI`, defaultBranch, "--"], {
        gitDir,
        maxBytes: 2_097_152,
        signal,
        allowFail: true,
      }),
      this.runGit(["log", "-n", "12", "--patch", `--format=${patchTag}%H`, defaultBranch, "--"], {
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
        const sha = chunk.slice(0, nl).trim();
        patchMap.set(sha, chunk.slice(nl + 1).trimStart().slice(0, 32_768));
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
          branch: defaultBranch,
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
    const wdir = this.wikiPath(owner, name);
    if (!existsSync(wdir)) return [];
    const branch = await this.defaultBranchOf(wdir, signal);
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

  private async readReleases(gitDir: string, meta: RepoForgeMeta, signal?: AbortSignal): Promise<GitRelease[]> {
    const res = await this.runGit(
      ["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)%1f%(subject)%1f%(body)%1f%(taggername)%1f%(creatordate:iso-strict)%1e", "refs/tags"],
      { gitDir, signal, allowFail: true },
    );
    if (res.exitCode !== 0 || !res.stdout.trim()) return [];
    const releases: GitRelease[] = [];
    for (const record of res.stdout.split("\x1e")) {
      const clean = record.trim();
      if (!clean) continue;
      const [tagName, subject, body, author, date] = clean.split("\x1f");
      if (!tagName) continue;
      const saved = meta.releases_meta[tagName];
      releases.push({
        id: saved?.id ?? `rel-${tagName}`,
        tag_name: tagName,
        title: saved?.title || subject || tagName,
        body: saved?.body ?? body ?? "",
        draft: saved?.draft ?? false,
        prerelease: saved?.prerelease ?? tagName.includes("-"),
        author: saved?.author || author || meta.owner,
        published_at: saved?.published_at || date || nowIso(),
        assets: [],
      });
    }
    return releases;
  }

  private async readRepo(
    owner: string,
    name: string,
    radMap: Map<string, { rid: string; visibility: "public" | "private"; description: string }>,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const gitDir = this.repoPath(owner, name);
    const [meta, defaultBranch, branchesRes, tagsRes] = await Promise.all([
      this.readRepoMeta(gitDir, owner, name, signal),
      this.defaultBranchOf(gitDir, signal),
      this.runGit(["for-each-ref", "--format=%(refname:short)", "refs/heads"], { gitDir, signal, allowFail: true }),
      this.runGit(["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)", "refs/tags"], {
        gitDir,
        signal,
        allowFail: true,
      }),
    ]);

    const branches = branchesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const activeBranch = branches.includes(defaultBranch) ? defaultBranch : branches[0] ?? defaultBranch;
    const tags = tagsRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

    const [files, commits, wikiPages, releases] = await Promise.all([
      branches.length ? this.readFiles(gitDir, activeBranch, signal) : Promise.resolve([]),
      branches.length ? this.readCommits(gitDir, activeBranch, signal) : Promise.resolve([]),
      this.readWikiPages(owner, name, signal),
      this.readReleases(gitDir, meta, signal),
    ]);

    const languages: Record<string, number> = {};
    for (const f of files) {
      const lang = detectLanguage(f.path);
      if (lang) languages[lang] = (languages[lang] ?? 0) + Math.max(1, Buffer.byteLength(f.content));
    }

    const radEntry = meta.radicle.rid
      ? [...radMap.values()].find((v) => v.rid === meta.radicle.rid)
      : radMap.get(name.toLowerCase());
    const effectiveRid = meta.radicle.rid ?? radEntry?.rid ?? null;
    const radicle = {
      ...meta.radicle,
      rid: effectiveRid,
      published: meta.radicle.published || Boolean(radEntry && radEntry.visibility === "public"),
    };

    const issues = [...meta.issues];
    const patches = [...meta.patches];
    if (effectiveRid) {
      const [radIssuesRes, radPatchesRes] = await Promise.all([
        this.runRad(["issue", "list", "--all", "--repo", effectiveRid], { signal, allowFail: true }),
        this.runRad(["patch", "list", "--all", "--repo", effectiveRid], { signal, allowFail: true }),
      ]);
      let nextNum = Math.max(
        meta.next_issue_number,
        ...issues.map((i) => i.number + 1),
        ...patches.map((p) => p.number + 1),
      );
      if (radIssuesRes.exitCode === 0) {
        const known = new Set(issues.map((i) => i.radicle_id).filter(Boolean));
        for (const ri of parseRadIssueList(radIssuesRes.stdout)) {
          if (known.has(ri.id)) continue;
          issues.push({
            number: nextNum++,
            title: ri.title,
            body: "",
            state: ri.state,
            author: ri.author,
            radicle_id: ri.id,
            labels: [],
            milestone: null,
            assignees: [],
            comments: [],
            created_at: nowIso(),
            updated_at: nowIso(),
          });
        }
      }
      if (radPatchesRes.exitCode === 0) {
        const known = new Set(patches.map((p) => p.radicle_patch_id).filter(Boolean));
        for (const rp of parseRadPatchList(radPatchesRes.stdout)) {
          if (known.has(rp.id)) continue;
          patches.push({
            number: nextNum++,
            title: rp.title,
            body: "",
            state: rp.state,
            author: rp.author,
            radicle_patch_id: rp.id,
            head_branch: rp.id.slice(0, 7),
            base_branch: activeBranch,
            mergeable: rp.state === "open",
            labels: [],
            checks: [],
            reviews: [],
            comments: [],
            files: [],
            created_at: nowIso(),
            updated_at: nowIso(),
          });
        }
      }
    }

    return {
      id: meta.id,
      owner,
      name,
      description: meta.description || radEntry?.description || "",
      website: meta.website,
      default_branch: activeBranch,
      private: meta.private,
      archived: meta.archived,
      topics: meta.topics,
      stars: meta.stars.length,
      watchers: meta.watchers.length,
      forks: meta.forks,
      languages,
      branches,
      tags,
      files,
      commits,
      issues,
      patches,
      releases,
      wiki_pages: wikiPages,
      labels: meta.labels,
      milestones: meta.milestones,
      collaborators: meta.collaborators,
      branch_protections: meta.branch_protections,
      webhooks: meta.webhooks,
      deploy_keys: meta.deploy_keys,
      mirror_links: meta.mirror_links,
      radicle,
      updated_at: commits[0]?.date ?? nowIso(),
    };
  }

  async readFilesAtRef(owner: string, name: string, ref: string, signal?: AbortSignal): Promise<RepoFile[]> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanRef = ref.trim();
    if (!isValidGitRef(cleanRef)) {
      throw new CliError("Invalid git ref", 400, "invalid_input");
    }
    return this.readFiles(dir, cleanRef, signal);
  }

  archiveRepo(
    owner: string,
    name: string,
    ref: string,
    format: "tar.gz" | "zip",
    prefix: string,
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanRef = ref.trim();
    if (!isValidGitRef(cleanRef)) {
      throw new CliError("Invalid archive ref", 400, "invalid_input");
    }
    const safePrefix = prefix.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+/, "") || "archive";
    return streamCommand({
      bin: this.gitBin,
      args: ["--git-dir", dir, "archive", `--format=${format}`, `--prefix=${safePrefix}/`, cleanRef, "--"],
      maxBytes: 100 * 1024 * 1024,
      signal,
    });
  }

  private async repoSignature(
    owner: string,
    name: string,
    radMap: Map<string, { rid: string; visibility: "public" | "private"; description: string }>,
    signal?: AbortSignal,
  ): Promise<string> {
    const gitDir = this.repoPath(owner, name);
    const refsRes = await this.runGit(["show-ref"], { gitDir, signal, allowFail: true });
    let headTxt = "";
    try {
      headTxt = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    } catch {
      headTxt = "";
    }
    let descMtime = 0;
    try {
      descMtime = statSync(join(gitDir, "description")).mtimeMs;
    } catch {
      descMtime = 0;
    }
    const wdir = this.wikiPath(owner, name);
    let wikiSig = "";
    if (existsSync(wdir)) {
      const wRefs = await this.runGit(["show-ref"], { gitDir: wdir, signal, allowFail: true });
      wikiSig = wRefs.stdout;
    }
    const radEntry = radMap.get(name.toLowerCase());
    return `${headTxt}\n${descMtime}\n${radEntry?.rid ?? ""}:${radEntry?.visibility ?? ""}\n${refsRes.stdout}\n${wikiSig}`;
  }

  private async readRepoCached(
    owner: string,
    name: string,
    radMap: Map<string, { rid: string; visibility: "public" | "private"; description: string }>,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const key = `${owner.toLowerCase()}/${name.toLowerCase()}`;
    const sig = await this.repoSignature(owner, name, radMap, signal);
    const cached = this.repoCache.get(key);
    if (cached && cached.sig === sig) {
      return structuredClone(cached.repo);
    }
    const repo = await this.readRepo(owner, name, radMap, signal);
    this.repoCache.set(key, { sig, repo });
    return structuredClone(repo);
  }

  private async readRadMeta(signal?: AbortSignal): Promise<{
    alias: string;
    did: string | null;
    radMap: Map<string, { rid: string; visibility: "public" | "private"; description: string }>;
    seeds: string[];
  }> {
    const now = Date.now();
    if (this.radMetaCache && now - this.radMetaCache.at < 5_000) {
      return this.radMetaCache;
    }
    const [radAliasRes, radDidRes, radLsRes, radCfgRes] = await Promise.all([
      this.runRad(["self", "--alias"], { signal, allowFail: true }),
      this.runRad(["self", "--did"], { signal, allowFail: true }),
      this.runRad(["ls", "--all"], { signal, allowFail: true }),
      this.runRad(["node", "config"], { signal, allowFail: true }),
    ]);
    this.radMetaCache = {
      at: now,
      alias: radAliasRes.exitCode === 0 ? radAliasRes.stdout.trim() : this.domain,
      did: radDidRes.exitCode === 0 ? radDidRes.stdout.trim() : null,
      radMap: radLsRes.exitCode === 0 ? parseRadLs(radLsRes.stdout) : new Map(),
      seeds: radCfgRes.exitCode === 0 ? parseRadSeeds(radCfgRes.stdout) : [],
    };
    return this.radMetaCache;
  }

  async snapshot(signal?: AbortSignal): Promise<GitSnapshot> {
    const { alias: radAlias, did: radDid, radMap, seeds: radSeeds } = await this.readRadMeta(signal);

    const repos: GitRepo[] = [];
    const folders: GitFolder[] = [];
    const discovered: Array<{ owner: string; name: string }> = [];

    const walkNamespace = (root: string, relParts: string[], dirPath: string): void => {
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const full = join(dirPath, entry.name);
        if (entry.name.endsWith(".wiki.git")) continue;
        if (entry.name.endsWith(".git")) {
          const repoName = entry.name.slice(0, -4);
          if (isValidSegment(repoName)) {
            const ownerPath = relParts.length ? `${root}/${relParts.join("/")}` : root;
            discovered.push({ owner: ownerPath, name: repoName });
          }
          continue;
        }
        if (!isValidSegment(entry.name)) continue;
        const nextParts = [...relParts, entry.name];
        const subPath = nextParts.join("/");
        folders.push({ root, path: subPath, full_path: `${root}/${subPath}` });
        if (nextParts.length < 15) walkNamespace(root, nextParts, full);
      }
    };

    if (existsSync(this.reposDir)) {
      for (const rootEntry of readdirSync(this.reposDir, { withFileTypes: true })) {
        if (!rootEntry.isDirectory() || rootEntry.name.startsWith(".") || !isValidSegment(rootEntry.name)) continue;
        walkNamespace(rootEntry.name, [], join(this.reposDir, rootEntry.name));
      }
    }

    const activeKeys = new Set(discovered.map((d) => `${d.owner.toLowerCase()}/${d.name.toLowerCase()}`));
    for (const key of this.repoCache.keys()) {
      if (!activeKeys.has(key)) this.repoCache.delete(key);
    }

    const concurrency = 8;
    for (let i = 0; i < discovered.length; i += concurrency) {
      const batch = discovered.slice(i, i + concurrency);
      const loaded = await Promise.all(
        batch.map((item) => this.readRepoCached(item.owner, item.name, radMap, signal)),
      );
      repos.push(...loaded);
    }
    repos.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    folders.sort((a, b) => a.full_path.localeCompare(b.full_path));

    const users = this.readUsers();
    if (radDid && users.length > 0 && !users[0]!.radicle_did) {
      users[0]!.radicle_did = radDid;
    }

    const orgs = this.readOrgs();
    const knownUsers = new Set(users.map((u) => u.username.toLowerCase()));
    const knownOrgs = new Set(orgs.map((o) => o.name.toLowerCase()));
    const adminNames = users.filter((u) => u.is_admin).map((u) => u.username);
    if (existsSync(this.reposDir)) {
      for (const rootEntry of readdirSync(this.reposDir, { withFileTypes: true })) {
        if (!rootEntry.isDirectory() || rootEntry.name.startsWith(".") || !isValidSegment(rootEntry.name)) continue;
        const lower = rootEntry.name.toLowerCase();
        if (knownUsers.has(lower) || knownOrgs.has(lower)) continue;
        knownOrgs.add(lower);
        orgs.push({
          name: rootEntry.name,
          full_name: "",
          description: "",
          website: "",
          visibility: "public",
          mirror_namespace: null,
          members: [...adminNames],
          teams: adminNames.length ? [{ name: "Owners", permission: "admin", members: [...adminNames] }] : [],
        });
      }
    }
    orgs.sort((a, b) => a.name.localeCompare(b.name));

    return {
      meta: {
        domain: this.domain,
        ssh_domain: this.sshDomain,
        ci_url: this.ciUrl,
        radicle_alias: radAlias || this.domain,
        radicle_seeds: radSeeds,
        radicle_last_backup: "",
        gitea_last_backup: "",
        known_hosts: parseKnownHosts(this.knownHostsPath()),
      },
      users,
      orgs,
      folders,
      repos,
      probes: this.readProbes(),
      activity: readJsonFile<ActivityEvent[]>(this.activityPath(), []),
    };
  }

  async createFolder(rootOwner: string, folderPath: string, actor: string): Promise<void> {
    const cleanRoot = this.assertSegment(rootOwner, "owner");
    const cleanSub = this.assertFolderSubpath(folderPath);
    const segs = [cleanRoot, ...splitNamespace(cleanSub)];
    this.assertNoGitAncestor(segs);
    const targetDir = join(this.reposDir, ...segs);
    if (existsSync(targetDir)) {
      throw new CliError(`Folder ${segs.join("/")} already exists`, 409, "invalid_input");
    }
    mkdirSync(targetDir, { recursive: true });
    this.ensureUser(actor);
  }

  async renameFolder(rootOwner: string, oldPath: string, newPath: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const cleanRoot = this.assertSegment(rootOwner, "owner");
    const cleanOld = this.assertFolderSubpath(oldPath);
    const cleanNew = this.assertFolderSubpath(newPath);
    if (cleanOld.toLowerCase() === cleanNew.toLowerCase()) return;
    if (cleanNew.toLowerCase().startsWith(`${cleanOld.toLowerCase()}/`)) {
      throw new CliError("Cannot move a folder inside itself", 400, "invalid_input");
    }
    const oldSegs = [cleanRoot, ...splitNamespace(cleanOld)];
    const newSegs = [cleanRoot, ...splitNamespace(cleanNew)];
    const oldDir = join(this.reposDir, ...oldSegs);
    const newDir = join(this.reposDir, ...newSegs);
    if (!existsSync(oldDir)) throw new CliError(`Folder ${oldSegs.join("/")} not found`, 404, "not_found");
    if (existsSync(newDir)) throw new CliError(`Folder ${newSegs.join("/")} already exists`, 409, "invalid_input");
    this.assertNoGitAncestor(newSegs);
    mkdirSync(dirname(newDir), { recursive: true });
    renameSync(oldDir, newDir);

    const rewriteMetaWalk = async (relOwner: string, dirPath: string): Promise<void> => {
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.endsWith(".wiki.git")) continue;
        const full = join(dirPath, entry.name);
        if (entry.name.endsWith(".git")) {
          const rName = entry.name.slice(0, -4);
          const meta = await this.readRepoMeta(full, relOwner, rName, signal);
          meta.owner = relOwner;
          meta.id = stableRepoId(relOwner, rName);
          await this.writeRepoMeta(full, meta, signal);
          continue;
        }
        await rewriteMetaWalk(`${relOwner}/${entry.name}`, full);
      }
    };
    await rewriteMetaWalk(newSegs.join("/"), newDir);
    await this.syncAuthorizedKeys(signal);
  }

  async deleteFolder(rootOwner: string, folderPath: string, _actor: string): Promise<void> {
    const cleanRoot = this.assertSegment(rootOwner, "owner");
    const cleanSub = this.assertFolderSubpath(folderPath);
    const targetDir = join(this.reposDir, cleanRoot, ...splitNamespace(cleanSub));
    if (!existsSync(targetDir)) throw new CliError(`Folder ${cleanRoot}/${cleanSub} not found`, 404, "not_found");
    const entries = readdirSync(targetDir);
    if (entries.length > 0) {
      throw new CliError("Folder is not empty; move or delete its contents first", 409, "invalid_input");
    }
    rmdirSync(targetDir);
  }

  async moveRepo(
    owner: string,
    name: string,
    targetOwner: string,
    targetName: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const cleanSrcOwner = this.assertOwnerPath(owner);
    const cleanSrcName = this.assertSegment(name, "repository name");
    const cleanDstOwner = this.assertOwnerPath(targetOwner);
    const cleanDstName = this.assertSegment(targetName, "repository name");
    const srcDir = this.ensureRepoExists(cleanSrcOwner, cleanSrcName);
    const dstDir = this.repoPath(cleanDstOwner, cleanDstName);
    if (srcDir === dstDir) return this.readRepo(cleanDstOwner, cleanDstName, new Map(), signal);

    const dstSegs = [...splitNamespace(cleanDstOwner), cleanDstName];
    this.assertNoGitAncestor(splitNamespace(cleanDstOwner));
    const dstFolderCollision = join(this.reposDir, ...dstSegs);
    if (existsSync(dstDir)) {
      throw new CliError(`Repository ${cleanDstOwner}/${cleanDstName} already exists`, 409, "invalid_input");
    }
    if (existsSync(dstFolderCollision)) {
      throw new CliError(`Folder ${cleanDstOwner}/${cleanDstName} already exists`, 409, "invalid_input");
    }

    mkdirSync(dirname(dstDir), { recursive: true });
    renameSync(srcDir, dstDir);

    const srcWiki = this.wikiPath(cleanSrcOwner, cleanSrcName);
    const dstWiki = this.wikiPath(cleanDstOwner, cleanDstName);
    if (existsSync(srcWiki)) {
      renameSync(srcWiki, dstWiki);
    }

    const meta = await this.readRepoMeta(dstDir, cleanDstOwner, cleanDstName, signal);
    meta.owner = cleanDstOwner;
    meta.name = cleanDstName;
    meta.id = stableRepoId(cleanDstOwner, cleanDstName);
    await this.writeRepoMeta(dstDir, meta, signal);
    await this.syncAuthorizedKeys(signal);
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: cleanDstOwner,
      repo_name: cleanDstName,
      summary: `moved ${cleanSrcOwner}/${cleanSrcName} → ${cleanDstOwner}/${cleanDstName}`,
      detail: "relocated bare git repository",
      href: repoHref(cleanDstOwner, cleanDstName),
    });
    return this.readRepo(cleanDstOwner, cleanDstName, new Map(), signal);
  }

  async createRepo(
    owner: string,
    name: string,
    description: string,
    isPrivate: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRepo> {
    const cleanOwner = this.assertOwnerPath(owner);
    const cleanName = this.assertSegment(name, "repository name");
    const ownerSegs = splitNamespace(cleanOwner);
    this.assertNoGitAncestor(ownerSegs);
    const dir = this.repoPath(cleanOwner, cleanName);
    if (existsSync(dir)) throw new CliError(`Repository ${cleanOwner}/${cleanName} already exists`, 409, "invalid_input");
    const folderCollision = join(this.reposDir, ...ownerSegs, cleanName);
    if (existsSync(folderCollision)) {
      throw new CliError(`Folder ${cleanOwner}/${cleanName} already exists`, 409, "invalid_input");
    }
    mkdirSync(this.ownerDir(cleanOwner), { recursive: true });
    this.ensureUser(actor);

    await this.runGit(["init", "--bare", "--initial-branch=main", "--", dir], { signal });
    this.installHooks(dir);

    const meta = defaultRepoMeta(cleanOwner, cleanName);
    meta.description = description.trim();
    meta.private = isPrivate;
    await this.writeRepoMeta(dir, meta, signal);
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: cleanOwner,
      repo_name: cleanName,
      summary: `created repository ${cleanOwner}/${cleanName}`,
      detail: description.trim() || "bare git repository",
      href: repoHref(cleanOwner, cleanName),
    });
    return this.readRepo(cleanOwner, cleanName, new Map(), signal);
  }

  async updateRepo(
    owner: string,
    name: string,
    patch: { description?: string; website?: string; default_branch?: string; private?: boolean; archived?: boolean; topics?: string[] },
    _actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    if (patch.description !== undefined) meta.description = patch.description.trim();
    if (patch.website !== undefined) meta.website = assertWebsite(patch.website);
    if (patch.private !== undefined) meta.private = patch.private;
    if (patch.archived !== undefined) meta.archived = patch.archived;
    if (patch.topics !== undefined) meta.topics = patch.topics.map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (patch.default_branch) {
      if (!isValidGitRef(patch.default_branch)) throw new CliError("Invalid default branch", 400, "invalid_input");
      await this.runGit(["symbolic-ref", "HEAD", `refs/heads/${patch.default_branch}`], { gitDir: dir, signal });
    }
    await this.writeRepoMeta(dir, meta, signal);
  }

  async deleteRepo(owner: string, name: string, _actor: string): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    rmSync(dir, { recursive: true, force: true });
    const wdir = this.wikiPath(owner, name);
    if (existsSync(wdir)) rmSync(wdir, { recursive: true, force: true });
  }

  async forkRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<GitRepo> {
    const srcDir = this.ensureRepoExists(owner, name);
    this.ensureUser(actor);
    let forkName = name;
    if (existsSync(this.repoPath(actor, forkName))) {
      forkName = `${name}-fork`;
      let i = 2;
      while (existsSync(this.repoPath(actor, forkName))) forkName = `${name}-fork-${i++}`;
    }
    const dstDir = this.repoPath(actor, forkName);
    mkdirSync(join(this.reposDir, actor), { recursive: true });
    await this.runGit(["clone", "--bare", "--", srcDir, dstDir], { signal });

    const srcMeta = await this.readRepoMeta(srcDir, owner, name, signal);
    srcMeta.forks += 1;
    await this.writeRepoMeta(srcDir, srcMeta, signal);

    const forkMeta = defaultRepoMeta(actor, forkName);
    forkMeta.description = srcMeta.description;
    forkMeta.private = srcMeta.private;
    forkMeta.topics = [...srcMeta.topics];
    await this.writeRepoMeta(dstDir, forkMeta, signal);
    return this.readRepo(actor, forkName, new Map(), signal);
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
    const dir = this.ensureRepoExists(owner, name);
    const cleanPath = filePath.trim().replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) throw new CliError("Invalid file path", 400, "invalid_input");
    const branch = await this.defaultBranchOf(dir, signal);
    await this.commitBareTreeMutation(
      dir,
      branch,
      actor,
      commitMsg.trim() || `chore: update ${cleanPath}`,
      async (indexFile) => {
        const blobOid = (await this.runGit(["hash-object", "-w", "--stdin"], { gitDir: dir, stdin: content, signal })).stdout.trim();
        await this.runGit(["update-index", "--add", "--cacheinfo", `100644,${blobOid},${cleanPath}`], {
          gitDir: dir,
          env: { GIT_INDEX_FILE: indexFile },
          signal,
        });
      },
      signal,
    );
  }

  async deleteFile(
    owner: string,
    name: string,
    filePath: string,
    commitMsg: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanPath = filePath.trim().replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..") || cleanPath.startsWith("-")) throw new CliError("Invalid file path", 400, "invalid_input");
    const branch = await this.defaultBranchOf(dir, signal);
    await this.commitBareTreeMutation(
      dir,
      branch,
      actor,
      commitMsg.trim() || `chore: delete ${cleanPath}`,
      async (indexFile, workTree) => {
        await this.runGit(["update-index", "--force-remove", "--", cleanPath], {
          gitDir: dir,
          env: { GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: workTree },
          signal,
        });
      },
      signal,
    );
  }

  async toggleStar(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const idx = meta.stars.indexOf(actor);
    if (idx >= 0) meta.stars.splice(idx, 1);
    else meta.stars.push(actor);
    await this.writeRepoMeta(dir, meta, signal);
    return idx < 0;
  }

  async toggleWatch(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const idx = meta.watchers.indexOf(actor);
    if (idx >= 0) meta.watchers.splice(idx, 1);
    else meta.watchers.push(actor);
    await this.writeRepoMeta(dir, meta, signal);
    return idx < 0;
  }

  async createBranch(owner: string, name: string, branchName: string, fromRef: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanBranch = branchName.trim();
    if (!isValidGitRef(cleanBranch)) throw new CliError("Invalid branch name", 400, "invalid_input");
    const base = fromRef.trim() || (await this.defaultBranchOf(dir, signal));
    if (!isValidGitRef(base)) throw new CliError("Invalid base ref", 400, "invalid_input");
    await this.runGit(["branch", "--", cleanBranch, base], { gitDir: dir, signal });
  }

  async deleteBranch(owner: string, name: string, branchName: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanBranch = branchName.trim();
    if (!isValidGitRef(cleanBranch)) throw new CliError("Invalid branch name", 400, "invalid_input");
    const def = await this.defaultBranchOf(dir, signal);
    if (cleanBranch === def) throw new CliError("Cannot delete default branch", 400, "invalid_input");
    await this.runGit(["branch", "-D", "--", cleanBranch], { gitDir: dir, signal });
  }

  async createLabel(
    owner: string,
    name: string,
    labelName: string,
    color: string,
    description: string,
    _actor: string,
    signal?: AbortSignal,
  ): Promise<RepoLabel> {
    const dir = this.ensureRepoExists(owner, name);
    const clean = labelName.trim();
    if (!clean) throw new CliError("Label name required", 400, "invalid_input");
    const hex = HEX_COLOR_RE.test(color) ? (color.startsWith("#") ? color : `#${color}`) : "#4c8dff";
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const label: RepoLabel = { name: clean, color: hex, description: description.trim() };
    meta.labels = meta.labels.filter((l) => l.name.toLowerCase() !== clean.toLowerCase());
    meta.labels.push(label);
    await this.writeRepoMeta(dir, meta, signal);
    return label;
  }

  async deleteLabel(owner: string, name: string, labelName: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.labels = meta.labels.filter((l) => l.name.toLowerCase() !== labelName.toLowerCase());
    await this.writeRepoMeta(dir, meta, signal);
  }

  async createMilestone(
    owner: string,
    name: string,
    title: string,
    dueOn: string | null,
    _actor: string,
    signal?: AbortSignal,
  ): Promise<RepoMilestone> {
    const dir = this.ensureRepoExists(owner, name);
    const clean = title.trim();
    if (!clean) throw new CliError("Milestone title required", 400, "invalid_input");
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const ms: RepoMilestone = { title: clean, state: "open", due_on: dueOn?.trim() || null };
    meta.milestones.push(ms);
    await this.writeRepoMeta(dir, meta, signal);
    return ms;
  }

  async deleteMilestone(owner: string, name: string, title: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.milestones = meta.milestones.filter((m) => m.title !== title);
    await this.writeRepoMeta(dir, meta, signal);
  }

  async createIssue(
    owner: string,
    name: string,
    title: string,
    body: string,
    labels: string[],
    milestone: string | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitIssue> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanTitle = title.trim();
    if (!cleanTitle) throw new CliError("Issue title is required", 400, "invalid_input");
    const meta = await this.readRepoMeta(dir, owner, name, signal);

    let radIssueId: string | null = null;
    if (meta.radicle.rid) {
      const args = ["issue", "open", "--repo", meta.radicle.rid, "--title", cleanTitle, "--description", body.trim() || cleanTitle];
      for (const lbl of labels) args.push("--labels", lbl);
      const res = await this.runRad(args, { signal });
      const idMatch = /\b([0-9a-f]{7,40})\b/i.exec(res.stdout);
      if (idMatch) radIssueId = idMatch[1]!;
    }

    const ts = nowIso();
    const issue: GitIssue = {
      number: meta.next_issue_number++,
      title: cleanTitle,
      body: body.trim(),
      state: "open",
      author: actor,
      radicle_id: radIssueId,
      labels,
      milestone: milestone?.trim() || null,
      assignees: [],
      comments: [],
      created_at: ts,
      updated_at: ts,
    };
    meta.issues.unshift(issue);
    await this.writeRepoMeta(dir, meta, signal);
    return issue;
  }

  async commentIssue(owner: string, name: string, num: number, body: string, actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const issue = meta.issues.find((i) => i.number === num);
    if (!issue) throw new CliError(`Issue #${num} not found`, 404, "not_found");
    if (meta.radicle.rid && issue.radicle_id) {
      await this.runRad(["issue", "comment", "--repo", meta.radicle.rid, "--message", body.trim(), "--", issue.radicle_id], {
        signal,
      });
    }
    issue.comments.push({
      id: `cmt-${randomBytes(6).toString("hex")}`,
      author: actor,
      body: body.trim(),
      created_at: nowIso(),
    });
    issue.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async setIssueState(owner: string, name: string, num: number, state: "open" | "closed", _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const issue = meta.issues.find((i) => i.number === num);
    if (!issue) throw new CliError(`Issue #${num} not found`, 404, "not_found");
    if (meta.radicle.rid && issue.radicle_id) {
      await this.runRad(["issue", "state", "--repo", meta.radicle.rid, state === "closed" ? "--closed" : "--open", "--", issue.radicle_id], {
        signal,
      });
    }
    issue.state = state;
    issue.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async updateIssueMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[]; milestone?: string | null; assignees?: string[] },
    _actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const issue = meta.issues.find((i) => i.number === num);
    if (!issue) throw new CliError(`Issue #${num} not found`, 404, "not_found");
    if (patch.title !== undefined && patch.title.trim()) issue.title = patch.title.trim();
    if (patch.labels !== undefined) {
      if (meta.radicle.rid && issue.radicle_id) {
        const added = patch.labels.filter((l) => !issue.labels.includes(l));
        const removed = issue.labels.filter((l) => !patch.labels!.includes(l));
        if (added.length || removed.length) {
          const args = ["issue", "label", "--repo", meta.radicle.rid];
          for (const l of added) args.push("--add", l);
          for (const l of removed) args.push("--delete", l);
          args.push("--", issue.radicle_id);
          await this.runRad(args, { signal });
        }
      }
      issue.labels = patch.labels;
    }
    if (patch.milestone !== undefined) issue.milestone = patch.milestone;
    if (patch.assignees !== undefined) issue.assignees = patch.assignees;
    issue.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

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
    const dir = this.ensureRepoExists(owner, name);
    const cleanTitle = title.trim();
    if (!cleanTitle) throw new CliError("Patch title is required", 400, "invalid_input");
    const base = baseBranch.trim() || (await this.defaultBranchOf(dir, signal));
    const head = headBranch.trim();
    if (!isValidGitRef(base) || !isValidGitRef(head)) throw new CliError("Invalid branch name", 400, "invalid_input");
    if (!head || head === base) throw new CliError("Choose distinct head and base branches", 400, "invalid_input");

    const [numstatRes, diffRes, mergeCheck] = await Promise.all([
      this.runGit(["diff", "--numstat", `${base}...${head}`, "--"], { gitDir: dir, signal, allowFail: true }),
      this.runGit(["diff", `${base}...${head}`, "--"], { gitDir: dir, signal, allowFail: true }),
      this.runGit(["merge-tree", "--write-tree", "--", base, head], { gitDir: dir, signal, allowFail: true }),
    ]);

    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const ts = nowIso();
    const patch: GitPatch = {
      number: meta.next_issue_number++,
      title: cleanTitle,
      body: body.trim(),
      state: "open",
      author: actor,
      radicle_patch_id: null,
      head_branch: head,
      base_branch: base,
      mergeable: mergeCheck.exitCode === 0,
      labels: [],
      checks: [],
      reviews: [],
      comments: [],
      files: parseNumstatDiff(numstatRes.stdout, diffRes.stdout),
      created_at: ts,
      updated_at: ts,
    };
    meta.patches.unshift(patch);
    await this.writeRepoMeta(dir, meta, signal);
    return patch;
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
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const patch = meta.patches.find((p) => p.number === num);
    if (!patch) throw new CliError(`Patch #${num} not found`, 404, "not_found");
    if (meta.radicle.rid && patch.radicle_patch_id) {
      const args = ["patch", "review", "--repo", meta.radicle.rid];
      if (verdict === "approved") args.push("--accept");
      else if (verdict === "changes_requested") args.push("--reject");
      args.push("--message", body.trim() || verdict, "--", patch.radicle_patch_id);
      await this.runRad(args, { signal });
    }
    patch.reviews.push({
      id: `rev-${randomBytes(6).toString("hex")}`,
      author: actor,
      verdict,
      body: body.trim(),
      path,
      line,
      created_at: nowIso(),
    });
    patch.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async mergePatch(
    owner: string,
    name: string,
    num: number,
    method: "merge" | "squash" | "rebase",
    actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const patch = meta.patches.find((p) => p.number === num);
    if (!patch) throw new CliError(`Patch #${num} not found`, 404, "not_found");

    const baseOid = (await this.runGit(["rev-parse", `refs/heads/${patch.base_branch}`], { gitDir: dir, signal })).stdout.trim();
    const headOid = (await this.runGit(["rev-parse", `refs/heads/${patch.head_branch}`], { gitDir: dir, signal })).stdout.trim();
    const mergedTree = (await this.runGit(["merge-tree", "--write-tree", baseOid, headOid], { gitDir: dir, signal })).stdout
      .trim()
      .split(/\r?\n/)[0]!;

    const env = {
      GIT_AUTHOR_NAME: actor,
      GIT_AUTHOR_EMAIL: `${actor}@${this.domain}`,
      GIT_COMMITTER_NAME: actor,
      GIT_COMMITTER_EMAIL: `${actor}@${this.domain}`,
    };
    const commitArgs = ["commit-tree", mergedTree, "-p", baseOid];
    if (method === "merge") commitArgs.push("-p", headOid);
    commitArgs.push("-m", `${patch.title} (#${patch.number})`);
    const newCommit = (await this.runGit(commitArgs, { gitDir: dir, env, signal })).stdout.trim();
    await this.runGit(["update-ref", `refs/heads/${patch.base_branch}`, newCommit], { gitDir: dir, signal });

    if (meta.radicle.rid) {
      await this.runRad(["sync", "--announce", "--", meta.radicle.rid], { signal, allowFail: true });
    }
    patch.state = "merged";
    patch.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async closePatch(owner: string, name: string, num: number, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const patch = meta.patches.find((p) => p.number === num);
    if (!patch) throw new CliError(`Patch #${num} not found`, 404, "not_found");
    if (meta.radicle.rid && patch.radicle_patch_id) {
      await this.runRad(["patch", "archive", "--repo", meta.radicle.rid, "--", patch.radicle_patch_id], { signal });
    }
    patch.state = "closed";
    patch.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async reopenPatch(owner: string, name: string, num: number, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const patch = meta.patches.find((p) => p.number === num);
    if (!patch) throw new CliError(`Patch #${num} not found`, 404, "not_found");
    if (meta.radicle.rid && patch.radicle_patch_id) {
      await this.runRad(["patch", "archive", "--repo", meta.radicle.rid, "--undo", "--", patch.radicle_patch_id], {
        signal,
      });
    }
    patch.state = "open";
    patch.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

  async updatePatchMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[] },
    _actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const entry = meta.patches.find((p) => p.number === num);
    if (!entry) throw new CliError(`Patch #${num} not found`, 404, "not_found");
    if (patch.title !== undefined && patch.title.trim()) entry.title = patch.title.trim();
    if (patch.labels !== undefined) entry.labels = patch.labels;
    entry.updated_at = nowIso();
    await this.writeRepoMeta(dir, meta, signal);
  }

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
    const dir = this.ensureRepoExists(owner, name);
    const cleanTag = tagName.trim();
    if (!isValidGitRef(cleanTag)) throw new CliError("Invalid release tag", 400, "invalid_input");
    const env = {
      GIT_COMMITTER_NAME: actor,
      GIT_COMMITTER_EMAIL: `${actor}@${this.domain}`,
    };
    const msg = `${title.trim() || cleanTag}\n\n${body.trim()}`.trim();
    await this.runGit(["tag", "-a", "-m", msg, "--", cleanTag, "HEAD"], { gitDir: dir, env, signal });

    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const rel: GitRelease = {
      id: `rel-${cleanTag}`,
      tag_name: cleanTag,
      title: title.trim() || cleanTag,
      body: body.trim(),
      draft,
      prerelease,
      author: actor,
      published_at: nowIso(),
      assets: [],
    };
    meta.releases_meta[cleanTag] = {
      id: rel.id,
      title: rel.title,
      body: rel.body,
      draft: rel.draft,
      prerelease: rel.prerelease,
      author: rel.author,
      published_at: rel.published_at,
    };
    await this.writeRepoMeta(dir, meta, signal);
    return rel;
  }

  async deleteRelease(owner: string, name: string, releaseId: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const tag = (releaseId.startsWith("rel-") ? releaseId.slice(4) : releaseId).trim();
    if (!isValidGitRef(tag)) throw new CliError("Invalid release tag", 400, "invalid_input");
    await this.runGit(["tag", "-d", "--", tag], { gitDir: dir, signal, allowFail: true });
    delete meta.releases_meta[tag];
    await this.writeRepoMeta(dir, meta, signal);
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
    this.ensureRepoExists(owner, name);
    const cleanSlug = assertWikiSlug(slug.trim().replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+/, ""));
    const wdir = this.wikiPath(owner, name);
    if (!existsSync(wdir)) {
      mkdirSync(this.ownerDir(owner), { recursive: true });
      await this.runGit(["init", "--bare", "--initial-branch=main", "--", wdir], { signal });
    }
    const md = content.trimStart().startsWith("#") ? content : `# ${title.trim() || cleanSlug}\n\n${content}`;
    await this.commitBareTreeMutation(
      wdir,
      "main",
      actor,
      `wiki: update ${cleanSlug}`,
      async (indexFile) => {
        const blobOid = (await this.runGit(["hash-object", "-w", "--stdin"], { gitDir: wdir, stdin: md, signal })).stdout.trim();
        await this.runGit(["update-index", "--add", "--cacheinfo", `100644,${blobOid},${cleanSlug}.md`], {
          gitDir: wdir,
          env: { GIT_INDEX_FILE: indexFile },
          signal,
        });
      },
      signal,
    );
    return { slug: cleanSlug, title: title.trim() || cleanSlug, content: md, updated_by: actor, updated_at: nowIso() };
  }

  async deleteWikiPage(owner: string, name: string, slug: string, actor: string, signal?: AbortSignal): Promise<void> {
    const cleanSlug = assertWikiSlug(slug);
    const wdir = this.wikiPath(owner, name);
    if (!existsSync(wdir)) return;
    await this.commitBareTreeMutation(
      wdir,
      "main",
      actor,
      `wiki: delete ${cleanSlug}`,
      async (indexFile, workTree) => {
        await this.runGit(["update-index", "--force-remove", "--", `${cleanSlug}.md`], {
          gitDir: wdir,
          env: { GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: workTree },
          signal,
        });
      },
      signal,
    );
  }

  async probeMirror(owner: string, name: string, url: string, signal?: AbortSignal): Promise<MirrorProbe> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanUrl = url.trim();
    const parsed = parseSshUrl(cleanUrl);
    if (!parsed) {
      throw new CliError("Not a valid SSH URL such as git@github.com:owner/repo.git", 400, "invalid_input");
    }
    const probes = this.readProbes();
    const id = `prb-${randomBytes(6).toString("hex")}`;

    const known = parseKnownHosts(this.knownHostsPath());
    const trusted = known.some((k) => k.host.toLowerCase() === parsed.host.toLowerCase());
    if (!trusted) {
      const scan = await runCommand({
        bin: this.sshKeyscanBin,
        args: ["-p", String(parsed.port), "-t", "ed25519,rsa", "--", parsed.host],
        timeoutMs: 10_000,
        signal,
      });
      const firstLine = scan.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("#"));
      const probe: MirrorProbe = firstLine
        ? {
            id,
            repo_key: `${owner}/${name}`,
            url: cleanUrl,
            kind: "hostkey",
            read: false,
            write: false,
            modes: [],
            reason: `Unverified SSH hostkey for ${parsed.host}. Trust to proceed.`,
            hostkey_line: firstLine,
            host_name: parsed.host,
            at: nowIso(),
          }
        : {
            id,
            repo_key: `${owner}/${name}`,
            url: cleanUrl,
            kind: "error",
            read: false,
            write: false,
            modes: [],
            reason: scan.stderr.trim() || `Unable to scan SSH hostkey for ${parsed.host}`,
            at: nowIso(),
          };
      probes.unshift(probe);
      this.writeProbes(probes);
      return probe;
    }

    const ls = await this.runGit(["ls-remote", "--heads", "--", cleanUrl], {
      gitDir: dir,
      env: this.sshEnv(),
      signal,
      allowFail: true,
    });
    const probe: MirrorProbe =
      ls.exitCode === 0
        ? {
            id,
            repo_key: `${owner}/${name}`,
            url: cleanUrl,
            kind: "ok",
            read: true,
            write: true,
            modes: ["two-way", "push", "pull"],
            reason: "Remote reachable via git ls-remote.",
            at: nowIso(),
          }
        : {
            id,
            repo_key: `${owner}/${name}`,
            url: cleanUrl,
            kind: "error",
            read: false,
            write: false,
            modes: [],
            reason: ls.stderr.trim() || "git ls-remote failed",
            at: nowIso(),
          };
    probes.unshift(probe);
    this.writeProbes(probes);
    return probe;
  }

  async saveMirrorLink(owner: string, name: string, url: string, mode: MirrorMode, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanUrl = url.trim();
    if (!parseSshUrl(cleanUrl)) {
      throw new CliError("Not a valid SSH URL such as git@github.com:owner/repo.git", 400, "invalid_input");
    }
    const remoteName = remoteNameForUrl(cleanUrl);
    const exists = await this.runGit(["remote", "get-url", "--", remoteName], { gitDir: dir, signal, allowFail: true });
    if (exists.exitCode === 0) {
      await this.runGit(["remote", "set-url", "--", remoteName, cleanUrl], { gitDir: dir, signal });
    } else {
      await this.runGit(["remote", "add", "--", remoteName, cleanUrl], { gitDir: dir, signal });
    }
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const existing = meta.mirror_links.find((l) => l.url === cleanUrl);
    if (existing) {
      existing.mode = mode;
      existing.status = "pending";
      existing.message = "Saved mirror remote; ready to sync.";
    } else {
      meta.mirror_links.push({
        url: cleanUrl,
        mode,
        status: "pending",
        message: "Added git remote; ready to sync.",
        last_sync: null,
        diverged: [],
        ahead: [],
        extra: [],
        added_at: nowIso(),
      });
    }
    await this.writeRepoMeta(dir, meta, signal);
  }

  async removeMirrorLink(owner: string, name: string, url: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const cleanUrl = url.trim();
    await this.runGit(["remote", "remove", "--", remoteNameForUrl(cleanUrl)], { gitDir: dir, signal, allowFail: true });
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.mirror_links = meta.mirror_links.filter((l) => l.url !== cleanUrl);
    await this.writeRepoMeta(dir, meta, signal);
  }

  async syncMirror(owner: string, name: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const env = this.sshEnv();
    for (const link of meta.mirror_links) {
      const remoteName = remoteNameForUrl(link.url);
      let ok = true;
      let errMsg = "";
      if (link.mode === "pull" || link.mode === "two-way") {
        const fetched = await this.runGit(["fetch", "--", remoteName, "+refs/heads/*:refs/heads/*"], {
          gitDir: dir,
          env,
          signal,
          allowFail: true,
        });
        if (fetched.exitCode !== 0) {
          ok = false;
          errMsg = fetched.stderr.trim() || "git fetch failed";
        }
      }
      if (ok && (link.mode === "push" || link.mode === "two-way")) {
        const pushed = await this.runGit(["push", "--all", "--", remoteName], {
          gitDir: dir,
          env,
          signal,
          allowFail: true,
        });
        if (pushed.exitCode !== 0) {
          ok = false;
          errMsg = pushed.stderr.trim() || "git push failed";
        } else {
          await this.runGit(["push", "--tags", "--", remoteName], { gitDir: dir, env, signal, allowFail: true });
        }
      }
      link.status = ok ? "ok" : "unreachable";
      link.message = ok ? "Synchronized via git." : errMsg;
      link.last_sync = nowIso();
    }
    await this.writeRepoMeta(dir, meta, signal);
  }

  async setOwnerMirrorNamespace(owner: string, namespace: string): Promise<void> {
    const clean = namespace.trim().replace(/\/+$/, "");
    if (clean && !isValidNamespace(clean)) throw new CliError("Invalid SSH mirror namespace", 400, "invalid_input");
    const orgs = this.readOrgs();
    const org = orgs.find((o) => o.name.toLowerCase() === owner.toLowerCase());
    if (org) {
      org.mirror_namespace = clean || null;
      this.writeOrgs(orgs);
      return;
    }
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === owner.toLowerCase());
    if (user) {
      user.mirror_namespace = clean || null;
      this.writeUsers(users);
    } else {
      const created = this.ensureUser(owner);
      const updated = this.readUsers().map((u) =>
        u.username === created.username ? { ...u, mirror_namespace: clean || null } : u,
      );
      this.writeUsers(updated);
    }
  }

  async trustMirrorHostkey(host: string, keyType: string, fingerprint: string): Promise<void> {
    const cleanHost = host.trim();
    const cleanType = keyType.trim();
    const cleanKey = fingerprint.trim();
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
    const kh = this.knownHostsPath();
    mkdirSync(this.stateDir, { recursive: true });
    const line = `${cleanHost} ${cleanType} ${cleanKey}`;
    const prev = existsSync(kh) ? readFileSync(kh, "utf8").split(/\r?\n/).filter(Boolean) : [];
    if (!prev.includes(line)) prev.push(line);
    writeFileSync(kh, `${prev.join("\n")}\n`, "utf8");
  }

  async updateRadicleSettings(owner: string, name: string, publish: boolean, scope: RadicleScope, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    let rid = meta.radicle.rid;

    if (publish && !rid) {
      const tmp = mkdtempSync(join(tmpdir(), "rad-init-"));
      try {
        const worktree = join(tmp, name);
        await this.runGit(["clone", "--", dir, worktree], { signal });
        const branch = await this.defaultBranchOf(dir, signal);
        await this.runRad(
          [
            "init",
            "--name",
            name,
            "--description",
            meta.description || `${owner}/${name}`,
            "--default-branch",
            branch,
            "--scope",
            scope,
            "--public",
            "--no-confirm",
            "--",
            worktree,
          ],
          { cwd: worktree, signal },
        );
        const inspected = await this.runRad(["inspect", "--rid"], { cwd: worktree, signal });
        rid = inspected.stdout.trim() || null;
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }

    if (rid) {
      if (publish) {
        await this.runRad(["seed", "--scope", scope, "--", rid], { signal });
        await this.runRad(["publish", "--", rid], { signal, allowFail: true });
        await this.runRad(["sync", "--announce", "--", rid], { signal, allowFail: true });
      } else {
        await this.runRad(["unseed", "--", rid], { signal });
      }
    }

    meta.radicle = {
      ...meta.radicle,
      publish,
      scope,
      rid,
      published: publish && Boolean(rid),
      updated: nowIso(),
    };
    await this.writeRepoMeta(dir, meta, signal);
  }

  async addBranchProtection(
    owner: string,
    name: string,
    pattern: string,
    blockForcePush: boolean,
    requireApprovals: number,
    requireCi: boolean,
    _actor: string,
    signal?: AbortSignal,
  ): Promise<BranchProtection> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const rule: BranchProtection = {
      id: `bp-${randomBytes(6).toString("hex")}`,
      branch_pattern: pattern.trim(),
      block_force_push: blockForcePush,
      require_approvals: Math.max(0, requireApprovals),
      require_ci: requireCi,
    };
    meta.branch_protections.push(rule);
    await this.writeRepoMeta(dir, meta, signal);
    return rule;
  }

  async deleteBranchProtection(owner: string, name: string, id: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.branch_protections = meta.branch_protections.filter((b) => b.id !== id);
    await this.writeRepoMeta(dir, meta, signal);
  }

  async addCollaborator(
    owner: string,
    name: string,
    username: string,
    permission: "read" | "write" | "admin",
    _actor: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.collaborators = meta.collaborators.filter((c) => c.username !== username);
    meta.collaborators.push({ username, permission });
    await this.writeRepoMeta(dir, meta, signal);
  }

  async removeCollaborator(owner: string, name: string, username: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.collaborators = meta.collaborators.filter((c) => c.username !== username);
    await this.writeRepoMeta(dir, meta, signal);
  }

  async addWebhook(owner: string, name: string, url: string, events: string[], _actor: string, signal?: AbortSignal): Promise<RepoWebhook> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const hook: RepoWebhook = {
      id: `wh-${randomBytes(6).toString("hex")}`,
      url: url.trim(),
      events: events.length ? events : ["push"],
      active: true,
      last_status: null,
    };
    meta.webhooks.push(hook);
    await this.writeRepoMeta(dir, meta, signal);
    return hook;
  }

  async deleteWebhook(owner: string, name: string, id: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.webhooks = meta.webhooks.filter((w) => w.id !== id);
    await this.writeRepoMeta(dir, meta, signal);
  }

  async addDeployKey(
    owner: string,
    name: string,
    title: string,
    key: string,
    readOnly: boolean,
    _actor: string,
    signal?: AbortSignal,
  ): Promise<DeployKey> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    const { publicKey } = normalizeSshPublicKey(key);
    const dk: DeployKey = {
      id: `dk-${randomBytes(6).toString("hex")}`,
      title: title.trim(),
      fingerprint: sha256Fingerprint(publicKey),
      public_key: publicKey,
      read_only: readOnly,
      created_at: nowIso(),
    };
    meta.deploy_keys.push(dk);
    await this.writeRepoMeta(dir, meta, signal);
    await this.syncAuthorizedKeys(signal);
    return dk;
  }

  async deleteDeployKey(owner: string, name: string, id: string, _actor: string, signal?: AbortSignal): Promise<void> {
    const dir = this.ensureRepoExists(owner, name);
    const meta = await this.readRepoMeta(dir, owner, name, signal);
    meta.deploy_keys = meta.deploy_keys.filter((k) => k.id !== id);
    await this.writeRepoMeta(dir, meta, signal);
    await this.syncAuthorizedKeys(signal);
  }

  async updateUserProfile(
    username: string,
    patch: { full_name?: string; bio?: string; location?: string; website?: string; radicle_did?: string | null },
  ): Promise<void> {
    this.ensureUser(username);
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase())!;
    if (patch.full_name !== undefined) user.full_name = patch.full_name.trim();
    if (patch.bio !== undefined) user.bio = patch.bio.trim();
    if (patch.location !== undefined) user.location = patch.location.trim();
    if (patch.website !== undefined) user.website = assertWebsite(patch.website);
    if (patch.radicle_did !== undefined) {
      const clean = (patch.radicle_did ?? "").trim();
      if (clean && !RADICLE_DID_RE.test(clean)) throw new CliError("Invalid Radicle DID", 400, "invalid_input");
      user.radicle_did = clean || null;
    }
    this.writeUsers(users);
  }

  async addSshKey(username: string, title: string, key: string): Promise<SshKey> {
    this.ensureUser(username);
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase())!;
    const { keyType, publicKey } = normalizeSshPublicKey(key);
    const entry: SshKey = {
      id: `ssh-${randomBytes(6).toString("hex")}`,
      title: title.trim(),
      fingerprint: sha256Fingerprint(publicKey),
      key_type: keyType,
      public_key: publicKey,
      created_at: nowIso(),
    };
    user.ssh_keys.push(entry);
    this.writeUsers(users);
    await this.syncAuthorizedKeys();
    return entry;
  }

  async deleteSshKey(username: string, id: string): Promise<void> {
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user) return;
    user.ssh_keys = user.ssh_keys.filter((k) => k.id !== id);
    this.writeUsers(users);
    await this.syncAuthorizedKeys();
  }

  async addGpgKey(username: string, keyId: string, email: string): Promise<GpgKey> {
    this.ensureUser(username);
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase())!;
    const entry: GpgKey = {
      id: `gpg-${randomBytes(6).toString("hex")}`,
      key_id: keyId.trim().toUpperCase(),
      email: email.trim(),
      expires_at: null,
    };
    user.gpg_keys.push(entry);
    this.writeUsers(users);
    return entry;
  }

  async deleteGpgKey(username: string, id: string): Promise<void> {
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user) return;
    user.gpg_keys = user.gpg_keys.filter((k) => k.id !== id);
    this.writeUsers(users);
  }

  async createAccessToken(username: string, name: string, scopes: string[]): Promise<IssuedTokenResult> {
    this.ensureUser(username);
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase())!;
    const raw = `git_${randomBytes(20).toString("hex")}`;
    const entry: AccessToken = {
      id: `tok-${randomBytes(6).toString("hex")}`,
      name: name.trim(),
      sha1_last_eight: createHash("sha1").update(raw).digest("hex").slice(-8),
      token_hash: sha256Hex(raw),
      scopes: scopes.length ? scopes : ["read:repository"],
      created_at: nowIso(),
    };
    user.tokens.push(entry);
    this.writeUsers(users);
    return {
      label: `Access token ${entry.name}`,
      token: raw,
      command: `export GIT_TOKEN="${raw}"`,
    };
  }

  async revokeAccessToken(username: string, id: string): Promise<void> {
    const users = this.readUsers();
    const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user) return;
    user.tokens = user.tokens.filter((t) => t.id !== id);
    this.writeUsers(users);
  }

  async createOrg(name: string, fullName: string, description: string, actor: string): Promise<GitOrg> {
    this.assertSegment(name, "organization name");
    const orgs = this.readOrgs();
    if (orgs.some((o) => o.name.toLowerCase() === name.toLowerCase())) {
      throw new CliError(`Organization ${name} already exists`, 409, "invalid_input");
    }
    const org: GitOrg = {
      name,
      full_name: fullName.trim() || name,
      description: description.trim(),
      visibility: "public",
      mirror_namespace: null,
      members: [actor],
      teams: [{ name: "Owners", permission: "admin", members: [actor] }],
    };
    orgs.push(org);
    this.writeOrgs(orgs);
    mkdirSync(join(this.reposDir, name), { recursive: true });
    return org;
  }

  async updateOrg(
    orgName: string,
    patch: { full_name?: string; description?: string; website?: string; visibility?: "public" | "limited" | "private" },
  ): Promise<void> {
    const orgs = this.readOrgs();
    const org = orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
    if (!org) throw new CliError(`Organization ${orgName} not found`, 404, "not_found");
    if (patch.full_name !== undefined) org.full_name = patch.full_name.trim();
    if (patch.description !== undefined) org.description = patch.description.trim();
    if (patch.website !== undefined) org.website = assertWebsite(patch.website);
    if (patch.visibility !== undefined) org.visibility = patch.visibility;
    this.writeOrgs(orgs);
  }

  async addOrgMember(orgName: string, username: string): Promise<void> {
    const orgs = this.readOrgs();
    const org = orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
    if (!org) throw new CliError(`Organization ${orgName} not found`, 404, "not_found");
    if (!org.members.includes(username)) org.members.push(username);
    this.writeOrgs(orgs);
  }

  async removeOrgMember(orgName: string, username: string): Promise<void> {
    const orgs = this.readOrgs();
    const org = orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
    if (!org) throw new CliError(`Organization ${orgName} not found`, 404, "not_found");
    org.members = org.members.filter((m) => m !== username);
    this.writeOrgs(orgs);
  }
}
