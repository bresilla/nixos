import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listForgeRepos, readForgeMeta, writeForgeMeta, type ForgeRepoEntry } from "./forge-store";

const REPOSITORIES = process.env.REPOSITORIES || process.env.GIT_REPOS_DIR || "/srv/gitea/repositories";
const FORGE_STATE = process.env.GIT_STATE_DIR || join(REPOSITORIES, ".forge");
const STATE = process.env.SYNC_STATE || "";
const ORIGIN = process.env.ORIGIN || "";
const HOST = ORIGIN.includes("://") ? ORIGIN.split("://", 2)[1]! : ORIGIN;
const PATCH_BRANCH = "rad/patch/";
const ISSUE = "xyz.radicle.issue";
const PATCH = "xyz.radicle.patch";
const CI = (process.env.CI_URL || "").replace(/\/+$/, "");

const RAD_MARK = /<!-- radicle:(issue|patch|comment|review):([0-9a-f]{40}) -->/g;
const RAD_MARK_TEST = /<!-- radicle:(issue|patch|comment|review):([0-9a-f]{40}) -->/;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const FORGE_MARK = new RegExp(`^— \\S+ on ${escapeRegExp(HOST)}, (issue|pull|comment|review|code) (\\d+)\\b`, "gm");
const FORGE_MARK_TEST = new RegExp(`^— \\S+ on ${escapeRegExp(HOST)}, (issue|pull|comment|review|code) (\\d+)\\b`, "m");
const FORGE_USER = new RegExp(`^— (\\S+) on ${escapeRegExp(HOST)}, `, "m");

interface NodeEntry {
  user: string;
  home: string;
}

const NODES: Record<string, NodeEntry> = process.env.NODES_FILE
  ? (JSON.parse(readFileSync(process.env.NODES_FILE, "utf8")) as Record<string, NodeEntry>)
  : {};
const KEY_OF: Record<string, string> = Object.fromEntries(Object.entries(NODES).map(([k, v]) => [v.user, k]));

