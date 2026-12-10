import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeHttpUrl } from "../../../lib";
import {
  folderSubpathOf,
  isValidFolderSubpath,
  isValidNamespace,
  isValidNamespacePath,
  isValidSegment,
  NAME_RE,
  normalizeNamespace,
  parseSshUrl,
  repoHref,
  rootOwnerOf,
  splitNamespace,
  type AccessToken,
  type ActivityEvent,
  type BranchProtection,
  type DeployKey,
  type GitIssue,
  type GitOrg,
  type GitPatch,
  type GitRelease,
  type GitRepo,
  type GitSnapshot,
  type GpgKey,
  type IssuedTokenResult,
  type MirrorMode,
  type MirrorProbe,
  type RadicleDelegate,
  type RadicleScope,
  type RepoFile,
  type RepoLabel,
  type RepoMilestone,
  type RepoWebhook,
  type SshKey,
  type WikiPage,
} from "./types";

export interface GitBackend {
  snapshot(signal?: AbortSignal): Promise<GitSnapshot>;
  hydrateRepo?(repo: GitRepo, signal?: AbortSignal): Promise<GitRepo>;
  readFilesAtRef?(owner: string, name: string, ref: string, signal?: AbortSignal): Promise<RepoFile[]>;
  readFileContent?(owner: string, name: string, ref: string, filePath: string, signal?: AbortSignal): Promise<string>;
  archiveRepo?(
    owner: string,
    name: string,
    ref: string,
    format: "tar.gz" | "zip",
    prefix: string,
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array>;

  // Repositories, Folders & Files
  createFolder(rootOwner: string, folderPath: string, actor: string, signal?: AbortSignal): Promise<void>;
  renameFolder(rootOwner: string, oldPath: string, newPath: string, actor: string, signal?: AbortSignal): Promise<void>;
  deleteFolder(rootOwner: string, folderPath: string, actor: string, signal?: AbortSignal): Promise<void>;
  moveRepo(owner: string, name: string, targetOwner: string, targetName: string, actor: string, signal?: AbortSignal): Promise<GitRepo>;
  createRepo(
    owner: string,
    name: string,
    description: string,
    isPrivate: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRepo>;
  updateRepo(
    owner: string,
    name: string,
    patch: { description?: string; website?: string; default_branch?: string; private?: boolean; archived?: boolean; topics?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  deleteRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<void>;
  forkRepo(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<GitRepo>;
  saveFile(
    owner: string,
    name: string,
    filePath: string,
    content: string,
    commitMsg: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  deleteFile(
    owner: string,
    name: string,
    filePath: string,
    commitMsg: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  toggleStar(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean>;
  toggleWatch(owner: string, name: string, actor: string, signal?: AbortSignal): Promise<boolean>;
  createBranch(owner: string, name: string, branchName: string, fromRef: string, actor: string, signal?: AbortSignal): Promise<void>;
  deleteBranch(owner: string, name: string, branchName: string, actor: string, signal?: AbortSignal): Promise<void>;
  createLabel(
    owner: string,
    name: string,
    labelName: string,
    color: string,
    description: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<RepoLabel>;
  deleteLabel(owner: string, name: string, labelName: string, actor: string, signal?: AbortSignal): Promise<void>;
  createMilestone(
    owner: string,
    name: string,
    title: string,
    dueOn: string | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<RepoMilestone>;
  deleteMilestone(owner: string, name: string, title: string, actor: string, signal?: AbortSignal): Promise<void>;

  // Issues
  createIssue(
    owner: string,
    name: string,
    title: string,
    body: string,
    labels: string[],
    milestone: string | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitIssue>;
  commentIssue(owner: string, name: string, num: number, body: string, actor: string, signal?: AbortSignal): Promise<void>;
  setIssueState(owner: string, name: string, num: number, state: "open" | "closed", actor: string, signal?: AbortSignal): Promise<void>;
  updateIssueMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[]; milestone?: string | null; assignees?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;

  // Patches (PRs)
  createPatch(
    owner: string,
    name: string,
    title: string,
    body: string,
    headBranch: string,
    baseBranch: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitPatch>;
  reviewPatch(
    owner: string,
    name: string,
    num: number,
    verdict: "approved" | "changes_requested" | "comment",
    body: string,
    path: string | null,
    line: number | null,
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  mergePatch(
    owner: string,
    name: string,
    num: number,
    method: "merge" | "squash" | "rebase",
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  closePatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void>;
  reopenPatch(owner: string, name: string, num: number, actor: string, signal?: AbortSignal): Promise<void>;
  updatePatchMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[] },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;

  // Releases & Wiki
  createRelease(
    owner: string,
    name: string,
    tagName: string,
    title: string,
    body: string,
    prerelease: boolean,
    draft: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<GitRelease>;
  deleteRelease(owner: string, name: string, releaseId: string, actor: string, signal?: AbortSignal): Promise<void>;
  saveWikiPage(
    owner: string,
    name: string,
    slug: string,
    title: string,
    content: string,
    actor: string,
    signal?: AbortSignal,
  ): Promise<WikiPage>;
  deleteWikiPage(owner: string, name: string, slug: string, actor: string, signal?: AbortSignal): Promise<void>;

  // Two-Way Mirror (MUST-HAVE)
  probeMirror(owner: string, name: string, url: string, signal?: AbortSignal): Promise<MirrorProbe>;
  saveMirrorLink(owner: string, name: string, url: string, mode: MirrorMode, actor: string, signal?: AbortSignal): Promise<void>;
  removeMirrorLink(owner: string, name: string, url: string, actor: string, signal?: AbortSignal): Promise<void>;
  syncMirror(owner: string, name: string, signal?: AbortSignal): Promise<void>;
  setOwnerMirrorNamespace(owner: string, namespace: string, signal?: AbortSignal): Promise<void>;
  trustMirrorHostkey(host: string, keyType: string, fingerprint: string, signal?: AbortSignal): Promise<void>;

  // Radicle P2P (MUST-HAVE)
  updateRadicleSettings(owner: string, name: string, publish: boolean, scope: RadicleScope, signal?: AbortSignal): Promise<void>;

  // Repo Settings: Branches, Collaborators, Webhooks, Deploy Keys
  addBranchProtection(
    owner: string,
    name: string,
    pattern: string,
    blockForcePush: boolean,
    requireApprovals: number,
    requireCi: boolean,
    actor: string,
    signal?: AbortSignal,
  ): Promise<BranchProtection>;
  deleteBranchProtection(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void>;
  addCollaborator(owner: string, name: string, username: string, permission: "read" | "write" | "admin", actor: string, signal?: AbortSignal): Promise<void>;
  removeCollaborator(owner: string, name: string, username: string, actor: string, signal?: AbortSignal): Promise<void>;
  addWebhook(owner: string, name: string, url: string, events: string[], actor: string, signal?: AbortSignal): Promise<RepoWebhook>;
  deleteWebhook(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void>;
  addDeployKey(owner: string, name: string, title: string, key: string, readOnly: boolean, actor: string, signal?: AbortSignal): Promise<DeployKey>;
  deleteDeployKey(owner: string, name: string, id: string, actor: string, signal?: AbortSignal): Promise<void>;

  // User Settings & Orgs
  updateUserProfile(
    username: string,
    patch: { full_name?: string; bio?: string; location?: string; website?: string; radicle_did?: string | null },
    signal?: AbortSignal,
  ): Promise<void>;
  addSshKey(username: string, title: string, key: string, signal?: AbortSignal): Promise<SshKey>;
  deleteSshKey(username: string, id: string, signal?: AbortSignal): Promise<void>;
  addGpgKey(username: string, keyId: string, email: string, signal?: AbortSignal): Promise<GpgKey>;
  deleteGpgKey(username: string, id: string, signal?: AbortSignal): Promise<void>;
  createAccessToken(username: string, name: string, scopes: string[], signal?: AbortSignal): Promise<IssuedTokenResult>;
  revokeAccessToken(username: string, id: string, signal?: AbortSignal): Promise<void>;
  createOrg(name: string, fullName: string, description: string, actor: string, signal?: AbortSignal): Promise<GitOrg>;
  updateOrg(
    orgName: string,
    patch: { full_name?: string; description?: string; website?: string; visibility?: "public" | "limited" | "private" },
    actor: string,
    signal?: AbortSignal,
  ): Promise<void>;
  addOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void>;
  removeOrgMember(orgName: string, username: string, actor: string, signal?: AbortSignal): Promise<void>;
}

const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,120}$/;
const HEX_COLOR_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const RADICLE_DID_RE = /^did:key:z[1-9A-HJ-NP-Za-km-z]{20,120}$/;
const DEFAULT_RADICLE_DID = "did:key:z6MkrLMMsiPWUcNPHcRajuMi9mDfYckSoJyPwwnknocNYPm7";

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function fakeFingerprint(input: string): string {
  return `SHA256:${createHash("sha256").update(input).digest("base64").replace(/=+$/, "")}`;
}

export class FixtureGitBackend implements GitBackend {
  private state: GitSnapshot;

  constructor(dir: string) {
    const file = join(dir, "snapshot.json");
    this.state = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as GitSnapshot)
      : {
          meta: {
            domain: "git.bresilla.com",
            ssh_domain: "ssh-git.bresilla.com",
            ci_url: "https://build.bresilla.com",
            radicle_alias: "bresilla",
            radicle_seeds: [],
            radicle_last_backup: nowIso(),
            gitea_last_backup: nowIso(),
            known_hosts: [],
          },
          users: [],
          orgs: [],
          repos: [],
          probes: [],
          activity: [],
        };
    if (!this.state.activity) this.state.activity = [];
    if (!this.state.folders) this.state.folders = [];
    this.syncImplicitFolders();
  }

  private ensureFolderChain(rootOwner: string, subpath: string): void {
    if (!this.state.folders) this.state.folders = [];
    const segs = splitNamespace(subpath);
    for (let i = 1; i <= segs.length; i++) {
      const rel = segs.slice(0, i).join("/");
      const full = `${rootOwner}/${rel}`;
      if (!this.state.folders.some((f) => f.full_path.toLowerCase() === full.toLowerCase())) {
        this.state.folders.push({ root: rootOwner, path: rel, full_path: full });
      }
    }
  }

  private syncImplicitFolders(): void {
    for (const r of this.state.repos) {
      const sub = folderSubpathOf(r.owner);
      if (sub) this.ensureFolderChain(rootOwnerOf(r.owner), sub);
    }
  }

  async createFolder(rootOwner: string, folderPath: string, _actor: string): Promise<void> {
    const cleanRoot = normalizeNamespace(rootOwner);
    const cleanPath = normalizeNamespace(folderPath);
    if (!isValidSegment(cleanRoot) || !cleanPath || !isValidFolderSubpath(cleanPath)) {
      throw new Error("invalid folder path");
    }
    const full = `${cleanRoot}/${cleanPath}`;
    if (this.state.folders?.some((f) => f.full_path.toLowerCase() === full.toLowerCase())) {
      throw new Error(`folder already exists: ${full}`);
    }
    const segs = splitNamespace(cleanPath);
    for (let i = 1; i <= segs.length; i++) {
      const ancestorOwner = i === 1 ? cleanRoot : `${cleanRoot}/${segs.slice(0, i - 1).join("/")}`;
      const ancestorName = segs[i - 1]!;
      if (
        this.state.repos.some(
          (r) => r.owner.toLowerCase() === ancestorOwner.toLowerCase() && r.name.toLowerCase() === ancestorName.toLowerCase(),
        )
      ) {
        throw new Error(`repository already exists at ${ancestorOwner}/${ancestorName}`);
      }
    }
    this.ensureFolderChain(cleanRoot, cleanPath);
  }

  async renameFolder(rootOwner: string, oldPath: string, newPath: string, _actor: string): Promise<void> {
    const cleanRoot = normalizeNamespace(rootOwner);
    const cleanOld = normalizeNamespace(oldPath);
    const cleanNew = normalizeNamespace(newPath);
    if (!isValidSegment(cleanRoot) || !cleanOld || !cleanNew || !isValidFolderSubpath(cleanOld) || !isValidFolderSubpath(cleanNew)) {
      throw new Error("invalid folder path");
    }
    const oldFull = `${cleanRoot}/${cleanOld}`;
    const newFull = `${cleanRoot}/${cleanNew}`;
    if (oldFull.toLowerCase() === newFull.toLowerCase()) return;
    if (newFull.toLowerCase().startsWith(`${oldFull.toLowerCase()}/`)) {
      throw new Error("cannot move a folder inside itself");
    }
    if (!this.state.folders?.some((f) => f.full_path.toLowerCase() === oldFull.toLowerCase())) {
      throw new Error(`folder not found: ${oldFull}`);
    }
    if (this.state.folders?.some((f) => f.full_path.toLowerCase() === newFull.toLowerCase())) {
      throw new Error(`folder already exists: ${newFull}`);
    }
    const replacePrefix = (p: string) =>
      p.toLowerCase() === oldFull.toLowerCase()
        ? newFull
        : p.toLowerCase().startsWith(`${oldFull.toLowerCase()}/`)
          ? `${newFull}${p.slice(oldFull.length)}`
          : p;

    for (const f of this.state.folders ?? []) {
      const nextFull = replacePrefix(f.full_path);
      if (nextFull !== f.full_path) {
        f.full_path = nextFull;
        f.path = folderSubpathOf(nextFull);
      }
    }
    for (const r of this.state.repos) {
      r.owner = replacePrefix(r.owner);
    }
    this.ensureFolderChain(cleanRoot, cleanNew);
  }

  async deleteFolder(rootOwner: string, folderPath: string, _actor: string): Promise<void> {
    const cleanRoot = normalizeNamespace(rootOwner);
    const cleanPath = normalizeNamespace(folderPath);
    const full = `${cleanRoot}/${cleanPath}`;
    if (!this.state.folders?.some((f) => f.full_path.toLowerCase() === full.toLowerCase())) {
      throw new Error(`folder not found: ${full}`);
    }
    const hasChildFolder = this.state.folders.some((f) => f.full_path.toLowerCase().startsWith(`${full.toLowerCase()}/`));
    const hasRepo = this.state.repos.some(
      (r) => r.owner.toLowerCase() === full.toLowerCase() || r.owner.toLowerCase().startsWith(`${full.toLowerCase()}/`),
    );
    if (hasChildFolder || hasRepo) {
      throw new Error("folder is not empty; move or delete its contents first");
    }
    this.state.folders = this.state.folders.filter((f) => f.full_path.toLowerCase() !== full.toLowerCase());
  }

  async moveRepo(owner: string, name: string, targetOwner: string, targetName: string, actor: string): Promise<GitRepo> {
    const repo = this.findRepo(owner, name);
    const cleanTargetOwner = normalizeNamespace(targetOwner);
    const cleanTargetName = targetName.trim();
    if (!isValidNamespacePath(cleanTargetOwner) || !isValidSegment(cleanTargetName)) {
      throw new Error("invalid target repository path");
    }
    if (
      repo.owner.toLowerCase() === cleanTargetOwner.toLowerCase() &&
      repo.name.toLowerCase() === cleanTargetName.toLowerCase()
    ) {
      return structuredClone(repo);
    }
    if (
      this.state.repos.some(
        (r) => r.owner.toLowerCase() === cleanTargetOwner.toLowerCase() && r.name.toLowerCase() === cleanTargetName.toLowerCase(),
      )
    ) {
      throw new Error(`repository already exists: ${cleanTargetOwner}/${cleanTargetName}`);
    }
    const targetFull = `${cleanTargetOwner}/${cleanTargetName}`;
    if (this.state.folders?.some((f) => f.full_path.toLowerCase() === targetFull.toLowerCase())) {
      throw new Error(`folder already exists at ${targetFull}`);
    }
    const sub = folderSubpathOf(cleanTargetOwner);
    if (sub) this.ensureFolderChain(rootOwnerOf(cleanTargetOwner), sub);
    const prevPath = `${repo.owner}/${repo.name}`;
    repo.owner = cleanTargetOwner;
    repo.name = cleanTargetName;
    repo.updated_at = nowIso();
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Moved ${prevPath} → ${repo.owner}/${repo.name}`,
      detail: "Relocated repository namespace",
      href: repoHref(repo.owner, repo.name),
    });
    return structuredClone(repo);
  }

  private findRepo(owner: string, name: string): GitRepo {
    const repo = this.state.repos.find(
      (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase(),
    );
    if (!repo) throw new Error(`repository not found: ${owner}/${name}`);
    return repo;
  }

  private findUser(username: string) {
    const user = this.state.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user) throw new Error(`user not found: ${username}`);
    return user;
  }

  private findOrg(orgName: string): GitOrg {
    const org = this.state.orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
    if (!org) throw new Error(`organization not found: ${orgName}`);
    return org;
  }

  private defaultDelegates(): RadicleDelegate[] {
    const user = this.state.users.find((u) => Boolean(u.radicle_did));
    return [
      {
        alias: this.state.meta.radicle_alias || user?.username || "bresilla",
        did: user?.radicle_did || DEFAULT_RADICLE_DID,
      },
    ];
  }

  private recordActivity(event: Omit<ActivityEvent, "id" | "created_at"> & { created_at?: string }): void {
    if (!this.state.activity) this.state.activity = [];
    const actorUser = this.state.users.find((u) => u.username.toLowerCase() === event.actor.toLowerCase());
    this.state.activity.unshift({
      id: `act-${randomBytes(4).toString("hex")}`,
      actor: event.actor,
      radicle_did: event.radicle_did !== undefined ? event.radicle_did : (actorUser?.radicle_did ?? null),
      kind: event.kind,
      repo_owner: event.repo_owner,
      repo_name: event.repo_name,
      summary: event.summary,
      detail: event.detail,
      href: event.href,
      created_at: event.created_at ?? nowIso(),
    });
    if (this.state.activity.length > 50) this.state.activity.length = 50;
  }

  async snapshot(): Promise<GitSnapshot> {
    return structuredClone(this.state);
  }

  async createRepo(owner: string, name: string, description: string, isPrivate: boolean, actor: string): Promise<GitRepo> {
    const cleanOwner = normalizeNamespace(owner);
    const cleanName = name.trim();
    if (!isValidNamespacePath(cleanOwner) || !isValidSegment(cleanName)) throw new Error("invalid repository path");
    if (this.state.repos.some((r) => r.owner.toLowerCase() === cleanOwner.toLowerCase() && r.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`repository already exists: ${cleanOwner}/${cleanName}`);
    }
    const targetFull = `${cleanOwner}/${cleanName}`;
    if (this.state.folders?.some((f) => f.full_path.toLowerCase() === targetFull.toLowerCase())) {
      throw new Error(`folder already exists at ${targetFull}`);
    }
    const sub = folderSubpathOf(cleanOwner);
    if (sub) this.ensureFolderChain(rootOwnerOf(cleanOwner), sub);
    const ownerVal = cleanOwner;
    const id = Math.max(0, ...this.state.repos.map((r) => r.id)) + 1;
    const now = nowIso();
    const sha = randomBytes(20).toString("hex");
    const repo: GitRepo = {
      id,
      owner: ownerVal,
      name: cleanName,
      description: description.trim(),
      website: "",
      default_branch: "main",
      private: isPrivate,
      archived: false,
      topics: [],
      stars: 0,
      watchers: 1,
      starred: false,
      watching: true,
      forks: 0,
      languages: { Markdown: 100 },
      branches: ["main"],
      tags: [],
      files: [
        {
          path: "README.md",
          content: `# ${cleanName}\n\n${description.trim() || "New repository on git.bresilla.com."}\n`,
          last_commit_sha: sha.slice(0, 7),
          last_commit_msg: "chore: initial commit",
          last_commit_at: now,
          last_author: actor,
        },
      ],
      commits: [
        {
          sha,
          branch: "main",
          message: "chore: initial commit",
          author: actor,
          date: now,
          files_changed: 1,
          additions: 3,
          deletions: 0,
          diff: `--- /dev/null\n+++ b/README.md\n@@ -0,0 +1,3 @@\n+# ${cleanName}`,
        },
      ],
      issues: [],
      patches: [],
      releases: [],
      wiki_pages: [],
      labels: [
        { name: "bug", color: "#da3633", description: "Something isn't working" },
        { name: "enhancement", color: "#2f81f7", description: "New feature or improvement" },
      ],
      milestones: [],
      collaborators: [],
      branch_protections: [],
      webhooks: [],
      deploy_keys: [],
      mirror_links: [],
      radicle: {
        publish: !isPrivate,
        scope: "all",
        rid: isPrivate ? null : `rad:z${randomBytes(14).toString("hex")}`,
        published: !isPrivate,
        seeds: isPrivate ? [] : this.state.meta.radicle_seeds.slice(0, 3),
        seed_states: isPrivate ? [] : this.state.meta.radicle_seeds.slice(0, 3).map((host) => ({ host, status: "synced" as const })),
        delegates: isPrivate ? [] : this.defaultDelegates(),
        updated: isPrivate ? null : now,
        blocked: isPrivate ? ["the repository is private"] : [],
      },
      updated_at: now,
    };
    this.state.repos.unshift(repo);
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: ownerVal,
      repo_name: cleanName,
      summary: `Created repository ${ownerVal}/${cleanName}`,
      detail: repo.description || "Initialized with README.md",
      href: repoHref(ownerVal, cleanName),
      created_at: now,
    });
    return structuredClone(repo);
  }

  async updateRepo(
    owner: string,
    name: string,
    patch: { description?: string; website?: string; default_branch?: string; private?: boolean; archived?: boolean; topics?: string[] },
  ): Promise<void> {
    const repo = this.findRepo(owner, name);
    if (patch.description !== undefined) repo.description = patch.description.trim();
    if (patch.website !== undefined) {
      const cleanSite = patch.website.trim();
      if (cleanSite && !safeHttpUrl(cleanSite)) {
        throw new Error("website must be a valid http:// or https:// URL");
      }
      repo.website = cleanSite;
    }
    if (patch.default_branch && repo.branches.includes(patch.default_branch)) repo.default_branch = patch.default_branch;
    if (patch.private !== undefined) {
      repo.private = patch.private;
      repo.radicle.blocked = patch.private ? ["the repository is private"] : [];
      if (patch.private) {
        repo.radicle.published = false;
        repo.radicle.publish = false;
        repo.radicle.seeds = [];
        repo.radicle.seed_states = [];
        repo.radicle.delegates = [];
      }
    }
    if (patch.archived !== undefined) repo.archived = patch.archived;
    if (patch.topics !== undefined) {
      repo.topics = patch.topics.map((t) => t.trim().toLowerCase()).filter(Boolean);
    }
    repo.updated_at = nowIso();
  }

  async deleteRepo(owner: string, name: string): Promise<void> {
    this.findRepo(owner, name);
    this.state.repos = this.state.repos.filter(
      (r) => !(r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase()),
    );
  }

  async forkRepo(owner: string, name: string, actor: string): Promise<GitRepo> {
    const source = this.findRepo(owner, name);
    const hasRepo = (candidate: string) =>
      this.state.repos.some(
        (r) => r.owner.toLowerCase() === actor.toLowerCase() && r.name.toLowerCase() === candidate.toLowerCase(),
      );
    let targetName = source.name;
    if (hasRepo(targetName)) {
      targetName = `${source.name}-fork`;
      let suffix = 2;
      while (hasRepo(targetName)) {
        targetName = `${source.name}-fork-${suffix}`;
        suffix += 1;
      }
    }
    const now = nowIso();
    const id = Math.max(0, ...this.state.repos.map((r) => r.id)) + 1;
    const fork: GitRepo = {
      ...structuredClone(source),
      id,
      owner: actor,
      name: targetName,
      forks: 0,
      stars: 0,
      starred: false,
      watchers: 1,
      watching: true,
      mirror_links: [],
      webhooks: [],
      deploy_keys: [],
      radicle: {
        publish: false,
        scope: "all",
        rid: null,
        published: false,
        seeds: [],
        seed_states: [],
        delegates: [],
        updated: null,
        blocked: source.private ? ["the repository is private"] : [],
      },
      updated_at: now,
    };
    source.forks += 1;
    this.state.repos.unshift(fork);
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: fork.owner,
      repo_name: fork.name,
      summary: `Forked ${source.owner}/${source.name} to ${fork.owner}/${fork.name}`,
      detail: fork.description || `Forked from ${source.owner}/${source.name}`,
      href: `/${encodeURIComponent(fork.owner)}/${encodeURIComponent(fork.name)}`,
      created_at: now,
    });
    return structuredClone(fork);
  }

  async saveFile(owner: string, name: string, filePath: string, content: string, commitMsg: string, actor: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    const cleanPath = filePath.trim().replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) throw new Error("invalid file path");
    const now = nowIso();
    const sha = randomBytes(20).toString("hex");
    const msg = commitMsg.trim() || `chore: update ${cleanPath}`;
    const existing = repo.files.find((f) => f.path === cleanPath);
    if (existing) {
      existing.content = content;
      existing.last_commit_sha = sha.slice(0, 7);
      existing.last_commit_msg = msg;
      existing.last_commit_at = now;
      existing.last_author = actor;
    } else {
      repo.files.push({
        path: cleanPath,
        content,
        last_commit_sha: sha.slice(0, 7),
        last_commit_msg: msg,
        last_commit_at: now,
        last_author: actor,
      });
    }
    repo.commits.unshift({
      sha,
      branch: repo.default_branch,
      message: msg,
      author: actor,
      date: now,
      files_changed: 1,
      additions: content.split("\n").length,
      deletions: 0,
      diff: `--- a/${cleanPath}\n+++ b/${cleanPath}\n@@ -1 +1 @@\n+${content.split("\n")[0] ?? ""}`,
    });
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Committed ${cleanPath} to ${repo.default_branch}`,
      detail: msg,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/commit/${sha.slice(0, 7)}`,
      created_at: now,
    });
  }

  async deleteFile(owner: string, name: string, filePath: string, commitMsg: string, actor: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    const cleanPath = filePath.trim().replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("..")) throw new Error("invalid file path");
    const existing = repo.files.find((f) => f.path === cleanPath);
    if (!existing) throw new Error(`file not found: ${cleanPath}`);
    const now = nowIso();
    const sha = randomBytes(20).toString("hex");
    const msg = commitMsg.trim() || `chore: delete ${cleanPath}`;
    repo.files = repo.files.filter((f) => f.path !== cleanPath);
    repo.commits.unshift({
      sha,
      branch: repo.default_branch,
      message: msg,
      author: actor,
      date: now,
      files_changed: 1,
      additions: 0,
      deletions: existing.content.split("\n").length,
      diff: `--- a/${cleanPath}\n+++ /dev/null\n@@ -1 +0,0 @@\n-${existing.content.split("\n")[0] ?? ""}`,
    });
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "push",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Deleted ${cleanPath} from ${repo.default_branch}`,
      detail: msg,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/commit/${sha.slice(0, 7)}`,
      created_at: now,
    });
  }

  async toggleStar(owner: string, name: string): Promise<boolean> {
    const repo = this.findRepo(owner, name);
    const next = !repo.starred;
    repo.starred = next;
    repo.stars = Math.max(0, repo.stars + (next ? 1 : -1));
    return next;
  }

  async toggleWatch(owner: string, name: string): Promise<boolean> {
    const repo = this.findRepo(owner, name);
    const next = !repo.watching;
    repo.watching = next;
    repo.watchers = Math.max(0, (repo.watchers ?? 0) + (next ? 1 : -1));
    return next;
  }

  async createBranch(owner: string, name: string, branchName: string, fromRef: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    const clean = branchName.trim();
    if (!BRANCH_RE.test(clean) || clean.includes("..") || clean.includes("@{") || clean.startsWith("/") || clean.endsWith("/")) {
      throw new Error("invalid branch name");
    }
    if (repo.branches.includes(clean)) throw new Error(`branch already exists: ${clean}`);
    if (fromRef && !repo.branches.includes(fromRef) && !repo.tags.includes(fromRef)) {
      throw new Error(`base ref not found: ${fromRef}`);
    }
    repo.branches.push(clean);
    repo.updated_at = nowIso();
  }

  async deleteBranch(owner: string, name: string, branchName: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    if (branchName === repo.default_branch) throw new Error("cannot delete the default branch");
    if (!repo.branches.includes(branchName)) throw new Error(`branch not found: ${branchName}`);
    repo.branches = repo.branches.filter((b) => b !== branchName);
    repo.updated_at = nowIso();
  }

  async createLabel(
    owner: string,
    name: string,
    labelName: string,
    color: string,
    description: string,
  ): Promise<RepoLabel> {
    const repo = this.findRepo(owner, name);
    const clean = labelName.trim();
    if (!clean) throw new Error("label name is required");
    if (repo.labels.some((l) => l.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`label already exists: ${clean}`);
    }
    const m = HEX_COLOR_RE.exec(color.trim());
    const normalized = m ? `#${m[1]!.toLowerCase()}` : "#2f81f7";
    const label: RepoLabel = { name: clean, color: normalized, description: description.trim() };
    repo.labels.push(label);
    return structuredClone(label);
  }

  async deleteLabel(owner: string, name: string, labelName: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.labels = repo.labels.filter((l) => l.name.toLowerCase() !== labelName.toLowerCase());
  }

  async createMilestone(owner: string, name: string, title: string, dueOn: string | null): Promise<RepoMilestone> {
    const repo = this.findRepo(owner, name);
    const clean = title.trim();
    if (!clean) throw new Error("milestone title is required");
    if (repo.milestones.some((m) => m.title.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`milestone already exists: ${clean}`);
    }
    const ms: RepoMilestone = { title: clean, state: "open", due_on: dueOn?.trim() || null };
    repo.milestones.push(ms);
    return structuredClone(ms);
  }

  async deleteMilestone(owner: string, name: string, title: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.milestones = repo.milestones.filter((m) => m.title.toLowerCase() !== title.toLowerCase());
  }

  async createIssue(
    owner: string,
    name: string,
    title: string,
    body: string,
    labels: string[],
    milestone: string | null,
    actor: string,
  ): Promise<GitIssue> {
    const repo = this.findRepo(owner, name);
    if (!title.trim()) throw new Error("issue title is required");
    const maxNum = Math.max(0, ...repo.issues.map((i) => i.number), ...repo.patches.map((p) => p.number));
    const now = nowIso();
    const issue: GitIssue = {
      number: maxNum + 1,
      title: title.trim(),
      body: body.trim(),
      state: "open",
      author: actor,
      radicle_did: this.state.users.find((u) => u.username === actor)?.radicle_did ?? null,
      radicle_id: repo.radicle.published ? randomBytes(20).toString("hex") : null,
      labels,
      milestone: milestone || null,
      assignees: [actor],
      comments: [],
      created_at: now,
      updated_at: now,
    };
    repo.issues.unshift(issue);
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "issue",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Opened issue #${issue.number}: ${issue.title}`,
      detail: labels.length ? labels.join(", ") : "Open issue",
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/${issue.number}`,
      created_at: now,
    });
    return structuredClone(issue);
  }

  async commentIssue(owner: string, name: string, num: number, body: string, actor: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    if (!body.trim()) throw new Error("comment body is required");
    const issue = repo.issues.find((i) => i.number === num);
    if (issue) {
      issue.comments.push({
        id: `ic-${randomBytes(4).toString("hex")}`,
        author: actor,
        body: body.trim(),
        created_at: nowIso(),
      });
      issue.updated_at = nowIso();
      return;
    }
    const patch = repo.patches.find((p) => p.number === num);
    if (!patch) throw new Error(`issue or patch #${num} not found`);
    patch.comments.push({
      id: `pc-${randomBytes(4).toString("hex")}`,
      author: actor,
      body: body.trim(),
      created_at: nowIso(),
    });
    patch.updated_at = nowIso();
  }

  async setIssueState(owner: string, name: string, num: number, state: "open" | "closed"): Promise<void> {
    const repo = this.findRepo(owner, name);
    const issue = repo.issues.find((i) => i.number === num);
    if (!issue) throw new Error(`issue #${num} not found`);
    issue.state = state;
    issue.updated_at = nowIso();
  }

  async updateIssueMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[]; milestone?: string | null; assignees?: string[] },
  ): Promise<void> {
    const repo = this.findRepo(owner, name);
    const issue = repo.issues.find((i) => i.number === num);
    if (!issue) throw new Error(`issue #${num} not found`);
    if (patch.title !== undefined) {
      const cleanTitle = patch.title.trim();
      if (cleanTitle) issue.title = cleanTitle;
    }
    if (patch.labels !== undefined) {
      issue.labels = patch.labels.map((l) => l.trim()).filter(Boolean);
    }
    if (patch.milestone !== undefined) {
      issue.milestone = patch.milestone?.trim() || null;
    }
    if (patch.assignees !== undefined) {
      issue.assignees = patch.assignees.map((a) => a.trim()).filter(Boolean);
    }
    const now = nowIso();
    issue.updated_at = now;
    repo.updated_at = now;
  }

  async createPatch(
    owner: string,
    name: string,
    title: string,
    body: string,
    headBranch: string,
    baseBranch: string,
    actor: string,
  ): Promise<GitPatch> {
    const repo = this.findRepo(owner, name);
    if (!title.trim()) throw new Error("patch title is required");
    const maxNum = Math.max(0, ...repo.issues.map((i) => i.number), ...repo.patches.map((p) => p.number));
    const now = nowIso();
    const patch: GitPatch = {
      number: maxNum + 1,
      title: title.trim(),
      body: body.trim(),
      state: "open",
      author: actor,
      radicle_did: this.state.users.find((u) => u.username === actor)?.radicle_did ?? null,
      radicle_patch_id: repo.radicle.published ? randomBytes(20).toString("hex") : null,
      head_branch: headBranch.trim() || "feat/patch",
      base_branch: baseBranch.trim() || repo.default_branch,
      mergeable: true,
      labels: [],
      checks: [
        {
          context: "build.bresilla.com / verify",
          state: "success",
          description: "All checks passed",
          target_url: `${this.state.meta.ci_url}/-/repo/git/${repo.owner}/${repo.name}`,
        },
      ],
      reviews: [],
      comments: [],
      files: [
        {
          path: "README.md",
          status: "modified",
          additions: 2,
          deletions: 1,
          patch: "@@ -1,3 +1,4 @@\n # Repository\n-Draft\n+Updated via Patch",
        },
      ],
      created_at: now,
      updated_at: now,
    };
    repo.patches.unshift(patch);
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "patch",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Proposed patch #${patch.number}: ${patch.title}`,
      detail: `${patch.head_branch} -> ${patch.base_branch}`,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/patches/${patch.number}`,
      created_at: now,
    });
    return structuredClone(patch);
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
  ): Promise<void> {
    const repo = this.findRepo(owner, name);
    const patch = repo.patches.find((p) => p.number === num);
    if (!patch) throw new Error(`patch #${num} not found`);
    patch.reviews.push({
      id: `rev-${randomBytes(4).toString("hex")}`,
      author: actor,
      verdict,
      body: body.trim() || (verdict === "approved" ? "LGTM" : "Reviewed"),
      path: path?.trim() || null,
      line: line && Number.isFinite(line) ? line : null,
      created_at: nowIso(),
    });
    patch.updated_at = nowIso();
  }

  async mergePatch(owner: string, name: string, num: number, method: "merge" | "squash" | "rebase", actor: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    const patch = repo.patches.find((p) => p.number === num);
    if (!patch) throw new Error(`patch #${num} not found`);
    patch.state = "merged";
    const now = nowIso();
    patch.updated_at = now;
    repo.commits.unshift({
      sha: randomBytes(20).toString("hex"),
      branch: patch.base_branch,
      message: `${method}: ${patch.title} (#${patch.number})`,
      author: actor,
      date: now,
      files_changed: patch.files.length,
      additions: patch.files.reduce((a, f) => a + f.additions, 0),
      deletions: patch.files.reduce((a, f) => a + f.deletions, 0),
      diff: patch.files.map((f) => f.patch).join("\n"),
    });
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "patch",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Merged patch #${patch.number}: ${patch.title}`,
      detail: `${method} into ${patch.base_branch}`,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/patches/${patch.number}`,
      created_at: now,
    });
  }

  async closePatch(owner: string, name: string, num: number): Promise<void> {
    const repo = this.findRepo(owner, name);
    const patch = repo.patches.find((p) => p.number === num);
    if (!patch) throw new Error(`patch #${num} not found`);
    patch.state = "closed";
    patch.updated_at = nowIso();
  }

  async reopenPatch(owner: string, name: string, num: number): Promise<void> {
    const repo = this.findRepo(owner, name);
    const patch = repo.patches.find((p) => p.number === num);
    if (!patch) throw new Error(`patch #${num} not found`);
    if (patch.state === "merged") throw new Error("cannot reopen a merged patch");
    patch.state = "open";
    patch.updated_at = nowIso();
  }

  async updatePatchMeta(
    owner: string,
    name: string,
    num: number,
    patch: { title?: string; labels?: string[] },
  ): Promise<void> {
    const repo = this.findRepo(owner, name);
    const target = repo.patches.find((p) => p.number === num);
    if (!target) throw new Error(`patch #${num} not found`);
    if (patch.title !== undefined) {
      const cleanTitle = patch.title.trim();
      if (cleanTitle) target.title = cleanTitle;
    }
    if (patch.labels !== undefined) {
      target.labels = patch.labels.map((l) => l.trim()).filter(Boolean);
    }
    const now = nowIso();
    target.updated_at = now;
    repo.updated_at = now;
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
  ): Promise<GitRelease> {
    const repo = this.findRepo(owner, name);
    const tag = tagName.trim();
    if (!tag) throw new Error("tag name is required");
    const now = nowIso();
    const rel: GitRelease = {
      id: `rel-${randomBytes(4).toString("hex")}`,
      tag_name: tag,
      title: title.trim() || tag,
      body: body.trim(),
      draft,
      prerelease,
      author: actor,
      published_at: now,
      assets: [],
    };
    repo.releases.unshift(rel);
    if (!repo.tags.includes(tag)) repo.tags.unshift(tag);
    repo.updated_at = now;
    this.recordActivity({
      actor,
      kind: "release",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: `Published release ${rel.tag_name}`,
      detail: rel.title,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/releases`,
      created_at: now,
    });
    return structuredClone(rel);
  }

  async deleteRelease(owner: string, name: string, releaseId: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.releases = repo.releases.filter((r) => r.id !== releaseId);
  }

  async saveWikiPage(owner: string, name: string, slug: string, title: string, content: string, actor: string): Promise<WikiPage> {
    const repo = this.findRepo(owner, name);
    const cleanSlug = (slug || title).trim().replace(/[^A-Za-z0-9_-]+/g, "-") || "Home";
    const now = nowIso();
    const existing = repo.wiki_pages.find((p) => p.slug.toLowerCase() === cleanSlug.toLowerCase());
    if (existing) {
      existing.title = title.trim() || cleanSlug;
      existing.content = content;
      existing.updated_by = actor;
      existing.updated_at = now;
      return structuredClone(existing);
    }
    const page: WikiPage = {
      slug: cleanSlug,
      title: title.trim() || cleanSlug,
      content,
      updated_by: actor,
      updated_at: now,
    };
    repo.wiki_pages.push(page);
    return structuredClone(page);
  }

  async deleteWikiPage(owner: string, name: string, slug: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.wiki_pages = repo.wiki_pages.filter((p) => p.slug !== slug);
  }

  async probeMirror(owner: string, name: string, url: string): Promise<MirrorProbe> {
    const repo = this.findRepo(owner, name);
    const parsed = parseSshUrl(url);
    if (!parsed) throw new Error("not a valid SSH URL such as git@github.com:owner/repo.git");
    const known = this.state.meta.known_hosts.some((k) => k.host === parsed.host);
    const probe: MirrorProbe = known
      ? {
          id: randomBytes(8).toString("hex"),
          repo_key: `${repo.owner}/${repo.name}`,
          url: url.trim(),
          kind: "ok",
          read: true,
          write: true,
          modes: ["push", "pull", "two-way"],
          reason: `SSH agent verified read + write access on ${parsed.host}`,
          at: nowIso(),
        }
      : {
          id: randomBytes(8).toString("hex"),
          repo_key: `${repo.owner}/${repo.name}`,
          url: url.trim(),
          kind: "hostkey",
          read: false,
          write: false,
          modes: [],
          reason: `${parsed.host} host key is not trusted yet`,
          host_name: parsed.host,
          hostkey_line: `${parsed.host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockTrustedKeyFor${parsed.host.replace(/[^a-zA-Z0-9]/g, "")}`,
          at: nowIso(),
        };
    this.state.probes = [probe, ...this.state.probes.filter((p) => p.repo_key !== probe.repo_key || p.url !== probe.url)].slice(0, 20);
    return structuredClone(probe);
  }

  async saveMirrorLink(owner: string, name: string, url: string, mode: MirrorMode): Promise<void> {
    const repo = this.findRepo(owner, name);
    if (repo.private) throw new Error("cannot mirror a private repository");
    if (!parseSshUrl(url)) throw new Error("not a valid SSH URL such as git@github.com:owner/repo.git");
    const cleanUrl = url.trim();
    const existing = repo.mirror_links.find((l) => l.url === cleanUrl);
    if (existing) {
      existing.mode = mode;
      existing.status = "ok";
      existing.diverged = [];
      existing.message = `Saved (${mode}) and queued sync`;
      existing.last_sync = nowIso();
    } else {
      if (repo.mirror_links.length >= 10) throw new Error("ten mirror targets at most");
      repo.mirror_links.push({
        url: cleanUrl,
        mode,
        status: "ok",
        message: `Connected (${mode}); initial sync complete`,
        last_sync: nowIso(),
        diverged: [],
        ahead: [],
        extra: [],
        added_at: nowIso(),
      });
    }
  }

  async removeMirrorLink(owner: string, name: string, url: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.mirror_links = repo.mirror_links.filter((l) => l.url !== url);
  }

  async syncMirror(owner: string, name: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    const now = nowIso();
    for (const link of repo.mirror_links) {
      link.last_sync = now;
      if (link.status === "diverged") {
        link.message = `Re-checked at ${now.slice(11, 16)} UTC — still diverged on ${link.diverged.join(", ")}`;
      } else {
        link.status = "ok";
        link.message = `Synced cleanly (${link.mode})`;
      }
    }
    const actor = this.state.meta.radicle_alias || "bresilla";
    const summary = repo.mirror_links.length
      ? `Synced ${repo.mirror_links.length} mirror target(s)`
      : "Checked mirror targets";
    const detail = repo.mirror_links.map((l) => `${l.mode}: ${l.status}`).join(" · ") || "No mirrors configured";
    this.recordActivity({
      actor,
      kind: "mirror",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary,
      detail,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/settings/mirrors`,
      created_at: now,
    });
  }

  async setOwnerMirrorNamespace(owner: string, namespace: string): Promise<void> {
    const clean = namespace.trim().replace(/\/+$/, "");
    if (clean && !isValidNamespace(clean)) throw new Error("not a valid SSH namespace such as git@github.com:my-org");
    const org = this.state.orgs.find((o) => o.name.toLowerCase() === owner.toLowerCase());
    if (org) {
      org.mirror_namespace = clean || null;
      return;
    }
    const user = this.findUser(owner);
    user.mirror_namespace = clean || null;
  }

  async trustMirrorHostkey(host: string, keyType: string, fingerprint: string): Promise<void> {
    const cleanHost = host.trim().toLowerCase();
    if (!cleanHost) throw new Error("host is required");
    if (this.state.meta.known_hosts.some((k) => k.host === cleanHost && k.pinned)) {
      throw new Error(`${cleanHost}'s keys are pinned in NixOS configuration`);
    }
    this.state.meta.known_hosts = this.state.meta.known_hosts.filter((k) => k.host !== cleanHost);
    this.state.meta.known_hosts.push({
      host: cleanHost,
      key_type: keyType.trim() || "ssh-ed25519",
      fingerprint: fingerprint.trim() || fakeFingerprint(cleanHost),
      pinned: false,
    });
  }

  async updateRadicleSettings(owner: string, name: string, publish: boolean, scope: RadicleScope): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.radicle.publish = publish;
    repo.radicle.scope = scope;
    if (repo.private) {
      repo.radicle.published = false;
      repo.radicle.seeds = [];
      repo.radicle.seed_states = [];
      repo.radicle.delegates = [];
      repo.radicle.blocked = ["the repository is private"];
      return;
    }
    const now = nowIso();
    repo.radicle.blocked = [];
    repo.radicle.published = publish;
    if (publish && !repo.radicle.rid) {
      repo.radicle.rid = `rad:z${randomBytes(14).toString("hex")}`;
    }
    const seeds = publish ? this.state.meta.radicle_seeds.slice(0, 4) : [];
    repo.radicle.seeds = seeds;
    repo.radicle.seed_states = publish ? seeds.map((host) => ({ host, status: "synced" as const })) : [];
    repo.radicle.delegates = publish ? this.defaultDelegates() : [];
    repo.radicle.updated = now;
    this.recordActivity({
      actor: "radicle",
      radicle_did: repo.radicle.delegates[0]?.did ?? null,
      kind: "radicle",
      repo_owner: repo.owner,
      repo_name: repo.name,
      summary: publish
        ? `Published ${repo.radicle.rid} to ${seeds.length} seeds`
        : `Disabled Radicle publishing for ${repo.owner}/${repo.name}`,
      detail: `scope=${scope}`,
      href: `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/settings/radicle`,
      created_at: now,
    });
  }

  async addBranchProtection(
    owner: string,
    name: string,
    pattern: string,
    blockForcePush: boolean,
    requireApprovals: number,
    requireCi: boolean,
  ): Promise<BranchProtection> {
    const repo = this.findRepo(owner, name);
    if (!pattern.trim()) throw new Error("branch pattern is required");
    const rule: BranchProtection = {
      id: `bp-${randomBytes(4).toString("hex")}`,
      branch_pattern: pattern.trim(),
      block_force_push: blockForcePush,
      require_approvals: Math.max(0, requireApprovals || 0),
      require_ci: requireCi,
    };
    repo.branch_protections.push(rule);
    return structuredClone(rule);
  }

  async deleteBranchProtection(owner: string, name: string, id: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.branch_protections = repo.branch_protections.filter((b) => b.id !== id);
  }

  async addCollaborator(owner: string, name: string, username: string, permission: "read" | "write" | "admin"): Promise<void> {
    const repo = this.findRepo(owner, name);
    const clean = username.trim();
    if (!NAME_RE.test(clean)) throw new Error("invalid username");
    const existing = repo.collaborators.find((c) => c.username.toLowerCase() === clean.toLowerCase());
    if (existing) existing.permission = permission;
    else repo.collaborators.push({ username: clean, permission });
  }

  async removeCollaborator(owner: string, name: string, username: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.collaborators = repo.collaborators.filter((c) => c.username !== username);
  }

  async addWebhook(owner: string, name: string, url: string, events: string[]): Promise<RepoWebhook> {
    const repo = this.findRepo(owner, name);
    if (!/^https?:\/\//.test(url.trim())) throw new Error("webhook URL must start with http:// or https://");
    const hook: RepoWebhook = {
      id: `wh-${randomBytes(4).toString("hex")}`,
      url: url.trim(),
      events: events.length ? events : ["push"],
      active: true,
      last_status: null,
    };
    repo.webhooks.push(hook);
    return structuredClone(hook);
  }

  async deleteWebhook(owner: string, name: string, id: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.webhooks = repo.webhooks.filter((w) => w.id !== id);
  }

  async addDeployKey(owner: string, name: string, title: string, key: string, readOnly: boolean): Promise<DeployKey> {
    const repo = this.findRepo(owner, name);
    if (!title.trim() || !key.trim()) throw new Error("title and public key are required");
    const dk: DeployKey = {
      id: `dk-${randomBytes(4).toString("hex")}`,
      title: title.trim(),
      fingerprint: fakeFingerprint(key),
      read_only: readOnly,
      created_at: nowIso(),
    };
    repo.deploy_keys.push(dk);
    return structuredClone(dk);
  }

  async deleteDeployKey(owner: string, name: string, id: string): Promise<void> {
    const repo = this.findRepo(owner, name);
    repo.deploy_keys = repo.deploy_keys.filter((k) => k.id !== id);
  }

  async updateUserProfile(
    username: string,
    patch: { full_name?: string; bio?: string; location?: string; website?: string; radicle_did?: string | null },
  ): Promise<void> {
    const user = this.findUser(username);
    if (patch.full_name !== undefined) user.full_name = patch.full_name.trim().slice(0, 120);
    if (patch.bio !== undefined) user.bio = patch.bio.trim().slice(0, 500);
    if (patch.location !== undefined) user.location = patch.location.trim().slice(0, 120);
    if (patch.website !== undefined) {
      const cleanSite = patch.website.trim();
      if (!cleanSite) {
        user.website = "";
      } else {
        let valid = false;
        try {
          const parsed = new URL(cleanSite);
          valid = parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          valid = false;
        }
        if (!valid) throw new Error("website must be a valid http:// or https:// URL");
        user.website = cleanSite;
      }
    }
    if (patch.radicle_did !== undefined) {
      const cleanDid = patch.radicle_did?.trim() ?? "";
      if (!cleanDid) {
        user.radicle_did = null;
      } else {
        if (!RADICLE_DID_RE.test(cleanDid)) throw new Error("invalid Radicle DID (expected did:key:z...)");
        user.radicle_did = cleanDid;
      }
    }
  }

  async addSshKey(username: string, title: string, key: string): Promise<SshKey> {
    const user = this.findUser(username);
    if (!title.trim() || !key.trim()) throw new Error("title and SSH public key are required");
    const keyType = key.trim().split(/\s+/)[0] || "ssh-ed25519";
    const entry: SshKey = {
      id: `sk-${randomBytes(4).toString("hex")}`,
      title: title.trim(),
      fingerprint: fakeFingerprint(key),
      key_type: keyType,
      created_at: nowIso(),
    };
    user.ssh_keys.unshift(entry);
    return structuredClone(entry);
  }

  async deleteSshKey(username: string, id: string): Promise<void> {
    const user = this.findUser(username);
    user.ssh_keys = user.ssh_keys.filter((k) => k.id !== id);
  }

  async addGpgKey(username: string, keyId: string, email: string): Promise<GpgKey> {
    const user = this.findUser(username);
    const raw = keyId.trim();
    if (!raw) throw new Error("GPG key ID or armored key is required");
    const resolvedKeyId = raw.includes("BEGIN PGP")
      ? createHash("sha256").update(raw).digest("hex").slice(0, 16).toUpperCase()
      : raw.replace(/^0x/i, "").toUpperCase();
    const entry: GpgKey = {
      id: `gpg-${randomBytes(4).toString("hex")}`,
      key_id: resolvedKeyId,
      email: email.trim() || user.email,
      expires_at: null,
    };
    user.gpg_keys.unshift(entry);
    return structuredClone(entry);
  }

  async deleteGpgKey(username: string, id: string): Promise<void> {
    const user = this.findUser(username);
    user.gpg_keys = user.gpg_keys.filter((k) => k.id !== id);
  }

  async createAccessToken(username: string, name: string, scopes: string[]): Promise<IssuedTokenResult> {
    const user = this.findUser(username);
    if (!name.trim()) throw new Error("token name is required");
    const raw = `gt_${randomBytes(20).toString("hex")}`;
    const entry: AccessToken = {
      id: `tok-${randomBytes(4).toString("hex")}`,
      name: name.trim(),
      sha1_last_eight: raw.slice(-8),
      scopes: scopes.length ? scopes : ["read:repository"],
      created_at: nowIso(),
    };
    user.tokens.unshift(entry);
    return {
      label: `Personal access token: ${entry.name}`,
      token: raw,
      command: `export GITEA_TOKEN="${raw}"\ntea login add --name bresilla --url https://${this.state.meta.domain} --token "$GITEA_TOKEN"`,
    };
  }

  async revokeAccessToken(username: string, id: string): Promise<void> {
    const user = this.findUser(username);
    user.tokens = user.tokens.filter((t) => t.id !== id);
  }

  async createOrg(name: string, fullName: string, description: string, actor: string): Promise<GitOrg> {
    const clean = name.trim().toLowerCase();
    if (!NAME_RE.test(clean)) throw new Error("invalid organization name");
    if (this.state.orgs.some((o) => o.name.toLowerCase() === clean)) throw new Error(`organization exists: ${clean}`);
    const org: GitOrg = {
      name: clean,
      full_name: fullName.trim() || clean,
      description: description.trim(),
      visibility: "public",
      mirror_namespace: null,
      members: [actor],
      teams: [{ name: "Owners", permission: "admin", members: [actor] }],
    };
    this.state.orgs.push(org);
    return structuredClone(org);
  }

  async updateOrg(
    orgName: string,
    patch: { full_name?: string; description?: string; website?: string; visibility?: "public" | "limited" | "private" },
  ): Promise<void> {
    const org = this.findOrg(orgName);
    if (patch.full_name !== undefined) org.full_name = patch.full_name.trim() || org.name;
    if (patch.description !== undefined) org.description = patch.description.trim();
    if (patch.website !== undefined) {
      const cleanSite = patch.website.trim();
      if (cleanSite && !safeHttpUrl(cleanSite)) {
        throw new Error("website must be a valid http:// or https:// URL");
      }
      org.website = cleanSite;
    }
    if (patch.visibility !== undefined) org.visibility = patch.visibility;
  }

  async addOrgMember(orgName: string, username: string): Promise<void> {
    const org = this.findOrg(orgName);
    const clean = username.trim();
    if (!NAME_RE.test(clean)) throw new Error("invalid username");
    if (!org.members.some((m) => m.toLowerCase() === clean.toLowerCase())) {
      org.members.push(clean);
    }
  }

  async removeOrgMember(orgName: string, username: string): Promise<void> {
    const org = this.findOrg(orgName);
    const lower = username.trim().toLowerCase();
    org.members = org.members.filter((m) => m.toLowerCase() !== lower);
    for (const team of org.teams) {
      team.members = team.members.filter((m) => m.toLowerCase() !== lower);
    }
  }
}

export { LiveGitBackend, type LiveGitOptions } from "./live-backend";
export { GiteaServerBackend, type GiteaServerOptions } from "./gitea-backend";
export { VecoGitBackend, type VecoGitOptions } from "./veco-backend";
