export const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
export const MAX_NAMESPACE_DEPTH = 16;
export const SCP_SSH_RE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9][A-Za-z0-9.-]*):([A-Za-z0-9._~][A-Za-z0-9._~/-]*)$/;
export const URL_SSH_RE = /^ssh:\/\/([A-Za-z0-9._-]+)@([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?\/([A-Za-z0-9._~][A-Za-z0-9._~/-]*)$/;

export function isValidSegment(seg: string): boolean {
  return Boolean(seg && NAME_RE.test(seg) && seg !== "." && seg !== ".." && seg !== "-" && !seg.toLowerCase().endsWith(".git"));
}

export function normalizeNamespace(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/");
}

export function splitNamespace(raw: string): string[] {
  const clean = normalizeNamespace(raw);
  return clean ? clean.split("/") : [];
}

export function isValidNamespacePath(raw: string): boolean {
  const segs = splitNamespace(raw);
  return segs.length >= 1 && segs.length <= MAX_NAMESPACE_DEPTH && segs.every(isValidSegment);
}

export function isValidFolderSubpath(raw: string): boolean {
  const segs = splitNamespace(raw);
  return segs.length <= MAX_NAMESPACE_DEPTH - 1 && segs.every(isValidSegment);
}

export function rootOwnerOf(owner: string): string {
  return splitNamespace(owner)[0] ?? owner;
}

export function folderSubpathOf(owner: string): string {
  return splitNamespace(owner).slice(1).join("/");
}

export function joinOwnerPath(root: string, folder?: string): string {
  const cleanRoot = normalizeNamespace(root);
  const cleanFolder = normalizeNamespace(folder ?? "");
  return cleanFolder ? `${cleanRoot}/${cleanFolder}` : cleanRoot;
}

export function encodePathSegments(relPath: string): string {
  return splitNamespace(relPath)
    .map((s) => encodeURIComponent(s))
    .join("/");
}

export function repoHref(owner: string, name: string): string {
  return `/${encodePathSegments(owner)}/${encodeURIComponent(name)}`;
}

export function repoActionHref(owner: string, name: string, sub: string): string {
  const clean = sub.replace(/^\/+/, "");
  return clean ? `${repoHref(owner, name)}/-/${clean}` : repoHref(owner, name);
}

export function folderHref(root: string, folder?: string): string {
  const clean = normalizeNamespace(folder ?? "");
  return clean ? `/${encodeURIComponent(root)}/${encodePathSegments(clean)}` : `/${encodeURIComponent(root)}`;
}

export function suggestedMirrorRepoName(owner: string, repoName: string): string {
  const sub = folderSubpathOf(owner);
  return sub ? `${sub.replaceAll("/", "-")}-${repoName}` : repoName;
}

export type MirrorMode = "push" | "pull" | "two-way";
export type MirrorHealth = "ok" | "diverged" | "ahead" | "hostkey" | "unreachable" | "pending";
export type RadicleScope = "all" | "followed";

export interface SshKey {
  id: string;
  title: string;
  fingerprint: string;
  key_type: string;
  public_key?: string;
  created_at: string;
}

export interface GpgKey {
  id: string;
  key_id: string;
  email: string;
  expires_at: string | null;
}

export interface AccessToken {
  id: string;
  name: string;
  sha1_last_eight: string;
  token_hash?: string;
  scopes: string[];
  created_at: string;
}

export interface GitUser {
  username: string;
  full_name: string;
  email: string;
  bio: string;
  location?: string;
  website?: string;
  is_admin: boolean;
  radicle_did: string | null;
  mirror_namespace: string | null;
  created_at: string;
  ssh_keys: SshKey[];
  gpg_keys: GpgKey[];
  tokens: AccessToken[];
}

export interface GitOrg {
  name: string;
  full_name: string;
  description: string;
  website?: string;
  visibility: "public" | "limited" | "private";
  mirror_namespace: string | null;
  members: string[];
  teams: Array<{ name: string; permission: "read" | "write" | "admin"; members: string[] }>;
}

export interface RepoFile {
  path: string;
  content: string;
  last_commit_sha: string;
  last_commit_msg: string;
  last_commit_at: string;
  last_author: string;
}

export interface GitCommit {
  sha: string;
  branch: string;
  message: string;
  author: string;
  date: string;
  files_changed: number;
  additions: number;
  deletions: number;
  diff: string;
}

export interface IssueComment {
  id: string;
  author: string;
  radicle_did?: string | null;
  body: string;
  created_at: string;
}

export interface GitIssue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  author: string;
  radicle_did?: string | null;
  radicle_id?: string | null;
  labels: string[];
  milestone: string | null;
  assignees: string[];
  comments: IssueComment[];
  created_at: string;
  updated_at: string;
}

export interface PatchCheck {
  context: string;
  state: "success" | "pending" | "failure";
  description: string;
  target_url: string;
}

export interface PatchReview {
  id: string;
  author: string;
  radicle_did?: string | null;
  verdict: "approved" | "changes_requested" | "comment";
  body: string;
  path?: string | null;
  line?: number | null;
  created_at: string;
}

export interface PatchFileDiff {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  patch: string;
}

export interface GitPatch {
  number: number;
  title: string;
  body: string;
  state: "open" | "merged" | "closed";
  author: string;
  radicle_did?: string | null;
  radicle_patch_id?: string | null;
  head_branch: string;
  base_branch: string;
  mergeable: boolean;
  labels: string[];
  checks: PatchCheck[];
  reviews: PatchReview[];
  comments: IssueComment[];
  files: PatchFileDiff[];
  created_at: string;
  updated_at: string;
}

export interface ReleaseAsset {
  id: string;
  name: string;
  size_bytes: number;
  download_count: number;
}

export interface GitRelease {
  id: string;
  tag_name: string;
  title: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  author: string;
  published_at: string;
  assets: ReleaseAsset[];
}

export interface WikiPage {
  slug: string;
  title: string;
  content: string;
  updated_by: string;
  updated_at: string;
}

export interface MirrorLink {
  url: string;
  mode: MirrorMode;
  status: MirrorHealth;
  message: string;
  last_sync: string | null;
  diverged: string[];
  ahead: string[];
  extra: string[];
  added_at: string;
}

export interface MirrorProbe {
  id: string;
  repo_key: string;
  url: string;
  kind: "ok" | "hostkey" | "error";
  read: boolean;
  write: boolean;
  modes: MirrorMode[];
  reason: string;
  hostkey_line?: string | null;
  host_name?: string | null;
  at: string;
}

export interface RadicleSeedInfo {
  host: string;
  status: "synced" | "behind";
}

export interface RadicleDelegate {
  alias: string;
  did: string;
}

export interface RadicleRepoState {
  publish: boolean;
  scope: RadicleScope;
  rid: string | null;
  published: boolean;
  seeds: string[];
  seed_states?: RadicleSeedInfo[];
  delegates?: RadicleDelegate[];
  updated: string | null;
  blocked: string[];
}

export interface BranchProtection {
  id: string;
  branch_pattern: string;
  block_force_push: boolean;
  require_approvals: number;
  require_ci: boolean;
}

export interface RepoWebhook {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  last_status: number | null;
}

export interface DeployKey {
  id: string;
  title: string;
  fingerprint: string;
  public_key?: string;
  read_only: boolean;
  created_at: string;
}

export interface RepoCollaborator {
  username: string;
  permission: "read" | "write" | "admin";
}

export interface RepoLabel {
  name: string;
  color: string;
  description: string;
}

export interface RepoMilestone {
  title: string;
  state: "open" | "closed";
  due_on: string | null;
}

export interface GitRepo {
  id: number;
  owner: string;
  name: string;
  description: string;
  website: string;
  default_branch: string;
  private: boolean;
  archived: boolean;
  topics: string[];
  stars: number;
  watchers?: number;
  starred?: boolean;
  watching?: boolean;
  forks: number;
  languages: Record<string, number>;
  branches: string[];
  tags: string[];
  files: RepoFile[];
  commits: GitCommit[];
  issues: GitIssue[];
  patches: GitPatch[];
  releases: GitRelease[];
  wiki_pages: WikiPage[];
  labels: RepoLabel[];
  milestones: RepoMilestone[];
  collaborators: RepoCollaborator[];
  branch_protections: BranchProtection[];
  webhooks: RepoWebhook[];
  deploy_keys: DeployKey[];
  mirror_links: MirrorLink[];
  radicle: RadicleRepoState;
  updated_at: string;
}

export interface ActivityEvent {
  id: string;
  actor: string;
  radicle_did?: string | null;
  kind: "push" | "issue" | "patch" | "release" | "mirror" | "radicle";
  repo_owner: string;
  repo_name: string;
  summary: string;
  detail: string;
  href: string;
  created_at: string;
}

export interface KnownHostEntry {
  host: string;
  key_type: string;
  fingerprint: string;
  pinned: boolean;
}

export interface GitSiteMeta {
  domain: string;
  ssh_domain: string;
  ci_url: string;
  radicle_alias: string;
  radicle_seeds: string[];
  radicle_last_backup: string;
  gitea_last_backup: string;
  known_hosts: KnownHostEntry[];
}

export interface GitFolder {
  root: string;
  path: string;
  full_path: string;
}

export interface GitSnapshot {
  meta: GitSiteMeta;
  users: GitUser[];
  orgs: GitOrg[];
  folders?: GitFolder[];
  repos: GitRepo[];
  probes: MirrorProbe[];
  activity?: ActivityEvent[];
}

export interface IssuedTokenResult {
  label: string;
  token: string;
  command: string;
}

export function parseSshUrl(raw: string): { user: string; host: string; port: number; path: string } | null {
  const s = raw.trim();
  if (!s || s.length > 300) return null;
  const u = URL_SSH_RE.exec(s);
  if (u) {
    const port = u[3] ? Number(u[3]) : 22;
    if (port < 1 || port > 65535) return null;
    return { user: u[1]!, host: u[2]!.toLowerCase(), port, path: u[4]!.replace(/^\/+|\/+$/g, "") };
  }
  const m = SCP_SSH_RE.exec(s);
  if (m) {
    return { user: m[1]!, host: m[2]!.toLowerCase(), port: 22, path: m[3]!.replace(/^\/+|\/+$/g, "") };
  }
  return null;
}

export function mirrorWebTarget(url: string): { host: string; path: string; href: string } | null {
  const p = parseSshUrl(url);
  if (!p) return null;
  const cleanPath = p.path.replace(/\.git$/i, "");
  return { host: p.host, path: cleanPath, href: `https://${p.host}/${cleanPath}` };
}

export function isValidNamespace(ns: string): boolean {
  const clean = ns.trim().replace(/\/+$/, "");
  return Boolean(clean && parseSshUrl(`${clean}/repo.git`));
}

export function suggestedMirrorUrl(namespace: string | null, repoName: string, owner?: string): string | null {
  if (!namespace) return null;
  const clean = namespace.trim().replace(/\/+$/, "");
  const leaf = owner ? suggestedMirrorRepoName(owner, repoName) : repoName;
  return `${clean}/${leaf}.git`;
}

export function fmtBytes(bytes: number): string {
  let v = Math.max(0, bytes);
  for (const u of ["B", "KiB", "MiB", "GiB"] as const) {
    if (v < 1024 || u === "GiB") return u === "B" ? `${v.toFixed(0)} B` : `${v.toFixed(1)} ${u}`;
    v /= 1024;
  }
  return "0 B";
}

export function shortDid(did: string): string {
  const clean = did.replace(/^did:key:/, "");
  return clean.length > 14 ? `${clean.slice(0, 8)}…${clean.slice(-4)}` : clean;
}

export function shortRid(rid: string): string {
  return rid.length > 16 ? `${rid.slice(0, 10)}…${rid.slice(-4)}` : rid;
}

export function langColor(lang: string): string {
  const map: Record<string, string> = {
    Rust: "#dea584",
    TypeScript: "#3178c6",
    Nix: "#7e7eff",
    Lua: "#3b5bdb",
    Go: "#00add8",
    Zig: "#ec915c",
    Python: "#3572a5",
    Shell: "#89e051",
    CSS: "#563d7c",
    Markdown: "#083fa1",
    FOL: "#b380ff",
  };
  return map[lang] ?? "#8b949e";
}
