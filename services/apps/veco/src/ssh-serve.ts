import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const reposDir = process.env.GIT_REPOS_DIR || "/srv/gitea/repositories";
const stateDir = process.env.GIT_STATE_DIR || join(reposDir, ".forge");
const hooksDir = process.env.GIT_HOOKS_DIR || "";
const gitBin = process.env.GIT_BIN || "/run/current-system/sw/bin/git";

const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
function isValidSeg(seg: string): boolean {
  return Boolean(seg && NAME_RE.test(seg) && seg !== "." && seg !== ".." && seg !== "-" && !seg.toLowerCase().endsWith(".git"));
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

const origCmd = (process.env.SSH_ORIGINAL_COMMAND || "").trim();
const match = /^(git-upload-pack|git-receive-pack)\s+'?([^'\s]+)'?$/.exec(origCmd);
if (!match) {
  console.error("Interactive shell disabled. Use git clone/fetch/push.");
  process.exit(1);
}

const gitCmd = match[1]!;
const isWrite = gitCmd === "git-receive-pack";
let rawPath = match[2]!.replace(/^\/+/, "").replace(/\/+$/, "");
if (rawPath.endsWith(".git")) rawPath = rawPath.slice(0, -4);
const segs = rawPath.split("/").filter(Boolean);
if (segs.length < 2 || segs.length > 16 || !segs.every(isValidSeg)) {
  console.error("Invalid repository path.");
  process.exit(1);
}

const repoName = segs[segs.length - 1]!;
const owner = segs.slice(0, -1).join("/");
const rootOwner = segs[0]!.toLowerCase();
const gitDir = join(reposDir, ...segs.slice(0, -1), `${repoName}.git`);
if (!existsSync(join(gitDir, "HEAD"))) {
  console.error(`Repository ${owner}/${repoName} not found.`);
  process.exit(1);
}

let repoMeta: { private?: boolean; collaborators?: Array<{ username: string; permission: string }> } = {};
const metaRes = Bun.spawnSync([gitBin, "--git-dir", gitDir, "cat-file", "-p", "refs/forge/meta"]);
if (metaRes.exitCode === 0) {
  try {
    repoMeta = JSON.parse(metaRes.stdout.toString("utf8"));
  } catch {
    repoMeta = {};
  }
}

const [mode, arg1, arg2] = process.argv.slice(2);
let actor = "unknown";

if (mode === "deploy") {
  const allowedRepo = (arg1 || "").toLowerCase();
  const perm = arg2 || "ro";
  if (allowedRepo !== `${owner}/${repoName}`.toLowerCase()) {
    console.error("Deploy key is not authorized for this repository.");
    process.exit(1);
  }
  if (isWrite && perm !== "rw") {
    console.error("Read-only deploy key cannot push.");
    process.exit(1);
  }
  actor = `deploy:${owner}/${repoName}`;
} else if (mode === "user" && arg1) {
  actor = arg1;
  const u = actor.toLowerCase();
  const users = readJson<Array<{ username: string; is_admin?: boolean }>>(join(stateDir, "users.json"), []);
  const orgs = readJson<Array<{ name: string; members?: string[]; teams?: Array<{ name: string; permission: string; members: string[] }> }>>(
    join(stateDir, "orgs.json"),
    [],
  );
  const userRec = users.find((x) => x.username.toLowerCase() === u);
  const isAdmin = Boolean(userRec?.is_admin);
  const org = orgs.find((o) => o.name.toLowerCase() === rootOwner);
  const collabs = repoMeta.collaborators ?? [];

  const canRead =
    !repoMeta.private ||
    isAdmin ||
    rootOwner === u ||
    collabs.some((c) => c.username.toLowerCase() === u) ||
    Boolean(org && ((org.members ?? []).some((m) => m.toLowerCase() === u) || (org.teams ?? []).some((t) => t.members.some((m) => m.toLowerCase() === u))));

  const canWrite =
    isAdmin ||
    rootOwner === u ||
    collabs.some((c) => c.username.toLowerCase() === u && (c.permission === "write" || c.permission === "admin")) ||
    Boolean(
      org &&
        (org.teams ?? []).some(
          (t) =>
            (t.permission === "write" || t.permission === "admin" || t.name.toLowerCase() === "owners") &&
            t.members.some((m) => m.toLowerCase() === u),
        ),
    );

  if (isWrite ? !canWrite : !canRead) {
    console.error(`Permission denied for ${actor} on ${owner}/${repoName}.`);
    process.exit(1);
  }
} else {
  console.error("Invalid SSH principal.");
  process.exit(1);
}

if (isWrite && hooksDir && existsSync(hooksDir)) {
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
    const src = join(hooksDir, hook);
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

const subcmd = isWrite ? "receive-pack" : "upload-pack";
const proc = Bun.spawn([gitBin, subcmd, gitDir], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: {
    ...process.env,
    FORGE_ACTOR: actor,
    FORGE_REPO_OWNER: owner,
    FORGE_REPO_NAME: repoName,
    GIT_BIN: gitBin,
  },
});
process.exit(await proc.exited);
