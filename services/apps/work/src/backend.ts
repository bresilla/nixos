import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { classifyCliError, CliError, runCommand, runJson, safeHttpUrl } from "../../../lib";
import type {
  BundleFile,
  BundleKind,
  BundleSummary,
  CliToken,
  ImportableRepo,
  PlanItem,
  ProjectBuildRun,
  ProjectGitInfo,
  ProjectRemote,
  ProjectSummary,
  SearchHit,
  TaskItem,
  TaskState,
  WorkServerStatus,
} from "./types";
import { GLOBAL_RULES, isValidBundlePath, isValidName, KINDS } from "./types";

export interface WorkBackend {
  listProjects(signal?: AbortSignal): Promise<ProjectSummary[]>;
  getProject(name: string, signal?: AbortSignal): Promise<ProjectSummary | null>;
  saveProject(
    data: Partial<ProjectSummary> & { name: string },
    signal?: AbortSignal,
  ): Promise<ProjectSummary>;
  deleteProject(name: string, signal?: AbortSignal): Promise<void>;
  listImportableRepos(signal?: AbortSignal): Promise<ImportableRepo[]>;
  importRepos(fullNames: string[], signal?: AbortSignal): Promise<string[]>;
  createGiteaRepo(project: string, owner: string, isPrivate: boolean, signal?: AbortSignal): Promise<void>;
  getProjectBuilds(project: string, signal?: AbortSignal): Promise<ProjectBuildRun[]>;
  getProjectGit(project: string, signal?: AbortSignal): Promise<ProjectGitInfo | null>;
  importIssues(project: string, signal?: AbortSignal): Promise<number>;

  listTasks(opts?: { project?: string; plan?: number; state?: TaskState | "all" }, signal?: AbortSignal): Promise<TaskItem[]>;
  getTask(project: string, num: number, signal?: AbortSignal): Promise<TaskItem>;
  addTask(project: string, text: string, defaults?: { plan?: number }, signal?: AbortSignal): Promise<TaskItem>;
  saveTask(
    project: string,
    num: number,
    fields: { title?: string; notes?: string; state?: TaskState; priority?: number; due?: string; plan?: string; issue?: string },
    signal?: AbortSignal,
  ): Promise<void>;
  deleteTask(project: string, num: number, signal?: AbortSignal): Promise<void>;

  listPlans(project: string, signal?: AbortSignal): Promise<PlanItem[]>;
  getPlan(project: string, num: number, signal?: AbortSignal): Promise<{ plan: PlanItem; tasks: TaskItem[] }>;
  addPlan(project: string, title: string, notes?: string, signal?: AbortSignal): Promise<PlanItem>;
  savePlan(project: string, num: number, fields: { title?: string; state?: "open" | "closed"; notes?: string }, signal?: AbortSignal): Promise<void>;
  deletePlan(project: string, num: number, signal?: AbortSignal): Promise<void>;

  listBundles(kind: BundleKind, signal?: AbortSignal): Promise<BundleSummary[]>;
  ensureProjectBundle(kind: "doc" | "rule", name: string, signal?: AbortSignal): Promise<void>;
  createBundle(kind: BundleKind, name: string, description: string, signal?: AbortSignal): Promise<BundleSummary>;
  renameBundle(kind: BundleKind, oldName: string, newName: string, signal?: AbortSignal): Promise<void>;
  deleteBundle(kind: BundleKind, name: string, signal?: AbortSignal): Promise<void>;
  listBundleFiles(kind: BundleKind, name: string, signal?: AbortSignal): Promise<BundleFile[]>;
  getBundleFile(kind: BundleKind, name: string, path: string, signal?: AbortSignal): Promise<BundleFile | null>;
  saveBundleFile(
    kind: BundleKind,
    name: string,
    path: string,
    data: Uint8Array,
    opts?: { exec?: boolean; rename?: string },
    signal?: AbortSignal,
  ): Promise<string>;
  deleteBundleFile(kind: BundleKind, name: string, path: string, signal?: AbortSignal): Promise<void>;
  importSkillFromGit(url: string, ref: string, subpath: string, customName: string, signal?: AbortSignal): Promise<string[]>;
  refreshSkill(name: string, signal?: AbortSignal): Promise<void>;

  search(query: string, signal?: AbortSignal): Promise<SearchHit[]>;
  listTokens(signal?: AbortSignal): Promise<CliToken[]>;
  createToken(name: string, scope: "full" | "read", days: number, signal?: AbortSignal): Promise<string>;
  revokeToken(id: number, signal?: AbortSignal): Promise<void>;
  getGiteaTokenLast4(signal?: AbortSignal): Promise<string | null>;
  setGiteaToken(token: string, signal?: AbortSignal): Promise<void>;
  serverStatus(signal?: AbortSignal): Promise<WorkServerStatus>;
}

const STARTERS: Record<BundleKind, (name: string, desc: string) => string> = {
  template: (name, desc) => `local work = require("work")\n\nwork.template("${name}", {\n  description = "${desc}",\n  language = "",\n  tags = { },\n})\n`,
  skill: (name, desc) => `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\nWhat this skill is for.\n`,
  doc: (name, desc) => `# ${name}\n\n${desc}\n`,
  agent: (name, desc) =>
    `---\nname: ${name}\ndescription: ${desc}\ntools:\n  allow: [read, grep, glob]\n  deny: [bash(rm *), bash(git push*)]\ndefault: ask\n---\n\nYou are ${name}.\n`,
  rule: (_name, desc) => `# Rules\n\n${desc}\n`,
};

const GIT_REF_RE = /^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$/;
const SKILL_SUBPATH_RE = /^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,255}$/;

function validateSkillGitArgs(url: string, ref: string, subpath: string, customName: string): {
  url: string;
  ref: string;
  subpath: string;
  customName: string;
} {
  const cleanUrl = url.trim();
  if (!cleanUrl || cleanUrl.startsWith("-") || /[\s\0]/.test(cleanUrl)) {
    throw new CliError("Invalid git repository URL", 400, "invalid_input");
  }
  const safe = safeHttpUrl(cleanUrl);
  if (!safe || !safe.startsWith("https://")) {
    throw new CliError("Git repository URL must use https://", 400, "invalid_input");
  }
  const cleanRef = ref.trim();
  if (cleanRef && (!GIT_REF_RE.test(cleanRef) || cleanRef.includes(".."))) {
    throw new CliError("Invalid git ref", 400, "invalid_input");
  }
  const cleanSubpath = subpath.trim().replace(/^\/+|\/+$/g, "");
  if (cleanSubpath && (!isValidBundlePath(cleanSubpath) || !SKILL_SUBPATH_RE.test(cleanSubpath) || cleanSubpath.includes(".."))) {
    throw new CliError("Invalid skill subpath", 400, "invalid_input");
  }
  const cleanName = customName.trim();
  if (cleanName && !isValidName(cleanName)) {
    throw new CliError("Invalid skill name", 400, "invalid_input");
  }
  return { url: cleanUrl, ref: cleanRef, subpath: cleanSubpath, customName: cleanName };
}

