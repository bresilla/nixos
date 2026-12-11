import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CONFIG = process.env.MIRROR_CONFIG || "/var/lib/git-mirror-config";
export const STATE = process.env.MIRROR_STATE || "/var/lib/git-mirror";
export const REPOSITORIES = process.env.REPOSITORIES || process.env.GIT_REPOS_DIR || "/srv/gitea/repositories";
export const STATE_FORGE = process.env.GIT_STATE_DIR || join(REPOSITORIES, ".forge");
export const MODES = ["push", "pull", "two-way"] as const;
export type MirrorMode = (typeof MODES)[number];

export const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SCP_RE = /^(?<user>[A-Za-z0-9._-]+)@(?<host>[A-Za-z0-9][A-Za-z0-9.-]*):(?<path>[A-Za-z0-9._~][A-Za-z0-9._~/-]*)$/;
const SSH_RE =
  /^ssh:\/\/(?<user>[A-Za-z0-9._-]+)@(?<host>[A-Za-z0-9][A-Za-z0-9.-]*)(?::(?<port>[0-9]{1,5}))?\/(?<path>[A-Za-z0-9._~][A-Za-z0-9._~/-]*)$/;

export interface ParsedSsh {
  user: string;
  host: string;
  port: number;
  path: string;
}

export interface RepoRow {
  id: string;
  numericId: number;
  owner: string;
  lower: string;
  name: string;
  gitDir: string;
  private: boolean;
  archived: boolean;
  branch: string;
  ownerPublic: boolean;
  metaLinks: MirrorLinkEntry[];
}

export interface MirrorLinkEntry {
  url: string;
  mode: MirrorMode;
  by?: string;
  added?: number;
}

export function parseSsh(url: unknown): ParsedSsh | null {
  if (typeof url !== "string" || url.length > 300) return null;
  const m = SSH_RE.exec(url) || SCP_RE.exec(url);
  if (!m?.groups) return null;
  const path = m.groups.path!.replace(/^\/+|\/+$/g, "");
  if (!path || path.split("/").some((p) => p === "" || p === "." || p === "..")) return null;
  const port = Number.parseInt(m.groups.port || "22", 10);
  if (!(port > 0 && port < 65536)) return null;
  return { user: m.groups.user!, host: m.groups.host!.toLowerCase(), port, path };
}

export function hostKeyName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

export function namespaceOk(namespace: string): boolean {
  return parseSsh(`${namespace}/x`) !== null && !namespace.endsWith("/");
}

export function where(url: string | null | undefined): [string, string] | null {
  if (!url) return null;
  const ssh = parseSsh(url);
  let host: string;
  let path: string;
  if (ssh) {
    host = ssh.host;
    path = ssh.path;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const scheme = parsed.protocol.replace(/:$/, "");
    if (!["http", "https", "git", "ssh"].includes(scheme) || !parsed.hostname) return null;
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.replace(/^\/+|\/+$/g, "");
  }
  const clean = (path.endsWith(".git") ? path.slice(0, -4) : path).replace(/^\/+|\/+$/g, "");
  return [host, clean];
}

export function linkId(url: string): string {
  return createHash("sha256").update(url, "utf8").digest("hex").slice(0, 16);
}

export function targetFor(namespace: string, name: string): string {
  return `${namespace}/${name}.git`;
}

export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(path: string, data: unknown, mode = 0o664): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${dir}/.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), "utf8");
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function stableRepoId(owner: string, name: string): number {
  const hex = createHash("sha256").update(`${owner.toLowerCase()}/${name.toLowerCase()}`, "utf8").digest("hex").slice(0, 8);
  return (Number.parseInt(hex, 16) % 899_999) + 100_000;
}

function gitRead(gitDir: string, args: string[]): string | null {
  const proc = Bun.spawnSync(["git", "--git-dir", gitDir, ...args], { stdout: "pipe", stderr: "pipe" });
  return proc.exitCode === 0 ? proc.stdout.toString("utf8").trim() : null;
}

function isValidSeg(seg: string): boolean {
  return Boolean(seg && NAME_RE.test(seg) && seg !== "." && seg !== ".." && seg !== "-" && !seg.toLowerCase().endsWith(".git"));
}

