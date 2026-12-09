import { Database } from "bun:sqlite";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const LISTEN = process.env.WORK_LISTEN || "127.0.0.1:8098";
const DOMAIN = process.env.WORK_DOMAIN || "work.bresilla.com";
const DATABASE = process.env.WORK_DATABASE || "/var/lib/work/work.db";
const VAULT = process.env.WORK_VAULT || join(dirname(DATABASE), "vault");
const VAULT_REMOTE = process.env.WORK_VAULT_REMOTE || "";
const SECRETS_FILE = process.env.WORK_SECRETS || join(dirname(VAULT), "secrets.json");
const WEBHOOK_SECRET = process.env.WORK_WEBHOOK_SECRET || "";
const GITEA = (process.env.WORK_GITEA || "https://git.bresilla.com").replace(/\/+$/, "");
const MUROS = (process.env.WORK_MUROS || "https://build.bresilla.com").replace(/\/+$/, "");
const GITEA_HOST = new URL(GITEA).hostname.toLowerCase();

const MAX_BODY = 64 << 20;
const MAX_FILE = 4 << 20;
const BUNDLE_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GLOBAL_RULES = "global";
const GLOBAL_ABOUT = "How agents work everywhere: say it once here.";

const KINDS = {
  template: { plural: "templates", manifest: "template.lua" },
  skill: { plural: "skills", manifest: "SKILL.md" },
  doc: { plural: "docs", manifest: "README.md" },
  agent: { plural: "agents", manifest: "AGENT.md" },
  rule: { plural: "rules", manifest: "AGENTS.md" },
} as const;
type BundleKind = keyof typeof KINDS;

const BY_PLURAL: Record<string, BundleKind> = {
  templates: "template",
  skills: "skill",
  docs: "doc",
  agents: "agent",
  rules: "rule",
};

const STARTERS: Record<BundleKind, (name: string, description: string) => string> = {
  template: (name, description) =>
    `local work = require("work")\n\nwork.template("${name}", {\n  description = "${description}",\n  language = "",\n  tags = { },\n})\n`,
  skill: (name, description) =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nWhat this skill is for, and the steps an agent follows when it is used.\n`,
  doc: (name, description) => `# ${name}\n\n${description}\n`,
  agent: (name, description) =>
    `---\nname: ${name}\ndescription: ${description}\ntools:\n  allow: [read, grep, glob]\n  deny: [bash(rm *), bash(git push*)]\ndefault: ask\n---\n\nYou are ${name}. Say what you are for, how you work, and what you never do.\n`,
  rule: (_name, description) => `# Rules\n\n${description}\n`,
};

class LookupError extends Error {}
class ValidationError extends Error {}

function now(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isoMtime(path: string): string {
  try {
    return new Date(statSync(path).mtimeMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  } catch {
    return now();
  }
}

function atomicWrite(path: string, data: string | Uint8Array, mode?: number): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, data);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

// --- Vault Git & Cache ---

let vaultProjectsCache: any[] | null = null;
let pushInFlight = false;

function vaultInvalidate(): void {
  vaultProjectsCache = null;
}

function vaultEnv(): Record<string, string> {
  return { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: "/dev/null" } as Record<string, string>;
}

function vaultGit(args: string[], cwd = VAULT, timeoutSec = 30): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: vaultEnv(),
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutSec * 1000,
  });
  return { code: proc.exitCode ?? 1, stdout: proc.stdout.toString("utf8"), stderr: proc.stderr.toString("utf8") };
}

function vaultHasRemote(): boolean {
  if (!existsSync(join(VAULT, ".git"))) return false;
  return vaultGit(["remote", "get-url", "origin"], VAULT, 5).code === 0;
}

function vaultPushBg(): void {
  if (pushInFlight || !vaultHasRemote()) return;
  pushInFlight = true;
  setTimeout(() => {
    try {
      const res = vaultGit(["push", "--quiet"], VAULT, 45);
      if (res.code !== 0) {
        vaultGit(["pull", "--rebase", "--autostash", "--quiet"], VAULT, 45);
        if (vaultGit(["push", "--quiet"], VAULT, 45).code !== 0) {
          vaultGit(["push", "-u", "origin", "HEAD", "--quiet"], VAULT, 45);
        }
        vaultInvalidate();
      }
    } finally {
      pushInFlight = false;
    }
  }, 10);
}

function vaultCommit(message: string): void {
  vaultInvalidate();
  if (!existsSync(join(VAULT, ".git"))) return;
  vaultGit(["add", "-f", "-A"]);
  if (!vaultGit(["status", "--porcelain"]).stdout.trim()) return;
  vaultGit(["-c", "user.name=work", "-c", `user.email=work@${DOMAIN}`, "commit", "-q", "-m", message]);
  if (vaultHasRemote()) vaultPushBg();
}

export function vaultPull(): boolean {
  if (!vaultHasRemote()) return false;
  const res = vaultGit(["pull", "--rebase", "--autostash", "--quiet"], VAULT, 45);
  if (res.code === 0) {
    vaultInvalidate();
    return true;
  }
  return false;
}

function ensureVaultDirs(root: string): void {
  for (const sub of ["projects", "skills", "agents", "rules", "templates", "machines", "rsync"]) {
    mkdirSync(join(root, sub), { recursive: true });
  }
  const manifest = join(root, "work-vault.toml");
  if (!existsSync(manifest)) atomicWrite(manifest, "schema_version = 2\n");
}

// --- Secrets & Tokens (always read from disk so work-ui mutations are reflected) ---

interface TokenRecord {
  id: number;
  name: string;
  hash: string;
  created: string;
  used: string;
  scope: string;
  expires: string;
  machine: string;
}

interface SecretsDoc {
  settings: Record<string, string>;
  tokens: TokenRecord[];
  next_token_id: number;
}

function secretsLoad(path = SECRETS_FILE): SecretsDoc {
  if (existsSync(path)) {
    try {
      const data = JSON.parse(readFileSync(path, "utf8")) as Partial<SecretsDoc>;
      return {
        settings: data.settings && typeof data.settings === "object" ? data.settings : {},
        tokens: Array.isArray(data.tokens) ? data.tokens : [],
        next_token_id: typeof data.next_token_id === "number" ? data.next_token_id : 1,
      };
    } catch {}
  }
  return { settings: {}, tokens: [], next_token_id: 1 };
}

function secretsSave(data: SecretsDoc, path = SECRETS_FILE): void {
  atomicWrite(path, JSON.stringify(data, null, 2), 0o600);
}

function setting(key: string, fallback = ""): string {
  return secretsLoad().settings[key] ?? fallback;
}

function setSetting(key: string, value: string): void {
  const sec = secretsLoad();
  if (value) sec.settings[key] = value;
  else delete sec.settings[key];
  secretsSave(sec);
}

export function checkToken(raw: string, machine = ""): string | null {
  if (!raw) return null;
  const digestHex = createHash("sha256").update(raw, "utf8").digest("hex");
  const digestBuf = Buffer.from(digestHex, "utf8");
  const sec = secretsLoad();
  const stamp = now();
  for (const tok of sec.tokens) {
    if (typeof tok.hash !== "string") continue;
    const expectedBuf = Buffer.from(tok.hash, "utf8");
    if (expectedBuf.length !== digestBuf.length || !timingSafeEqual(expectedBuf, digestBuf)) continue;
    if (tok.expires && tok.expires < stamp) return null;
    tok.used = stamp;
    if (machine) tok.machine = machine.slice(0, 64);
    secretsSave(sec);
    return tok.scope || "full";
  }
  return null;
}

// --- Markdown Frontmatter (Tasks & Plans) ---

function quoteFront(s: unknown): string {
  const clean = String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");
  return `"${clean}"`;
}

function parseMdFront(text: string): [Record<string, string | number>, string] {
  if (!text.startsWith("---")) return [{}, text.trim()];
  const rest = text.slice(3);
  const idx = rest.indexOf("\n---");
  if (idx === -1) return [{}, text.trim()];
  const head = rest.slice(0, idx);
  const body = rest.slice(idx + 4).replace(/^\n+/, "").trimEnd();
  const meta: Record<string, string | number> = {};
  for (const rawLine of head.split(/\r?\n/)) {
    const line = rawLine.trim();
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const k = line.slice(0, colon).trim();
    let v = line.slice(colon + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      meta[k] = v;
    } else if (/^\d+$/.test(v)) {
      meta[k] = Number.parseInt(v, 10);
    } else {
      meta[k] = v;
    }
  }
  return [meta, body];
}

function sanitizeSkillName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 100);
  return cleaned || "machine";
}

function checkName(kind: string, name: string): string {
  const clean = String(name || "").trim();
  if (!clean || !BUNDLE_NAME_RE.test(clean) || clean === "." || clean === ".." || clean.includes("..") || clean.startsWith("-")) {
    throw new ValidationError(`invalid ${kind} name`);
  }
  if (clean === "new" || (kind === "skill" && clean === "import") || (kind === "project" && clean === GLOBAL_RULES)) {
    throw new ValidationError(`reserved ${kind} name: ${clean}`);
  }
  return clean;
}

function cleanPath(path: string): string {
  const parts = String(path || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === "..")) throw new ValidationError("invalid file path");
  const joined = parts.join("/");
  if (joined.length > 400) throw new ValidationError("file path too long");
  return joined;
}

