export type TaskState = "todo" | "doing" | "done";
export type BundleKind = "template" | "skill" | "doc" | "agent" | "rule";
export type ToolAction = "allow" | "ask" | "deny";

export interface ProjectRemote {
  name: string;
  url: string;
}

export interface ProjectCheckout {
  path: string;
  seen: string;
}

export interface ProjectSummary {
  name: string;
  namespace: string;
  language: string;
  description: string;
  tags: string[];
  remotes: ProjectRemote[];
  agents: string[];
  checkouts: Record<string, ProjectCheckout>;
  gitea: string | null;
  version: string | null;
  build: string | null;
  buildUrl: string | null;
  pushed: string | null;
  updated: string;
  issues: number;
  pulls: number;
  todo: number;
  doing: number;
}

export interface TaskItem {
  number: number;
  project: string;
  title: string;
  state: TaskState;
  priority: number;
  plan: number | null;
  planTitle: string | null;
  due: string | null;
  notes: string;
  issue: number | null;
  created: string;
  updated: string;
  doneAt: string | null;
}

export interface PlanItem {
  number: number;
  project: string;
  title: string;
  state: "open" | "closed";
  notes: string;
  done: number;
  total: number;
  updated: string;
}

export interface BundleFile {
  path: string;
  size: number;
  mode: number;
  updated: string;
  data: Uint8Array;
}

export interface BundleSummary {
  kind: BundleKind;
  name: string;
  description: string;
  filesCount: number;
  size: number;
  updated: string;
  hasOrigin: boolean;
}

export interface AgentProfile {
  name: string;
  description: string;
  model: string;
  skills: string[];
  allow: string[];
  ask: string[];
  deny: string[];
  defaultAction: ToolAction;
  prompt: string;
}

export interface ProjectBuildRun {
  id: string;
  status: string;
  commit: string;
  branch: string;
  createdAt: string;
  error: string | null;
}

export interface ProjectGitInfo {
  branch: string;
  commits: { sha: string; message: string; author: string; date: string; url: string }[];
  tags: { name: string }[];
  issues: { number: number; title: string; updatedAt: string; url: string }[];
  pulls: { number: number; title: string; updatedAt: string; url: string }[];
}

export interface ImportableRepo {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  language: string;
  htmlUrl: string;
}

export interface CliToken {
  id: number;
  name: string;
  scope: "full" | "read";
  created: string;
  used: string | null;
  machine: string | null;
  expires: string | null;
}

export interface SearchHit {
  kind: string;
  project: string | null;
  title: string;
  href: string;
  snippet: string;
}

export interface WorkServerStatus {
  server: string;
  loggedIn: boolean;
  projects: number;
  openTasks: number;
  doingTasks: number;
  templates: number;
  skills: number;
  machine: string | null;
}

export const GLOBAL_RULES = "global";
export const AGENT_ACTIONS: readonly ToolAction[] = ["allow", "ask", "deny"];
export const AGENT_VOCABULARY = ["read", "edit", "write", "grep", "glob", "bash", "bash(pattern)", "web", "mcp"];

export const KINDS: Record<
  BundleKind,
  { plural: string; title: string; icon: string; manifest: string; shared: string | null; hint: string }
> = {
  template: { plural: "templates", title: "Templates", icon: "box", manifest: "template.lua", shared: "common", hint: "base/src/main.rs, flavours/uv/pyproject.toml" },
  skill: { plural: "skills", title: "Skills", icon: "book", manifest: "SKILL.md", shared: null, hint: "references/guide.md, scripts/check.sh" },
  doc: { plural: "docs", title: "Docs", icon: "news", manifest: "README.md", shared: null, hint: "notes/design.md, ideas.md" },
  agent: { plural: "agents", title: "Agents", icon: "user", manifest: "AGENT.md", shared: null, hint: "references/checklist.md" },
  rule: { plural: "rules", title: "Rules", icon: "check", manifest: "AGENTS.md", shared: null, hint: "notes kept beside the rules" },
};

export const BY_PLURAL: Record<string, BundleKind> = {
  templates: "template",
  skills: "skill",
  docs: "doc",
  agents: "agent",
  rules: "rule",
};

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function isValidName(name: string): boolean {
  return NAME_RE.test(name) && !name.includes("..");
}

export function isValidBundlePath(path: string): boolean {
  if (!path || path.length > 512 || path.startsWith("/") || path.includes("\0")) return false;
  return !path.split("/").some((seg) => seg === ".." || seg === ".");
}

/* Parses YAML-like frontmatter and body from an AGENT.md file. */
export function parseAgentProfile(text: string, fallbackName: string): AgentProfile {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {
      name: fallbackName,
      description: "",
      model: "",
      skills: [],
      allow: [],
      ask: [],
      deny: [],
      defaultAction: "ask",
      prompt: text.trim(),
    };
  }
  const front = match[1];
  const prompt = match[2].trim();
  const scalar = (key: string) => {
    const m = front.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  const inlineList = (key: string) => {
    const m = front.match(new RegExp(`^\\s*${key}:\\s*\\[(.*)\\]\\s*$`, "m"));
    if (!m || !m[1].trim()) return [];
    return m[1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  };
  const def = scalar("default");
  const defaultAction: ToolAction = def === "allow" || def === "deny" ? def : "ask";
  return {
    name: scalar("name") || fallbackName,
    description: scalar("description"),
    model: scalar("model"),
    skills: inlineList("skills"),
    allow: inlineList("allow"),
    ask: inlineList("ask"),
    deny: inlineList("deny"),
    defaultAction,
    prompt,
  };
}

/* Serializes an AgentProfile back to AGENT.md frontmatter + markdown prompt. */
export function composeAgentProfile(p: AgentProfile): string {
  const lines = ["---", `name: ${p.name}`, `description: ${JSON.stringify(p.description)}`];
  if (p.model) lines.push(`model: ${p.model}`);
  if (p.skills.length) lines.push(`skills: [${p.skills.join(", ")}]`);
  lines.push("tools:");
  if (p.allow.length) lines.push(`  allow: [${p.allow.join(", ")}]`);
  if (p.ask.length) lines.push(`  ask: [${p.ask.join(", ")}]`);
  if (p.deny.length) lines.push(`  deny: [${p.deny.join(", ")}]`);
  lines.push(`default: ${p.defaultAction}`, "---", "", p.prompt.trim(), "");
  return lines.join("\n");
}
