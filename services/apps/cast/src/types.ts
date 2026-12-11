export type BuildStatus =
  | "queued"
  | "evaluating"
  | "building"
  | "running"
  | "publishing"
  | "succeeded"
  | "cached"
  | "failed"
  | "cancelled"
  | "skipped";

export function isActiveStatus(status: BuildStatus): boolean {
  return (
    status === "queued" ||
    status === "evaluating" ||
    status === "building" ||
    status === "running" ||
    status === "publishing"
  );
}

export interface RepoSummary {
  id: string;
  forge: string;
  owner: string;
  name: string;
  fullName: string;
  url: string;
  defaultBranch: string;
  enabled: boolean;
  private: boolean;
  pollInterval: number;
  createdAt: string;
}

export interface RunTrigger {
  kind: string;
  manual: boolean;
  tag: string | null;
  source: string | null;
}

export interface RunSummary {
  id: string;
  number: number | null;
  repoId: string;
  repo: string;
  branch: string;
  commit: string;
  prNumber: number | null;
  status: BuildStatus;
  priority: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  evalLogId: string | null;
  error: string | null;
  trigger: RunTrigger | null;
  config: Record<string, unknown>;
}

export interface JobPublication {
  id: string;
  targetCache: string;
  pinName: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
}

export interface EvalWarning {
  level: string;
  message: string;
  count: number;
}

export interface JobDetail {
  id: string;
  runId: string;
  attr: string;
  sourceAttr: string | null;
  recipe: string | null;
  system: string;
  status: BuildStatus;
  cached: boolean;
  builder: string | null;
  drvPath: string | null;
  outputs: string[];
  publications: JobPublication[];
  pin: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  attempts: number;
  logId: string | null;
  error: string | null;
  warnings: EvalWarning[];
}

export interface RunDetail extends RunSummary {
  jobs: JobDetail[];
  evalWarnings: EvalWarning[];
}

export interface BuilderSummary {
  id: string;
  name: string;
  address: string;
  user: string;
  jobs: number;
  speed: number;
  features: string[];
  systems: string[];
  enabled: boolean;
  hostKey: string;
  lastCheck: string | null;
  lastError: string | null;
}

export interface SystemAssignment {
  id: string;
  system: string;
  builderName: string;
}

export interface CapabilityRecord {
  system: string;
  status: string;
  ready: boolean;
  current: boolean;
  error: string | null;
}

export interface BuildersState {
  builders: BuilderSummary[];
  systems: SystemAssignment[];
  capabilities: Record<string, Record<string, CapabilityRecord>>;
}

export interface DaemonHealth {
  status: string;
  version: string | null;
}

export interface SecretStatus {
  name: string;
  label: string;
  saved: boolean;
}

export interface RepoRulesConfig {
  trigger: {
    mode: "push" | "tag" | "push_or_tag" | "manual";
    manual: boolean;
    branches: string[];
    branches_ignore: string[];
    tags: string[];
    tags_ignore: string[];
    paths: string[];
    paths_ignore: string[];
  };
  flake_dir: string;
  attribute: string;
  lock_file: string;
  cache: {
    default: string | null;
    pin: boolean;
    pin_name: string;
    no_pin: string[];
    rules: [string, string][];
  };
}

export interface RepoSettingsPayload {
  defaultBranch: string;
  source: string;
  decision: string;
  error: string | null;
  config: RepoRulesConfig;
  effective: Record<string, unknown> | null;
}

export interface BuilderInput {
  name: string;
  address: string;
  user: string;
  jobs: number;
  speed: number;
  features: string[];
  systems: string[];
  hostKey: string;
  enabled: boolean;
}

export const SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
export const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const CACHE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;
export const SYSTEM_RE = /^[a-z0-9_]+-[a-z]+$/;
export const ADDRESS_RE = /^[A-Za-z0-9.:-]{1,253}$/;
export const HOST_KEY_RE = /^ssh-(ed25519|rsa) [A-Za-z0-9+/=]{20,800}$/;
export const FEATURES_RE = /^[a-z0-9,-]{0,200}$/;
export const BRANCH_RE = /^[A-Za-z0-9._/-]{1,100}$/;
export const GIT_URL_RE = /^(?:(?:https?:\/\/|ssh:\/\/)[A-Za-z0-9._~:@%/+-]{3,300}|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/+-]{1,300})$/;

export function parseRepoNameFromUrl(url: string): string | null {
  const cleaned = url
    .replace(/^[a-z+]+:\/\/[^/]+\/|^[^@/]+@[^:]+:/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : null;
}