export function repoRows(reposDir = REPOSITORIES, forgeStateDir = STATE_FORGE): RepoRow[] {
  const orgs = readJson<Array<{ name: string; visibility?: string }>>(join(forgeStateDir, "orgs.json"), []);
  const orgVis = new Map<string, string>(orgs.map((o) => [o.name.toLowerCase(), o.visibility || "public"]));
  const rows: RepoRow[] = [];

  const walk = (root: string, relParts: string[], dirPath: string): void => {
    if (!existsSync(dirPath)) return;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.endsWith(".wiki.git")) continue;
      const full = join(dirPath, entry.name);
      if (entry.name.endsWith(".git")) {
        const name = entry.name.slice(0, -4);
        if (!isValidSeg(name)) continue;
        const owner = relParts.length ? `${root}/${relParts.join("/")}` : root;
        const metaText = gitRead(full, ["cat-file", "-p", "refs/forge/meta"]);
        let meta: Record<string, any> = {};
        if (metaText) {
          try {
            meta = JSON.parse(metaText);
          } catch {}
        }
        const head = gitRead(full, ["symbolic-ref", "--short", "HEAD"]) || "main";
        const numericId = typeof meta.id === "number" ? meta.id : stableRepoId(owner, name);
        const id = typeof meta.uuid === "string" && meta.uuid ? meta.uuid : String(numericId);
        const rawLinks = Array.isArray(meta.mirror_links) ? meta.mirror_links : [];
        const metaLinks: MirrorLinkEntry[] = rawLinks
          .filter((l: any) => l && parseSsh(l.url) && MODES.includes(l.mode))
          .map((l: any) => ({ url: l.url, mode: l.mode }));
        const ownerVis = orgVis.get(root.toLowerCase()) ?? "public";
        rows.push({
          id,
          numericId,
          owner,
          lower: name.toLowerCase(),
          name,
          gitDir: full,
          private: Boolean(meta.private),
          archived: Boolean(meta.archived),
          branch: head,
          ownerPublic: ownerVis === "public",
          metaLinks,
        });
        continue;
      }
      if (!isValidSeg(entry.name)) continue;
      if (relParts.length < 15) walk(root, [...relParts, entry.name], full);
    }
  };

  if (existsSync(reposDir)) {
    for (const rootEntry of readdirSync(reposDir, { withFileTypes: true })) {
      if (!rootEntry.isDirectory() || rootEntry.name.startsWith(".") || !isValidSeg(rootEntry.name)) continue;
      walk(rootEntry.name, [], join(reposDir, rootEntry.name));
    }
  }
  return rows;
}

export function repoByName(owner: string, repo: string, reposDir = REPOSITORIES, forgeStateDir = STATE_FORGE): RepoRow | null {
  return (
    repoRows(reposDir, forgeStateDir).find(
      (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.lower === repo.toLowerCase(),
    ) ?? null
  );
}

export function blocked(repo: RepoRow): string[] {
  const reasons: string[] = [];
  if (repo.private) reasons.push("the repository is private");
  if (!repo.ownerPublic) reasons.push("its owner is not public");
  return reasons;
}

export function modeBlocked(repo: RepoRow, mode: string): string | null {
  if (mode === "push") return null;
  if (repo.archived) return "the repository is archived, so only push works";
  return null;
}

export function linksOf(repo: RepoRow, configDir = CONFIG): MirrorLinkEntry[] {
  const byUrl = new Map<string, MirrorLinkEntry>();
  for (const l of repo.metaLinks) byUrl.set(l.url, l);
  for (const key of [repo.id, String(repo.numericId)]) {
    const data = readJson<{ links?: MirrorLinkEntry[] }>(`${configDir}/links/${key}.json`, {});
    for (const l of data.links ?? []) {
      if (l && parseSsh(l.url) && MODES.includes(l.mode) && !byUrl.has(l.url)) {
        byUrl.set(l.url, l);
      }
    }
  }
  return [...byUrl.values()];
}

export function namespaceOf(owner: string, configDir = CONFIG): string | null {
  const data = readJson<{ namespace?: string }>(`${configDir}/owners/${owner.toLowerCase()}.json`, {});
  return data.namespace ?? null;
}

export function pinnedHosts(path: string): Set<string> {
  const names = new Set<string>();
  if (!existsSync(path)) return names;
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const first = line.split(/\s+/)[0] ?? "";
    for (const name of first.split(",")) {
      if (name) names.add(name);
    }
  }
  return names;
}
