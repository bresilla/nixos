import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { basename, join } from "node:path";
import {
  blocked,
  CONFIG,
  hostKeyName,
  linkId,
  linksOf,
  modeBlocked,
  parseSsh,
  pinnedHosts,
  readJson,
  repoRows,
  STATE,
  writeJson,
  type MirrorLinkEntry,
  type MirrorMode,
  type RepoRow,
} from "./common";

const PINNED = process.env.KNOWN_HOSTS || "";
const RECHECK = Number.parseInt(process.env.RECHECK || "600", 10);
const RUNTIME = process.env.RUNTIME_DIRECTORY || "/run/git-mirror";

function refspecs(ns: string): string[] {
  return [`+refs/heads/*:refs/m/${ns}/heads/*`, `+refs/tags/*:refs/m/${ns}/tags/*`];
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

function listDirFiles(dir: string, suffix = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => (!suffix ? true : name.endsWith(suffix)))
    .sort()
    .map((name) => join(dir, name));
}

function walkJsonFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsonFiles(full));
    else if (entry.name.endsWith(".json")) out.push(full);
  }
  return out;
}

export function setup(): void {
  mkdirSync(RUNTIME, { recursive: true });
  writeFileSync(
    `${RUNTIME}/gitconfig`,
    '[safe]\n\tdirectory = *\n[protocol]\n\tallow = never\n[protocol "ssh"]\n\tallow = always\n' +
      '[protocol "file"]\n\tallow = always\n[gc]\n\tauto = 200\n[core]\n\taskPass =\n',
    "utf8",
  );
  const pinned = pinnedHosts(PINNED);
  const knownLines: string[] = [];
  if (PINNED && existsSync(PINNED)) {
    const base = readFileSync(PINNED, "utf8").replace(/\n+$/, "");
    if (base) knownLines.push(base);
  }
  const extraKnown = `${CONFIG}/known_hosts`;
  if (existsSync(extraKnown)) {
    for (const rawLine of readFileSync(extraKnown, "utf8").split(/\r?\n/)) {
      const parts = rawLine.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const hosts = parts[0]!.split(",");
      if (!hosts.some((h) => pinned.has(h))) knownLines.push(rawLine.trim());
    }
  }
  writeFileSync(`${RUNTIME}/known_hosts`, knownLines.length ? `${knownLines.join("\n")}\n` : "", "utf8");
  writeFileSync(
    `${RUNTIME}/ssh_config`,
    "Host github.com\n\tHostName ssh.github.com\n\tPort 443\n\tHostKeyAlias github.com\n",
    "utf8",
  );
  const ssh = [
    "ssh",
    "-F",
    `${RUNTIME}/ssh_config`,
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${RUNTIME}/known_hosts`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "IdentityFile=none",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=2",
    "-o",
    "ControlMaster=no",
  ].join(" ");
  process.env.HOME = RUNTIME;
  process.env.GIT_CONFIG_GLOBAL = `${RUNTIME}/gitconfig`;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_SSH_COMMAND = ssh;
  process.env.GIT_TERMINAL_PROMPT = "0";
  process.env.LC_ALL = "C";
}

function git(
  args: string[],
  opts: { cwd?: string; timeoutSec?: number; env?: Record<string, string>; stdin?: string } = {},
): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env ?? {}) },
    stdin: opts.stdin !== undefined ? Buffer.from(opts.stdin, "utf8") : undefined,
    stdout: "pipe",
    stderr: "pipe",
    timeout: (opts.timeoutSec ?? 300) * 1000,
  });
  if (proc.signalCode === "SIGTERM" && proc.exitCode !== 0 && !proc.stderr.byteLength) {
    return { code: 124, stdout: "", stderr: "timed out: connection timed out" };
  }
  return {
    code: proc.exitCode ?? 124,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
  };
}

async function agentUp(): Promise<boolean> {
  const sock = process.env.SSH_AUTH_SOCK || "";
  if (!sock) return false;
  return new Promise((resolve) => {
    const conn = createConnection(sock);
    const timer = setTimeout(() => {
      conn.destroy();
      resolve(false);
    }, 5000);
    conn.once("connect", () => {
      clearTimeout(timer);
      conn.end();
      resolve(true);
    });
    conn.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function classify(err: string): Promise<[string, string]> {
  const e = err.toLowerCase();
  if ((e.includes("permission denied") || e.includes("publickey")) && !(await agentUp())) {
    return ["agent", "the mirror's key agent is not reachable"];
  }
  const patterns: Array<[string, string[], string]> = [
    ["hostkey", ["host key is known", "host key verification failed"], "the host's key is not trusted yet"],
    ["hostkey-changed", ["identification has changed"], "the host's key changed; it is not trusted"],
    ["agent", ["authentication agent", "error connecting to agent", "agent refused"], "the mirror's key agent is not reachable"],
    [
      "unreachable",
      [
        "could not resolve",
        "timed out",
        "connection refused",
        "network is unreachable",
        "no route to host",
        "connection closed",
        "connection reset",
      ],
      "the host is not reachable",
    ],
    [
      "readonly",
      ["read only", "read-only", "readonly", "write access", "not allowed to push", "push access", "denied to"],
      "the key can't write there",
    ],
    ["denied", ["permission denied", "access denied", "publickey"], "the key is not accepted there"],
    [
      "missing",
      ["not found", "does not exist", "does not appear to be a git repository", "no such repository"],
      "the repository does not exist there",
    ],
  ];
  for (const [kind, needles, text] of patterns) {
    if (needles.some((n) => e.includes(n))) return [kind, text];
  }
  const lines = err
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return ["error", lines.length ? lines[lines.length - 1]!.slice(0, 200) : "failed"];
}

function keyscan(url: string): Array<{ line: string; fingerprint: string }> {
  const parsed = parseSsh(url);
  if (!parsed) return [];
  const p = Bun.spawnSync(["ssh-keyscan", "-T", "10", "-p", String(parsed.port), parsed.host], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  if (p.exitCode !== 0 && !p.stdout.byteLength) return [];
  const lines = p.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#"));
  return lines.map((line) => {
    const f = Bun.spawnSync(["ssh-keygen", "-lf", "-"], {
      stdin: Buffer.from(line, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    });
    return { line, fingerprint: f.stdout.toString("utf8").trim() };
  });
}

export async function probeUrl(url: unknown): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = { url, at: now(), read: false, write: false, modes: [], hostkeys: [] };
  const parsed = parseSsh(url);
  if (!parsed) {
    return { ...result, kind: "invalid", reason: "not an SSH URL such as git@host:owner/repo.git" };
  }
  const listRes = git(["ls-remote", "--heads", "--tags", url as string], { timeoutSec: 40 });
  if (listRes.code !== 0) {
    const [kind, text] = await classify(listRes.stderr);
    result.kind = kind;
    result.reason = kind !== "missing" ? `not reachable: ${text}` : `missing: ${text}`;
    if (kind === "hostkey") {
      result.hostkeys = keyscan(url as string);
      result.host = hostKeyName(parsed.host, parsed.port);
    }
    return result;
  }
  result.read = true;
  result.empty = !listRes.stdout.trim();
  const recvRes = git(["-c", "protocol.version=0", "ls-remote", "--upload-pack=git-receive-pack", url as string], { timeoutSec: 40 });
  if (recvRes.code === 0) {
    return { ...result, write: true, modes: ["push", "pull", "two-way"], kind: "ok", reason: "the key can read and write there" };
  }
  let [kind, text] = await classify(recvRes.stderr);
  if (kind === "readonly" || kind === "denied" || kind === "missing") {
    kind = "readonly";
    text = "the key can't write there";
  }
  return { ...result, modes: ["pull"], kind, reason: `only pull: ${text}` };
}

async function probe(): Promise<void> {
  setup();
  mkdirSync(`${STATE}/probes`, { recursive: true });
  for (const path of listDirFiles(`${CONFIG}/spool/probe`, ".json")) {
    const request = readJson<{ url?: string; repo?: unknown } | null>(path, null);
    try {
      unlinkSync(path);
    } catch {
      continue;
    }
    const name = basename(path);
    const stem = name.slice(0, -5);
    if (!request || !/^[0-9a-f]+$/.test(stem)) continue;
    writeJson(`${STATE}/probes/${name}`, { ...(await probeUrl(request.url)), repo: request.repo }, 0o644);
  }
  const cutoff = Date.now() - 86_400_000;
  for (const path of listDirFiles(`${STATE}/probes`, ".json")) {
    try {
      if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
    } catch {}
  }
}

function readRefs(work: string, ns: string): Record<string, string> {
  const { stdout } = git(["for-each-ref", "--format=%(objectname) %(refname)", `refs/m/${ns}/`], { cwd: work });
  const prefix = `refs/m/${ns}/`;
  const out: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf(" ");
    if (idx === -1) continue;
    const sha = line.slice(0, idx);
    const name = line.slice(idx + 1);
    out[name.startsWith(prefix) ? `refs/${name.slice(prefix.length)}` : name] = sha;
  }
  return out;
}

function ancestor(work: string, a: string, b: string): boolean {
  return git(["merge-base", "--is-ancestor", a, b], { cwd: work }).code === 0;
}

function missingCount(work: string, have: string, lacks: string): number {
  const { code, stdout } = git(["rev-list", "--count", have, `^${lacks}`], { cwd: work });
  return code === 0 ? Number.parseInt(stdout.trim() || "0", 10) : 0;
}

function shortRef(name: string): string {
  const base = name.replace(/^refs\/heads\//, "").replace(/^refs\/tags\//, "");
  return name.startsWith("refs/tags/") ? `${base} (tag)` : base;
}

export type RefUpdate = [ref: string, next: string | null, expected: string | null];

export function plan(
  work: string,
  mode: MirrorMode,
  L: Record<string, string>,
  R: Record<string, string>,
  B: Record<string, string>,
  defaultBranch: string,
): {
  toRemote: RefUpdate[];
  toLocal: RefUpdate[];
  diverged: string[];
  ahead: string[];
  extra: string[];
} {
  const toRemote: RefUpdate[] = [];
  const toLocal: RefUpdate[] = [];
  const diverged: string[] = [];
  const ahead: string[] = [];
  const extra: string[] = [];
  const keep = `refs/heads/${defaultBranch}`;
  const allRefs = [...new Set([...Object.keys(L), ...Object.keys(R), ...Object.keys(B)])].sort();

  for (const ref of allRefs) {
    const l = L[ref] ?? null;
    const r = R[ref] ?? null;
    const b = B[ref] ?? null;
    if (l === r) continue;
    const isBranch = ref.startsWith("refs/heads/");
    const ff = (oldSha: string | null, newSha: string | null) =>
      Boolean(isBranch && oldSha && newSha && ancestor(work, oldSha, newSha));

    if (mode === "push") {
      if (r === b || r === null || ff(r, l)) {
        if (l !== null || r !== null) toRemote.push([ref, l, r]);
      } else if (l === null) {
        extra.push(ref);
      } else if (ff(l, r)) {
        ahead.push(ref);
      } else {
        diverged.push(ref);
      }
    } else if (mode === "pull") {
      if (l === b || l === null || ff(l, r)) {
        if (r === null && ref === keep) continue;
        toLocal.push([ref, r, l]);
      } else if (r === null) {
        extra.push(ref);
      } else if (ff(r, l)) {
        ahead.push(ref);
      } else {
        diverged.push(ref);
      }
    } else {
      if (b !== null && l === b) {
        if (r === null && ref !== keep) {
          toLocal.push([ref, null, l]);
        } else if (r !== null && (l === null || ff(l, r))) {
          toLocal.push([ref, r, l]);
        } else {
          diverged.push(ref);
        }
      } else if (b !== null && r === b) {
        if (l === null) {
          toRemote.push([ref, null, r]);
        } else if (r === null || ff(r, l)) {
          toRemote.push([ref, l, r]);
        } else {
          diverged.push(ref);
        }
      } else if (l === null && b === null) {
        toLocal.push([ref, r, null]);
      } else if (r === null && b === null) {
        toRemote.push([ref, l, null]);
      } else if (l !== null && r !== null && ff(l, r)) {
        toLocal.push([ref, r, l]);
      } else if (l !== null && r !== null && ff(r, l)) {
        toRemote.push([ref, l, r]);
      } else {
        diverged.push(ref);
      }
    }
  }
  return { toRemote, toLocal, diverged, ahead, extra };
}

async function pushRefs(
  work: string,
  target: string,
  updates: RefUpdate[],
  env?: Record<string, string>,
): Promise<[Set<string>, string]> {
  if (!updates.length) return [new Set(), ""];
  const args = ["push", "--porcelain", "--no-verify"];
  for (const [ref, , expected] of updates) {
    args.push(`--force-with-lease=${ref}:${expected ?? ""}`);
  }
  args.push(target);
  for (const [ref, next] of updates) {
    args.push(next ? `${next}:${ref}` : `:${ref}`);
  }
  const { code, stdout, stderr } = git(args, { cwd: work, timeoutSec: 900, env });
  const done = new Set<string>();
  const problems: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length >= 2 && [" ", "+", "-", "*", "="].includes(parts[0]!)) {
      done.add(parts[1]!.split(":").pop()!);
    } else if (parts.length >= 2 && parts[0] === "!") {
      problems.push(`${shortRef(parts[1]!.split(":").pop()!)}: ${parts[2] ?? "rejected"}`);
    }
  }
  if (code !== 0 && !problems.length) {
    problems.push((await classify(stderr))[1]);
  }
  return [done, problems.join("; ")];
}

async function fetchLocal(work: string, repo: RepoRow): Promise<Record<string, string>> {
  const res = git(["fetch", "-q", "--prune", "--no-tags", repo.gitDir, ...refspecs("g")], { cwd: work });
  if (res.code !== 0) {
    throw new Error(`cannot read the local repository: ${(await classify(res.stderr))[1]}`);
  }
  return readRefs(work, "g");
}

function signature(refsMap: Record<string, string>): string {
  const text = Object.entries(refsMap)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k} ${v}`)
    .join("\n");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface LinkState {
  url?: string;
  mode?: string;
  checked?: string | null;
  last_try?: number;
  last_sync?: number;
  remote_at?: number;
  status?: string;
  kind?: string;
  message?: string;
  local?: string | null;
  base?: Record<string, string>;
  lost?: Array<{ ref: string; sha: string; why: string }>;
  diverged?: string[];
  ahead?: string[];
  extra?: string[];
}

async function syncLink(
  repo: RepoRow,
  link: MirrorLinkEntry,
  st: LinkState,
  work: string,
  L: Record<string, string>,
  forced: boolean,
): Promise<boolean> {
  const { url, mode } = link;
  const h = linkId(url);
  if (st.mode !== mode || (st.checked != null && st.checked !== mode)) {
    st.checked = null;
  }
  st.url = url;
  st.mode = mode;
  st.last_try = now();
  st.lost ??= [];
  st.diverged ??= [];
  st.ahead ??= [];
  st.extra ??= [];

  const sig = signature(L);
  if (
    mode === "push" &&
    !forced &&
    st.checked === mode &&
    st.status === "ok" &&
    st.local === sig &&
    now() - (st.remote_at ?? 0) < RECHECK
  ) {
    return false;
  }

  const fetchRes = git(["fetch", "-q", "--prune", "--no-tags", url, ...refspecs(h)], { cwd: work, timeoutSec: 900 });
  if (fetchRes.code !== 0) {
    const [kind, text] = await classify(fetchRes.stderr);
    st.status = kind === "missing" ? "missing" : "error";
    st.kind = kind;
    st.message = `${kind === "missing" ? "skipped, " : ""}${text}`;
    return false;
  }
  st.remote_at = now();
  const R = readRefs(work, h);

  if ((mode === "push" || mode === "two-way") && st.checked !== mode) {
    const lost: Array<{ ref: string; sha: string; why: string }> = [];
    for (const [ref, r] of Object.entries(R).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const l = L[ref];
      if (l === r) continue;
      if (l === undefined) {
        lost.push({ ref: shortRef(ref), sha: r.slice(0, 10), why: "only on the remote" });
      } else if (!(ref.startsWith("refs/heads/") && ancestor(work, r, l))) {
        const n = missingCount(work, r, l);
        lost.push({
          ref: shortRef(ref),
          sha: r.slice(0, 10),
          why: n ? `${n} commit${n !== 1 ? "s" : ""} local lacks` : "points elsewhere",
        });
      }
    }
    if (lost.length) {
      st.status = "refused";
      st.kind = "refused";
      st.lost = lost;
      st.diverged = [];
      st.ahead = [];
      st.extra = [];
      st.message = `refused: the remote has ${lost.length} branch${lost.length !== 1 ? "es" : ""} or tags local lacks, which would be lost`;
      return false;
    }
    st.checked = mode;
    st.base = {};
    st.lost = [];
  }
  if (mode === "pull") st.checked = "pull";

  const B = st.base ?? {};
  const { toRemote, toLocal, diverged, ahead, extra } = plan(work, mode, L, R, B, repo.branch);
  const problems: string[] = [];
  const [went, why] = await pushRefs(work, url, toRemote);
  if (why) problems.push(`to the remote: ${why}`);
  const [came, why2] = toLocal.length
    ? await pushRefs(work, repo.gitDir, toLocal, {
        FORGE_ACTOR: "git-mirror",
        FORGE_REPO_OWNER: repo.owner,
        FORGE_REPO_NAME: repo.name,
      })
    : [new Set<string>(), ""];
  if (why2) problems.push(`to local: ${why2}`);

  const base: Record<string, string> = {};
  for (const [ref, sha] of Object.entries(L)) {
    if (R[ref] === sha) base[ref] = sha;
  }
  for (const [ref, next] of toRemote) {
    if (went.has(ref)) {
      if (next === null) delete base[ref];
      else base[ref] = next;
    }
  }
  for (const [ref, next] of toLocal) {
    if (came.has(ref)) {
      if (next === null) delete base[ref];
      else base[ref] = next;
    }
  }
  for (const ref of [...diverged, ...ahead, ...extra]) {
    if (ref in B) base[ref] = B[ref]!;
  }

  st.base = base;
  st.diverged = diverged.map(shortRef);
  st.ahead = ahead.map(shortRef);
  st.extra = extra.map(shortRef);
  st.local = toLocal.length ? null : sig;

  if (problems.length) {
    st.status = "error";
    st.kind = "push";
    st.message = problems.join("; ");
  } else if (diverged.length) {
    st.status = "diverged";
    st.kind = "diverged";
    st.message = `diverged, left alone: ${diverged.map(shortRef).join(", ")}`;
  } else if (ahead.length) {
    const side = mode === "push" ? "the remote" : "local";
    st.status = "ahead";
    st.kind = "ahead";
    st.message = `${side} is ahead on ${ahead.map(shortRef).join(", ")}, left alone`;
  } else {
    st.status = "ok";
    st.kind = "ok";
    st.message = "in sync";
    st.last_sync = now();
  }
  if (st.status !== "ok" && (went.size > 0 || came.size > 0)) {
    st.last_sync = now();
  }
  return came.size > 0;
}

function publicLabel(links: MirrorLinkEntry[], states: Record<string, LinkState>) {
  const out = links.map((link) => {
    const st = states[linkId(link.url)] ?? {};
    const parsed = parseSsh(link.url)!;
    return {
      host: parsed.host,
      path: parsed.path.endsWith(".git") ? parsed.path.slice(0, -4) : parsed.path,
      mode: link.mode,
      state: st.status === "ok" ? "ok" : "warn",
      note: st.message || "waiting for the first sync",
      when: st.last_sync ?? null,
    };
  });
  return { links: out };
}

function formatTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function sync(): Promise<void> {
  setup();
  const allRepos = repoRows();
  const first = new Set<string>();
  for (const path of listDirFiles(`${CONFIG}/spool/sync`)) {
    try {
      unlinkSync(path);
      first.add(basename(path));
    } catch {}
  }

  const withLinks = allRepos
    .map((repo) => ({ repo, links: linksOf(repo) }))
    .filter((entry) => entry.links.length > 0);
  withLinks.sort((a, b) => {
    const af = first.has(a.repo.id) || first.has(String(a.repo.numericId)) ? 0 : 1;
    const bf = first.has(b.repo.id) || first.has(String(b.repo.numericId)) ? 0 : 1;
    return af !== bf ? af - bf : a.repo.id.localeCompare(b.repo.id);
  });

  const activeIds = new Set<string>();
  const labels = new Map<string, ReturnType<typeof publicLabel>>();
  const report: string[] = [];

  for (const { repo, links } of withLinks) {
    activeIds.add(repo.id);
    const statePath = `${STATE}/links/${repo.id}.json`;
    const work = `${STATE}/work/${repo.id}.git`;
    const rawStates = readJson<Record<string, LinkState>>(statePath, {});
    const known = new Set(links.map((l) => linkId(l.url)));
    const states: Record<string, LinkState> = {};
    for (const [h, s] of Object.entries(rawStates)) {
      if (known.has(h)) states[h] = s;
    }

    const name = `${repo.owner}/${repo.lower}`;
    const why = blocked(repo);
    if (why.length) {
      for (const link of links) {
        const h = linkId(link.url);
        const st = (states[h] ??= { url: link.url, mode: link.mode });
        st.status = "blocked";
        st.kind = "blocked";
        st.message = `not mirrored: ${why.join(", ")}`;
      }
      writeJson(statePath, states, 0o644);
      report.push(`${name}: blocked`);
      continue;
    }

    if (!existsSync(work)) git(["init", "-q", "--bare", work]);

    let L: Record<string, string>;
    try {
      L = await fetchLocal(work, repo);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      for (const link of links) {
        const h = linkId(link.url);
        const st = (states[h] ??= { url: link.url });
        st.status = "error";
        st.kind = "local";
        st.message = msg;
      }
      writeJson(statePath, states, 0o644);
      report.push(`${name}: ${msg}`);
      continue;
    }

    const refOut = git(["for-each-ref", "--format=%(refname)", "refs/m/"], { cwd: work }).stdout;
    const seenNs = new Set(
      refOut
        .split(/\s+/)
        .filter(Boolean)
        .map((line) => line.split("/")[2]!),
    );
    for (const refNs of seenNs) {
      if (refNs !== "g" && !known.has(refNs)) {
        const stale = git(["for-each-ref", "--format=delete %(refname)", `refs/m/${refNs}/`], { cwd: work }).stdout;
        if (stale.trim()) git(["update-ref", "--stdin"], { cwd: work, stdin: stale });
      }
    }

    const isForced = first.has(repo.id) || first.has(String(repo.numericId));
    for (const link of links) {
      const h = linkId(link.url);
      const st = (states[h] ??= {});
      const beforeStatus = st.status;
      const beforeMsg = st.message;
      const stop = modeBlocked(repo, link.mode);
      if (stop) {
        st.url = link.url;
        st.mode = link.mode;
        st.status = "blocked";
        st.kind = "blocked";
        st.message = stop;
      } else {
        try {
          if (await syncLink(repo, link, st, work, L, isForced)) {
            L = await fetchLocal(work, repo);
          }
        } catch (e) {
          st.status = "error";
          st.kind = "error";
          st.message = `failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      const line = `${name} -> ${link.url} (${link.mode}): ${st.status}, ${st.message}`;
      report.push(line);
      if (st.status !== beforeStatus || st.message !== beforeMsg) console.log(line);
    }
    writeJson(statePath, states, 0o644);
    labels.set(`${repo.owner}/${repo.lower}`, publicLabel(links, states));
  }

  const wanted = new Set<string>();
  for (const [key, label] of labels.entries()) {
    const outPath = `${STATE}/public/${key}.json`;
    wanted.add(outPath);
    writeJson(outPath, label, 0o644);
  }
  const nonePath = `${STATE}/public/none.json`;
  wanted.add(nonePath);
  writeJson(nonePath, {}, 0o644);
  for (const file of walkJsonFiles(`${STATE}/public`)) {
    if (!wanted.has(file)) unlinkSync(file);
  }

  for (const workDir of listDirFiles(`${STATE}/work`, ".git")) {
    const id = basename(workDir).slice(0, -4);
    if (!activeIds.has(id)) rmSync(workDir, { recursive: true, force: true });
  }

  const reportTmp = `${STATE}/report.txt.new`;
  writeFileSync(reportTmp, `at ${formatTimestamp()}\n${report.map((l) => `${l}\n`).join("")}`, "utf8");
  renameSync(reportTmp, `${STATE}/report.txt`);
}

if (import.meta.main) {
  mkdirSync(STATE, { recursive: true });
  const cmd = process.argv[2];
  if (cmd === "sync") {
    await sync();
  } else if (cmd === "probe") {
    await probe();
  } else {
    console.error("usage: mirror.ts <sync|probe>");
    process.exit(2);
  }
}