// --- Projects, Tasks, Plans ---

interface RemoteEntry {
  name: string;
  url: string;
}

interface ProjectRecord {
  id: string;
  name: string;
  namespace: string;
  description: string;
  language: string;
  tags: string[];
  remotes: RemoteEntry[];
  agents: string[];
  created: string;
  updated: string;
  checkouts: Record<string, { path: string; seen: string }>;
  gitea: string | null;
}

interface PlanRecord {
  id: number;
  project: string;
  project_name: string;
  number: number;
  title: string;
  notes: string;
  state: "open" | "closed";
  created: string;
  updated: string;
  total: number;
  done: number;
}

interface TaskRecord {
  id: number;
  project: string;
  project_name: string;
  number: number;
  plan: number | null;
  plan_number: number | null;
  plan_title: string | null;
  title: string;
  notes: string;
  state: "todo" | "doing" | "done";
  priority: 0 | 1 | 2;
  due: string;
  issue: number;
  created: string;
  updated: string;
  done_at: string;
}

function giteaKey(url: string): string | null {
  if (!url) return null;
  let host = "";
  let path = "";
  const scp = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):(.+)$/.exec(url.trim());
  if (scp) {
    host = scp[1]!.toLowerCase();
    path = scp[2]!;
  } else {
    try {
      const u = new URL(url.trim());
      host = u.hostname.toLowerCase();
      path = u.pathname;
    } catch {
      return null;
    }
  }
  if (host !== GITEA_HOST) return null;
  const clean = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return clean.includes("/") ? clean : null;
}

function readProject(pname: string, root = VAULT): ProjectRecord | null {
  const pdir = join(root, "projects", pname);
  const pfile = join(pdir, "project.json");
  if (!existsSync(pfile)) return null;
  let data: Record<string, any>;
  try {
    data = JSON.parse(readFileSync(pfile, "utf8"));
  } catch {
    return null;
  }
  const checkouts: Record<string, { path: string; seen: string }> = {};
  const cdir = join(pdir, "checkouts");
  if (existsSync(cdir)) {
    for (const f of readdirSync(cdir).sort()) {
      if (!f.endsWith(".json")) continue;
      try {
        checkouts[f.slice(0, -5)] = JSON.parse(readFileSync(join(cdir, f), "utf8"));
      } catch {}
    }
  }
  const remotes: RemoteEntry[] = Array.isArray(data.remotes)
    ? data.remotes.filter((r: any) => r && typeof r.url === "string").map((r: any) => ({ name: String(r.name || "origin"), url: r.url }))
    : [];
  const gitea = remotes.map((r) => giteaKey(r.url)).find(Boolean) ?? null;
  return {
    id: pname,
    name: pname,
    namespace: String(data.namespace || ""),
    description: String(data.description || ""),
    language: String(data.language || ""),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    remotes,
    agents: Array.isArray(data.agents) ? data.agents.map(String) : [],
    created: String(data.created || isoMtime(pfile)),
    updated: String(data.updated || isoMtime(pfile)),
    checkouts,
    gitea,
  };
}

function projects(): ProjectRecord[] {
  if (vaultProjectsCache) return vaultProjectsCache;
  const pRoot = join(VAULT, "projects");
  const out: ProjectRecord[] = [];
  if (existsSync(pRoot)) {
    for (const entry of readdirSync(pRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const rec = readProject(entry.name);
      if (rec) out.push(rec);
    }
  }
  out.sort((a, b) => (a.namespace !== b.namespace ? a.namespace.localeCompare(b.namespace) : a.name.localeCompare(b.name)));
  vaultProjectsCache = out;
  return out;
}

function project(name: string): ProjectRecord | null {
  return readProject(name);
}

function needProject(name: string): ProjectRecord {
  const p = project(name);
  if (!p) throw new LookupError(`no project named ${name}`);
  return p;
}

function cleanRemotes(remotes: unknown): RemoteEntry[] {
  if (!Array.isArray(remotes)) return [];
  const out: RemoteEntry[] = [];
  for (const r of remotes) {
    if (typeof r === "string" && r.trim()) {
      out.push({ name: "origin", url: r.trim() });
    } else if (r && typeof r === "object" && typeof (r as any).url === "string" && (r as any).url.trim()) {
      out.push({ name: String((r as any).name || "origin").trim() || "origin", url: (r as any).url.trim() });
    }
  }
  return out;
}

function saveProject(data: Record<string, any>): ProjectRecord {
  const name = checkName("project", data.name);
  const existing = project(name);
  const stamp = now();
  const rec = {
    name,
    namespace: data.namespace !== undefined ? String(data.namespace || "").trim() : existing?.namespace ?? "",
    description: data.description !== undefined ? String(data.description || "").trim() : existing?.description ?? "",
    language: data.language !== undefined ? String(data.language || "").trim() : existing?.language ?? "",
    tags:
      data.tags !== undefined
        ? (Array.isArray(data.tags) ? data.tags : String(data.tags).split(","))
            .map((t: unknown) => String(t).trim())
            .filter(Boolean)
        : existing?.tags ?? [],
    remotes: data.remotes !== undefined ? cleanRemotes(data.remotes) : existing?.remotes ?? [],
    agents:
      data.agents !== undefined
        ? (Array.isArray(data.agents) ? data.agents : []).map((a: unknown) => String(a).trim()).filter(Boolean)
        : existing?.agents ?? [],
    created: existing?.created ?? stamp,
    updated: stamp,
  };
  const pdir = join(VAULT, "projects", name);
  mkdirSync(pdir, { recursive: true });
  atomicWrite(join(pdir, "project.json"), `${JSON.stringify(rec, null, 2)}\n`);
  if (data.checkout && typeof data.checkout === "object" && data.checkout.machine) {
    const machine = sanitizeSkillName(String(data.checkout.machine).slice(0, 100));
    const path = String(data.checkout.path || "").slice(0, 500);
    atomicWrite(join(pdir, "checkouts", `${machine}.json`), `${JSON.stringify({ path, seen: stamp }, null, 2)}\n`);
  }
  vaultCommit(`project(${name}):update`);
  return needProject(name);
}

function deleteProject(name: string): void {
  checkName("project", name);
  const pdir = join(VAULT, "projects", name);
  if (!existsSync(pdir)) throw new LookupError(`no project named ${name}`);
  rmSync(pdir, { recursive: true, force: true });
  vaultCommit(`project(${name}):delete`);
}

function writePlanFile(pname: string, l: PlanRecord, root = VAULT): void {
  const body =
    `---\n` +
    `number: ${l.number}\n` +
    `title: ${quoteFront(l.title)}\n` +
    `state: ${l.state}\n` +
    `created: ${quoteFront(l.created)}\n` +
    `updated: ${quoteFront(l.updated)}\n` +
    `---\n` +
    (l.notes ? `\n${l.notes.trimEnd()}\n` : "");
  atomicWrite(join(root, "projects", pname, "plans", `${l.number}.md`), body);
}

function writeTaskFile(pname: string, t: TaskRecord, root = VAULT): void {
  const body =
    `---\n` +
    `number: ${t.number}\n` +
    `title: ${quoteFront(t.title)}\n` +
    `state: ${t.state}\n` +
    `priority: ${t.priority}\n` +
    `plan: ${t.plan ?? 0}\n` +
    `due: ${quoteFront(t.due)}\n` +
    `issue: ${t.issue || 0}\n` +
    `created: ${quoteFront(t.created)}\n` +
    `updated: ${quoteFront(t.updated)}\n` +
    `done_at: ${quoteFront(t.done_at)}\n` +
    `---\n` +
    (t.notes ? `\n${t.notes.trimEnd()}\n` : "");
  atomicWrite(join(root, "projects", pname, "tasks", `${t.number}.md`), body);
}

function rawPlans(pname: string): PlanRecord[] {
  const dir = join(VAULT, "projects", pname, "plans");
  if (!existsSync(dir)) return [];
  const out: PlanRecord[] = [];
  for (const f of readdirSync(dir)) {
    const m = /^(\d+)\.md$/.exec(f);
    if (!m) continue;
    const num = Number.parseInt(m[1]!, 10);
    const full = join(dir, f);
    const [meta, notes] = parseMdFront(readFileSync(full, "utf8"));
    const state = meta.state === "closed" ? "closed" : "open";
    out.push({
      id: num,
      project: pname,
      project_name: pname,
      number: num,
      title: String(meta.title || `Plan #${num}`),
      notes,
      state,
      created: String(meta.created || isoMtime(full)),
      updated: String(meta.updated || isoMtime(full)),
      total: 0,
      done: 0,
    });
  }
  return out;
}

function rawTasks(pname: string): TaskRecord[] {
  const dir = join(VAULT, "projects", pname, "tasks");
  if (!existsSync(dir)) return [];
  const planMap = new Map(rawPlans(pname).map((l) => [l.number, l.title]));
  const out: TaskRecord[] = [];
  for (const f of readdirSync(dir)) {
    const m = /^(\d+)\.md$/.exec(f);
    if (!m) continue;
    const num = Number.parseInt(m[1]!, 10);
    const full = join(dir, f);
    const [meta, notes] = parseMdFront(readFileSync(full, "utf8"));
    const state: "todo" | "doing" | "done" =
      meta.state === "doing" || meta.state === "done" ? meta.state : "todo";
    const prioRaw = Number(meta.priority ?? 1);
    const priority: 0 | 1 | 2 = prioRaw === 0 || prioRaw === 2 ? prioRaw : 1;
    const pnum = Number(meta.plan || 0) || null;
    out.push({
      id: num,
      project: pname,
      project_name: pname,
      number: num,
      plan: pnum,
      plan_number: pnum,
      plan_title: pnum ? planMap.get(pnum) ?? null : null,
      title: String(meta.title || `Task #${num}`),
      notes,
      state,
      priority,
      due: String(meta.due || ""),
      issue: Number(meta.issue || 0) || 0,
      created: String(meta.created || isoMtime(full)),
      updated: String(meta.updated || isoMtime(full)),
      done_at: String(meta.done_at || ""),
    });
  }
  return out;
}

function sortTasks(list: TaskRecord[]): TaskRecord[] {
  return list.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    const ad = a.due ? 0 : 1;
    const bd = b.due ? 0 : 1;
    if (ad !== bd) return ad - bd;
    if (a.due !== b.due) return a.due.localeCompare(b.due);
    return a.number - b.number;
  });
}

