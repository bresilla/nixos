import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
export const FORGE_REF = "refs/forge/meta";

export interface ForgeOrg {
  name: string;
  visibility?: string;
  members?: string[];
  teams?: Array<{ name: string; permission: string; members: string[] }>;
}

export interface ForgeRepoEntry {
  id: string;
  numericId: number;
  owner: string;
  rootOwner: string;
  lower: string;
  name: string;
  gitDir: string;
  description: string;
  website: string;
  branch: string;
  topics: string[];
  mirror: boolean;
  public: boolean;
  publish: boolean;
  scope: "all" | "followed";
  rid: string | null;
}

function isValidSeg(seg: string): boolean {
  return Boolean(seg && NAME_RE.test(seg) && seg !== "." && seg !== ".." && seg !== "-" && !seg.toLowerCase().endsWith(".git"));
}

function stableRepoId(owner: string, name: string): number {
  const hex = createHash("sha256").update(`${owner.toLowerCase()}/${name.toLowerCase()}`, "utf8").digest("hex").slice(0, 8);
  return (Number.parseInt(hex, 16) % 899_999) + 100_000;
}

function gitOut(gitDir: string, args: string[]): string | null {
  const proc = Bun.spawnSync(["git", "--git-dir", gitDir, ...args], { stdout: "pipe", stderr: "pipe" });
  return proc.exitCode === 0 ? proc.stdout.toString("utf8").trim() : null;
}

export function readOrgs(forgeStateDir: string): ForgeOrg[] {
  try {
    return JSON.parse(readFileSync(join(forgeStateDir, "orgs.json"), "utf8")) as ForgeOrg[];
  } catch {
    return [];
  }
}

export function orgOwnersOf(rootOwner: string, forgeStateDir: string): string[] {
  const org = readOrgs(forgeStateDir).find((o) => o.name.toLowerCase() === rootOwner.toLowerCase());
  if (!org) return [];
  const owners = new Set<string>();
  for (const t of org.teams ?? []) {
    if (t.permission === "admin" || t.name.toLowerCase() === "owners") {
      for (const m of t.members ?? []) owners.add(m.toLowerCase());
    }
  }
  return [...owners];
}

export function readForgeMeta(gitDir: string): Record<string, any> {
  const raw = gitOut(gitDir, ["cat-file", "-p", FORGE_REF]);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    return {};
  }
}

export function writeForgeMeta(gitDir: string, meta: Record<string, any>): void {
  if (!meta.uuid) meta.uuid = randomUUID();
  const oldOid = gitOut(gitDir, ["rev-parse", "--verify", "--quiet", FORGE_REF]) || "";
  const hashProc = Bun.spawnSync(["git", "--git-dir", gitDir, "hash-object", "-w", "--stdin"], {
    stdin: Buffer.from(JSON.stringify(meta, null, 2), "utf8"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (hashProc.exitCode !== 0) {
    throw new Error(`hash-object failed in ${gitDir}: ${hashProc.stderr.toString("utf8")}`);
  }
  const oid = hashProc.stdout.toString("utf8").trim();
  const args = oldOid
    ? ["git", "--git-dir", gitDir, "update-ref", FORGE_REF, oid, oldOid]
    : ["git", "--git-dir", gitDir, "update-ref", FORGE_REF, oid];
  const upd = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
  if (upd.exitCode !== 0) {
    Bun.spawnSync(["git", "--git-dir", gitDir, "update-ref", FORGE_REF, oid], { stdout: "pipe", stderr: "pipe" });
  }
}

export function listForgeRepos(reposDir: string, forgeStateDir: string): ForgeRepoEntry[] {
  const orgs = readOrgs(forgeStateDir);
  const orgVis = new Map<string, string>(orgs.map((o) => [o.name.toLowerCase(), o.visibility || "public"]));
  const out: ForgeRepoEntry[] = [];

  const walk = (root: string, relParts: string[], dirPath: string): void => {
    if (!existsSync(dirPath)) return;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.endsWith(".wiki.git")) continue;
      const full = join(dirPath, entry.name);
      if (entry.name.endsWith(".git")) {
        const name = entry.name.slice(0, -4);
        if (!isValidSeg(name)) continue;
        const owner = relParts.length ? `${root}/${relParts.join("/")}` : root;
        const meta = readForgeMeta(full);
        const head = gitOut(full, ["symbolic-ref", "--short", "HEAD"]) || "main";
        const hasCommits = gitOut(full, ["rev-parse", "--verify", "--quiet", `refs/heads/${head}`]) !== null;
        const numericId = typeof meta.id === "number" ? meta.id : stableRepoId(owner, name);
        const id = typeof meta.uuid === "string" && meta.uuid ? meta.uuid : String(numericId);
        const ownerPublic = (orgVis.get(root.toLowerCase()) ?? "public") === "public";
        const rad = meta.radicle || {};
        out.push({
          id,
          numericId,
          owner: owner.toLowerCase(),
          rootOwner: root.toLowerCase(),
          lower: name.toLowerCase(),
          name,
          gitDir: full,
          description: String(meta.description || "").slice(0, 255),
          website: String(meta.website || ""),
          branch: head,
          topics: Array.isArray(meta.topics) ? meta.topics : [],
          mirror: Array.isArray(meta.mirror_links) && meta.mirror_links.some((l: any) => l?.mode === "pull"),
          public: !meta.private && hasCommits && ownerPublic,
          publish: rad.publish !== false,
          scope: rad.scope === "followed" ? "followed" : "all",
          rid: typeof rad.rid === "string" ? rad.rid : null,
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
  return out;
}

if (import.meta.main) {
  const reposDir = process.env.REPOSITORIES || process.env.GIT_REPOS_DIR || "/srv/gitea/repositories";
  const forgeState = process.env.GIT_STATE_DIR || join(reposDir, ".forge");
  const cmd = process.argv[2];
  if (cmd === "list") {
    console.log(JSON.stringify(listForgeRepos(reposDir, forgeState)));
  } else if (cmd === "owners") {
    const root = process.argv[3] || "";
    console.log(orgOwnersOf(root, forgeState).join("\n"));
  } else if (cmd === "set-rid") {
    const gitDir = process.argv[3] || "";
    const rid = process.argv[4] || "";
    const published = process.argv[5] === "1";
    const meta = readForgeMeta(gitDir);
    meta.radicle = {
      ...(meta.radicle || {}),
      rid: rid || meta.radicle?.rid || null,
      published,
      updated: new Date().toISOString(),
    };
    writeForgeMeta(gitDir, meta);
  } else {
    console.error("usage: forge-store.ts <list|owners <org>|set-rid <gitDir> <rid> <0|1>>");
    process.exit(2);
  }
}
