import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError, pipeCommand, runCommand, runJson, streamCommand } from "../../../lib";
import type {
  BuilderInput,
  BuilderSummary,
  BuildersState,
  BuildStatus,
  CapabilityRecord,
  DaemonHealth,
  EvalWarning,
  JobDetail,
  JobPublication,
  RepoRulesConfig,
  RepoSettingsPayload,
  RepoSummary,
  RunDetail,
  RunSummary,
  RunTrigger,
  SecretStatus,
  SystemAssignment,
} from "./types";
import { IDENTIFIER_RE, isActiveStatus, parseRepoNameFromUrl } from "./types";

export const SECRET_FIELDS: readonly [string, string][] = [
  ["bank-token", "bank token that may push to every cache"],
  ["pin-token", "pin token of cache.bresilla.com"],
];

const ALLOWED_SECRETS = new Set(SECRET_FIELDS.map(([name]) => name));

export interface BuildBackend {
  listRepos(signal?: AbortSignal): Promise<RepoSummary[]>;
  listRuns(opts?: { repo?: string; branch?: string }, signal?: AbortSignal): Promise<RunSummary[]>;
  showRun(id: string, signal?: AbortSignal): Promise<RunDetail>;
  readJobLog(jobId: string, tailLines?: number, signal?: AbortSignal): Promise<string>;
  streamJobLog(jobId: string, signal?: AbortSignal): ReadableStream<Uint8Array>;
  streamEvalLog(runId: string, signal?: AbortSignal): ReadableStream<Uint8Array>;
  addRepo(url: string, branch: string, intervalSec: number, signal?: AbortSignal): Promise<void>;
  removeRepo(repo: string, signal?: AbortSignal): Promise<void>;
  setRepoEnabled(repo: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  triggerRepo(repo: string, signal?: AbortSignal): Promise<{ runId: string; action: string }>;
  getRepoCaches(repo: string, signal?: AbortSignal): Promise<string[]>;
  setRepoCaches(repo: string, caches: string[], signal?: AbortSignal): Promise<void>;
  getRepoSettings(repo: string, signal?: AbortSignal): Promise<RepoSettingsPayload>;
  saveRepoSettings(repo: string, rules: RepoRulesConfig, signal?: AbortSignal): Promise<void>;
  restartRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string; alreadyInFlight: boolean }>;
  cancelRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string }>;
  setRunPriority(id: string, priority: number, signal?: AbortSignal): Promise<{ runId: string; priority: number }>;
  restartJob(jobId: string, signal?: AbortSignal): Promise<{ jobId: string; status: string }>;
  loadBuilders(signal?: AbortSignal): Promise<BuildersState>;
  saveBuilder(input: BuilderInput, signal?: AbortSignal): Promise<void>;
  removeBuilder(name: string, signal?: AbortSignal): Promise<void>;
  checkBuilder(name: string, signal?: AbortSignal): Promise<string>;
  fetchHostKey(name: string, signal?: AbortSignal): Promise<string>;
  inspectBuilder(name: string, signal?: AbortSignal): Promise<{ packageSystem: string | null }>;
  probeBuilder(name: string, system: string, emulatedOn?: string, signal?: AbortSignal): Promise<void>;
  setSystem(system: string, builderName: string, signal?: AbortSignal): Promise<void>;
  health(signal?: AbortSignal): Promise<DaemonHealth>;
  listSecrets(): SecretStatus[];
  saveSecrets(values: Record<string, string>): number;
  withActor?(user: string): BuildBackend;
}

export function toIso(raw: unknown): string | null {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return new Date(raw > 1e11 ? raw : raw * 1000).toISOString();
  }
  const text = String(raw);
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return new Date(n > 1e11 ? n : n * 1000).toISOString();
  }
  return text;
}

export function normalizeStatus(raw: unknown): BuildStatus {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  switch (value) {
    case "queued":
    case "evaluating":
    case "building":
    case "running":
    case "publishing":
    case "succeeded":
    case "cached":
    case "failed":
    case "cancelled":
    case "skipped":
      return value;
    case "pending":
      return "queued";
    case "uploading":
      return "publishing";
    case "canceled":
      return "cancelled";
    default:
      return "skipped";
  }
}

export function normalizeRepo(raw: Record<string, unknown>): RepoSummary {
  const owner = String(raw.owner ?? "unknown");
  const name = String(raw.name ?? "repo");
  return {
    id: String(raw.id ?? ""),
    forge: String(raw.forge ?? "pull_based"),
    owner,
    name,
    fullName: `${owner}/${name}`,
    url: String(raw.url ?? ""),
    defaultBranch: String(raw.default_branch ?? raw.defaultBranch ?? "main"),
    enabled: Boolean(raw.enabled ?? true),
    private: Boolean(raw.private ?? false),
    pollInterval: Number(raw.poll_interval ?? raw.pollInterval ?? 60),
    createdAt: toIso(raw.created_at ?? raw.createdAt) ?? "",
  };
}

function normalizeTrigger(raw: unknown): RunTrigger | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  return {
    kind: String(obj.kind ?? "branch"),
    manual: Boolean(obj.manual ?? false),
    tag: obj.tag != null ? String(obj.tag) : null,
    source: obj.source != null ? String(obj.source) : null,
  };
}

export function normalizeRun(raw: Record<string, unknown>, repoNames?: Map<string, string>): RunSummary {
  const repoId = String(raw.repo_id ?? raw.repoId ?? "");
  const fallback = raw.repo ? String(raw.repo) : repoId || "unknown/repo";
  const trigger = normalizeTrigger(raw.trigger);
  const baseBranch = String(raw.branch ?? "main");
  const branch = trigger?.tag ? `${baseBranch} · tag ${trigger.tag}` : baseBranch;
  return {
    id: String(raw.id ?? ""),
    number: typeof raw.number === "number" ? raw.number : null,
    repoId,
    repo: (repoId && repoNames?.get(repoId)) || fallback,
    branch,
    commit: String(raw.commit ?? raw.commit_sha ?? ""),
    prNumber: typeof raw.pr_number === "number" ? raw.pr_number : null,
    status: normalizeStatus(raw.status),
    priority: typeof raw.priority === "number" && Number.isFinite(raw.priority) ? Math.trunc(raw.priority) : 0,
    createdAt: toIso(raw.created_at ?? raw.createdAt) ?? "",
    startedAt: toIso(raw.started_at ?? raw.startedAt),
    finishedAt: toIso(raw.finished_at ?? raw.finishedAt),
    evalLogId: raw.eval_log_id != null ? String(raw.eval_log_id) : null,
    error: raw.error != null ? String(raw.error) : null,
    trigger,
    config: raw.config && typeof raw.config === "object" ? (raw.config as Record<string, unknown>) : {},
  };
}

function normalizePub(raw: Record<string, unknown>): JobPublication {
  return {
    id: String(raw.id ?? ""),
    targetCache: String(raw.target_cache ?? raw.targetCache ?? ""),
    pinName: raw.pin_name != null ? String(raw.pin_name) : null,
    status: String(raw.status ?? ""),
    attempts: Number(raw.attempts ?? 0),
    lastError: raw.last_error != null ? String(raw.last_error) : null,
    nextAttemptAt: toIso(raw.next_attempt_at ?? raw.nextAttemptAt),
  };
}