function listTasks(pname?: string | null, opts: { plan?: string | number | null; state?: string | null } = {}): TaskRecord[] {
  const targetProjects = pname ? [pname] : projects().map((p) => p.name);
  let out: TaskRecord[] = [];
  for (const p of targetProjects) out.push(...rawTasks(p));
  if (opts.plan !== undefined && opts.plan !== null && opts.plan !== "") {
    const pnum = Number(opts.plan);
    out = out.filter((t) => t.plan === pnum);
  }
  if (opts.state) out = out.filter((t) => t.state === opts.state);
  return sortTasks(out);
}

function getTask(pname: string, number: string | number): TaskRecord | null {
  const n = Number(number);
  return rawTasks(pname).find((t) => t.number === n) ?? null;
}

function listPlans(pname: string): PlanRecord[] {
  const allTasks = rawTasks(pname);
  const out = rawPlans(pname).map((l) => {
    const mine = allTasks.filter((t) => t.plan === l.number);
    return { ...l, total: mine.length, done: mine.filter((t) => t.state === "done").length };
  });
  return out.sort((a, b) => {
    const ao = a.state === "open" ? 0 : 1;
    const bo = b.state === "open" ? 0 : 1;
    return ao !== bo ? ao - bo : b.number - a.number;
  });
}

function getPlan(pname: string, number: string | number): PlanRecord | null {
  const n = Number(number);
  return listPlans(pname).find((l) => l.number === n) ?? null;
}

function resolvePlanId(pname: string, value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const s = String(value).trim();
  if (!s) return null;
  const all = rawPlans(pname);
  if (/^\d+$/.test(s)) {
    const num = Number.parseInt(s, 10);
    if (num === 0) return null;
    if (!all.some((l) => l.number === num)) throw new ValidationError(`no plan #${num}`);
    return num;
  }
  const found = all.find((l) => l.title.toLowerCase() === s.toLowerCase());
  if (!found) throw new ValidationError(`no plan named ${s}`);
  return found.number;
}

function quickText(text: string, defaults: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = { ...defaults };
  const words: string[] = [];
  for (const tok of String(text || "").trim().split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith("+") && tok.length > 1) out.plan = tok.slice(1);
    else if (tok === "!" || tok === "!!" || tok === "!high") out.priority = 2;
    else if (tok === "!low") out.priority = 0;
    else words.push(tok);
  }
  out.title = words.join(" ").trim();
  return out;
}

function openCounts(): Record<string, { todo: number; doing: number }> {
  const out: Record<string, { todo: number; doing: number }> = {};
  for (const p of projects()) {
    const ts = rawTasks(p.name);
    out[p.name] = {
      todo: ts.filter((t) => t.state === "todo").length,
      doing: ts.filter((t) => t.state === "doing").length,
    };
  }
  return out;
}

async function saveTask(pname: string, data: Record<string, any>, numArg?: string | number | null): Promise<TaskRecord> {
  needProject(pname);
  const existing = numArg !== undefined && numArg !== null ? getTask(pname, numArg) : null;
  if (numArg !== undefined && numArg !== null && !existing) throw new LookupError(`no task #${numArg}`);

  const all = rawTasks(pname);
  const number = existing ? existing.number : Math.max(0, ...all.map((t) => t.number)) + 1;
  const title = data.title !== undefined ? String(data.title).trim() : existing?.title ?? "";
  if (!title) throw new ValidationError("task title is required");

  const stateRaw = data.state !== undefined ? String(data.state) : existing?.state ?? "todo";
  if (!["todo", "doing", "done"].includes(stateRaw)) throw new ValidationError(`invalid task state: ${stateRaw}`);
  const state = stateRaw as "todo" | "doing" | "done";

  const prioRaw = data.priority !== undefined ? Number(data.priority) : existing?.priority ?? 1;
  if (![0, 1, 2].includes(prioRaw)) throw new ValidationError(`invalid priority: ${prioRaw}`);
  const priority = prioRaw as 0 | 1 | 2;

  const planNum = data.plan !== undefined ? resolvePlanId(pname, data.plan) : existing?.plan ?? null;
  const stamp = now();
  const prevState = existing?.state ?? "todo";
  const doneAt = state === "done" ? (existing?.done_at || stamp) : "";
  const issue = data.issue !== undefined ? Number(data.issue || 0) || 0 : existing?.issue ?? 0;

  const rec: TaskRecord = {
    id: number,
    project: pname,
    project_name: pname,
    number,
    plan: planNum,
    plan_number: planNum,
    plan_title: null,
    title,
    notes: data.notes !== undefined ? String(data.notes) : existing?.notes ?? "",
    state,
    priority,
    due: data.due !== undefined ? String(data.due || "").trim() : existing?.due ?? "",
    issue,
    created: existing?.created ?? stamp,
    updated: stamp,
    done_at: doneAt,
  };
  writeTaskFile(pname, rec);
  vaultCommit(`todo(${pname}):#${number}`);
  if (existing && rec.issue && (prevState === "done") !== (state === "done")) {
    await syncIssue(rec, state === "done" ? "closed" : "open");
  }
  return getTask(pname, number)!;
}

function deleteTask(pname: string, numArg: string | number): void {
  needProject(pname);
  const n = Number(numArg);
  const path = join(VAULT, "projects", pname, "tasks", `${n}.md`);
  if (!existsSync(path)) throw new LookupError(`no task #${n}`);
  unlinkSync(path);
  vaultCommit(`todo(${pname}):delete #${n}`);
}

function savePlan(pname: string, data: Record<string, any>, numArg?: string | number | null): PlanRecord {
  needProject(pname);
  const existing = numArg !== undefined && numArg !== null ? getPlan(pname, numArg) : null;
  if (numArg !== undefined && numArg !== null && !existing) throw new LookupError(`no plan #${numArg}`);

  const all = rawPlans(pname);
  const number = existing ? existing.number : Math.max(0, ...all.map((l) => l.number)) + 1;
  const title = data.title !== undefined ? String(data.title).trim() : existing?.title ?? "";
  if (!title) throw new ValidationError("plan title is required");
  const stateRaw = data.state !== undefined ? String(data.state) : existing?.state ?? "open";
  if (stateRaw !== "open" && stateRaw !== "closed") throw new ValidationError(`invalid plan state: ${stateRaw}`);
  const stamp = now();
  const rec: PlanRecord = {
    id: number,
    project: pname,
    project_name: pname,
    number,
    title,
    notes: data.notes !== undefined ? String(data.notes) : existing?.notes ?? "",
    state: stateRaw,
    created: existing?.created ?? stamp,
    updated: stamp,
    total: 0,
    done: 0,
  };
  writePlanFile(pname, rec);
  vaultCommit(`plan(${pname}):#${number}`);
  return getPlan(pname, number)!;
}

function deletePlan(pname: string, numArg: string | number): void {
  needProject(pname);
  const n = Number(numArg);
  const path = join(VAULT, "projects", pname, "plans", `${n}.md`);
  if (!existsSync(path)) throw new LookupError(`no plan #${n}`);
  unlinkSync(path);
  for (const t of rawTasks(pname)) {
    if (t.plan === n) {
      t.plan = null;
      writeTaskFile(pname, t);
    }
  }
  vaultCommit(`plan(${pname}):delete #${n}`);
}

// --- Bundles (templates, skills, docs, agents, rules) ---

interface BundleFileEntry {
  path: string;
  mode: number;
  size: number;
  data?: Uint8Array;
}

function bundleDir(kind: BundleKind, name: string, root = VAULT): string {
  if (kind === "template" || kind === "skill" || kind === "agent") {
    return join(root, KINDS[kind].plural, name);
  }
  if (kind === "doc") return join(root, "projects", name, "docs");
  if (kind === "rule") {
    return name === GLOBAL_RULES ? join(root, "rules", GLOBAL_RULES) : join(root, "projects", name, "rules");
  }
  throw new ValidationError(`unknown bundle kind: ${kind}`);
}