class CmdError extends Error {
  cmd: string[];
  stdout: string;
  stderr: string;
  constructor(cmd: string[], stdout: string, stderr: string) {
    super(`${cmd.slice(0, 3).join(" ")}: ${(stderr || stdout).trim().slice(0, 300)}`);
    this.cmd = cmd;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function shortNid(nid: string): string {
  const clean = nid.replace(/^did:key:/, "");
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

export function marks(pattern: RegExp, text: string | null | undefined, kind: string): Set<string> {
  const out = new Set<string>();
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (const m of (text || "").matchAll(re)) {
    if (m[1] === kind && m[2]) out.add(m[2]);
  }
  return out;
}

export function digest(text: string | null | undefined): string {
  return createHash("sha256").update(text || "", "utf8").digest("hex").slice(0, 16);
}

export function winner<T>(last: T | undefined | null, rad: T, ours: T, origin: "forge" | "rad"): "forge" | "rad" | null {
  if (JSON.stringify(rad) === JSON.stringify(ours)) return null;
  if (last === undefined || last === null) return origin;
  return JSON.stringify(ours) !== JSON.stringify(last) ? "forge" : "rad";
}

function isEcho(author: string, body: string | null | undefined): boolean {
  return author in NODES && FORGE_MARK_TEST.test(body || "");
}

function run(args: string[], home?: string): string {
  const env = home ? { ...process.env, RAD_HOME: home, HOME: home } : process.env;
  const proc = Bun.spawnSync(args, { env, stdout: "pipe", stderr: "pipe" });
  const stdout = proc.stdout.toString("utf8");
  const stderr = proc.stderr.toString("utf8");
  if (proc.exitCode !== 0) throw new CmdError(args, stdout, stderr);
  return stdout;
}

function gitPushLocal(storage: string, bareGitDir: string, refspec: string): void {
  const proc = Bun.spawnSync(["git", "-C", storage, "push", "-q", bareGitDir, refspec], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new CmdError(["git", "-C", storage, "push"], proc.stdout.toString("utf8"), proc.stderr.toString("utf8"));
  }
}

class Repo {
  entry: ForgeRepoEntry;
  rid: string;
  user: string;
  nid: string;
  home: string;
  name: string;
  storage: string;
  path: string;
  wrote = false;
  cobs = new Map<string, any>();

  constructor(entry: ForgeRepoEntry, rid: string, user: string) {
    this.entry = entry;
    this.rid = rid;
    this.user = user;
    this.nid = KEY_OF[user]!;
    this.home = NODES[this.nid]!.home;
    this.name = `${entry.owner}/${entry.lower}`;
    this.storage = `${this.home}/storage/${rid.replace(/^rad:/, "")}`;
    this.path = `${STATE}/bridge/${entry.id}.json`;
  }

  rad(...args: string[]): string {
    this.wrote = true;
    return run(["rad", ...args, "--repo", this.rid, "--no-announce"], this.home);
  }

  update(kind: string, oid: string, actions: unknown[], message: string): void {
    const tmp = join(tmpdir(), `rad-cob-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
    writeFileSync(tmp, `${actions.map((a) => JSON.stringify(a)).join("\n")}\n`, "utf8");
    chmodSync(tmp, 0o644);
    try {
      run(["rad", "cob", "update", "--repo", this.rid, "--type", kind, "--object", oid, "--message", message, tmp], this.home);
      this.wrote = true;
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }

  ours(user: string): boolean {
    return user.toLowerCase() === this.user.toLowerCase();
  }

  show(kind: string, oid: string, fresh = false): any {
    const key = `${kind}:${oid}`;
    if (fresh || !this.cobs.has(key)) {
      const out = run(["rad", "cob", "show", "--repo", this.rid, "--type", kind, "--object", oid], this.home);
      this.cobs.set(key, JSON.parse(out));
    }
    return this.cobs.get(key);
  }

  log(text: string): void {
    console.log(`${this.name}: ${text}`);
  }
}

function publishedRepos(): Repo[] {
  const byId = new Map<string, ForgeRepoEntry>();
  for (const r of listForgeRepos(REPOSITORIES, FORGE_STATE)) {
    byId.set(r.id, r);
    byId.set(String(r.numericId), r);
  }
  const found: Repo[] = [];
  const dir = `${STATE}/repos`;
  if (!existsSync(dir)) return found;
  for (const entryName of readdirSync(dir).sort()) {
    const d = `${dir}/${entryName}`;
    if (existsSync(`${d}/withdrawn`) || !existsSync(`${d}/rid`) || !existsSync(`${d}/node`)) continue;
    const repo = byId.get(entryName);
    const user = readFileSync(`${d}/node`, "utf8").trim();
    if (repo && user in KEY_OF) {
      found.push(new Repo(repo, readFileSync(`${d}/rid`, "utf8").trim(), user));
    }
  }
  return found;
}

function latestRevision(patch: any): any {
  const revs = Object.values(patch.revisions).filter(Boolean) as any[];
  return revs.reduce((best, cur) => (cur.timestamp > best.timestamp ? cur : best));
}

function patchState(patch: any): string {
  const status = patch.state.status;
  return status === "draft" ? "open" : status;
}

function authorOf(cob: any, kind: string): string {
  if (kind === PATCH) return String(cob.author.id).replace(/^did:key:/, "");
  const timeline = cob.thread.timeline;
  return timeline?.length ? cob.thread.comments[timeline[0]].author : "";
}

function opening(cob: any, kind: string): string {
  if (kind === PATCH) {
    const first = cob.revisions[cob.timeline[0]] || {};
    const desc = first.description?.length ? first.description[first.description.length - 1] : {};
    return desc.body || "";
  }
  const timeline = cob.thread.timeline;
  return timeline?.length ? cob.thread.comments[timeline[0]].body : "";
}

function save(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(data), "utf8");
  renameSync(`${path}.tmp`, path);
}

function nameOf(nid: string): string {
  if (nid in NODES) return NODES[nid]!.user;
  const dbPath = `${process.env.RAD_STATE}/node/node.db`;
  if (existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true });
      db.exec("PRAGMA busy_timeout = 2000");
      const found = db.query("select alias from nodes where id = ?").get(nid) as { alias?: string } | null;
      db.close();
      if (found?.alias) return found.alias;
    } catch {}
  }
  return shortNid(nid);
}

function radComments(discussion: any, skip: string | null = null): Array<{ id: string; author: string; body: string; at: number }> {
  const out: Array<{ id: string; author: string; body: string; at: number }> = [];
  for (const cid of discussion?.timeline ?? []) {
    const c = discussion?.comments?.[cid];
    if (c && cid !== skip) {
      out.push({ id: cid, author: c.author, body: c.body, at: c.edits?.[0]?.timestamp ?? 0 });
    }
  }
  return out;
}

function syncRepoCobs(repo: Repo, refs: Array<[string, string]>): Record<string, any> {
  let state: Record<string, any>;
  try {
    state = JSON.parse(readFileSync(repo.path, "utf8"));
  } catch {
    state = { issues: {}, patches: {}, rad: {} };
  }
  state.issues ??= {};
  state.patches ??= {};
  state.rad ??= {};

  const cobs = new Map<string, string[]>();
  const cobKeys: Array<[string, string]> = [];
  for (const [oid, ref] of refs) {
    const parts = ref.split("/");
    if (parts.length === 7 && parts[4] === "cobs" && (parts[5] === ISSUE || parts[5] === PATCH)) {
      const k = `${parts[5]}/${parts[6]}`;
      if (!cobs.has(k)) {
        cobs.set(k, []);
        cobKeys.push([parts[5]!, parts[6]!]);
      }
      cobs.get(k)!.push(oid);
    }
  }

  const digests: Record<string, string> = {};
  for (const [k, v] of cobs.entries()) {
    digests[k] = createHash("sha256").update([...v].sort().join(" "), "utf8").digest("hex");
  }

  const meta = readForgeMeta(repo.entry.gitDir);
  meta.issues ??= [];
  meta.patches ??= [];
  meta.next_issue_number ??= Math.max(
    1,
    ...(meta.issues as any[]).map((i) => Number(i.number) + 1),
    ...(meta.patches as any[]).map((p) => Number(p.number) + 1),
  );
  let metaDirty = false;

  for (const [kind, oid] of cobKeys) {
    const key = `${kind}/${oid}`;
    if (state.rad[key] === digests[key]) continue;
    const cob = repo.show(kind, oid, true);
    const authorNid = authorOf(cob, kind);
    const authorName = nameOf(authorNid);
    const bodyText = opening(cob, kind);

    if (kind === ISSUE && !isEcho(authorNid, bodyText)) {
      let existing = (meta.issues as any[]).find((i) => i.radicle_id === oid);
      const status = cob.state?.status === "open" ? "open" : "closed";
      if (!existing) {
        const number = meta.next_issue_number++;
        existing = {
          number,
          title: cob.title,
          body: `${bodyText}\n\n<!-- radicle:issue:${oid} -->`,
          state: status,
          author: authorName,
          radicle_did: `did:key:${authorNid}`,
          radicle_id: oid,
          labels: cob.labels ?? [],
          milestone: null,
          assignees: [],
          comments: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        meta.issues.push(existing);
        state.issues[oid] = { number, rad: status };
        repo.log(`imported Radicle issue ${oid.slice(0, 7)} as #${number}`);
        metaDirty = true;
      } else {
        existing.title = cob.title;
        existing.state = status;
        existing.updated_at = new Date().toISOString();
        const root = cob.thread?.timeline?.[0] ?? null;
        const knownComments = new Set((existing.comments ?? []).map((c: any) => c.id));
        for (const rc of radComments(cob.thread, root)) {
          if (isEcho(rc.author, rc.body) || knownComments.has(`rad-${rc.id}`)) continue;
          existing.comments.push({
            id: `rad-${rc.id}`,
            author: nameOf(rc.author),
            radicle_did: `did:key:${rc.author}`,
            body: rc.body,
            created_at: new Date((rc.at || Date.now() / 1000) * 1000).toISOString(),
          });
        }
        state.issues[oid] = { number: existing.number, rad: status };
        metaDirty = true;
      }
    } else if (kind === PATCH && !repo.entry.mirror && !isEcho(authorNid, bodyText)) {
      const rev = latestRevision(cob);
      const status = patchState(cob);
      const headBranch = `${PATCH_BRANCH}${oid.slice(0, 7)}`;
      try {
        gitPushLocal(repo.storage, repo.entry.gitDir, `+${rev.oid}:refs/heads/${headBranch}`);
      } catch (e) {
        repo.log(`push patch ${oid.slice(0, 7)} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      let existing = (meta.patches as any[]).find((p) => p.radicle_patch_id === oid);
      if (!existing) {
        const number = meta.next_issue_number++;
        existing = {
          number,
          title: cob.title,
          body: `${bodyText}\n\n<!-- radicle:patch:${oid} -->`,
          state: status === "merged" ? "merged" : status === "open" ? "open" : "closed",
          author: authorName,
          radicle_did: `did:key:${authorNid}`,
          radicle_patch_id: oid,
          head_branch: headBranch,
          base_branch: repo.entry.branch,
          head_sha: rev.oid,
          base_sha: rev.base || "",
          mergeable: true,
          labels: cob.labels ?? [],
          milestone: null,
          assignees: [],
          checks: [],
          reviews: [],
          comments: [],
          files: [],
          commits: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        meta.patches.push(existing);
        state.patches[oid] = { number, head: rev.oid, rad: status };
        repo.log(`imported Radicle patch ${oid.slice(0, 7)} as #${number}`);
        metaDirty = true;
      } else {
        existing.title = cob.title;
        existing.head_sha = rev.oid;
        existing.state = status === "merged" ? "merged" : status === "open" ? "open" : "closed";
        existing.updated_at = new Date().toISOString();
        state.patches[oid] = { number: existing.number, head: rev.oid, rad: status };
        metaDirty = true;
      }
    }
    state.rad[key] = digests[key];
  }

  for (const issue of meta.issues as any[]) {
    if (issue.radicle_id || issue.state !== "open" || !repo.ours(issue.author || "")) continue;
    if (RAD_MARK_TEST.test(issue.body || "")) continue;
    const url = `${ORIGIN}/${repo.entry.owner}/${repo.entry.lower}/-/issues/${issue.number}`;
    const out = repo.rad(
      "issue",
      "open",
      "--title",
      issue.title,
      "--description",
      `${issue.body || ""}\n\n— ${issue.author} on ${HOST}, issue ${issue.number}: ${url}`,
    );
    const found = /Issue\s+([0-9a-f]{40})/.exec(out);
    if (found) {
      issue.radicle_id = found[1]!;
      state.issues[found[1]!] = { number: issue.number, rad: "open" };
      repo.log(`exported issue #${issue.number} as ${found[1]!.slice(0, 7)}`);
      metaDirty = true;
    }
  }

  if (metaDirty) writeForgeMeta(repo.entry.gitDir, meta);

  const summary: Record<string, any> = (state.summary ??= {});
  for (const k of Object.keys(summary)) {
    if (!(k in digests)) delete summary[k];
  }
  for (const [k, d] of Object.entries(digests)) {
    if (summary[k]?.d === d) continue;
    const [kind, oid] = k.split("/") as [string, string];
    const cob = repo.show(kind, oid, true);
    const author = authorOf(cob, kind);
    const text = opening(cob, kind);
    const userMatch = isEcho(author, text) ? FORGE_USER.exec(text) : null;
    let at = 0;
    let head: string | null = null;
    if (kind === PATCH) {
      const first = cob.revisions[cob.timeline[0]] || {};
      at = first.timestamp || 0;
      head = latestRevision(cob).oid;
    } else {
      const root = cob.thread?.timeline?.length ? cob.thread.comments[cob.thread.timeline[0]] || {} : {};
      at = root.edits?.[0]?.timestamp || 0;
    }
    summary[k] = {
      d,
      title: cob.title,
      state: cob.state.status,
      at,
      author: userMatch ? `${userMatch[1]} on ${HOST}` : nameOf(author),
      did: `did:key:${author}`,
      head,
    };
  }

  const numbers = new Map<string, number>();
  for (const [oid, e] of [...Object.entries(state.issues), ...Object.entries(state.patches)] as Array<[string, any]>) {
    numbers.set(oid, e.number);
  }
  const out: { issues: any[]; patches: any[] } = { issues: [], patches: [] };
  for (const [k, s] of Object.entries(summary).sort(([, a], [, b]) => b.at - a.at)) {
    const [kind, oid] = k.split("/") as [string, string];
    if (s.state === "open" || s.state === "draft") {
      out[kind === ISSUE ? "issues" : "patches"].push({
        id: oid,
        title: s.title,
        author: s.author,
        did: s.did,
        state: s.state,
        number: numbers.get(oid) ?? null,
      });
    }
  }
  save(`${STATE}/bridge/${repo.entry.id}.network.json`, out);
  save(repo.path, state);
  return state;
}

let ciReposCache: any[] | null = null;
const CI_STATES: Record<string, string | null> = {
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "failed",
};

async function ciGet(path: string): Promise<any> {
  const res = await fetch(`${CI}${path}`, {
    headers: { "User-Agent": "radicle-bridge" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`CI GET ${path}: ${res.status}`);
  return res.json();
}

function hasCommit(repo: Repo, commit: string): boolean {
  return (
    Bun.spawnSync(["git", "-C", repo.storage, "cat-file", "-e", `${commit}^{commit}`], { stdout: "pipe", stderr: "pipe" })
      .exitCode === 0
  );
}

function radJob(repo: Repo, ...args: string[]): string {
  repo.wrote = true;
  return run(["rad-job", "--repository", repo.rid, "--no-sync", ...args], repo.home).trim();
}

async function ciResults(repo: Repo, state: Record<string, any>): Promise<void> {
  if (ciReposCache === null) ciReposCache = await ciGet("/api/v1/repos");
  const me = `${ORIGIN}/${repo.entry.owner}/${repo.entry.lower}`.toLowerCase();
  const found = (ciReposCache || []).find(
    (r: any) => String(r.url || "").toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "") === me,
  );
  if (!found) return;
  const path = `${encodeURIComponent(found.owner)}/${encodeURIComponent(found.name)}`;
  const runs = ((await ciGet(`/api/v1/repos/${path}/runs`)) as any[]).slice(0, 50);
  const page = `${CI}/-/repo/${encodeURIComponent(found.forge || "plain")}/${path}`;
  const heads = new Set<string>(
    Object.values(state.summary || {})
      .map((s: any) => s.head)
      .filter(Boolean),
  );
  const seen: Record<string, any> = (state.ci ??= {});
  for (const runEntry of [...runs].reverse()) {
    const status = String(runEntry.status || "");
    const commit = String(runEntry.commit || "");
    const runId = String(runEntry.id || "");
    if (!/^[0-9a-f]{40}$/.test(commit) || !/^[A-Za-z0-9._-]{1,128}$/.test(runId)) continue;
    const record = (seen[runId] ??= {});
    const finished = CI_STATES[status] ?? null;
    const wanted = !("run" in record) || (finished !== null && !record.done);
    if (wanted && (runEntry.branch === repo.entry.branch || heads.has(commit)) && hasCommit(repo, commit)) {
      if (!("run" in record)) {
        const known =
          Bun.spawnSync(["rad-job", "--repository", repo.rid, "--no-sync", "show", commit], {
            env: { ...process.env, RAD_HOME: repo.home, HOME: repo.home },
            stdout: "pipe",
            stderr: "pipe",
          }).exitCode === 0;
        if (!known) radJob(repo, "new", commit);
        record.run = radJob(repo, "run", commit, page);
      }
      if (finished && !record.done) {
        radJob(repo, finished, commit, record.run);
        record.done = true;
      }
    }
  }
  const activeRunIds = new Set(runs.map((r: any) => String(r.id)));
  for (const gone of Object.keys(seen)) {
    if (!activeRunIds.has(gone)) delete seen[gone];
  }
}

function publishKeys(): void {
  const out = `${STATE}/users`;
  mkdirSync(out, { recursive: true });
  const wanted: Record<string, unknown> = { "none.json": {} };
  for (const [user, nid] of Object.entries(KEY_OF)) {
    wanted[`${user}.json`] = { dids: [`did:key:${nid}`] };
  }
  for (const name of readdirSync(out)) {
    if (!(name in wanted)) unlinkSync(`${out}/${name}`);
  }
  for (const [name, data] of Object.entries(wanted)) {
    save(`${out}/${name}`, data);
  }
}

async function main(): Promise<void> {
  mkdirSync(`${STATE}/bridge`, { recursive: true });
  let failed = false;
  publishKeys();
  for (const repo of publishedRepos()) {
    try {
      const refsOut = run(["git", "-C", repo.storage, "for-each-ref", "--format=%(objectname) %(refname)", "refs/namespaces"]);
      const refs: Array<[string, string]> = refsOut
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf(" ");
          return [line.slice(0, idx), line.slice(idx + 1)];
        });
      const state = syncRepoCobs(repo, refs);
      if (CI) {
        try {
          await ciResults(repo, state);
        } catch (e) {
          const detail = e instanceof CmdError ? e.stderr.trim().slice(0, 200) : e instanceof Error ? e.message : String(e);
          repo.log(`CI results not passed on: ${detail}`);
        }
        save(repo.path, state);
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      console.error(`${repo.name}: bridge failed: ${detail}`);
      failed = true;
    }
    if (repo.wrote) {
      Bun.spawnSync(["rad", "sync", repo.rid, "--announce", "--timeout", "10s"], {
        env: { ...process.env, RAD_HOME: repo.home, HOME: repo.home },
        stdout: "pipe",
        stderr: "pipe",
      });
    }
  }
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) {
  await main();
}