export function normalizeJob(raw: Record<string, unknown>): JobDetail {
  const publications = Array.isArray(raw.publications)
    ? (raw.publications as Record<string, unknown>[]).map(normalizePub)
    : [];
  const rawStatus = normalizeStatus(raw.status);
  const cached = rawStatus === "cached" || raw.cache_status === "cached";
  const status: BuildStatus = rawStatus === "cached" ? "succeeded" : rawStatus;
  const warnings: EvalWarning[] = Array.isArray(raw.warnings)
    ? raw.warnings.map((w) =>
        typeof w === "object" && w
          ? {
              level: String((w as Record<string, unknown>).level ?? "warning"),
              message: String((w as Record<string, unknown>).message ?? ""),
              count: Number((w as Record<string, unknown>).count ?? 1),
            }
          : { level: "warning", message: String(w), count: 1 },
      )
    : [];
  return {
    id: String(raw.id ?? ""),
    runId: String(raw.run_id ?? raw.runId ?? ""),
    attr: String(raw.attr ?? raw.name ?? ""),
    sourceAttr: raw.source_attr != null ? String(raw.source_attr) : null,
    recipe: raw.recipe != null ? String(raw.recipe) : null,
    system: String(raw.system ?? ""),
    status,
    cached,
    builder: raw.builder != null ? String(raw.builder) : null,
    drvPath: raw.drv_path != null ? String(raw.drv_path) : null,
    outputs: Array.isArray(raw.outputs) ? raw.outputs.map(String) : [],
    publications,
    pin: publications.find((p) => p.pinName)?.pinName ?? null,
    startedAt: toIso(raw.started_at ?? raw.startedAt),
    finishedAt: toIso(raw.finished_at ?? raw.finishedAt),
    attempts: Number(raw.attempts ?? 1),
    logId: raw.log_id != null ? String(raw.log_id) : null,
    error: raw.error != null ? String(raw.error) : null,
    warnings,
  };
}

export function parseRunShow(raw: unknown, repoNames?: Map<string, string>): RunDetail {
  if (!raw || typeof raw !== "object") {
    throw new CliError("Unexpected empty response from muros run show", 502, "cli_error");
  }
  const obj = raw as Record<string, unknown>;
  const runObj = obj.run && typeof obj.run === "object" ? (obj.run as Record<string, unknown>) : obj;
  const jobsRaw = Array.isArray(obj.jobs) ? (obj.jobs as Record<string, unknown>[]) : [];
  const run = normalizeRun(runObj, repoNames);
  const jobs = jobsRaw.map(normalizeJob);

  const grouped = new Map<string, EvalWarning>();
  for (const job of jobs) {
    for (const w of job.warnings) {
      const key = `${w.level}\0${w.message}`;
      const existing = grouped.get(key);
      if (existing) existing.count += w.count;
      else grouped.set(key, { ...w });
    }
  }
  return { ...run, jobs, evalWarnings: [...grouped.values()] };
}

export function normalizeBuilder(raw: Record<string, unknown>): BuilderSummary {
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    address: String(raw.address ?? ""),
    user: String(raw.user ?? "cast-worker"),
    jobs: Number(raw.jobs ?? 4),
    speed: Number(raw.speed ?? 1),
    features: Array.isArray(raw.features) ? raw.features.map(String) : [],
    systems: Array.isArray(raw.systems) ? raw.systems.map(String) : [],
    enabled: Boolean(raw.enabled ?? false),
    hostKey: String(raw.host_key ?? raw.hostKey ?? ""),
    lastCheck: toIso(raw.last_check ?? raw.lastCheck),
    lastError: raw.last_error != null ? String(raw.last_error) : null,
  };
}

export function normalizeSystem(raw: Record<string, unknown>): SystemAssignment {
  return {
    id: String(raw.id ?? ""),
    system: String(raw.system ?? ""),
    builderName: String(raw.builder_name ?? raw.builderName ?? ""),
  };
}

function normalizeCapability(raw: Record<string, unknown>): CapabilityRecord {
  return {
    system: String(raw.system ?? ""),
    status: String(raw.status ?? "unknown"),
    ready: Boolean(raw.ready ?? false),
    current: Boolean(raw.current ?? false),
    error: raw.error != null ? String(raw.error) : null,
  };
}

function tailText(text: string, lines: number): string {
  const parts = text.split("\n");
  return parts.length > lines ? parts.slice(-lines).join("\n") : text;
}

function defaultRulesConfig(defaultBranch: string, raw?: Record<string, unknown>): RepoRulesConfig {
  const tr = (raw?.trigger && typeof raw.trigger === "object" ? raw.trigger : {}) as Record<string, unknown>;
  const ca = (raw?.cache && typeof raw.cache === "object" ? raw.cache : {}) as Record<string, unknown>;
  const list = (v: unknown, fallback: string[] = []) => (Array.isArray(v) ? v.map(String) : fallback);
  const modeRaw = String(tr.mode ?? "push");
  const mode =
    modeRaw === "tag" || modeRaw === "push_or_tag" || modeRaw === "manual" ? modeRaw : "push";
  const rawRules = ca.rules;
  const rules: [string, string][] = Array.isArray(rawRules)
    ? rawRules
        .filter((r): r is [unknown, unknown] => Array.isArray(r) && r.length >= 2)
        .map(([a, b]) => [String(a), String(b)])
    : rawRules && typeof rawRules === "object"
      ? Object.entries(rawRules as Record<string, unknown>).map(([k, v]) => [k, String(v)])
      : [];
  return {
    trigger: {
      mode,
      manual: tr.manual !== false,
      branches: list(tr.branches, list(raw?.branches, [defaultBranch])),
      branches_ignore: list(tr.branches_ignore),
      tags: list(tr.tags, ["v*"]),
      tags_ignore: list(tr.tags_ignore),
      paths: list(tr.paths),
      paths_ignore: list(tr.paths_ignore),
    },
    flake_dir: String(raw?.flake_dir ?? "."),
    attribute: String(raw?.attribute ?? "checks"),
    lock_file: String(raw?.lock_file ?? "flake.lock"),
    cache: {
      default: ca.default != null && String(ca.default).trim() ? String(ca.default) : null,
      pin: Boolean(ca.pin ?? false),
      pin_name: String(ca.pin_name ?? "{name}-{system}"),
      no_pin: list(ca.no_pin),
      rules,
    },
  };
}

/* Fixture-backed backend for offline local development and parity tests. */
export class FixtureBuildBackend implements BuildBackend {
  private repos: RepoSummary[] = [];
  private runs: RunSummary[] = [];
  private runDetails = new Map<string, RunDetail>();
  private builders: BuilderSummary[] = [];
  private systems: SystemAssignment[] = [];
  private caches = new Map<string, string[]>();
  private repoSettings = new Map<string, RepoRulesConfig>();
  private secrets = new Map<string, string>([
    ["bank-token", "fixture-bank-token"],
    ["pin-token", "fixture-pin-token"],
  ]);

  constructor(private readonly dir: string) {
    this.loadFixtures();
  }

  private readJson(name: string): unknown {
    const file = join(this.dir, name);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }

  private loadFixtures(): void {
    const reposRaw = (this.readJson("repos.json") as Record<string, unknown>[] | null) ?? [];
    this.repos = reposRaw.map(normalizeRepo);
    const repoNames = new Map(this.repos.map((r) => [r.id, r.fullName]));

    const runsRaw = (this.readJson("runs.json") as Record<string, unknown>[] | null) ?? [];
    this.runs = runsRaw.map((r) => normalizeRun(r, repoNames));

    for (const run of this.runs) {
      const detailRaw = this.readJson(`run-${run.id}.json`);
      if (detailRaw) this.runDetails.set(run.id, parseRunShow(detailRaw, repoNames));
    }

    const buildersRaw = (this.readJson("builders.json") as Record<string, unknown>[] | null) ?? [];
    this.builders = buildersRaw.map(normalizeBuilder);
    const systemsRaw = (this.readJson("systems.json") as Record<string, unknown>[] | null) ?? [];
    this.systems = systemsRaw.map(normalizeSystem);
  }

  async listRepos(): Promise<RepoSummary[]> {
    return this.repos.map((r) => ({ ...r }));
  }

  async listRuns(opts?: { repo?: string; branch?: string }): Promise<RunSummary[]> {
    let out = this.runs.map((r) => ({ ...r }));
    if (opts?.repo) out = out.filter((r) => r.repo === opts.repo);
    if (opts?.branch) out = out.filter((r) => r.branch.startsWith(opts.branch!));
    return out;
  }

  async showRun(id: string): Promise<RunDetail> {
    if (!IDENTIFIER_RE.test(id)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    const found = this.runDetails.get(id);
    if (!found) throw new CliError(`Run not found: ${id}`, 404, "not_found");
    return { ...found, jobs: found.jobs.map((j) => ({ ...j })) };
  }

  async readJobLog(jobId: string, tailLines = 2000): Promise<string> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    const file = join(this.dir, `job-${jobId}.log`);
    if (!existsSync(file)) throw new CliError(`Log not found for job: ${jobId}`, 404, "not_found");
    return tailText(readFileSync(file, "utf8"), tailLines);
  }

  private streamFile(file: string, missing: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!existsSync(file)) throw new CliError(missing, 404, "not_found");
    const lines = readFileSync(file, "utf8").split("\n");
    const enc = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < lines.length; i++) {
          if (signal?.aborted) break;
          controller.enqueue(enc.encode(lines[i] + (i < lines.length - 1 ? "\n" : "")));
        }
        controller.close();
      },
    });
  }

  streamJobLog(jobId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    return this.streamFile(join(this.dir, `job-${jobId}.log`), `Log not found for job: ${jobId}`, signal);
  }

  streamEvalLog(runId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(runId)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    return this.streamFile(join(this.dir, `eval-${runId}.log`), `Eval log not found for run: ${runId}`, signal);
  }

  async addRepo(url: string, branch: string, intervalSec: number): Promise<void> {
    const fullName = parseRepoNameFromUrl(url);
    if (!fullName) throw new CliError("Invalid repository URL", 400, "invalid_input");
    if (this.repos.some((r) => r.fullName === fullName)) throw new CliError(`${fullName} is already there`, 409, "invalid_input");
    const [owner, name] = fullName.split("/");
    this.repos.push({
      id: `fixture-${owner}-${name}`,
      forge: "pull_based",
      owner,
      name,
      fullName,
      url,
      defaultBranch: branch,
      enabled: true,
      private: false,
      pollInterval: intervalSec,
      createdAt: new Date().toISOString(),
    });
  }

  async removeRepo(repo: string): Promise<void> {
    this.repos = this.repos.filter((r) => r.fullName !== repo);
  }

  async setRepoEnabled(repo: string, enabled: boolean): Promise<void> {
    const found = this.repos.find((r) => r.fullName === repo);
    if (!found) throw new CliError(`Repository not found: ${repo}`, 404, "not_found");
    found.enabled = enabled;
  }

  async triggerRepo(repo: string): Promise<{ runId: string; action: string }> {
    const found = this.repos.find((r) => r.fullName === repo);
    if (!found) throw new CliError(`Repository not found: ${repo}`, 404, "not_found");
    const existing = this.runs.find((r) => r.repo === repo && isActiveStatus(r.status));
    if (existing) return { runId: existing.id, action: "active" };
    const id = `fixture-run-${Date.now()}`;
    const run: RunSummary = {
      id,
      number: null,
      repoId: found.id,
      repo,
      branch: found.defaultBranch,
      commit: "0000000000",
      prNumber: null,
      status: "queued",
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      evalLogId: null,
      error: null,
      trigger: { kind: "branch", manual: true, tag: null, source: "ui" },
      config: {},
    };
    this.runs.unshift(run);
    this.runDetails.set(id, { ...run, jobs: [], evalWarnings: [] });
    return { runId: id, action: "started" };
  }

  async getRepoCaches(repo: string): Promise<string[]> {
    return this.caches.get(repo) ?? [];
  }

  async setRepoCaches(repo: string, caches: string[]): Promise<void> {
    if (caches.length) this.caches.set(repo, caches);
    else this.caches.delete(repo);
  }

  async getRepoSettings(repo: string): Promise<RepoSettingsPayload> {
    const found = this.repos.find((r) => r.fullName === repo);
    if (!found) throw new CliError(`Repository not found: ${repo}`, 404, "not_found");
    const latest = this.runs.find((r) => r.repo === repo);
    const saved = this.repoSettings.get(repo);
    const config = saved ?? defaultRulesConfig(found.defaultBranch, latest?.config);
    const hasFile = (latest?.trigger?.source === ".cast.lua" || latest?.trigger?.source === ".muros.lua") && !saved;
    return {
      defaultBranch: found.defaultBranch,
      source: hasFile ? ".cast.lua" : saved ? "ui" : "defaults",
      decision: hasFile ? "Loaded .cast.lua from default branch" : "Using UI fallback rules",
      error: null,
      config,
      effective: (latest?.config && Object.keys(latest.config).length ? latest.config : config) as Record<string, unknown>,
    };
  }

  async saveRepoSettings(repo: string, rules: RepoRulesConfig): Promise<void> {
    if (!this.repos.some((r) => r.fullName === repo)) throw new CliError(`Repository not found: ${repo}`, 404, "not_found");
    this.repoSettings.set(repo, rules);
  }

  async restartRun(id: string): Promise<{ runId: string; status: string; alreadyInFlight: boolean }> {
    const detail = await this.showRun(id);
    if (isActiveStatus(detail.status)) {
      return { runId: detail.id, status: detail.status, alreadyInFlight: true };
    }
    const run = this.runs.find((r) => r.id === id);
    if (run) run.status = "queued";
    const stored = this.runDetails.get(id);
    if (stored) stored.status = "queued";
    return { runId: id, status: "queued", alreadyInFlight: false };
  }

  async cancelRun(id: string): Promise<{ runId: string; status: string }> {
    await this.showRun(id);
    const run = this.runs.find((r) => r.id === id);
    if (run) run.status = "cancelled";
    const stored = this.runDetails.get(id);
    if (stored) stored.status = "cancelled";
    return { runId: id, status: "cancelled" };
  }

  async setRunPriority(id: string, priority: number): Promise<{ runId: string; priority: number }> {
    await this.showRun(id);
    const run = this.runs.find((r) => r.id === id);
    if (run) run.priority = priority;
    const stored = this.runDetails.get(id);
    if (stored) stored.priority = priority;
    return { runId: id, priority };
  }

  async restartJob(jobId: string): Promise<{ jobId: string; status: string }> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    for (const detail of this.runDetails.values()) {
      const job = detail.jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = "queued";
        return { jobId, status: "queued" };
      }
    }
    throw new CliError(`Job not found: ${jobId}`, 404, "not_found");
  }

  async loadBuilders(): Promise<BuildersState> {
    const capabilities: Record<string, Record<string, CapabilityRecord>> = {};
    for (const b of this.builders) {
      capabilities[b.name] = {};
      for (const sys of b.systems) {
        capabilities[b.name][sys] = {
          system: sys,
          status: "succeeded",
          ready: Boolean(b.enabled && b.hostKey),
          current: true,
          error: null,
        };
      }
    }
    return {
      builders: this.builders.map((b) => ({ ...b })),
      systems: this.systems.map((s) => ({ ...s })),
      capabilities,
    };
  }

  async saveBuilder(input: BuilderInput): Promise<void> {
    const idx = this.builders.findIndex((b) => b.name === input.name);
    const record: BuilderSummary = {
      id: idx >= 0 ? this.builders[idx].id : `fixture-builder-${input.name}`,
      ...input,
      lastCheck: null,
      lastError: null,
    };
    if (idx >= 0) this.builders[idx] = record;
    else this.builders.push(record);
  }

  async removeBuilder(name: string): Promise<void> {
    this.builders = this.builders.filter((b) => b.name !== name);
    this.systems = this.systems.filter((s) => s.builderName !== name);
  }

  async checkBuilder(name: string): Promise<string> {
    const b = this.builders.find((m) => m.name === name);
    if (!b) throw new CliError(`Builder not found: ${name}`, 404, "not_found");
    return "reachable";
  }

  async fetchHostKey(name: string): Promise<string> {
    const b = this.builders.find((m) => m.name === name);
    if (!b) throw new CliError(`Builder not found: ${name}`, 404, "not_found");
    const key = b.hostKey || "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureHostKeyPlaceholder00000000000000";
    b.hostKey = key;
    return key;
  }

  async inspectBuilder(name: string): Promise<{ packageSystem: string | null }> {
    const b = this.builders.find((m) => m.name === name);
    return { packageSystem: b?.systems[0] ?? "x86_64-linux" };
  }

  async probeBuilder(_name: string, _system: string): Promise<void> {
    // No-op in fixture mode.
  }

  async setSystem(system: string, builderName: string): Promise<void> {
    const idx = this.systems.findIndex((s) => s.system === system);
    if (!builderName) {
      if (idx >= 0) this.systems.splice(idx, 1);
      return;
    }
    if (idx >= 0) this.systems[idx].builderName = builderName;
    else this.systems.push({ id: `fixture-sys-${system}`, system, builderName });
  }

  async health(): Promise<DaemonHealth> {
    return { status: "ok", version: "0.1.2-fixture" };
  }

  listSecrets(): SecretStatus[] {
    return SECRET_FIELDS.map(([name, label]) => ({
      name,
      label,
      saved: Boolean(this.secrets.get(name)),
    }));
  }

  saveSecrets(values: Record<string, string>): number {
    let count = 0;
    for (const [k, v] of Object.entries(values)) {
      if (!ALLOWED_SECRETS.has(k)) throw new CliError(`Unknown secret field: ${k}`, 400, "invalid_input");
      if (v) {
        this.secrets.set(k, v);
        count++;
      }
    }
    return count;
  }
}