function bundleNames(kind: BundleKind): string[] {
  const out: string[] = [];
  if (kind === "template" || kind === "skill" || kind === "agent") {
    const root = join(VAULT, KINDS[kind].plural);
    if (existsSync(root)) {
      for (const e of readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith(".")) out.push(e.name);
      }
    }
  } else {
    if (kind === "rule" && existsSync(join(VAULT, "rules", GLOBAL_RULES))) out.push(GLOBAL_RULES);
    const pRoot = join(VAULT, "projects");
    const sub = kind === "doc" ? "docs" : "rules";
    if (existsSync(pRoot)) {
      for (const e of readdirSync(pRoot, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith(".") && existsSync(join(pRoot, e.name, sub))) {
          out.push(e.name);
        }
      }
    }
  }
  return out.sort();
}

function bundleFiles(kind: BundleKind, name: string, withData = false): BundleFileEntry[] {
  const root = bundleDir(kind, name);
  if (!existsSync(root)) return [];
  const out: BundleFileEntry[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const rel = relative(root, full).replace(/\\/g, "/");
        const mode = (st.mode & 0o111) !== 0 ? 0o755 : 0o644;
        const item: BundleFileEntry = { path: rel, mode, size: st.size };
        if (withData) item.data = new Uint8Array(readFileSync(full));
        out.push(item);
      }
    }
  };
  walk(root);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function bundleFile(kind: BundleKind, name: string, relPath: string): BundleFileEntry | null {
  const clean = cleanPath(relPath);
  const full = join(bundleDir(kind, name), clean);
  if (!existsSync(full)) return null;
  const st = lstatSync(full);
  if (!st.isFile()) return null;
  return {
    path: clean,
    mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
    size: st.size,
    data: new Uint8Array(readFileSync(full)),
  };
}

export function bundleHash(files: Array<{ path: string; mode: number; data: Uint8Array }>): string {
  const h = createHash("sha256");
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    h.update(Buffer.from(f.path, "utf8"));
    h.update(Buffer.from([0]));
    h.update(Buffer.from(String(f.mode), "utf8"));
    h.update(Buffer.from([0]));
    h.update(createHash("sha256").update(f.data).digest());
  }
  return h.digest("hex");
}

function frontmatterDescription(text: string): string {
  if (!text.startsWith("---")) return "";
  const rest = text.slice(3);
  const idx = rest.indexOf("\n---");
  if (idx === -1) return "";
  const lines = rest.slice(0, idx).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^description\s*:\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const val = m[1]!.trim();
    if (val === ">" || val === "|" || val === ">-" || val === "|-") {
      const chunks: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (/^[ \t]+/.test(lines[j]!)) chunks.push(lines[j]!.trim());
        else if (!lines[j]!.trim()) chunks.push("");
        else break;
      }
      return chunks.join(" ").trim().slice(0, 200);
    }
    return val.replace(/^["']|["']$/g, "").trim().slice(0, 200);
  }
  return "";
}

function described(kind: BundleKind, files: BundleFileEntry[]): string {
  const manifest = files.find((f) => f.path === KINDS[kind].manifest);
  if (!manifest?.data) return "";
  const text = Buffer.from(manifest.data).toString("utf8");
  if (kind === "skill" || kind === "agent") return frontmatterDescription(text);
  if (kind === "template") {
    const m = /description\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(text);
    return m ? m[1]!.replace(/\\"/g, '"').slice(0, 200) : "";
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("<") || line.startsWith("!") || line === "---") continue;
    return line.slice(0, 200);
  }
  return "";
}

function bundleRow(kind: BundleKind, name: string) {
  const dir = bundleDir(kind, name);
  if (!existsSync(dir)) return null;
  const files = bundleFiles(kind, name, true);
  let latestMs = 0;
  for (const f of files) {
    try {
      latestMs = Math.max(latestMs, statSync(join(dir, f.path)).mtimeMs);
    } catch {}
  }
  const updated = latestMs ? new Date(latestMs).toISOString().replace(/\.\d{3}Z$/, "Z") : isoMtime(dir);
  return {
    name,
    description: described(kind, files),
    updated,
    hash: bundleHash(files as Array<{ path: string; mode: number; data: Uint8Array }>),
    files: files.length,
  };
}

function bundlesAll(kind: BundleKind) {
  return bundleNames(kind)
    .map((name) => bundleRow(kind, name))
    .filter((b): b is NonNullable<typeof b> => b !== null);
}

function needBundle(kind: BundleKind, name: string) {
  const row = bundleRow(kind, name);
  if (!row) throw new LookupError(`no ${kind} named ${name}`);
  return row;
}

function replaceBundle(
  kind: BundleKind,
  name: string,
  files: Array<{ path: string; mode?: number; data: string }>,
  commit = true,
) {
  if (kind !== "rule" || name !== GLOBAL_RULES) checkName(kind, name);
  const dir = bundleDir(kind, name);
  const existed = existsSync(dir);
  const parsed: Array<{ path: string; mode: number; bytes: Uint8Array }> = [];
  for (const f of files) {
    if (!f || typeof f !== "object") throw new ValidationError("each file must be an object");
    const path = cleanPath(f.path);
    const bytes = new Uint8Array(Buffer.from(String(f.data ?? ""), "base64"));
    if (bytes.byteLength > MAX_FILE) throw new ValidationError(`${path} exceeds 4 MB limit`);
    const rawMode = Number(f.mode ?? 0o644);
    const mode = (rawMode & 0o111) !== 0 ? 0o755 : 0o644;
    parsed.push({ path, mode, bytes });
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of parsed) {
    atomicWrite(join(dir, f.path), f.bytes, f.mode);
  }
  if (commit) vaultCommit(`${kind}(${name}):${existed ? "update" : "create"}`);
  return bundleView(kind, name, false);
}

function deleteBundle(kind: BundleKind, name: string): void {
  const dir = bundleDir(kind, name);
  if (!existsSync(dir)) throw new LookupError(`no ${kind} named ${name}`);
  rmSync(dir, { recursive: true, force: true });
  vaultCommit(`${kind}(${name}):delete`);
}

function ensureProjectBundle(kind: "doc" | "rule", name: string): void {
  if (kind === "rule" && name === GLOBAL_RULES) {
    if (!bundleRow("rule", GLOBAL_RULES)) {
      const content = STARTERS.rule(GLOBAL_RULES, GLOBAL_ABOUT);
      replaceBundle("rule", GLOBAL_RULES, [{ path: "AGENTS.md", mode: 0o644, data: Buffer.from(content, "utf8").toString("base64") }]);
    }
    return;
  }
  needProject(name);
  if (!bundleRow(kind, name)) {
    const desc = kind === "doc" ? `Documentation for ${name}.` : `How agents work in ${name}.`;
    const content = STARTERS[kind](name, desc);
    replaceBundle(kind, name, [{ path: KINDS[kind].manifest, mode: 0o644, data: Buffer.from(content, "utf8").toString("base64") }]);
  }
}

function bundleView(kind: BundleKind, name: string, withData = false) {
  const row = needBundle(kind, name);
  const files = bundleFiles(kind, name, withData).map((f) => {
    const entry: Record<string, unknown> = { path: f.path, mode: f.mode, size: f.size };
    if (withData && f.data) entry.data = Buffer.from(f.data).toString("base64");
    return entry;
  });
  return { name: row.name, description: row.description, updated: row.updated, hash: row.hash, files };
}

// --- Agent Profiles & Rendering ---

const AGENT_TARGETS = ["claude", "opencode", "gemini", "codex", "muse"] as const;
const ACTIONS = ["allow", "ask", "deny"] as const;
const CLAUDE_TOOLS: Record<string, string[]> = {
  read: ["Read"],
  grep: ["Grep"],
  glob: ["Glob"],
  edit: ["Edit", "MultiEdit", "NotebookEdit"],
  write: ["Write"],
  bash: ["Bash"],
  "web.search": ["WebSearch"],
  "web.fetch": ["WebFetch"],
  task: ["Task"],
};
const GEMINI_TOOLS: Record<string, string[]> = {
  read: ["read_file", "read_many_files"],
  grep: ["search_file_content"],
  glob: ["glob"],
  edit: ["replace"],
  write: ["write_file"],
  bash: ["run_shell_command"],
  "web.fetch": ["web_fetch"],
  "web.search": ["google_web_search"],
};