export function giteaKeyFromUrl(url: string): string | null {
  const m = url.match(/git\.bresilla\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

export function parseQuickTask(text: string): { title: string; priority: number; plan: number | null } {
  let priority = 1;
  let plan: number | null = null;
  const kept: string[] = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (!tok) continue;
    if (tok === "!high") priority = 2;
    else if (tok === "!low") priority = 0;
    else if (/^\+\d+$/.test(tok)) plan = Number(tok.slice(1));
    else kept.push(tok);
  }
  return { title: kept.join(" ").trim(), priority, plan };
}

export function normalizeProject(raw: Record<string, unknown>): ProjectSummary {
  const remotes: ProjectRemote[] = Array.isArray(raw.remotes)
    ? (raw.remotes as Record<string, unknown>[]).map((r) => ({ name: String(r.name ?? "origin"), url: String(r.url ?? "") }))
    : [];
  const gitea = raw.gitea != null ? String(raw.gitea) : remotes.map((r) => giteaKeyFromUrl(r.url)).find(Boolean) ?? null;
  return {
    name: String(raw.name ?? ""),
    namespace: String(raw.namespace ?? (gitea ? gitea.split("/")[0] : "")),
    language: String(raw.language ?? ""),
    description: String(raw.description ?? ""),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    remotes,
    agents: Array.isArray(raw.agents) ? raw.agents.map(String) : [],
    checkouts: (raw.checkouts && typeof raw.checkouts === "object" ? raw.checkouts : {}) as ProjectSummary["checkouts"],
    gitea,
    version: raw.version != null ? String(raw.version) : null,
    build: raw.build != null ? String(raw.build) : null,
    buildUrl: raw.build_url != null ? String(raw.build_url) : gitea ? `https://build.bresilla.com/-/repo/pull_based/${gitea}` : null,
    pushed: raw.pushed != null ? String(raw.pushed) : null,
    updated: String(raw.updated ?? new Date().toISOString()),
    issues: Number(raw.issues ?? 0),
    pulls: Number(raw.pulls ?? 0),
    todo: Number(raw.todo ?? 0),
    doing: Number(raw.doing ?? 0),
  };
}

export function normalizeTask(raw: Record<string, unknown>, fallbackProject = ""): TaskItem {
  const st = String(raw.state ?? "todo");
  const state: TaskState = st === "doing" || st === "done" ? st : "todo";
  const ts = String(raw.updated_at ?? raw.updated ?? new Date().toISOString());
  return {
    number: Number(raw.number ?? raw.id ?? 0),
    project: String(raw.project ?? raw.project_name ?? fallbackProject),
    title: String(raw.title ?? ""),
    state,
    priority: Number(raw.priority ?? 1),
    plan: raw.plan != null && raw.plan !== "" ? Number(raw.plan) : raw.plan_number != null ? Number(raw.plan_number) : null,
    planTitle: raw.plan_title != null ? String(raw.plan_title) : null,
    due: raw.due != null && raw.due !== "" ? String(raw.due) : null,
    notes: String(raw.notes ?? ""),
    issue: raw.issue != null && raw.issue !== "" ? Number(raw.issue) : null,
    created: String(raw.created ?? ts),
    updated: ts,
    doneAt: raw.done_at != null ? String(raw.done_at) : null,
  };
}

export function normalizePlan(raw: Record<string, unknown>, fallbackProject = ""): PlanItem {
  const closed = Boolean(raw.closed ?? raw.state === "closed");
  return {
    number: Number(raw.number ?? raw.id ?? 0),
    project: String(raw.project ?? fallbackProject),
    title: String(raw.title ?? ""),
    state: closed ? "closed" : "open",
    notes: String(raw.notes ?? ""),
    done: Number(raw.done ?? 0),
    total: Number(raw.total ?? 0),
    updated: String(raw.updated ?? new Date().toISOString()),
  };
}

/* Full stateful fixture backend matching every work.bresilla.com feature offline. */
export class FixtureWorkBackend implements WorkBackend {
  private projects: ProjectSummary[] = [];
  private tasks: TaskItem[] = [];
  private plans: PlanItem[] = [];
  private bundles = new Map<string, { kind: BundleKind; name: string; description: string; files: Map<string, BundleFile> }>();
  private tokens: CliToken[] = [
    { id: 1, name: "tron", scope: "full", created: "2026-11-20T10:00:00Z", used: "2026-12-07T08:00:00Z", machine: "tron", expires: null },
    { id: 2, name: "ci-reader", scope: "read", created: "2026-12-01T10:00:00Z", used: null, machine: null, expires: "2027-03-01T00:00:00Z" },
  ];
  private nextTokenId = 3;
  private giteaToken = "fixture-gitea-token-9f4a";
  private importable: ImportableRepo[] = [
    { fullName: "bresilla/eva", owner: "bresilla", name: "eva", description: "Wayland desktop shell", language: "Rust", htmlUrl: "https://git.bresilla.com/bresilla/eva" },
    { fullName: "termworks/oslo", owner: "termworks", name: "oslo", description: "Lua-extensible shell", language: "Rust", htmlUrl: "https://git.bresilla.com/termworks/oslo" },
  ];

  constructor(private readonly dir: string) {
    const readJson = (name: string) => {
      const f = join(dir, name);
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
    };
    this.projects = ((readJson("projects.json") as Record<string, unknown>[] | null) ?? []).map((p) => {
      const norm = normalizeProject(p);
      if (!norm.remotes.length && norm.gitea) {
        norm.remotes = [{ name: "origin", url: `https://git.bresilla.com/${norm.gitea}` }];
      }
      if (!Object.keys(norm.checkouts).length) {
        norm.checkouts = { tron: { path: `/home/bresilla/code/${norm.name}`, seen: "2026-12-07T08:00:00Z" } };
      }
      if (!norm.agents.length) norm.agents = ["reviewer"];
      return norm;
    });
    this.tasks = ((readJson("tasks.json") as Record<string, unknown>[] | null) ?? []).map((t) => normalizeTask(t));
    this.plans = ((readJson("plans.json") as Record<string, unknown>[] | null) ?? []).map((p) => normalizePlan(p));

    const enc = new TextEncoder();
    const docsRaw = (readJson("docs.json") as Record<string, Record<string, string>> | null) ?? {};
    for (const [proj, files] of Object.entries(docsRaw)) {
      const map = new Map<string, BundleFile>();
      for (const [p, content] of Object.entries(files)) {
        const data = enc.encode(content);
        map.set(p, { path: p, size: data.byteLength, mode: 0o644, updated: "2026-12-06T20:00:00Z", data });
      }
      this.bundles.set(`doc:${proj}`, { kind: "doc", name: proj, description: `Docs for ${proj}`, files: map });
    }

    const bundlesRaw = (readJson("bundles.json") as { kind: BundleKind; name: string; description: string; files: string[] }[] | null) ?? [];
    for (const b of bundlesRaw) {
      const map = new Map<string, BundleFile>();
      for (const fp of b.files) {
        const sample =
          fp === "AGENT.md"
            ? `---\nname: ${b.name}\ndescription: ${b.description}\nmodel: claude-sonnet\nskills: [doccleanup]\ntools:\n  allow: [read, grep, glob, bash(git diff *)]\n  ask: [write, edit]\n  deny: [bash(rm -rf *)]\ndefault: ask\n---\n\nYou are ${b.name}. Review carefully.\n`
            : fp === "SKILL.md"
              ? `---\nname: ${b.name}\ndescription: ${b.description}\n---\n\n# ${b.name}\n\n${b.description}\n`
              : `-- ${fp} in ${b.name}\n`;
        const data = enc.encode(sample);
        map.set(fp, { path: fp, size: data.byteLength, mode: 0o644, updated: "2026-12-06T20:00:00Z", data });
      }
      this.bundles.set(`${b.kind}:${b.name}`, { kind: b.kind, name: b.name, description: b.description, files: map });
    }

    const globalRulesData = enc.encode("# Global Rules\n\nFollow conventional commits and keep comments concise.\n");
    this.bundles.set(`rule:${GLOBAL_RULES}`, {
      kind: "rule",
      name: GLOBAL_RULES,
      description: "How agents work everywhere: say it once here.",
      files: new Map([["AGENTS.md", { path: "AGENTS.md", size: globalRulesData.byteLength, mode: 0o644, updated: "2026-12-06T20:00:00Z", data: globalRulesData }]]),
    });
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return this.projects.map((p) => {
      const todo = this.tasks.filter((t) => t.project === p.name && t.state === "todo").length;
      const doing = this.tasks.filter((t) => t.project === p.name && t.state === "doing").length;
      return { ...p, todo, doing, tags: [...p.tags], agents: [...p.agents], remotes: [...p.remotes] };
    });
  }

  async getProject(name: string): Promise<ProjectSummary | null> {
    const all = await this.listProjects();
    return all.find((p) => p.name === name) ?? null;
  }

  async saveProject(data: Partial<ProjectSummary> & { name: string }): Promise<ProjectSummary> {
    if (!isValidName(data.name)) throw new CliError("Invalid project name", 400, "invalid_input");
    const idx = this.projects.findIndex((p) => p.name === data.name);
    const prev = idx >= 0 ? this.projects[idx] : normalizeProject({ name: data.name });
    const remotes = data.remotes ?? prev.remotes;
    const gitea = remotes.map((r) => giteaKeyFromUrl(r.url)).find(Boolean) ?? prev.gitea;
    const next: ProjectSummary = {
      ...prev,
      ...data,
      remotes,
      gitea,
      updated: new Date().toISOString(),
    };
    if (idx >= 0) this.projects[idx] = next;
    else this.projects.push(next);
    return { ...next };
  }

  async deleteProject(name: string): Promise<void> {
    this.projects = this.projects.filter((p) => p.name !== name);
    this.tasks = this.tasks.filter((t) => t.project !== name);
    this.plans = this.plans.filter((p) => p.project !== name);
  }

  async listImportableRepos(): Promise<ImportableRepo[]> {
    const have = new Set(this.projects.map((p) => p.gitea).filter(Boolean));
    return this.importable.filter((r) => !have.has(r.fullName));
  }

  async importRepos(fullNames: string[]): Promise<string[]> {
    const imported: string[] = [];
    for (const full of fullNames) {
      const r = this.importable.find((x) => x.fullName === full);
      if (!r) continue;
      const name = this.projects.some((p) => p.name === r.name) ? r.fullName.replace("/", "-") : r.name;
      await this.saveProject({
        name,
        namespace: r.owner,
        description: r.description,
        language: r.language,
        remotes: [{ name: "origin", url: r.htmlUrl }],
      });
      imported.push(name);
    }
    return imported;
  }

  async createGiteaRepo(project: string, owner: string, _isPrivate: boolean): Promise<void> {
    const p = this.projects.find((x) => x.name === project);
    if (!p) throw new CliError(`Project not found: ${project}`, 404, "not_found");
    const key = `${owner || p.namespace || "bresilla"}/${p.name}`;
    p.gitea = key;
    p.remotes = [{ name: "origin", url: `https://git.bresilla.com/${key}` }, ...p.remotes];
  }

  async getProjectBuilds(project: string): Promise<ProjectBuildRun[]> {
    const p = this.projects.find((x) => x.name === project);
    if (!p?.gitea) return [];
    return [
      { id: "run-1", status: "succeeded", commit: "a0fc20017c", branch: "main", createdAt: "2026-12-06T22:14:00Z", error: null },
    ];
  }

  async getProjectGit(project: string): Promise<ProjectGitInfo | null> {
    const p = this.projects.find((x) => x.name === project);
    if (!p?.gitea) return null;
    const web = `https://git.bresilla.com/${p.gitea}`;
    return {
      branch: "main",
      commits: [{ sha: "a0fc20017cdd", message: "fix(hexe): scope float family binds", author: "bresilla", date: "2026-12-06T21:00:00Z", url: `${web}/commit/a0fc20017cdd` }],
      tags: [{ name: "v0.12.1" }],
      issues: [{ number: 12, title: "Auto-trigger worker probe on address change", updatedAt: "2026-12-06T18:00:00Z", url: `${web}/issues/12` }],
      pulls: [{ number: 4, title: "Migrate UI to Bun", updatedAt: "2026-12-07T08:00:00Z", url: `${web}/pulls/4` }],
    };
  }

  async importIssues(project: string): Promise<number> {
    const git = await this.getProjectGit(project);
    if (!git) return 0;
    let added = 0;
    for (const iss of git.issues) {
      if (this.tasks.some((t) => t.project === project && t.issue === iss.number)) continue;
      const t = await this.addTask(project, iss.title);
      t.issue = iss.number;
      const stored = this.tasks.find((x) => x.project === project && x.number === t.number);
      if (stored) stored.issue = iss.number;
      added++;
    }
    return added;
  }

  async listTasks(opts?: { project?: string; plan?: number; state?: TaskState | "all" }): Promise<TaskItem[]> {
    const planTitle = (proj: string, planNum: number | null) =>
      planNum === null ? null : this.plans.find((pl) => pl.project === proj && pl.number === planNum)?.title ?? null;
    return this.tasks
      .filter(
        (t) =>
          (!opts?.project || t.project === opts.project) &&
          (opts?.plan === undefined || t.plan === opts.plan) &&
          (!opts?.state || opts.state === "all" || t.state === opts.state),
      )
      .map((t) => ({ ...t, planTitle: planTitle(t.project, t.plan) }));
  }

  async getTask(project: string, num: number): Promise<TaskItem> {
    const all = await this.listTasks({ project, state: "all" });
    const found = all.find((t) => t.number === num);
    if (!found) throw new CliError(`Task not found: ${project}#${num}`, 404, "not_found");
    return found;
  }

  async addTask(project: string, text: string, defaults?: { plan?: number }): Promise<TaskItem> {
    if (!isValidName(project)) throw new CliError("Invalid project name", 400, "invalid_input");
    if (!this.projects.some((p) => p.name === project)) throw new CliError(`Project not found: ${project}`, 404, "not_found");
    const parsed = parseQuickTask(text);
    if (!parsed.title) throw new CliError("Task title is required", 400, "invalid_input");
    const next = Math.max(0, ...this.tasks.filter((t) => t.project === project).map((t) => t.number)) + 1;
    const nowIso = new Date().toISOString();
    const item: TaskItem = {
      number: next,
      project,
      title: parsed.title,
      state: "todo",
      priority: parsed.priority,
      plan: parsed.plan ?? defaults?.plan ?? null,
      planTitle: null,
      due: null,
      notes: "",
      issue: null,
      created: nowIso,
      updated: nowIso,
      doneAt: null,
    };
    this.tasks.unshift(item);
    return { ...item };
  }

  async saveTask(
    project: string,
    num: number,
    fields: { title?: string; notes?: string; state?: TaskState; priority?: number; due?: string; plan?: string; issue?: string },
  ): Promise<void> {
    const found = this.tasks.find((t) => t.project === project && t.number === num);
    if (!found) throw new CliError(`Task not found: ${project}#${num}`, 404, "not_found");
    if (fields.title !== undefined && fields.title.trim()) found.title = fields.title.trim();
    if (fields.notes !== undefined) found.notes = fields.notes;
    if (fields.state) {
      found.state = fields.state;
      found.doneAt = fields.state === "done" ? new Date().toISOString() : null;
    }
    if (fields.priority !== undefined && Number.isFinite(fields.priority)) found.priority = fields.priority;
    if (fields.due !== undefined) found.due = fields.due.trim() || null;
    if (fields.plan !== undefined) found.plan = fields.plan.trim() ? Number(fields.plan) : null;
    if (fields.issue !== undefined) found.issue = fields.issue.trim() ? Number(fields.issue) : null;
    found.updated = new Date().toISOString();
  }

  async deleteTask(project: string, num: number): Promise<void> {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => !(t.project === project && t.number === num));
    if (this.tasks.length === before) throw new CliError(`Task not found: ${project}#${num}`, 404, "not_found");
  }

  async listPlans(project: string): Promise<PlanItem[]> {
    return this.plans
      .filter((p) => p.project === project)
      .map((p) => {
        const linked = this.tasks.filter((t) => t.project === project && t.plan === p.number);
        return { ...p, total: linked.length, done: linked.filter((t) => t.state === "done").length };
      });
  }

  async getPlan(project: string, num: number): Promise<{ plan: PlanItem; tasks: TaskItem[] }> {
    const plans = await this.listPlans(project);
    const plan = plans.find((p) => p.number === num);
    if (!plan) throw new CliError(`Plan not found: ${project}#${num}`, 404, "not_found");
    const tasks = await this.listTasks({ project, plan: num, state: "all" });
    return { plan, tasks };
  }

  async addPlan(project: string, title: string, notes = ""): Promise<PlanItem> {
    if (!isValidName(project) || !title.trim()) throw new CliError("Project and title required", 400, "invalid_input");
    const next = Math.max(0, ...this.plans.filter((p) => p.project === project).map((p) => p.number)) + 1;
    const plan: PlanItem = { number: next, project, title: title.trim(), state: "open", notes, done: 0, total: 0, updated: new Date().toISOString() };
    this.plans.push(plan);
    return { ...plan };
  }

  async savePlan(project: string, num: number, fields: { title?: string; state?: "open" | "closed"; notes?: string }): Promise<void> {
    const plan = this.plans.find((p) => p.project === project && p.number === num);
    if (!plan) throw new CliError(`Plan not found: ${project}#${num}`, 404, "not_found");
    if (fields.title !== undefined && fields.title.trim()) plan.title = fields.title.trim();
    if (fields.state) plan.state = fields.state;
    if (fields.notes !== undefined) plan.notes = fields.notes;
    plan.updated = new Date().toISOString();
  }

  async deletePlan(project: string, num: number): Promise<void> {
    this.plans = this.plans.filter((p) => !(p.project === project && p.number === num));
    for (const t of this.tasks) {
      if (t.project === project && t.plan === num) t.plan = null;
    }
  }

  private bundleKey(kind: BundleKind, name: string) {
    return `${kind}:${name}`;
  }

  async listBundles(kind: BundleKind): Promise<BundleSummary[]> {
    const out: BundleSummary[] = [];
    for (const b of this.bundles.values()) {
      if (b.kind !== kind) continue;
      const files = [...b.files.values()];
      out.push({
        kind,
        name: b.name,
        description: b.description,
        filesCount: files.filter((f) => !f.path.endsWith(".keep")).length,
        size: files.reduce((a, f) => a + f.size, 0),
        updated: files[0]?.updated || new Date().toISOString(),
        hasOrigin: b.files.has(".work-origin.json"),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async ensureProjectBundle(kind: "doc" | "rule", name: string): Promise<void> {
    if (this.bundles.has(this.bundleKey(kind, name))) return;
    if (kind === "rule" && name === GLOBAL_RULES) {
      await this.createBundle("rule", GLOBAL_RULES, "How agents work everywhere: say it once here.");
      return;
    }
    const proj = this.projects.find((p) => p.name === name);
    if (proj) {
      await this.createBundle(kind, name, kind === "doc" ? proj.description : `How agents work in ${name}.`);
    }
  }

  async createBundle(kind: BundleKind, name: string, description: string): Promise<BundleSummary> {
    if (!isValidName(name)) throw new CliError(`Invalid ${kind} name`, 400, "invalid_input");
    const key = this.bundleKey(kind, name);
    if (this.bundles.has(key)) throw new CliError(`${kind} ${name} already exists`, 409, "invalid_input");
    const manifest = KINDS[kind].manifest;
    const data = new TextEncoder().encode(STARTERS[kind](name, description));
    const files = new Map<string, BundleFile>([
      [manifest, { path: manifest, size: data.byteLength, mode: 0o644, updated: new Date().toISOString(), data }],
    ]);
    this.bundles.set(key, { kind, name, description, files });
    return { kind, name, description, filesCount: 1, size: data.byteLength, updated: new Date().toISOString(), hasOrigin: false };
  }

  async renameBundle(kind: BundleKind, oldName: string, newName: string): Promise<void> {
    if (!isValidName(newName)) throw new CliError("Invalid name", 400, "invalid_input");
    const entry = this.bundles.get(this.bundleKey(kind, oldName));
    if (!entry) throw new CliError(`${kind} not found`, 404, "not_found");
    this.bundles.delete(this.bundleKey(kind, oldName));
    entry.name = newName;
    this.bundles.set(this.bundleKey(kind, newName), entry);
  }

  async deleteBundle(kind: BundleKind, name: string): Promise<void> {
    this.bundles.delete(this.bundleKey(kind, name));
  }

  async listBundleFiles(kind: BundleKind, name: string): Promise<BundleFile[]> {
    const entry = this.bundles.get(this.bundleKey(kind, name));
    if (!entry) throw new CliError(`${kind} not found: ${name}`, 404, "not_found");
    return [...entry.files.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async getBundleFile(kind: BundleKind, name: string, path: string): Promise<BundleFile | null> {
    if (!isValidBundlePath(path)) throw new CliError("Invalid file path", 400, "invalid_input");
    return this.bundles.get(this.bundleKey(kind, name))?.files.get(path) ?? null;
  }

  async saveBundleFile(
    kind: BundleKind,
    name: string,
    path: string,
    data: Uint8Array,
    opts?: { exec?: boolean; rename?: string },
  ): Promise<string> {
    if (!isValidBundlePath(path)) throw new CliError("Invalid file path", 400, "invalid_input");
    const entry = this.bundles.get(this.bundleKey(kind, name));
    if (!entry) throw new CliError(`${kind} not found: ${name}`, 404, "not_found");
    const target = opts?.rename && isValidBundlePath(opts.rename) ? opts.rename : path;
    if (target !== path) entry.files.delete(path);
    entry.files.set(target, {
      path: target,
      size: data.byteLength,
      mode: opts?.exec ? 0o755 : 0o644,
      updated: new Date().toISOString(),
      data,
    });
    return target;
  }

  async deleteBundleFile(kind: BundleKind, name: string, path: string): Promise<void> {
    const entry = this.bundles.get(this.bundleKey(kind, name));
    if (!entry) return;
    entry.files.delete(path);
    const prefix = path.endsWith("/") ? path : `${path}/`;
    for (const k of [...entry.files.keys()]) {
      if (k.startsWith(prefix)) entry.files.delete(k);
    }
  }

  async importSkillFromGit(url: string, ref: string, subpath: string, customName: string): Promise<string[]> {
    const clean = validateSkillGitArgs(url, ref, subpath, customName);
    const derived = clean.customName || clean.url.replace(/\/+$/, "").replace(/\.git$/, "").split("/").pop() || "imported-skill";
    if (!this.bundles.has(this.bundleKey("skill", derived))) {
      await this.createBundle("skill", derived, `Imported from ${clean.url}`);
    }
    const origin = new TextEncoder().encode(JSON.stringify({ url: clean.url }, null, 2));
    await this.saveBundleFile("skill", derived, ".work-origin.json", origin);
    return [derived];
  }

  async refreshSkill(name: string): Promise<void> {
    if (!isValidName(name)) throw new CliError("Invalid skill name", 400, "invalid_input");
  }

  async search(query: string): Promise<SearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const p of this.projects) {
      if (p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)) {
        hits.push({ kind: "project", project: p.name, title: p.name, href: `/p/${encodeURIComponent(p.name)}`, snippet: p.description });
      }
    }
    for (const t of this.tasks) {
      if (t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q)) {
        hits.push({ kind: "task", project: t.project, title: `${t.project} #${t.number} · ${t.title}`, href: `/p/${encodeURIComponent(t.project)}/t/${t.number}`, snippet: t.notes || t.state });
      }
    }
    for (const p of this.plans) {
      if (p.title.toLowerCase().includes(q) || p.notes.toLowerCase().includes(q)) {
        hits.push({ kind: "plan", project: p.project, title: `${p.project} plan #${p.number} · ${p.title}`, href: `/p/${encodeURIComponent(p.project)}/plans/${p.number}`, snippet: p.notes });
      }
    }
    for (const b of this.bundles.values()) {
      if (b.name.toLowerCase().includes(q) || b.description.toLowerCase().includes(q)) {
        const href = b.kind === "doc" || (b.kind === "rule" && b.name !== GLOBAL_RULES)
          ? `/p/${encodeURIComponent(b.name)}/${KINDS[b.kind].plural}`
          : `/${KINDS[b.kind].plural}/${encodeURIComponent(b.name)}`;
        hits.push({ kind: b.kind, project: null, title: b.name, href, snippet: b.description });
      }
    }
    return hits;
  }

  async listTokens(): Promise<CliToken[]> {
    return this.tokens.map((t) => ({ ...t }));
  }

  async createToken(name: string, scope: "full" | "read", days: number): Promise<string> {
    if (!name.trim()) throw new CliError("Token name required", 400, "invalid_input");
    const raw = `wk_${randomBytes(18).toString("hex")}`;
    const expires = days > 0 ? new Date(Date.now() + days * 86400_000).toISOString() : null;
    this.tokens.unshift({ id: this.nextTokenId++, name: name.trim(), scope, created: new Date().toISOString(), used: null, machine: null, expires });
    return raw;
  }

  async revokeToken(id: number): Promise<void> {
    this.tokens = this.tokens.filter((t) => t.id !== id);
  }

  async getGiteaTokenLast4(): Promise<string | null> {
    return this.giteaToken ? this.giteaToken.slice(-4) : null;
  }

  async setGiteaToken(token: string): Promise<void> {
    this.giteaToken = token.trim();
  }

  async serverStatus(): Promise<WorkServerStatus> {
    return {
      server: "https://work.bresilla.com",
      loggedIn: true,
      projects: this.projects.length,
      openTasks: this.tasks.filter((t) => t.state === "todo").length,
      doingTasks: this.tasks.filter((t) => t.state === "doing").length,
      templates: [...this.bundles.values()].filter((b) => b.kind === "template").length,
      skills: [...this.bundles.values()].filter((b) => b.kind === "skill").length,
      machine: "fixture",
    };
  }
}

export interface WorkCliOptions {
  bin: string;
  serverUrl?: string | null;
  token?: string | null;
  secretsFile?: string | null;
}

interface SecretsStore {
  settings: Record<string, string>;
  tokens: Array<{
    id: number;
    name: string;
    hash: string;
    created: string;
    used: string;
    scope: "full" | "read";
    expires: string;
    machine: string;
  }>;
  next_token_id: number;
}

/* Talks to the local work server API and pinned work CLI with env-scoped credentials. */
export class WorkCliBackend implements WorkBackend {
  constructor(private readonly opts: WorkCliOptions) {}

  private env(): Record<string, string> {
    const out: Record<string, string> = { ...(process.env as Record<string, string>) };
    if (this.opts.serverUrl) out.WORK_SERVER = this.opts.serverUrl;
    if (this.opts.token) out.WORK_TOKEN = this.opts.token;
    return out;
  }

  private async execText(args: string[], label: string, signal?: AbortSignal): Promise<string> {
    const res = await runCommand({ bin: this.opts.bin, args, env: this.env(), signal });
    if (res.timedOut) throw new CliError(`work ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr || res.stdout, `work ${label} failed`);
    return res.stdout;
  }

  private async api<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const base = (this.opts.serverUrl || "").replace(/\/+$/, "");
    if (!base) throw new CliError("WORK_SERVER is not configured", 503, "unavailable");
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-work-machine": "work-web",
    };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(`${base}/api${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (err) {
      throw new CliError(
        `Could not reach work server (${err instanceof Error ? err.message : "network error"})`,
        503,
        "unavailable",
      );
    }

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const msg =
        (parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : text.trim()) || `work API ${method} ${path} failed (${res.status})`;
      if (res.status === 401 || res.status === 403) throw new CliError(msg, res.status, "unauthorized");
      if (res.status === 404) throw new CliError(msg, 404, "not_found");
      if (res.status === 400) throw new CliError(msg, 400, "invalid_input");
      throw new CliError(msg, 502, "cli_error");
    }

    return parsed as T;
  }

  private readSecrets(): SecretsStore {
    const file = this.opts.secretsFile;
    if (!file || !existsSync(file)) return { settings: {}, tokens: [], next_token_id: 1 };
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<SecretsStore>;
      const tokens = Array.isArray(raw.tokens) ? raw.tokens : [];
      const nextId = typeof raw.next_token_id === "number" ? raw.next_token_id : Math.max(0, ...tokens.map((t) => t.id || 0)) + 1;
      return {
        settings: raw.settings && typeof raw.settings === "object" ? raw.settings : {},
        tokens,
        next_token_id: nextId,
      };
    } catch {
      return { settings: {}, tokens: [], next_token_id: 1 };
    }
  }

  private writeSecrets(store: SecretsStore): void {
    const file = this.opts.secretsFile;
    if (!file) throw new CliError("WORK_SECRETS is not configured", 503, "unavailable");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, file);
  }

  async listProjects(signal?: AbortSignal): Promise<ProjectSummary[]> {
    if (!this.opts.serverUrl) {
      const raw = await runJson<Record<string, unknown>[] | null>(
        { bin: this.opts.bin, args: ["server", "projects", "--json"], env: this.env(), signal },
        "work server projects",
      );
      return Array.isArray(raw) ? raw.map(normalizeProject) : [];
    }
    const raw = await this.api<Record<string, unknown>[]>("GET", "/projects?summary=1", undefined, signal);
    return Array.isArray(raw) ? raw.map(normalizeProject) : [];
  }

  async getProject(name: string, signal?: AbortSignal): Promise<ProjectSummary | null> {
    if (!isValidName(name)) return null;
    try {
      const raw = await this.api<Record<string, unknown>>("GET", `/projects/${encodeURIComponent(name)}`, undefined, signal);
      return normalizeProject(raw);
    } catch (err) {
      if (err instanceof CliError && err.statusCode === 404) return null;
      throw err;
    }
  }

  async saveProject(data: Partial<ProjectSummary> & { name: string }, signal?: AbortSignal): Promise<ProjectSummary> {
    const payload: Record<string, unknown> = { name: data.name };
    if (data.namespace !== undefined) payload.namespace = data.namespace;
    if (data.language !== undefined) payload.language = data.language;
    if (data.description !== undefined) payload.description = data.description;
    if (data.tags !== undefined) payload.tags = data.tags;
    if (data.remotes !== undefined) payload.remotes = data.remotes;
    if (data.agents !== undefined) payload.agents = data.agents;
    const raw = await this.api<Record<string, unknown>>("POST", "/projects", payload, signal);
    return normalizeProject(raw);
  }

  async deleteProject(name: string, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/projects/${encodeURIComponent(name)}`, undefined, signal);
  }

  async listImportableRepos(signal?: AbortSignal): Promise<ImportableRepo[]> {
    const raw = await this.api<{ repo: string; description?: string }[]>("GET", "/import", undefined, signal);
    return (Array.isArray(raw) ? raw : []).map((r) => {
      const [owner, name] = String(r.repo || "").split("/");
      return {
        fullName: r.repo,
        owner: owner || "",
        name: name || r.repo,
        description: r.description || "",
        language: "",
        htmlUrl: `https://git.bresilla.com/${r.repo}`,
      };
    });
  }

  async importRepos(fullNames: string[], signal?: AbortSignal): Promise<string[]> {
    if (!fullNames.length) return [];
    const res = await this.api<{ imported?: string[] }>("POST", "/import", { repos: fullNames }, signal);
    return Array.isArray(res?.imported) ? res.imported : fullNames;
  }

  async createGiteaRepo(project: string, owner: string, isPrivate: boolean, signal?: AbortSignal): Promise<void> {
    await this.api("POST", `/projects/${encodeURIComponent(project)}/repo`, { owner, private: isPrivate }, signal);
  }

  async getProjectBuilds(): Promise<ProjectBuildRun[]> {
    return [];
  }

  async getProjectGit(): Promise<ProjectGitInfo | null> {
    return null;
  }

  async importIssues(project: string, signal?: AbortSignal): Promise<number> {
    const res = await this.api<{ imported?: unknown[] }>("POST", `/projects/${encodeURIComponent(project)}/import-issues`, {}, signal);
    return Array.isArray(res?.imported) ? res.imported.length : 0;
  }

  async listTasks(opts?: { project?: string; plan?: number; state?: TaskState | "all" }, signal?: AbortSignal): Promise<TaskItem[]> {
    const params = new URLSearchParams();
    if (opts?.state && opts.state !== "all") params.set("state", opts.state);
    if (opts?.plan !== undefined) params.set("plan", String(opts.plan));
    const qs = params.toString() ? `?${params.toString()}` : "";
    let path: string;
    if (opts?.project) {
      if (!isValidName(opts.project)) throw new CliError("Invalid project name", 400, "invalid_input");
      path = `/projects/${encodeURIComponent(opts.project)}/tasks${qs}`;
    } else {
      path = `/tasks${qs}`;
    }
    const raw = await this.api<Record<string, unknown>[]>("GET", path, undefined, signal);
    return Array.isArray(raw) ? raw.map((t) => normalizeTask(t, opts?.project ?? "")) : [];
  }

  async getTask(project: string, num: number, signal?: AbortSignal): Promise<TaskItem> {
    const raw = await this.api<Record<string, unknown>>("GET", `/projects/${encodeURIComponent(project)}/tasks/${num}`, undefined, signal);
    return normalizeTask(raw, project);
  }

  async addTask(project: string, text: string, defaults?: { plan?: number }, signal?: AbortSignal): Promise<TaskItem> {
    const payload: Record<string, unknown> = { quick: text };
    if (defaults?.plan !== undefined) payload.plan = defaults.plan;
    const raw = await this.api<Record<string, unknown>>("POST", `/projects/${encodeURIComponent(project)}/tasks`, payload, signal);
    return normalizeTask(raw, project);
  }

  async saveTask(
    project: string,
    num: number,
    fields: { title?: string; notes?: string; state?: TaskState; priority?: number; due?: string; plan?: string; issue?: string },
    signal?: AbortSignal,
  ): Promise<void> {
    const payload: Record<string, unknown> = {};
    if (fields.title !== undefined && fields.title.trim()) payload.title = fields.title.trim();
    if (fields.notes !== undefined) payload.notes = fields.notes;
    if (fields.state !== undefined) payload.state = fields.state;
    if (fields.priority !== undefined) payload.priority = fields.priority;
    if (fields.due !== undefined) payload.due = fields.due;
    if (fields.plan !== undefined) payload.plan = fields.plan;
    if (fields.issue !== undefined) payload.issue = fields.issue;
    await this.api("PATCH", `/projects/${encodeURIComponent(project)}/tasks/${num}`, payload, signal);
  }

  async deleteTask(project: string, num: number, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/projects/${encodeURIComponent(project)}/tasks/${num}`, undefined, signal);
  }

  async listPlans(project: string, signal?: AbortSignal): Promise<PlanItem[]> {
    const raw = await this.api<Record<string, unknown>[]>("GET", `/projects/${encodeURIComponent(project)}/plans`, undefined, signal);
    return Array.isArray(raw) ? raw.map((p) => normalizePlan(p, project)) : [];
  }

  async getPlan(project: string, num: number, signal?: AbortSignal): Promise<{ plan: PlanItem; tasks: TaskItem[] }> {
    const raw = await this.api<Record<string, unknown>>("GET", `/projects/${encodeURIComponent(project)}/plans/${num}`, undefined, signal);
    const plan = normalizePlan((raw.plan as Record<string, unknown>) ?? raw, project);
    const tasks = Array.isArray(raw.tasks) ? (raw.tasks as Record<string, unknown>[]).map((t) => normalizeTask(t, project)) : [];
    return { plan, tasks };
  }

  async addPlan(project: string, title: string, notes = "", signal?: AbortSignal): Promise<PlanItem> {
    const raw = await this.api<Record<string, unknown>>(
      "POST",
      `/projects/${encodeURIComponent(project)}/plans`,
      { title: title.trim(), notes },
      signal,
    );
    return normalizePlan(raw, project);
  }

  async savePlan(
    project: string,
    num: number,
    fields: { title?: string; state?: "open" | "closed"; notes?: string },
    signal?: AbortSignal,
  ): Promise<void> {
    const payload: Record<string, unknown> = {};
    if (fields.title !== undefined && fields.title.trim()) payload.title = fields.title.trim();
    if (fields.state !== undefined) payload.state = fields.state;
    if (fields.notes !== undefined) payload.notes = fields.notes;
    await this.api("PATCH", `/projects/${encodeURIComponent(project)}/plans/${num}`, payload, signal);
  }

  async deletePlan(project: string, num: number, signal?: AbortSignal): Promise<void> {
    await this.api("DELETE", `/projects/${encodeURIComponent(project)}/plans/${num}`, undefined, signal);
  }

  async listBundles(kind: BundleKind, signal?: AbortSignal): Promise<BundleSummary[]> {
    const plural = KINDS[kind].plural;
    const raw = await this.api<Record<string, unknown>[]>("GET", `/${plural}`, undefined, signal);
    return (Array.isArray(raw) ? raw : []).map((b) => ({
      kind,
      name: String(b.name ?? ""),
      description: String(b.description ?? ""),
      filesCount: typeof b.files === "number" ? b.files : Array.isArray(b.files) ? b.files.length : 0,
      size: Number(b.size ?? 0),
      updated: String(b.updated ?? ""),
      hasOrigin: Boolean(b.origin || b.hasOrigin),
    }));
  }

  async ensureProjectBundle(kind: "doc" | "rule", name: string, signal?: AbortSignal): Promise<void> {
    const plural = KINDS[kind].plural;
    await this.api("GET", `/${plural}/${encodeURIComponent(name)}?meta=1`, undefined, signal);
  }

  async createBundle(kind: BundleKind, name: string, description: string, signal?: AbortSignal): Promise<BundleSummary> {
    if (kind === "doc" || kind === "rule") throw new CliError("Docs and rules belong to projects", 400, "invalid_input");
    if (!isValidName(name)) throw new CliError("Invalid name", 400, "invalid_input");
    const plural = KINDS[kind].plural;
    const manifest = KINDS[kind].manifest;
    const starter = STARTERS[kind](name, description);
    await this.api(
      "PUT",
      `/${plural}/${encodeURIComponent(name)}`,
      { files: [{ path: manifest, mode: 0o644, data: Buffer.from(starter, "utf8").toString("base64") }] },
      signal,
    );
    return { kind, name, description, filesCount: 1, size: Buffer.byteLength(starter), updated: new Date().toISOString(), hasOrigin: false };
  }

  async renameBundle(kind: BundleKind, oldName: string, newName: string, signal?: AbortSignal): Promise<void> {
    if (!isValidName(newName)) throw new CliError("Invalid name", 400, "invalid_input");
    const plural = KINDS[kind].plural;
    const files = await this.listBundleFiles(kind, oldName, signal);
    await this.api(
      "PUT",
      `/${plural}/${encodeURIComponent(newName)}`,
      { files: files.map((f) => ({ path: f.path, mode: f.mode, data: Buffer.from(f.data).toString("base64") })) },
      signal,
    );
    await this.api("DELETE", `/${plural}/${encodeURIComponent(oldName)}`, undefined, signal);
  }

  async deleteBundle(kind: BundleKind, name: string, signal?: AbortSignal): Promise<void> {
    if (kind === "doc" || kind === "rule") throw new CliError("Docs and rules belong to projects", 400, "invalid_input");
    const plural = KINDS[kind].plural;
    await this.api("DELETE", `/${plural}/${encodeURIComponent(name)}`, undefined, signal);
  }

  async listBundleFiles(kind: BundleKind, name: string, signal?: AbortSignal): Promise<BundleFile[]> {
    const plural = KINDS[kind].plural;
    const raw = await this.api<{ updated?: string; files?: { path: string; mode?: number; size?: number; data?: string }[] }>(
      "GET",
      `/${plural}/${encodeURIComponent(name)}`,
      undefined,
      signal,
    );
    const updated = String(raw?.updated ?? "");
    return (Array.isArray(raw?.files) ? raw.files : []).map((f) => {
      const data = f.data ? new Uint8Array(Buffer.from(f.data, "base64")) : new Uint8Array(0);
      return {
        path: String(f.path),
        size: typeof f.size === "number" ? f.size : data.byteLength,
        mode: typeof f.mode === "number" ? f.mode : 0o644,
        updated,
        data,
      };
    });
  }

  async getBundleFile(kind: BundleKind, name: string, path: string, signal?: AbortSignal): Promise<BundleFile | null> {
    if (!isValidBundlePath(path)) throw new CliError("Invalid file path", 400, "invalid_input");
    const files = await this.listBundleFiles(kind, name, signal);
    return files.find((f) => f.path === path) ?? null;
  }

  async saveBundleFile(
    kind: BundleKind,
    name: string,
    path: string,
    data: Uint8Array,
    opts: { exec?: boolean; rename?: string } = {},
    signal?: AbortSignal,
  ): Promise<string> {
    const target = opts.rename && opts.rename.trim() ? opts.rename.trim() : path;
    if (!isValidBundlePath(path) || !isValidBundlePath(target)) throw new CliError("Invalid file path", 400, "invalid_input");
    const plural = KINDS[kind].plural;
    let existing: BundleFile[] = [];
    try {
      existing = await this.listBundleFiles(kind, name, signal);
    } catch (err) {
      if (!(err instanceof CliError && err.statusCode === 404)) throw err;
    }
    const prev = existing.find((f) => f.path === path);
    const mode = opts.exec === undefined ? (prev?.mode ?? 0o644) : opts.exec ? 0o755 : 0o644;
    const next = existing.filter((f) => f.path !== path && f.path !== target);
    next.push({ path: target, size: data.byteLength, mode, updated: new Date().toISOString(), data });
    await this.api(
      "PUT",
      `/${plural}/${encodeURIComponent(name)}`,
      { files: next.map((f) => ({ path: f.path, mode: f.mode, data: Buffer.from(f.data).toString("base64") })) },
      signal,
    );
    return target;
  }

  async deleteBundleFile(kind: BundleKind, name: string, path: string, signal?: AbortSignal): Promise<void> {
    if (!isValidBundlePath(path)) throw new CliError("Invalid file path", 400, "invalid_input");
    const plural = KINDS[kind].plural;
    const existing = await this.listBundleFiles(kind, name, signal);
    const remaining = existing.filter((f) => f.path !== path);
    await this.api(
      "PUT",
      `/${plural}/${encodeURIComponent(name)}`,
      { files: remaining.map((f) => ({ path: f.path, mode: f.mode, data: Buffer.from(f.data).toString("base64") })) },
      signal,
    );
  }

  async importSkillFromGit(url: string, ref: string, subpath: string, customName: string, signal?: AbortSignal): Promise<string[]> {
    const clean = validateSkillGitArgs(url, ref, subpath, customName);
    const args = ["skill", "install", "--all", "--no-pull"];
    if (clean.ref) args.push("--ref", clean.ref);
    if (clean.subpath) args.push("--path", clean.subpath);
    if (clean.customName) args.push("--name", clean.customName);
    args.push("--", clean.url);
    await this.execText(args, "skill install", signal);
    return [clean.customName || clean.url];
  }

  async refreshSkill(name: string, signal?: AbortSignal): Promise<void> {
    if (!isValidName(name)) throw new CliError("Invalid skill name", 400, "invalid_input");
    await this.execText(["skill", "update", "--no-pull", "--", name], "skill update", signal);
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const q = query.trim();
    if (q.length < 2) return [];
    const raw = await this.api<{
      projects?: { name: string; namespace?: string; description?: string }[];
      tasks?: { project: string; number: number; title: string; state?: string }[];
      plans?: { project: string; number: number; title: string; state?: string }[];
      files?: { kind: BundleKind; name: string; path: string; snippet?: string }[];
    }>("GET", `/search?q=${encodeURIComponent(q)}`, undefined, signal);
    const hits: SearchHit[] = [];
    for (const p of raw?.projects ?? []) {
      hits.push({
        kind: "project",
        project: p.name,
        title: p.name,
        href: `/p/${encodeURIComponent(p.name)}`,
        snippet: p.description || p.namespace || "",
      });
    }
    for (const t of raw?.tasks ?? []) {
      hits.push({
        kind: "task",
        project: t.project,
        title: t.title,
        href: `/p/${encodeURIComponent(t.project)}/t/${t.number}`,
        snippet: `${t.project} #${t.number}${t.state ? ` · ${t.state}` : ""}`,
      });
    }
    for (const l of raw?.plans ?? []) {
      hits.push({
        kind: "plan",
        project: l.project,
        title: l.title,
        href: `/p/${encodeURIComponent(l.project)}/plans/${l.number}`,
        snippet: `${l.project} plan #${l.number}`,
      });
    }
    for (const f of raw?.files ?? []) {
      const plural = KINDS[f.kind]?.plural ?? `${f.kind}s`;
      const encPath = f.path.split("/").map(encodeURIComponent).join("/");
      const href =
        f.kind === "doc" || (f.kind === "rule" && f.name !== GLOBAL_RULES)
          ? `/p/${encodeURIComponent(f.name)}/${plural}/f/${encPath}`
          : `/${plural}/${encodeURIComponent(f.name)}/f/${encPath}`;
      hits.push({
        kind: f.kind,
        project: f.kind === "doc" || f.kind === "rule" ? f.name : null,
        title: `${f.name}/${f.path}`,
        href,
        snippet: f.snippet || "",
      });
    }
    return hits;
  }

  async listTokens(): Promise<CliToken[]> {
    const store = this.readSecrets();
    return store.tokens.map((t) => ({
      id: t.id,
      name: t.name,
      scope: t.scope === "read" ? "read" : "full",
      created: t.created || "",
      used: t.used || "",
      expires: t.expires || "",
      machine: t.machine || "",
    }));
  }

  async createToken(name: string, scope: "full" | "read", days: number): Promise<string> {
    const raw = `work_${randomBytes(32).toString("base64url")}`;
    const digest = createHash("sha256").update(raw, "utf8").digest("hex");
    const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const expires =
      days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z") : "";
    const store = this.readSecrets();
    const id = store.next_token_id;
    store.next_token_id = id + 1;
    store.tokens.push({
      id,
      name: name.trim() || "cli",
      hash: digest,
      created: now,
      used: "",
      scope,
      expires,
      machine: "",
    });
    this.writeSecrets(store);
    return raw;
  }

  async revokeToken(id: number): Promise<void> {
    const store = this.readSecrets();
    store.tokens = store.tokens.filter((t) => t.id !== id);
    this.writeSecrets(store);
  }

  async getGiteaTokenLast4(): Promise<string | null> {
    const tok = this.readSecrets().settings.gitea_token || "";
    return tok ? tok.slice(-4) : null;
  }

  async setGiteaToken(token: string): Promise<void> {
    const store = this.readSecrets();
    store.settings.gitea_token = token.trim();
    this.writeSecrets(store);
  }

  async serverStatus(signal?: AbortSignal): Promise<WorkServerStatus> {
    if (this.opts.bin) {
      try {
        const out = await this.execText(["server", "status"], "server status", signal);
        const pick = (label: string) => out.match(new RegExp(`^\\s*${label}\\s+(.+)$`, "m"))?.[1]?.trim() || "";
        const tasksLine = pick("tasks");
        return {
          server: pick("server") || this.opts.serverUrl || "https://work.bresilla.com",
          loggedIn: out.includes("logged in"),
          projects: Number(pick("projects") || 0),
          openTasks: Number(tasksLine.match(/(\d+)\s+open/)?.[1] || 0),
          doingTasks: Number(tasksLine.match(/(\d+)\s+doing/)?.[1] || 0),
          templates: Number(pick("templates") || 0),
          skills: Number(pick("skills") || 0),
          machine: pick("this machine") || null,
        };
      } catch {
        // Fall through to API-computed status if work CLI fails.
      }
    }
    const [projects, tasks, templates, skills] = await Promise.all([
      this.listProjects(signal),
      this.listTasks({ state: "all" }, signal),
      this.listBundles("template", signal),
      this.listBundles("skill", signal),
    ]);
    return {
      server: this.opts.serverUrl || "https://work.bresilla.com",
      loggedIn: Boolean(this.opts.token),
      projects: projects.length,
      openTasks: tasks.filter((t) => t.state === "todo").length,
      doingTasks: tasks.filter((t) => t.state === "doing").length,
      templates: templates.length,
      skills: skills.length,
      machine: "work-web",
    };
  }
}