export interface MurosCliOptions {
  bin: string;
  configPath?: string | null;
  server?: string | null;
  secretsDir?: string | null;
}

/* Executes pinned muros v0.1.2 CLI commands and parses JSON outputs. */
export class MurosCliBackend implements BuildBackend {
  constructor(private readonly opts: MurosCliOptions) {}

  private baseArgs(): string[] {
    const args: string[] = [];
    if (this.opts.configPath) args.push("--config", this.opts.configPath);
    if (this.opts.server) args.push("--server", this.opts.server);
    return args;
  }

  private async callJson<T = unknown>(subArgs: string[], label: string, signal?: AbortSignal): Promise<T> {
    return runJson<T>({ bin: this.opts.bin, args: [...this.baseArgs(), ...subArgs], signal }, `muros ${label}`);
  }

  private async repoNameMap(signal?: AbortSignal): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    try {
      const repos = await this.listRepos(signal);
      for (const r of repos) map.set(r.id, r.fullName);
    } catch {
      // Fall back to repo_id when repo list requires auth.
    }
    return map;
  }

  async listRepos(signal?: AbortSignal): Promise<RepoSummary[]> {
    const raw = await this.callJson<Record<string, unknown>[] | null>(["repo", "list"], "repo list", signal);
    return Array.isArray(raw) ? raw.map(normalizeRepo) : [];
  }

  async listRuns(opts?: { repo?: string; branch?: string }, signal?: AbortSignal): Promise<RunSummary[]> {
    const args = ["run", "list"];
    if (!opts?.repo) args.push("--all");
    if (opts?.branch) args.push("--branch", opts.branch);
    if (opts?.repo) args.push("--", opts.repo);
    const [raw, repoNames] = await Promise.all([
      this.callJson<Record<string, unknown>[] | null>(args, "run list", signal),
      this.repoNameMap(signal),
    ]);
    return Array.isArray(raw) ? raw.map((r) => normalizeRun(r, repoNames)) : [];
  }

  async showRun(id: string, signal?: AbortSignal): Promise<RunDetail> {
    if (!IDENTIFIER_RE.test(id)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    const [raw, repoNames] = await Promise.all([
      this.callJson<unknown>(["run", "show", "--", id], "run show", signal),
      this.repoNameMap(signal),
    ]);
    return parseRunShow(raw, repoNames);
  }

  async readJobLog(jobId: string, tailLines = 2000, signal?: AbortSignal): Promise<string> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    const res = await runCommand({ bin: this.opts.bin, args: [...this.baseArgs(), "log", "--", jobId], signal });
    if (res.timedOut) throw new CliError("muros log timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw new CliError(res.stderr.trim() || "muros log failed", 502, "cli_error");
    return tailText(res.stdout, tailLines);
  }

  streamJobLog(jobId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    return streamCommand({ bin: this.opts.bin, args: [...this.baseArgs(), "log", "--follow", "--", jobId], signal });
  }

  streamEvalLog(runId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(runId)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    return streamCommand({ bin: this.opts.bin, args: [...this.baseArgs(), "log", "--eval", "--follow", "--", runId], signal });
  }

  async addRepo(url: string, branch: string, intervalSec: number, signal?: AbortSignal): Promise<void> {
    await this.callJson(["repo", "add", "--branch", branch, "--interval", `${intervalSec}s`, "--", url], "repo add", signal);
  }

  async removeRepo(repo: string, signal?: AbortSignal): Promise<void> {
    await this.callJson(["repo", "remove", "--", repo], "repo remove", signal);
  }

  async setRepoEnabled(repo: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    await this.callJson(["repo", enabled ? "enable" : "disable", "--", repo], `repo ${enabled ? "enable" : "disable"}`, signal);
  }

  async triggerRepo(repo: string, signal?: AbortSignal): Promise<{ runId: string; action: string }> {
    const raw = await this.callJson<Record<string, unknown> | null>(["repo", "run", "--", repo], "repo run", signal);
    return {
      runId: String(raw?.run_id ?? raw?.id ?? ""),
      action: String(raw?.action ?? "started"),
    };
  }

  async getRepoCaches(repo: string, signal?: AbortSignal): Promise<string[]> {
    const raw = await this.callJson<unknown>(["repo", "caches", "--", repo], "repo caches", signal);
    if (Array.isArray(raw)) return raw.map(String);
    if (raw && typeof raw === "object" && Array.isArray((raw as { caches?: unknown }).caches)) {
      return ((raw as { caches: unknown[] }).caches).map(String);
    }
    return [];
  }

  async setRepoCaches(repo: string, caches: string[], signal?: AbortSignal): Promise<void> {
    await this.callJson(["repo", "caches", "--", repo, ...caches], "repo caches set", signal);
  }

  async getRepoSettings(repo: string, signal?: AbortSignal): Promise<RepoSettingsPayload> {
    const raw = await this.callJson<Record<string, unknown>>(["repo", "settings", "--", repo], "repo settings", signal);
    const defaultBranch = String(raw?.default_branch ?? "main");
    const config = defaultRulesConfig(defaultBranch, (raw?.config as Record<string, unknown> | undefined) ?? undefined);
    const effective = (raw?.effective as Record<string, unknown> | null) ?? (config as unknown as Record<string, unknown>);
    return {
      defaultBranch,
      source: String(raw?.source ?? "defaults"),
      decision: String(raw?.decision ?? ""),
      error: raw?.error != null ? String(raw.error) : null,
      config,
      effective,
    };
  }

  async saveRepoSettings(repo: string, rules: RepoRulesConfig, signal?: AbortSignal): Promise<void> {
    const res = await pipeCommand({
      bin: this.opts.bin,
      args: [...this.baseArgs(), "repo", "settings", "--set", "-", "--", repo],
      body: new TextEncoder().encode(JSON.stringify(rules)),
      signal,
    });
    if (res.timedOut) throw new CliError("muros repo settings timed out", 504, "unavailable");
    if (res.exitCode !== 0) throw new CliError(res.stderr.trim() || "muros repo settings failed", 502, "cli_error");
  }

  async restartRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string; alreadyInFlight: boolean }> {
    const current = await this.showRun(id, signal);
    if (isActiveStatus(current.status)) {
      return { runId: current.id, status: current.status, alreadyInFlight: true };
    }
    const raw = await this.callJson<Record<string, unknown> | null>(["run", "restart", "--", id], "run restart", signal);
    return {
      runId: String(raw?.id ?? raw?.run_id ?? id),
      status: String(raw?.status ?? "queued"),
      alreadyInFlight: false,
    };
  }

  async cancelRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string }> {
    const raw = await this.callJson<Record<string, unknown> | null>(["run", "cancel", "--", id], "run cancel", signal);
    return { runId: String(raw?.id ?? id), status: String(raw?.status ?? "cancelled") };
  }

  async setRunPriority(id: string, priority: number): Promise<{ runId: string; priority: number }> {
    throw new CliError(`setting run priority (${priority}) requires the HTTP API`, 501, "unsupported");
  }

  async restartJob(jobId: string, signal?: AbortSignal): Promise<{ jobId: string; status: string }> {
    const raw = await this.callJson<Record<string, unknown> | null>(["job", "restart", "--", jobId], "job restart", signal);
    return { jobId: String(raw?.id ?? jobId), status: String(raw?.status ?? "queued") };
  }

  async loadBuilders(signal?: AbortSignal): Promise<BuildersState> {
    const [buildersRaw, systemsRaw] = await Promise.all([
      this.callJson<Record<string, unknown>[] | null>(["builder", "list"], "builder list", signal),
      this.callJson<Record<string, unknown>[] | null>(["system", "list"], "system list", signal),
    ]);
    const builders = Array.isArray(buildersRaw) ? buildersRaw.map(normalizeBuilder) : [];
    const systems = Array.isArray(systemsRaw) ? systemsRaw.map(normalizeSystem) : [];
    const capabilities: Record<string, Record<string, CapabilityRecord>> = {};
    await Promise.all(
      builders.map(async (b) => {
        try {
          const rows = await this.callJson<Record<string, unknown>[] | null>(
            ["builder", "capabilities", "--", b.name],
            "builder capabilities",
            signal,
          );
          const map: Record<string, CapabilityRecord> = {};
          for (const row of Array.isArray(rows) ? rows : []) {
            const cap = normalizeCapability(row);
            map[cap.system] = cap;
          }
          capabilities[b.name] = map;
        } catch {
          capabilities[b.name] = {};
        }
      }),
    );
    return { builders, systems, capabilities };
  }

  async saveBuilder(input: BuilderInput, signal?: AbortSignal): Promise<void> {
    const args = [
      "builder",
      "add",
      "--address",
      input.address,
      "--user",
      input.user,
      "--jobs",
      String(input.jobs),
      "--speed",
      String(input.speed),
      "--host-key",
      input.hostKey,
    ];
    if (input.systems.length) args.push("--systems", input.systems.join(","));
    if (input.features.length) args.push("--features", input.features.join(","));
    if (input.enabled && input.hostKey) args.push("--enabled");
    args.push("--", input.name);
    await this.callJson(args, "builder add", signal);
  }

  async removeBuilder(name: string, signal?: AbortSignal): Promise<void> {
    await this.callJson(["builder", "remove", "--", name], "builder remove", signal);
  }

  async checkBuilder(name: string, signal?: AbortSignal): Promise<string> {
    const raw = await this.callJson<Record<string, unknown> | null>(["builder", "check", "--", name], "builder check", signal);
    return String(raw?.status ?? "reachable");
  }

  async fetchHostKey(name: string, signal?: AbortSignal): Promise<string> {
    const raw = await this.callJson<Record<string, unknown> | null>(["builder", "hostkey", "--", name], "builder hostkey", signal);
    return String(raw?.host_key ?? raw?.key ?? "");
  }

  async inspectBuilder(name: string, signal?: AbortSignal): Promise<{ packageSystem: string | null }> {
    const raw = await this.callJson<Record<string, unknown> | null>(["builder", "inspect", "--", name], "builder inspect", signal);
    const profile = raw?.profile as Record<string, unknown> | undefined;
    return { packageSystem: profile?.package_system != null ? String(profile.package_system) : null };
  }

  async probeBuilder(name: string, system: string, emulatedOn?: string, signal?: AbortSignal): Promise<void> {
    const args = ["builder", "probe", "--system", system, "--no-wait"];
    if (emulatedOn) args.push("--emulated-on", emulatedOn);
    args.push("--", name);
    await this.callJson(args, "builder probe", signal);
  }

  async setSystem(system: string, builderName: string, signal?: AbortSignal): Promise<void> {
    await this.callJson(["system", "set", "--", system, builderName], "system set", signal);
  }

  async health(signal?: AbortSignal): Promise<DaemonHealth> {
    const raw = await this.callJson<Record<string, unknown> | null>(["health"], "health", signal);
    return {
      status: String(raw?.status ?? "unknown"),
      version: raw?.version != null ? String(raw.version) : null,
    };
  }

  listSecrets(): SecretStatus[] {
    const dir = this.opts.secretsDir;
    return SECRET_FIELDS.map(([name, label]) => {
      let saved = false;
      if (dir) {
        try {
          saved = readFileSync(join(dir, name), "utf8").trim().length > 0;
        } catch {
          saved = false;
        }
      }
      return { name, label, saved };
    });
  }

  saveSecrets(values: Record<string, string>): number {
    const dir = this.opts.secretsDir;
    if (!dir) throw new CliError("CI_SECRETS directory is not configured", 500, "cli_error");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let count = 0;
    for (const [name, value] of Object.entries(values)) {
      if (!ALLOWED_SECRETS.has(name)) throw new CliError(`Unknown secret field: ${name}`, 400, "invalid_input");
      if (!value) continue;
      const tmp = join(dir, `${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
      writeFileSync(tmp, value, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, join(dir, name));
      count++;
    }
    if (count > 0) {
      writeFileSync(join(dir, "saved"), `${new Date().toISOString()}\n`, { mode: 0o600 });
    }
    return count;
  }
}

export interface MurosHttpOptions {
  apiUrl: string;
  origin: string;
  secretsDir?: string | null;
  builderKeyPath?: string | null;
  nixBin?: string | null;
  sshKeyscanBin?: string | null;
  actor?: string;
  streamTimeoutMs?: number;
  streamMaxBytes?: number;
}

/* Talks directly to murosd's loopback REST API using trusted-proxy admin sessions. */
export class MurosHttpBackend implements BuildBackend {
  private readonly apiUrl: string;
  private readonly origin: string;
  private readonly originHost: string;
  private readonly actor: string | null;
  private readonly streamTimeoutMs: number;
  private readonly streamMaxBytes: number;

  constructor(private readonly opts: MurosHttpOptions) {
    this.apiUrl = opts.apiUrl.replace(/\/+$/, "");
    this.origin = opts.origin.replace(/\/+$/, "");
    this.originHost = new URL(this.origin).host;
    this.actor = opts.actor?.trim() || null;
    this.streamTimeoutMs = opts.streamTimeoutMs ?? 600_000;
    this.streamMaxBytes = opts.streamMaxBytes ?? 20 * 1024 * 1024;
  }

  withActor(user: string): BuildBackend {
    return new MurosHttpBackend({ ...this.opts, actor: user });
  }

  private repoPath(fullName: string): string {
    const [owner, name] = fullName.split("/");
    if (!owner || !name) throw new CliError(`Invalid repository name: ${fullName}`, 400, "invalid_input");
    return `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  }

  private async rawRequest(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      host: this.originHost,
      accept: "application/json",
      ...extraHeaders,
    };
    let payload: string | undefined;
    if (body !== undefined) {
      if (typeof body === "string") {
        payload = body;
      } else {
        payload = JSON.stringify(body);
        headers["content-type"] = "application/json";
      }
    }
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers,
      body: payload,
      signal: signal ?? AbortSignal.timeout(35_000),
    });
    if (!res.ok) {
      const text = await res.text();
      let message = `Muros answered ${res.status} for ${path}`;
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (typeof parsed?.error === "string" && parsed.error.trim()) {
          message = parsed.error.slice(0, 500);
        }
      } catch {
        if (text.trim()) message = text.trim().slice(0, 500);
      }
      throw new CliError(message, res.status >= 400 && res.status < 500 ? res.status : 502, "cli_error");
    }
    return res;
  }

  private async requestJson<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await this.rawRequest(method, path, body, headers, signal);
    const text = await res.text();
    if (!text.trim()) return null as T;
    return JSON.parse(text) as T;
  }

  private async withAdminHeaders<T>(fn: (headers: Record<string, string>) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!this.actor) {
      throw new CliError("Administrator identity is required", 403, "unauthorized");
    }
    const baseHeaders: Record<string, string> = {
      "x-forwarded-preferred-username": this.actor,
      "x-forwarded-groups": "admin",
    };
    const meRes = await this.rawRequest("GET", "/auth/me", undefined, baseHeaders, signal);
    const setCookie = meRes.headers.get("set-cookie") || "";
    const cookie = setCookie.split(";")[0]?.trim() || "";
    const identity = (await meRes.json()) as { admin?: boolean; csrf?: string };
    if (!identity?.admin || !cookie || !identity.csrf) {
      throw new CliError("Muros did not authorize the signed-in administrator", 403, "unauthorized");
    }
    const sessionHeaders: Record<string, string> = {
      ...baseHeaders,
      cookie,
      origin: this.origin,
      "x-csrf-token": identity.csrf,
    };
    try {
      return await fn(sessionHeaders);
    } finally {
      await this.rawRequest(
        "POST",
        "/auth/logout",
        new URLSearchParams({ csrf: identity.csrf }).toString(),
        { ...sessionHeaders, "content-type": "application/x-www-form-urlencoded" },
      ).catch(() => {});
    }
  }

  private async adminJson<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.withAdminHeaders((headers) => this.requestJson<T>(method, path, body, headers, signal), signal);
  }

  private async repoNameMap(signal?: AbortSignal): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    try {
      const repos = await this.listRepos(signal);
      for (const r of repos) map.set(r.id, r.fullName);
    } catch {
      // Ignore repo lookup failure when rendering run detail.
    }
    return map;
  }

  async listRepos(signal?: AbortSignal): Promise<RepoSummary[]> {
    const raw = await this.requestJson<Record<string, unknown>[] | null>("GET", "/api/v1/repos", undefined, undefined, signal);
    return Array.isArray(raw) ? raw.map((r) => normalizeRepo({ forge: "pull_based", private: false, ...r })) : [];
  }

  async listRuns(opts?: { repo?: string; branch?: string }, signal?: AbortSignal): Promise<RunSummary[]> {
    const repos = await this.listRepos(signal);
    const repoNames = new Map(repos.map((r) => [r.id, r.fullName]));
    const targets = opts?.repo
      ? repos.filter((r) => r.fullName === opts.repo)
      : repos.filter((r) => r.enabled);
    const lists = await Promise.all(
      targets.map(async (r) => {
        try {
          const rows = await this.requestJson<Record<string, unknown>[] | null>(
            "GET",
            `${this.repoPath(r.fullName)}/runs`,
            undefined,
            undefined,
            signal,
          );
          return Array.isArray(rows) ? rows.map((row) => normalizeRun({ ...row, repo: r.fullName }, repoNames)) : [];
        } catch {
          return [];
        }
      }),
    );
    let out = lists.flat();
    if (opts?.branch) out = out.filter((r) => r.branch.startsWith(opts.branch!));
    out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return out;
  }

  async showRun(id: string, signal?: AbortSignal): Promise<RunDetail> {
    if (!IDENTIFIER_RE.test(id)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    const enc = encodeURIComponent(id);
    const [run, jobs, repoNames] = await Promise.all([
      this.requestJson<Record<string, unknown>>("GET", `/api/v1/runs/${enc}`, undefined, undefined, signal),
      this.requestJson<Record<string, unknown>[] | null>("GET", `/api/v1/runs/${enc}/jobs`, undefined, undefined, signal),
      this.repoNameMap(signal),
    ]);
    return parseRunShow({ run, jobs: Array.isArray(jobs) ? jobs : [] }, repoNames);
  }

  async readJobLog(jobId: string, tailLines = 2000, signal?: AbortSignal): Promise<string> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    const res = await this.rawRequest("GET", `/api/v1/jobs/${encodeURIComponent(jobId)}/log`, undefined, { accept: "text/plain" }, signal);
    return tailText(await res.text(), tailLines);
  }

  private streamEndpoint(path: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    const apiUrl = this.apiUrl;
    const originHost = this.originHost;
    const timeoutMs = this.streamTimeoutMs;
    const maxBytes = this.streamMaxBytes;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let onAbort: (() => void) | null = null;
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (onAbort && signal) {
        signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
    };
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        if (signal?.aborted) {
          ac.abort();
          controller.close();
          return;
        }
        onAbort = () => ac.abort();
        signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => ac.abort(), timeoutMs);
        try {
          const res = await fetch(`${apiUrl}${path}`, {
            headers: { host: originHost, accept: "text/plain" },
            signal: ac.signal,
          });
          if (!res.ok || !res.body) {
            controller.close();
            return;
          }
          const reader = res.body.getReader();
          let sent = 0;
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              if (!value) continue;
              if (sent + value.byteLength > maxBytes) {
                const remaining = maxBytes - sent;
                if (remaining > 0) controller.enqueue(value.subarray(0, remaining));
                ac.abort();
                await reader.cancel().catch(() => {});
                break;
              }
              controller.enqueue(value);
              sent += value.byteLength;
            }
          } finally {
            reader.releaseLock();
          }
        } catch {
          // Stream closed or aborted.
        } finally {
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        }
      },
      cancel() {
        ac.abort();
        cleanup();
      },
    });
  }

  streamJobLog(jobId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(jobId)) throw new CliError("Invalid job identifier", 400, "invalid_input");
    return this.streamEndpoint(`/api/v1/jobs/${encodeURIComponent(jobId)}/log?follow=true`, signal);
  }

  streamEvalLog(runId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (!IDENTIFIER_RE.test(runId)) throw new CliError("Invalid run identifier", 400, "invalid_input");
    return this.streamEndpoint(`/api/v1/runs/${encodeURIComponent(runId)}/log?follow=true`, signal);
  }

  async addRepo(url: string, branch: string, intervalSec: number, signal?: AbortSignal): Promise<void> {
    const parsed = parseRepoNameFromUrl(url);
    if (!parsed) throw new CliError("Invalid git URL", 400, "invalid_input");
    const [owner, name] = parsed.split("/");
    await this.adminJson(
      "POST",
      "/api/v1/repos",
      { owner, name, url, default_branch: branch, poll_interval: intervalSec },
      signal,
    );
  }

  async removeRepo(repo: string, signal?: AbortSignal): Promise<void> {
    const path = this.repoPath(repo);
    await this.withAdminHeaders(async (headers) => {
      await this.requestJson("PATCH", path, { enabled: false }, headers, signal).catch(() => {});
      await this.requestJson("DELETE", path, undefined, headers, signal);
    }, signal);
  }

  async setRepoEnabled(repo: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    await this.adminJson("PATCH", this.repoPath(repo), { enabled }, signal);
  }

  async triggerRepo(repo: string, signal?: AbortSignal): Promise<{ runId: string; action: string }> {
    const raw = await this.adminJson<Record<string, unknown> | null>("POST", `${this.repoPath(repo)}/trigger`, undefined, signal);
    return {
      runId: String(raw?.run_id ?? raw?.id ?? ""),
      action: String(raw?.action ?? "started"),
    };
  }

  async getRepoCaches(repo: string, signal?: AbortSignal): Promise<string[]> {
    const raw = await this.adminJson<unknown>("GET", `${this.repoPath(repo)}/caches`, undefined, signal);
    if (Array.isArray(raw)) return raw.map(String);
    if (raw && typeof raw === "object" && Array.isArray((raw as { caches?: unknown }).caches)) {
      return (raw as { caches: unknown[] }).caches.map(String);
    }
    return [];
  }

  async setRepoCaches(repo: string, caches: string[], signal?: AbortSignal): Promise<void> {
    const path = `${this.repoPath(repo)}/caches`;
    if (caches.length === 0) {
      await this.adminJson("DELETE", path, undefined, signal);
    } else {
      await this.adminJson("PUT", path, { caches }, signal);
    }
  }

  async getRepoSettings(repo: string, signal?: AbortSignal): Promise<RepoSettingsPayload> {
    const raw = await this.adminJson<Record<string, unknown>>("GET", `${this.repoPath(repo)}/settings`, undefined, signal);
    const defaultBranch = String(raw?.default_branch ?? "main");
    const config = defaultRulesConfig(defaultBranch, (raw?.config as Record<string, unknown> | undefined) ?? undefined);
    const effective = (raw?.effective as Record<string, unknown> | null) ?? (config as unknown as Record<string, unknown>);
    return {
      defaultBranch,
      source: String(raw?.source ?? "defaults"),
      decision: String(raw?.decision ?? ""),
      error: raw?.error != null ? String(raw.error) : null,
      config,
      effective,
    };
  }

  async saveRepoSettings(repo: string, rules: RepoRulesConfig, signal?: AbortSignal): Promise<void> {
    await this.adminJson("PUT", `${this.repoPath(repo)}/settings`, rules, signal);
  }

  async restartRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string; alreadyInFlight: boolean }> {
    const current = await this.showRun(id, signal);
    if (isActiveStatus(current.status)) {
      return { runId: current.id, status: current.status, alreadyInFlight: true };
    }
    const raw = await this.adminJson<Record<string, unknown> | null>("POST", `/api/v1/runs/${encodeURIComponent(id)}/restart`, undefined, signal);
    return {
      runId: String(raw?.id ?? raw?.run_id ?? id),
      status: String(raw?.status ?? "queued"),
      alreadyInFlight: false,
    };
  }

  async cancelRun(id: string, signal?: AbortSignal): Promise<{ runId: string; status: string }> {
    const raw = await this.adminJson<Record<string, unknown> | null>("POST", `/api/v1/runs/${encodeURIComponent(id)}/cancel`, undefined, signal);
    return { runId: String(raw?.id ?? id), status: String(raw?.status ?? "cancelled") };
  }

  async setRunPriority(id: string, priority: number, signal?: AbortSignal): Promise<{ runId: string; priority: number }> {
    const raw = await this.adminJson<Record<string, unknown> | null>(
      "POST",
      `/api/v1/runs/${encodeURIComponent(id)}/priority`,
      { priority },
      signal,
    );
    return { runId: String(raw?.id ?? id), priority: Number(raw?.priority ?? priority) };
  }

  async restartJob(jobId: string, signal?: AbortSignal): Promise<{ jobId: string; status: string }> {
    const raw = await this.adminJson<Record<string, unknown> | null>("POST", `/api/v1/jobs/${encodeURIComponent(jobId)}/restart`, undefined, signal);
    return { jobId: String(raw?.id ?? jobId), status: String(raw?.status ?? "queued") };
  }

  async loadBuilders(signal?: AbortSignal): Promise<BuildersState> {
    const [buildersRaw, systemsRaw] = await Promise.all([
      this.requestJson<Record<string, unknown>[] | null>("GET", "/api/v1/builders", undefined, undefined, signal),
      this.requestJson<Record<string, unknown>[] | null>("GET", "/api/v1/systems", undefined, undefined, signal),
    ]);
    const builders = Array.isArray(buildersRaw) ? buildersRaw.map(normalizeBuilder) : [];
    const systems = Array.isArray(systemsRaw) ? systemsRaw.map(normalizeSystem) : [];
    const capabilities: Record<string, Record<string, CapabilityRecord>> = {};
    if (builders.length) {
      await this.withAdminHeaders(async (headers) => {
        await Promise.all(
          builders.map(async (b) => {
            try {
              const rows = await this.requestJson<Record<string, unknown>[] | null>(
                "GET",
                `/api/v1/builders/${encodeURIComponent(b.name)}/capabilities`,
                undefined,
                headers,
                signal,
              );
              const map: Record<string, CapabilityRecord> = {};
              for (const row of Array.isArray(rows) ? rows : []) {
                const cap = normalizeCapability(row);
                map[cap.system] = cap;
              }
              capabilities[b.name] = map;
            } catch {
              capabilities[b.name] = {};
            }
          }),
        );
      }, signal).catch(() => {
        for (const b of builders) capabilities[b.name] = capabilities[b.name] ?? {};
      });
    }
    return { builders, systems, capabilities };
  }

  async saveBuilder(input: BuilderInput, signal?: AbortSignal): Promise<void> {
    await this.adminJson(
      "POST",
      "/api/v1/builders",
      {
        name: input.name,
        address: input.address,
        user: input.user,
        jobs: input.jobs,
        speed: input.speed,
        features: input.features,
        enabled: Boolean(input.enabled && input.hostKey),
        host_key: input.hostKey,
        systems: input.systems,
      },
      signal,
    );
  }

  async removeBuilder(name: string, signal?: AbortSignal): Promise<void> {
    await this.adminJson("DELETE", `/api/v1/builders/${encodeURIComponent(name)}`, undefined, signal);
  }

  async checkBuilder(name: string, signal?: AbortSignal): Promise<string> {
    const state = await this.loadBuilders(signal);
    const b = state.builders.find((x) => x.name === name);
    if (!b) throw new CliError("no such builder", 404, "not_found");
    if (!b.hostKey) throw new CliError("fetch the machine's host key first", 400, "invalid_input");
    const keyPath = this.opts.builderKeyPath || "/run/credentials/cast-ui.service/builder-key";
    const nixBin = this.opts.nixBin || Bun.which("nix") || "/run/current-system/sw/bin/nix";
    const hostKeyB64 = Buffer.from(b.hostKey, "utf8").toString("base64");
    const store = `ssh-ng://${b.user}@${b.address}?ssh-key=${keyPath}&base64-ssh-public-host-key=${hostKeyB64}`;
    const res = await runCommand({
      bin: nixBin,
      args: ["--extra-experimental-features", "nix-command", "store", "info", "--store", store],
      timeoutMs: 60_000,
      signal,
    });
    if (res.timedOut) return "failed: timed out";
    if (res.exitCode !== 0) {
      const last = res.stderr.trim().split(/\r?\n/).filter(Boolean).pop() || "unreachable";
      return `failed: ${last}`;
    }
    return "reachable";
  }

  async fetchHostKey(name: string, signal?: AbortSignal): Promise<string> {
    const state = await this.loadBuilders(signal);
    const b = state.builders.find((x) => x.name === name);
    if (!b) throw new CliError("no such builder", 404, "not_found");
    const bin = this.opts.sshKeyscanBin || Bun.which("ssh-keyscan") || "/run/current-system/sw/bin/ssh-keyscan";
    const res = await runCommand({
      bin,
      args: ["-t", "ed25519", "-T", "10", "--", b.address],
      timeoutMs: 20_000,
      signal,
    });
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 3) return `${parts[1]} ${parts[2]}`;
    }
    return "";
  }

  async inspectBuilder(name: string, signal?: AbortSignal): Promise<{ packageSystem: string | null }> {
    const raw = await this.adminJson<Record<string, unknown> | null>(
      "POST",
      `/api/v1/builders/${encodeURIComponent(name)}/inspect`,
      undefined,
      signal,
    );
    const profile = raw?.profile as Record<string, unknown> | undefined;
    return { packageSystem: profile?.package_system != null ? String(profile.package_system) : null };
  }

  async probeBuilder(name: string, system: string, emulatedOn?: string, signal?: AbortSignal): Promise<void> {
    const nativeSystem = emulatedOn || system;
    const mode = emulatedOn && emulatedOn !== system ? "emulated" : "native";
    await this.adminJson(
      "POST",
      `/api/v1/builders/${encodeURIComponent(name)}/probe`,
      { system, native_system: nativeSystem, mode },
      signal,
    );
  }

  async setSystem(system: string, builderName: string, signal?: AbortSignal): Promise<void> {
    const state = await this.loadBuilders(signal);
    const updates: BuilderSummary[] = [];
    for (const b of state.builders) {
      const has = b.systems.includes(system);
      const shouldHave = b.name === builderName;
      if (has === shouldHave) continue;
      const nextSystems = shouldHave
        ? [...new Set([...b.systems, system])].sort()
        : b.systems.filter((s) => s !== system);
      updates.push({ ...b, systems: nextSystems });
    }
    for (const b of updates) {
      await this.saveBuilder(
        {
          name: b.name,
          address: b.address,
          user: b.user,
          jobs: b.jobs,
          speed: b.speed,
          features: b.features,
          systems: b.systems,
          hostKey: b.hostKey,
          enabled: b.enabled,
        },
        signal,
      );
    }
  }

  async health(signal?: AbortSignal): Promise<DaemonHealth> {
    const raw = await this.requestJson<Record<string, unknown> | null>("GET", "/health", undefined, undefined, signal);
    return {
      status: String(raw?.status ?? "unknown"),
      version: raw?.version != null ? String(raw.version) : null,
    };
  }

  listSecrets(): SecretStatus[] {
    const dir = this.opts.secretsDir;
    return SECRET_FIELDS.map(([name, label]) => {
      let saved = false;
      if (dir) {
        try {
          saved = readFileSync(join(dir, name), "utf8").trim().length > 0;
        } catch {
          saved = false;
        }
      }
      return { name, label, saved };
    });
  }

  saveSecrets(values: Record<string, string>): number {
    const dir = this.opts.secretsDir;
    if (!dir) throw new CliError("CI_SECRETS directory is not configured", 500, "cli_error");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let count = 0;
    for (const [name, value] of Object.entries(values)) {
      if (!ALLOWED_SECRETS.has(name)) throw new CliError(`Unknown secret field: ${name}`, 400, "invalid_input");
      if (!value) continue;
      const tmp = join(dir, `${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
      writeFileSync(tmp, value, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, join(dir, name));
      count++;
    }
    if (count > 0) {
      writeFileSync(join(dir, "saved"), `${new Date().toISOString()}\n`, { mode: 0o600 });
    }
    return count;
  }
}