function splitFront(text: string): [Record<string, any>, string] {
  if (text.startsWith("---")) {
    const rest = text.slice(3);
    const idx = rest.indexOf("\n---");
    if (idx !== -1) {
      const head = rest.slice(0, idx);
      const body = rest.slice(idx + 4).replace(/^\n+/, "");
      let meta: unknown = {};
      try {
        meta = Bun.YAML.parse(head) ?? {};
      } catch (e) {
        throw new ValidationError(`the front matter is not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
      }
      return [meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, any>) : {}, body];
    }
  }
  return [{}, text];
}

function parseRule(text: string): [string, string] {
  const clean = String(text).trim();
  const m = /^([a-z.]+)\((.*)\)$/.exec(clean);
  return m ? [m[1]!, m[2]!.trim()] : [clean, ""];
}

function asList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") return value.split(",").map((v) => v.trim()).filter(Boolean);
  if (Array.isArray(value)) return value.map((v) => String(v));
  return [String(value)];
}

interface AgentProfile {
  name: string;
  description: string;
  model: string;
  skills: string[];
  default: "allow" | "ask" | "deny";
  allow: string[];
  ask: string[];
  deny: string[];
  prompt: string;
}

function agentProfile(text: string, name = ""): AgentProfile {
  const [meta, body] = splitFront(text);
  let tools = meta.tools ?? {};
  if (!tools || typeof tools !== "object" || Array.isArray(tools)) tools = { allow: tools };
  const def = String(meta.default || "ask");
  return {
    name: String(meta.name || name),
    description: String(meta.description || "").trim(),
    model: String(meta.model || ""),
    skills: asList(meta.skills),
    default: def === "allow" || def === "ask" || def === "deny" ? def : "ask",
    allow: asList(tools.allow),
    ask: asList(tools.ask),
    deny: asList(tools.deny),
    prompt: body.trim(),
  };
}

function actionFor(profile: AgentProfile, tool: string): "allow" | "ask" | "deny" {
  for (const action of ["deny", "ask", "allow"] as const) {
    if (profile[action].some((r) => { const [k, pat] = parseRule(r); return k === tool && pat === ""; })) {
      return action;
    }
  }
  return profile.default;
}

function yamlScalar(v: unknown): string {
  const s = String(v);
  if (!s || /^[\s#\-:?,\[\]{}&*!|>'"%@`]|[:#]\s|\n|^(true|false|null|~|yes|no)$/i.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

function yamlText(obj: Record<string, unknown>, indent = 0): string {
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  for (const [key, item] of Object.entries(obj)) {
    if (Array.isArray(item)) {
      lines.push(`${pad}${yamlScalar(key)}: [${item.map(yamlScalar).join(", ")}]`);
    } else if (item && typeof item === "object") {
      lines.push(`${pad}${yamlScalar(key)}:`);
      lines.push(yamlText(item as Record<string, unknown>, indent + 2));
    } else {
      lines.push(`${pad}${yamlScalar(key)}: ${yamlScalar(item)}`);
    }
  }
  return lines.join("\n");
}

function toClaude(p: AgentProfile) {
  const notes: string[] = [];
  const allowed: string[] = [];
  const banned: string[] = [];
  for (const [action, bucket] of [["allow", allowed], ["ask", allowed], ["deny", banned]] as const) {
    for (const r of p[action]) {
      const [kind, pat] = parseRule(r);
      if (kind in CLAUDE_TOOLS) {
        for (const t of CLAUDE_TOOLS[kind]!) bucket.push(pat ? `${t}(${pat})` : t);
      } else {
        notes.push(`${r}: no such tool here; left out`);
      }
    }
  }
  if (p.ask.length) notes.push("ask rules are listed as allowed: Claude Code asks according to your own permission settings");
  const meta: Record<string, unknown> = { name: p.name, description: p.description || p.name };
  if (p.default === "deny") meta.tools = [...new Set(allowed)].join(", ") || "Read";
  else if (p.default === "ask") notes.push("default ask: every tool not denied is available; Claude Code asks per your settings");
  if (banned.length) meta.disallowedTools = [...new Set(banned)].join(", ");
  if (p.model) meta.model = p.model;
  if (p.skills.length) meta.skills = p.skills;
  return { path: `.claude/agents/${p.name}.md`, content: `---\n${yamlText(meta)}\n---\n\n${p.prompt}\n`, notes };
}

function toOpencode(p: AgentProfile) {
  const notes: string[] = [];
  const editActions = [actionFor(p, "edit"), actionFor(p, "write")];
  const bash: Record<string, string> = {};
  for (const action of ACTIONS) {
    for (const r of p[action]) {
      const [kind, pat] = parseRule(r);
      if (kind === "bash" && pat && !(pat in bash)) bash[pat] = action;
    }
  }
  bash["*"] = actionFor(p, "bash");
  const permission: Record<string, unknown> = {
    edit: editActions.includes("deny") ? "deny" : editActions.includes("ask") ? "ask" : "allow",
    bash: Object.keys(bash).length > 1 ? bash : bash["*"],
    webfetch: actionFor(p, "web.fetch"),
  };
  for (const r of [...p.allow, ...p.ask, ...p.deny]) {
    const [kind] = parseRule(r);
    if (["read", "grep", "glob", "web.search", "task"].includes(kind)) {
      notes.push(`${r}: OpenCode has no per-agent rule for it; its own defaults apply`);
    }
  }
  const meta: Record<string, unknown> = { description: p.description || p.name, mode: "subagent", permission };
  if (p.model && p.model.includes("/")) meta.model = p.model;
  else if (p.model) notes.push(`model '${p.model}' left out: OpenCode wants provider/model; it uses its own default`);
  if (p.skills.length) notes.push("skills are not limited per agent in OpenCode; every linked skill is available");
  return { path: `.config/opencode/agents/${p.name}.md`, content: `---\n${yamlText(meta)}\n---\n\n${p.prompt}\n`, notes };
}

function toGemini(p: AgentProfile) {
  const notes: string[] = [];
  const tools: string[] = [];
  for (const [kind, names] of Object.entries(GEMINI_TOOLS)) {
    const action = actionFor(p, kind);
    const patterned = [...p.allow, ...p.ask].filter((r) => { const [k, pat] = parseRule(r); return k === kind && Boolean(pat); });
    if (action === "allow" || action === "ask") tools.push(...names);
    else if (kind === "bash" && patterned.length) {
      notes.push(`shell left out: Gemini CLI cannot limit it to ${patterned.map((r) => parseRule(r)[1]).join(", ")}`);
    }
  }
  if (p.ask.length) notes.push("ask rules are allowed: Gemini CLI confirms tool calls per its own settings");
  for (const r of [...p.allow, ...p.ask]) {
    if (parseRule(r)[0] === "task") notes.push(`${r}: not listed; Gemini CLI subagents name built-in tools only`);
  }
  const meta: Record<string, unknown> = { name: p.name, description: p.description || p.name, kind: "local", tools };
  if (p.model.startsWith("gemini")) meta.model = p.model;
  else if (p.model) notes.push(`model '${p.model}' left out: not a Gemini model; it uses its own default`);
  if (p.skills.length) notes.push("skills are not limited per agent in Gemini CLI");
  return { path: `.gemini/agents/${p.name}.md`, content: `---\n${yamlText(meta)}\n---\n\n${p.prompt}\n`, notes };
}

function toMuse(p: AgentProfile) {
  const made = toClaude(p);
  return {
    ...made,
    path: `.config/muse/agents/${p.name}.md`,
    notes: made.notes.map((n) => n.replaceAll("Claude Code", "Muse")),
  };
}

function toCodex(p: AgentProfile) {
  const writes = [actionFor(p, "edit"), actionFor(p, "write")];
  const sandbox = writes.includes("deny") ? "read-only" : "workspace-write";
  const notes = [
    `Codex has no per-tool rules: this profile runs with sandbox_mode = '${sandbox}' and asks before commands`,
    `use it with: codex --profile ${p.name}`,
  ];
  const head = `# ${p.name}: ${p.description}`.replace(/:\s*$/, "");
  const lines = [head, "# Written by work from AGENT.md; edit it on the work server."];
  const nonCodex = ["opus", "sonnet", "haiku", "claude", "gemini", "inherit"];
  if (p.model && !nonCodex.some((pref) => p.model.startsWith(pref))) lines.push(`model = "${p.model}"`);
  else if (p.model) notes.push(`model '${p.model}' left out: not a Codex model; it uses its own default`);
  lines.push(`sandbox_mode = "${sandbox}"`, 'approval_policy = "on-request"');
  if (p.prompt) {
    const escaped = p.prompt.replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"');
    lines.push(`developer_instructions = """\n${escaped}\n"""`);
  }
  return { path: `.codex/${p.name}.config.toml`, content: `${lines.join("\n")}\n`, notes };
}

const TRANSLATORS = { claude: toClaude, opencode: toOpencode, gemini: toGemini, codex: toCodex, muse: toMuse };

export function agentRender(name: string) {
  const f = bundleFile("agent", name, "AGENT.md");
  if (!f?.data) throw new LookupError(`no agent named ${name}`);
  const profile = agentProfile(Buffer.from(f.data).toString("utf8"), name);
  profile.name = name;
  return {
    profile,
    targets: Object.fromEntries(AGENT_TARGETS.map((t) => [t, TRANSLATORS[t](profile)])),
  };
}

function composeAgent(fields: {
  name: string;
  description: string;
  default: string;
  prompt: string;
  allow?: string[];
  ask?: string[];
  deny?: string[];
}): string {
  const tools: Record<string, string[]> = {};
  for (const a of ACTIONS) {
    const list = fields[a];
    if (list?.length) tools[a] = list;
  }
  const meta: Record<string, unknown> = {
    name: fields.name,
    description: fields.description.trim(),
    tools,
    default: ACTIONS.includes(fields.default as any) ? fields.default : "ask",
  };
  return `---\n${yamlText(meta)}\n---\n\n${fields.prompt.trim()}\n`;
}

const PRESETS: Record<string, { description: string; tools: Partial<Record<"allow" | "ask" | "deny", string[]>>; default: "allow" | "ask" | "deny"; prompt: string }> = {
  reviewer: {
    description: "Reviews a change for bugs, risky edits and unclear code; never changes anything.",
    tools: {
      allow: ["read", "grep", "glob", "bash(git diff *)", "bash(git log *)", "bash(git show *)", "web.search"],
      deny: ["edit", "write", "bash(git push*)", "bash(rm *)"],
    },
    default: "deny",
    prompt:
      "You review changes. Read the diff and the code around it, then report: bugs first, with the failing input; then risks; then anything unclear. Quote file:line. Change nothing.",
  },
  planner: {
    description: "Turns a goal into a plan of small, ordered steps; reads and researches, writes only plans.",
    tools: {
      allow: ["read", "grep", "glob", "web.search", "web.fetch", "bash(git log *)"],
      ask: ["write"],
      deny: ["edit", "bash(rm *)", "bash(git push*)"],
    },
    default: "deny",
    prompt:
      "You plan. Read what exists, research what is unclear, then write the plan: steps small enough to check, in order, each with how you will know it is done. Do not implement.",
  },
  implementer: {
    description: "Implements a planned change and runs the tests; does not push or release.",
    tools: {
      allow: ["read", "grep", "glob", "edit", "write", "bash(make *)", "bash(git status*)", "bash(git diff *)"],
      ask: ["bash"],
      deny: ["bash(git push*)", "bash(rm -rf *)", "bash(sudo *)"],
    },
    default: "ask",
    prompt:
      "You implement. Make the smallest change that does what was asked, keep the code's style, run the tests, and say what you changed and what you did not check.",
  },
  releaser: {
    description: "Cuts a release: changelog, version, tag and push, after the checks pass.",
    tools: {
      allow: ["read", "grep", "bash(git *)", "bash(make *)"],
      ask: ["bash(git push*)", "bash(git tag *)"],
      deny: ["edit", "bash(rm *)", "bash(sudo *)"],
    },
    default: "deny",
    prompt:
      "You release. Check that the tree is clean and the checks pass, then cut the release with the project's own release recipe. Stop and say why if anything is off.",
  },
};

function seedAgentPresets(): void {
  if (setting("seeded_agent")) return;
  for (const [name, p] of Object.entries(PRESETS)) {
    if (!bundleRow("agent", name)) {
      const content = composeAgent({ name, description: p.description, default: p.default, prompt: p.prompt, ...p.tools });
      replaceBundle("agent", name, [{ path: "AGENT.md", mode: 0o644, data: Buffer.from(content, "utf8").toString("base64") }]);
    }
  }
  setSetting("seeded_agent", JSON.stringify(Object.keys(PRESETS).sort()));
}

export function rulesRender(name: string) {
  const p = name !== GLOBAL_RULES ? project(name) : null;
  if (name === GLOBAL_RULES) ensureProjectBundle("rule", name);
  else if (!p) throw new LookupError(`no project named ${name}`);
  const f = bundleFile("rule", name, "AGENTS.md");
  let text = f?.data ? Buffer.from(f.data).toString("utf8").trimEnd() : `# ${name}`;
  const about = name === GLOBAL_RULES ? GLOBAL_ABOUT : `How agents work in ${name}.`;
  const starter = STARTERS.rule(name, about).trimEnd();
  const edited = Boolean(f) && text !== starter;
  if (p && p.agents.length) {
    const lines = ["", "", "## Agents for this project", ""];
    for (const agent of p.agents) {
      const manifest = bundleFile("agent", agent, "AGENT.md");
      const role = manifest?.data ? agentProfile(Buffer.from(manifest.data).toString("utf8"), agent).description : "";
      lines.push(`- **${agent}**${role ? `: ${role}` : ""}`);
    }
    text += lines.join("\n");
  }
  return { name, content: `${text}\n`, project: Boolean(p), write: edited || Boolean(p && p.agents.length) };
}

// --- Search ---

function searchVault(q: string, limit = 40) {
  const needle = q.trim().toLowerCase();
  const out = { projects: [] as any[], tasks: [] as any[], plans: [] as any[], files: [] as any[] };
  if (needle.length < 2) return out;
  for (const p of projects()) {
    if ((p.name.toLowerCase().includes(needle) || p.description.toLowerCase().includes(needle)) && out.projects.length < limit) {
      out.projects.push({ name: p.name, namespace: p.namespace, description: p.description });
    }
    for (const t of rawTasks(p.name)) {
      if ((t.title.toLowerCase().includes(needle) || t.notes.toLowerCase().includes(needle)) && out.tasks.length < limit) {
        out.tasks.push({ number: t.number, title: t.title, state: t.state, project: p.name });
      }
    }
    for (const l of rawPlans(p.name)) {
      if ((l.title.toLowerCase().includes(needle) || l.notes.toLowerCase().includes(needle)) && out.plans.length < limit) {
        out.plans.push({ number: l.number, title: l.title, state: l.state, project: p.name });
      }
    }
  }
  for (const kind of ["doc", "rule", "agent", "skill", "template"] as BundleKind[]) {
    for (const name of bundleNames(kind)) {
      if (out.files.length >= limit) break;
      for (const f of bundleFiles(kind, name, true)) {
        if (out.files.length >= limit) break;
        if (f.size > 1_048_576 || !f.data || f.data.includes(0)) continue;
        const text = Buffer.from(f.data).toString("utf8");
        const idx = text.toLowerCase().indexOf(needle);
        if (idx === -1 && !f.path.toLowerCase().includes(needle)) continue;
        const start = Math.max(0, idx - 40);
        const snippet = idx === -1 ? "" : text.slice(start, start + 140).replace(/\s+/g, " ").trim();
        out.files.push({ kind, name, path: f.path, snippet });
      }
    }
  }
  return out;
}

// --- External Integrations (Forge + Muros, 90s TTL cache) ---

const extCache = new Map<string, { at: number; value: any }>();

async function cached<T>(key: string, fn: () => Promise<T>, ttlMs = 90_000): Promise<T> {
  const hit = extCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  extCache.set(key, { at: Date.now(), value });
  return value;
}

async function fetchJson(base: string, path: string, timeoutMs = 8_000): Promise<any | null> {
  const headers: Record<string, string> = { "User-Agent": "work" };
  if (base === GITEA) {
    const tok = setting("gitea_token");
    if (tok) headers.Authorization = `token ${tok}`;
  }
  try {
    const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function giteaCall(method: string, path: string, body?: unknown): Promise<any> {
  const tok = setting("gitea_token");
  if (!tok) throw new ValidationError("no forge token configured in settings");
  const res = await fetch(`${GITEA}${path}`, {
    method,
    headers: { Authorization: `token ${tok}`, "Content-Type": "application/json", "User-Agent": "work" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ValidationError(`forge ${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  extCache.clear();
  return text ? JSON.parse(text) : null;
}

async function syncIssue(t: TaskRecord, state: "open" | "closed"): Promise<void> {
  const p = project(t.project);
  if (!p?.gitea || !t.issue || !setting("gitea_token")) return;
  try {
    await giteaCall("PATCH", `/api/v1/repos/${p.gitea}/issues/${t.issue}`, { state });
  } catch {}
}

async function createRepo(name: string, owner = "", isPrivate = true) {
  const p = needProject(name);
  const me = await giteaCall("GET", "/api/v1/user");
  const endpoint = !owner || owner.toLowerCase() === String(me?.login || me?.username || "").toLowerCase()
    ? "/api/v1/user/repos"
    : `/api/v1/orgs/${encodeURIComponent(owner)}/repos`;
  const created = await giteaCall("POST", endpoint, { name: p.name, description: p.description, private: isPrivate, auto_init: false });
  const remotes = [{ name: "origin", url: created.ssh_url || created.clone_url }, ...p.remotes.filter((r) => r.name !== "origin")];
  saveProject({ name: p.name, remotes });
  return { html_url: created.html_url, ssh_url: created.ssh_url, clone_url: created.clone_url };
}

async function giteaRepos(): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page < 20; page++) {
    const res = await fetchJson(GITEA, `/api/v1/repos/search?limit=50&page=${page}`);
    const batch = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    out.push(...batch);
    if (batch.length < 50) break;
  }
  return out;
}

async function importFromGitea(keys: string[]): Promise<void> {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  const repos = await cached("gitea:all", giteaRepos);
  for (const r of repos) {
    if (!wanted.has(String(r.full_name || "").toLowerCase())) continue;
    const pname = sanitizeSkillName(String(r.name || "repo"));
    if (project(pname)) continue;
    saveProject({
      name: pname,
      namespace: String(r.owner?.login || r.owner?.username || ""),
      description: String(r.description || ""),
      remotes: [{ name: "origin", url: String(r.ssh_url || r.clone_url || r.html_url || "") }],
    });
  }
}

async function importIssues(pname: string): Promise<TaskRecord[]> {
  const p = needProject(pname);
  if (!p.gitea) throw new ValidationError(`${pname} has no linked forge repository`);
  const existing = new Set(rawTasks(pname).map((t) => t.issue).filter(Boolean));
  const created: TaskRecord[] = [];
  for (let page = 1; page < 20; page++) {
    const batch = await fetchJson(GITEA, `/api/v1/repos/${p.gitea}/issues?state=open&type=issues&limit=50&page=${page}`);
    if (!Array.isArray(batch) || !batch.length) break;
    for (const iss of batch) {
      const num = Number(iss.number || 0);
      if (!num || existing.has(num)) continue;
      const t = await saveTask(pname, { title: String(iss.title || `Issue #${num}`), notes: String(iss.body || ""), issue: num });
      created.push(t);
      existing.add(num);
    }
    if (batch.length < 50) break;
  }
  return created;
}

async function murosRepos(): Promise<any[]> {
  const res = await cached("muros:repos", () => fetchJson(MUROS, "/api/v1/repos"));
  return Array.isArray(res) ? res : [];
}

async function buildKey(p: ProjectRecord): Promise<string | null> {
  const repos = await murosRepos();
  const candidates = new Set<string>();
  if (p.gitea) candidates.add(p.gitea.toLowerCase());
  for (const r of p.remotes) {
    const clean = r.url.replace(/^.*[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/, "$1").toLowerCase();
    if (clean.includes("/")) candidates.add(clean);
  }
  for (const m of repos) {
    const full = `${m.owner}/${m.name}`.toLowerCase();
    if (candidates.has(full)) return `${m.owner}/${m.name}`;
  }
  return null;
}

async function projectSummary(p: ProjectRecord): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { build: "none", build_url: null, version: "", open_issues: 0, open_prs: 0 };
  if (p.gitea) {
    const [info, tags] = await Promise.all([
      cached(`gitea:repo:${p.gitea}`, () => fetchJson(GITEA, `/api/v1/repos/${p.gitea}`)),
      cached(`gitea:tags:${p.gitea}`, () => fetchJson(GITEA, `/api/v1/repos/${p.gitea}/tags?limit=1`)),
    ]);
    if (info) {
      out.open_issues = Number(info.open_issues_count || 0);
      out.open_prs = Number(info.open_pr_counter || 0);
      out.html_url = info.html_url || null;
      if (info.updated_at) out.repo_updated = info.updated_at;
    }
    if (Array.isArray(tags) && tags[0]?.name) out.version = String(tags[0].name);
  }
  const bkey = await buildKey(p);
  if (bkey) {
    const runs = await cached(`muros:runs:${bkey}`, () => fetchJson(MUROS, `/api/v1/repos/${bkey}/runs`));
    if (Array.isArray(runs) && runs.length) {
      const sorted = [...runs].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      out.build = String(sorted[0]?.status || "none");
      out.build_url = `${MUROS}/-/repo/pull_based/${bkey}`;
    }
  }
  return out;
}

async function summaries(items: ProjectRecord[]): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  const batchSize = 8;
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const res = await Promise.all(slice.map(async (p) => [p.name, await projectSummary(p)] as const));
    for (const [k, v] of res) out[k] = v;
  }
  return out;
}

// --- SQLite Legacy Export ---

export function migrateSqliteToVault(dbPath: string, targetVault = VAULT, targetSecrets = SECRETS_FILE): boolean {
  if (!existsSync(dbPath)) return false;
  ensureVaultDirs(targetVault);
  const db = new Database(dbPath, { readonly: true });
  let exported = false;
  try {
    const tables = new Set(
      (db.query("select name from sqlite_master where type='table'").all() as Array<{ name: string }>).map((r) => r.name),
    );
    const sec = secretsLoad(targetSecrets);
    if (tables.has("settings")) {
      for (const row of db.query("select key, value from settings").all() as Array<{ key: string; value: string }>) {
        sec.settings[row.key] = row.value;
        exported = true;
      }
    }
    if (tables.has("tokens")) {
      for (const row of db.query("select id, name, hash, created, used, scope, expires, machine from tokens").all() as any[]) {
        if (!sec.tokens.some((t) => t.hash === row.hash)) {
          sec.tokens.push({
            id: Number(row.id),
            name: String(row.name || ""),
            hash: String(row.hash || ""),
            created: String(row.created || now()),
            used: String(row.used || ""),
            scope: String(row.scope || "full"),
            expires: String(row.expires || ""),
            machine: String(row.machine || ""),
          });
          sec.next_token_id = Math.max(sec.next_token_id, Number(row.id) + 1);
          exported = true;
        }
      }
    }
    secretsSave(sec, targetSecrets);

    if (tables.has("projects")) {
      const pRows = db.query("select * from projects").all() as Array<Record<string, any>>;
      const pNameById = new Map<number, string>();
      for (const p of pRows) {
        const name = String(p.name);
        pNameById.set(Number(p.id), name);
        const rec = {
          name,
          namespace: String(p.namespace || ""),
          description: String(p.description || ""),
          language: String(p.language || ""),
          tags: JSON.parse(String(p.tags || "[]")),
          remotes: JSON.parse(String(p.remotes || "[]")),
          agents: JSON.parse(String(p.agents || "[]")),
          created: String(p.created || now()),
          updated: String(p.updated || now()),
        };
        atomicWrite(join(targetVault, "projects", name, "project.json"), `${JSON.stringify(rec, null, 2)}\n`);
        exported = true;
      }
      if (tables.has("plans")) {
        for (const l of db.query("select * from plans").all() as Array<Record<string, any>>) {
          const pname = pNameById.get(Number(l.project_id));
          if (!pname) continue;
          writePlanFile(
            pname,
            {
              id: Number(l.number),
              project: pname,
              project_name: pname,
              number: Number(l.number),
              title: String(l.title || ""),
              notes: String(l.notes || ""),
              state: l.state === "closed" ? "closed" : "open",
              created: String(l.created || now()),
              updated: String(l.updated || now()),
              total: 0,
              done: 0,
            },
            targetVault,
          );
          exported = true;
        }
      }
      if (tables.has("tasks")) {
        for (const t of db.query("select * from tasks").all() as Array<Record<string, any>>) {
          const pname = pNameById.get(Number(t.project_id));
          if (!pname) continue;
          writeTaskFile(
            pname,
            {
              id: Number(t.number),
              project: pname,
              project_name: pname,
              number: Number(t.number),
              plan: Number(t.plan_number || 0) || null,
              plan_number: Number(t.plan_number || 0) || null,
              plan_title: null,
              title: String(t.title || ""),
              notes: String(t.notes || ""),
              state: t.state === "doing" || t.state === "done" ? t.state : "todo",
              priority: Number(t.priority) === 0 || Number(t.priority) === 2 ? (Number(t.priority) as 0 | 2) : 1,
              due: String(t.due || ""),
              issue: Number(t.issue || 0) || 0,
              created: String(t.created || now()),
              updated: String(t.updated || now()),
              done_at: String(t.done_at || ""),
            },
            targetVault,
          );
          exported = true;
        }
      }
    }

    if (tables.has("bundles") && tables.has("bundle_files")) {
      const bRows = db.query("select id, kind, name from bundles").all() as Array<{ id: number; kind: string; name: string }>;
      for (const b of bRows) {
        if (!(b.kind in KINDS)) continue;
        const files = db
          .query("select path, mode, data from bundle_files where bundle_id = ?")
          .all(b.id) as Array<{ path: string; mode: number; data: Uint8Array }>;
        const dir = bundleDir(b.kind as BundleKind, b.name, targetVault);
        mkdirSync(dir, { recursive: true });
        for (const f of files) {
          atomicWrite(join(dir, cleanPath(f.path)), f.data, (Number(f.mode) & 0o111) !== 0 ? 0o755 : 0o644);
        }
        exported = true;
      }
    }
  } finally {
    db.close();
  }
  if (exported && targetVault === VAULT) vaultCommit("chore:migrate from sqlite");
  return exported;
}

// --- Seed & Initialize ---

function folderFiles(folder: string): Array<{ path: string; mode: number; data: string }> {
  const out: Array<{ path: string; mode: number; data: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        out.push({
          path: relative(folder, full).replace(/\\/g, "/"),
          mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
          data: readFileSync(full).toString("base64"),
        });
      }
    }
  };
  walk(folder);
  return out;
}

export function seed(kindRaw: string, source: string): string[] {
  if (!(kindRaw in KINDS)) throw new ValidationError(`unknown bundle kind: ${kindRaw}`);
  const kind = kindRaw as BundleKind;
  if (!source || !existsSync(source) || !statSync(source).isDirectory()) return [];
  const done = new Set<string>(JSON.parse(setting(`seeded_${kind}`) || "[]"));
  const made: string[] = [];
  for (const name of readdirSync(source).sort()) {
    const folder = join(source, name);
    if (name.startsWith(".") || done.has(name) || !statSync(folder).isDirectory()) continue;
    if (kind === "skill" && !existsSync(join(folder, "SKILL.md"))) continue;
    if (!bundleRow(kind, name)) {
      replaceBundle(kind, name, folderFiles(folder));
      made.push(name);
    }
    done.add(name);
  }
  setSetting(`seeded_${kind}`, JSON.stringify([...done].sort()));
  return made;
}

export function initialize(): void {
  if (VAULT_REMOTE && !existsSync(join(VAULT, ".git"))) {
    const clone = Bun.spawnSync(["git", "clone", "--quiet", "--", VAULT_REMOTE, VAULT], {
      env: vaultEnv(),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    if (clone.exitCode !== 0) {
      mkdirSync(VAULT, { recursive: true });
      vaultGit(["init", "-q"]);
      vaultGit(["remote", "add", "origin", VAULT_REMOTE]);
    }
  }
  const fresh = !existsSync(join(VAULT, "work-vault.toml"));
  ensureVaultDirs(VAULT);
  if (!existsSync(join(VAULT, ".git"))) {
    vaultGit(["init", "-q"]);
    vaultCommit("chore:init work vault");
  }
  if (fresh && existsSync(DATABASE)) {
    migrateSqliteToVault(DATABASE);
  }
  seedAgentPresets();
}

// --- API Router & HTTP Server ---

export async function apiRoute(
  method: string,
  parts: string[],
  query: Record<string, string>,
  data: Record<string, any>,
): Promise<[number, unknown]> {
  if (parts.length === 1 && parts[0] === "tasks" && method === "GET") {
    return [200, listTasks(null, { state: query.state || null })];
  }
  if (parts.length === 1 && parts[0] === "search" && method === "GET") {
    return [200, searchVault(query.q || "")];
  }
  const kind = parts[0] ? BY_PLURAL[parts[0]] : undefined;
  if (kind === "rule" && parts.length === 3 && parts[2] === "render" && method === "GET") {
    return [200, rulesRender(parts[1]!)];
  }
  if ((kind === "doc" || kind === "rule") && parts.length === 2) {
    ensureProjectBundle(kind, parts[1]!);
  }
  if (kind === "agent" && parts.length === 3 && parts[2] === "render" && method === "GET") {
    return [200, agentRender(parts[1]!)];
  }
  if (kind && parts.length === 1 && method === "GET") {
    return [
      200,
      bundlesAll(kind).map((b) => ({
        name: b.name,
        description: b.description,
        updated: b.updated,
        hash: b.hash,
        files: b.files,
      })),
    ];
  }
  if (kind && parts.length === 2) {
    if (method === "GET") return [200, bundleView(kind, parts[1]!, !query.meta)];
    if (method === "PUT") {
      if (!Array.isArray(data.files)) throw new ValidationError(`send the ${kind}'s files as a list`);
      const res = replaceBundle(kind, parts[1]!, data.files);
      return [200, { name: res.name, description: res.description, updated: res.updated, hash: res.hash }];
    }
    if (method === "DELETE") {
      needBundle(kind, parts[1]!);
      deleteBundle(kind, parts[1]!);
      return [200, { deleted: parts[1]! }];
    }
  }
  if (parts.length === 1 && parts[0] === "projects") {
    if (method === "GET") {
      let items: Array<Record<string, unknown>> = projects();
      if (query.summary) {
        const [info, openBy] = await Promise.all([summaries(items as ProjectRecord[]), Promise.resolve(openCounts())]);
        items = items.map((p) => ({
          ...p,
          ...(info[String(p.name)] ?? {}),
          ...(openBy[String(p.name)] ?? { todo: 0, doing: 0 }),
        }));
      }
      return [200, items];
    }
    if (method === "POST") return [200, saveProject(data)];
  }
  if (parts.length === 1 && parts[0] === "import") {
    const have = new Set(projects().map((p) => p.gitea).filter(Boolean));
    const repos = (await cached("gitea:all", giteaRepos)).filter((r: any) => !have.has(r.full_name));
    if (method === "GET") {
      return [200, repos.map((r: any) => ({ repo: r.full_name, description: r.description || "" }))];
    }
    if (method === "POST") {
      if (!Array.isArray(data.repos)) throw new ValidationError("send the repositories to import as a list");
      const before = new Set(projects().map((p) => p.name));
      await importFromGitea(data.repos.map(String));
      const imported = projects()
        .map((p) => p.name)
        .filter((n) => !before.has(n))
        .sort();
      return [200, { imported }];
    }
  }
  if (parts.length < 2 || parts[0] !== "projects") throw new LookupError("no such route");
  const pname = parts[1]!;
  const rest = parts.slice(2);
  if (!rest.length) {
    if (method === "PATCH" || method === "PUT") return [200, saveProject({ ...data, name: pname })];
    const p = needProject(pname);
    if (method === "GET") return [200, { ...p, ...(await projectSummary(p)), tasks: listTasks(pname), plans: listPlans(pname) }];
    if (method === "DELETE") {
      deleteProject(pname);
      return [200, { deleted: pname }];
    }
  }
  needProject(pname);
  if (rest.length === 1 && rest[0] === "repo" && method === "POST") {
    return [201, await createRepo(pname, String(data.owner || "").trim(), data.private !== undefined ? Boolean(data.private) : true)];
  }
  if (rest.length === 1 && rest[0] === "import-issues" && method === "POST") {
    const imported = await importIssues(pname);
    return [200, { imported: imported.map((t) => t.number) }];
  }
  if (rest.length === 1 && rest[0] === "tasks") {
    if (method === "GET") return [200, listTasks(pname, { plan: query.plan || null, state: query.state || null })];
    if (method === "POST") {
      const payload = "quick" in data ? quickText(String(data.quick), data) : data;
      return [201, await saveTask(pname, payload)];
    }
  }
  if (rest.length === 2 && rest[0] === "tasks" && /^\d+$/.test(rest[1]!)) {
    if (method === "GET") {
      const t = getTask(pname, rest[1]!);
      if (!t) throw new LookupError("no such task");
      return [200, t];
    }
    if (method === "PATCH" || method === "PUT") return [200, await saveTask(pname, data, rest[1]!)];
    if (method === "DELETE") {
      deleteTask(pname, rest[1]!);
      return [200, { deleted: Number.parseInt(rest[1]!, 10) }];
    }
  }
  if (rest.length === 1 && rest[0] === "plans") {
    if (method === "GET") return [200, listPlans(pname)];
    if (method === "POST") return [201, savePlan(pname, data)];
  }
  if (rest.length === 2 && rest[0] === "plans" && /^\d+$/.test(rest[1]!)) {
    if (method === "GET") {
      const l = getPlan(pname, rest[1]!);
      if (!l) throw new LookupError("no such plan");
      return [200, { ...l, tasks: listTasks(pname, { plan: rest[1]! }) }];
    }
    if (method === "PATCH" || method === "PUT") return [200, savePlan(pname, data, rest[1]!)];
    if (method === "DELETE") {
      deletePlan(pname, rest[1]!);
      return [200, { deleted: Number.parseInt(rest[1]!, 10) }];
    }
  }
  throw new LookupError("no such route");
}

function jsonReply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));

  if ((req.method === "GET" || req.method === "HEAD") && parts.length === 1 && parts[0] === "healthz") {
    return new Response(req.method === "HEAD" ? null : "ok", {
      status: 200,
      headers: { "content-type": "text/plain", "cache-control": "no-store" },
    });
  }

  if (req.method === "POST" && parts.length === 2 && parts[0] === "webhook" && parts[1] === "vault") {
    if (!WEBHOOK_SECRET) return new Response("webhook disabled", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
    const raw = Buffer.from(await req.arrayBuffer());
    const sig = req.headers.get("x-gitea-signature") || "";
    const want = createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
    const sigBuf = Buffer.from(sig, "utf8");
    const wantBuf = Buffer.from(want, "utf8");
    if (sigBuf.length !== wantBuf.length || !timingSafeEqual(sigBuf, wantBuf)) {
      return new Response("invalid signature", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
    }
    return jsonReply(200, { pulled: vaultPull() });
  }

  if (url.pathname.startsWith("/api/")) {
    const auth = req.headers.get("authorization") || "";
    const scope = auth.startsWith("Bearer ") ? checkToken(auth.slice(7).trim(), req.headers.get("x-work-machine") || "") : null;
    if (!scope) {
      return jsonReply(401, { error: "a token from the settings page is needed (this one is unknown or expired)" });
    }
    if (scope === "read" && req.method !== "GET") {
      return jsonReply(403, { error: "this token can only read" });
    }
    const query: Record<string, string> = {};
    for (const [k, v] of url.searchParams.entries()) query[k] = v;
    try {
      let data: Record<string, any> = {};
      if (req.method === "POST" || req.method === "PATCH" || req.method === "PUT") {
        const len = Number(req.headers.get("content-length") || 0);
        if (len > MAX_BODY) throw new ValidationError("a request is at most 64 MB");
        const raw = await req.text();
        if (raw.length > MAX_BODY) throw new ValidationError("a request is at most 64 MB");
        const parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new ValidationError("send a JSON object");
        }
        data = parsed;
      }
      const [status, result] = await apiRoute(req.method, parts.slice(1), query, data);
      return jsonReply(status, result);
    } catch (err) {
      if (err instanceof LookupError) return jsonReply(404, { error: err.message });
      if (err instanceof ValidationError || err instanceof SyntaxError || err instanceof TypeError) {
        return jsonReply(400, { error: err.message });
      }
      console.error(err);
      return jsonReply(500, { error: "internal server error" });
    }
  }

  return new Response("not found", { status: 404, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "export-vault" && args.length >= 3) {
    const ok = migrateSqliteToVault(args[1]!, args[2]!);
    console.log(ok ? "exported" : "nothing to export");
    process.exit(0);
  }
  initialize();
  if (args[0] === "seed") {
    const pairs = args.slice(1);
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const kind = pairs[i]!;
      const source = pairs[i + 1]!;
      const made = seed(kind, source);
      console.log(`${kind}: ${made.length} imported${made.length ? ` (${made.join(", ")})` : ""}`);
    }
    process.exit(0);
  }
  if (vaultHasRemote()) {
    setInterval(() => {
      try {
        vaultPull();
      } catch {}
    }, 60_000);
  }
  const idx = LISTEN.lastIndexOf(":");
  const hostname = idx === -1 ? "127.0.0.1" : LISTEN.slice(0, idx) || "127.0.0.1";
  const port = Number.parseInt(idx === -1 ? LISTEN : LISTEN.slice(idx + 1), 10) || 8098;
  Bun.serve({ hostname, port, fetch: handleRequest });
  console.log(`work api listening at http://${hostname}:${port}`);
}
