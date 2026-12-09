import workCss from "./work.css" with { type: "text" };
import type { NavLink, SiteUiAssets, State, TabItem } from "../../../lib";
import { band, box, btn, escapeHtml, icon, pill, renderPage, tabs } from "../../../lib";
import { renderMarkdown } from "./markdown";
import type {
  AgentProfile,
  BundleFile,
  BundleKind,
  BundleSummary,
  CliToken,
  ImportableRepo,
  PlanItem,
  ProjectBuildRun,
  ProjectGitInfo,
  ProjectSummary,
  SearchHit,
  TaskItem,
  TaskState,
  ToolAction,
  WorkServerStatus,
} from "./types";
import { AGENT_ACTIONS, AGENT_VOCABULARY, GLOBAL_RULES, KINDS } from "./types";

const SVG = (inner: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

const STATE_ICON: Record<TaskState, string> = {
  todo: SVG('<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/>'),
  doing: SVG('<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>'),
  done: SVG('<circle cx="8" cy="8" r="6"/><path d="M5.5 8.2l1.8 1.8 3.4-3.6"/>'),
};
const PLAN_ICON = SVG('<path d="M3 13V3"/><path d="M3 3h8l-1.5 2.5L11 8H3"/>');
const FILE_ICON = SVG('<path d="M9 1.8H4.2a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.6z"/><path d="M9 1.8v3.8h3.8"/>');
const FOLDER_ICON = SVG('<path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/>');
const MD_ICON = SVG('<rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 10V6l2 2 2-2v4M11 6v4m-1.5-1.5L11 10l1.5-1.5"/>');

const STATE_NAMES: Record<TaskState, string> = { todo: "To do", doing: "Doing", done: "Done" };
const PRIORITIES: Record<number, string> = { 0: "low", 1: "normal", 2: "high" };
const NEXT_MOVES: Record<TaskState, readonly [TaskState, string][]> = {
  todo: [
    ["doing", "Start"],
    ["done", "Mark done"],
  ],
  doing: [
    ["done", "Mark done"],
    ["todo", "Move back to to do"],
  ],
  done: [["todo", "Reopen"]],
};
const BUILD_STATE: Record<string, State> = { succeeded: "ok", failed: "fail", running: "warn", queued: "warn" };

export const WORK_LINKS: readonly NavLink[] = [
  ["projects", "/", "Projects"],
  ["tasks", "/tasks", "Tasks"],
  ["agents", "/agents", "Agents"],
  ["templates", "/templates", "Templates"],
  ["search", "/search", "Search"],
];

const EDITOR_SCRIPT = `<script data-site-csp>
(() => {
  document.querySelectorAll('textarea.editor').forEach(t => {
    t.addEventListener('keydown', ev => {
      if (ev.key === 'Tab' && !ev.shiftKey) { ev.preventDefault(); t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end'); }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); t.form.requestSubmit(); }
    });
  });
  const panes = document.querySelector('.panes[data-md]');
  if (panes) {
    const text = panes.querySelector('textarea'), out = panes.querySelector('.preview');
    let timer = null, last = null;
    const render = () => {
      if (text.value === last) return;
      last = text.value;
      const params = new URLSearchParams({ text: text.value });
      const csrfInput = text.form && text.form.querySelector('input[name=csrf]');
      if (csrfInput && csrfInput.value) params.set('csrf', csrfInput.value);
      fetch('/render', { method: 'POST', body: params, credentials: 'same-origin' })
        .then(r => r.text()).then(h => { out.innerHTML = h; });
    };
    const mode = m => {
      panes.classList.toggle('split', m === 'split');
      panes.classList.toggle('preview-only', m === 'preview');
      document.querySelectorAll('.modes button[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
      if (m !== 'write') render();
      try { localStorage.setItem('work-md-mode', m); } catch {}
    };
    document.querySelectorAll('.modes button[data-mode]').forEach(b => b.addEventListener('click', ev => { ev.preventDefault(); mode(b.dataset.mode); }));
    text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 250); });
    let saved = 'split';
    try { saved = localStorage.getItem('work-md-mode') || 'split'; } catch {}
    mode(saved);
  }
  document.querySelectorAll('input[type=file][data-auto]').forEach(i => i.addEventListener('change', () => i.form.requestSubmit()));
})();
</script>`;

export function purl(pname: string, rest = ""): string {
  return `/p/${encodeURIComponent(pname)}${rest}`;
}

export function burl(kind: BundleKind, name: string, rest = ""): string {
  if (kind === "doc" || (kind === "rule" && name !== GLOBAL_RULES)) {
    return `/p/${encodeURIComponent(name)}/${KINDS[kind].plural}${rest}`;
  }
  return `/${KINDS[kind].plural}/${encodeURIComponent(name)}${rest}`;
}

function ago(stamp: string | null): string {
  if (!stamp) return "—";
  const ms = Date.parse(stamp);
  if (!Number.isFinite(ms)) return stamp;
  const sec = Math.max(0, (Date.now() - ms) / 1000);
  for (const [unit, size] of [
    ["y", 86400 * 365],
    ["mo", 86400 * 30],
    ["d", 86400],
    ["h", 3600],
    ["m", 60],
  ] as const) {
    if (sec >= size) return `${Math.floor(sec / size)}${unit} ago`;
  }
  return "just now";
}

function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\.git$/, "");
}

function field(label: string, control: string): string {
  return `<label>${escapeHtml(label)}${control}</label>`;
}

function optionsHtml(items: readonly (readonly [string, string])[], chosen: string, blank: string | null = "—"): string {
  const e = escapeHtml;
  const first = blank !== null ? `<option value="">${e(blank)}</option>` : "";
  return first + items.map(([v, l]) => `<option value="${e(v)}"${v === chosen ? " selected" : ""}>${e(l)}</option>`).join("");
}

function formWrap(action: string, fields: string, save = "Save", deleteConfirm?: string): string {
  const e = escapeHtml;
  const del = deleteConfirm
    ? `<button type=submit name=delete value=1 class="danger" data-confirm="${e(deleteConfirm)}">Delete</button>`
    : "<span></span>";
  return `<form method=post action="${e(action)}" class=form>${fields}<div class=foot>${del}<button class=primary>${e(save)}</button></div></form>`;
}

function mdEditor(name: string, value: string, placeholder = ""): string {
  const e = escapeHtml;
  return (
    '<div class=modes><button type=button data-mode=write>Write</button><button type=button data-mode=split>Split</button>' +
    '<button type=button data-mode=preview>Preview</button><span class=spacer></span><span class=hint>markdown</span></div>' +
    `<div class="panes short" data-md><textarea class=editor name="${e(name)}" placeholder="${e(placeholder)}">${e(value)}</textarea><div class="preview md"></div></div>`
  );
}

function itemRow(ic: string, titleHtml: string, sub = "", aside = "", href?: string, icClass = ""): string {
  const ttl = href ? `<a class=ttl href="${escapeHtml(href)}">${titleHtml}</a>` : `<span class=ttl>${titleHtml}</span>`;
  return `<div class=it><span class="ic ${icClass}">${ic}</span><div class=main>${ttl}${sub ? `<div class=sub>${sub}</div>` : ""}</div>${aside ? `<div class=aside>${aside}</div>` : ""}</div>`;
}

function itemsWrap(rows: string[], empty: string): string {
  return rows.length ? rows.join("") : `<div class=empty-it>${empty}</div>`;
}

function segSwitch(choices: readonly (readonly [string, string, string, boolean])[]): string {
  return (
    "<div class=seg>" +
    choices.map(([href, ico, label, on]) => `<a href="${escapeHtml(href)}" class="${on ? "on" : ""}">${ico}${escapeHtml(label)}</a>`).join("") +
    "</div>"
  );
}

function adderBar(assets: SiteUiAssets, action: string, placeholder: string, hidden: Record<string, string> = {}, pick = ""): string {
  const e = escapeHtml;
  const h = Object.entries(hidden)
    .map(([k, v]) => `<input type=hidden name="${e(k)}" value="${e(v)}">`)
    .join("");
  return `<form method=post action="${e(action)}" class=joined style="flex:1">${h}${pick}<input name=quick placeholder="${e(placeholder)}" autocomplete=off required><button>${icon(assets, "plus")}Add</button></form>`;
}

function planProgress(p: PlanItem): string {
  const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
  return `<span class=progress><span class=bar><i class="${pct === 100 ? "ok" : "warn"}" style="width:${pct}%"></i></span>${pct}%</span>`;
}

export function renderWorkPage(
  assets: SiteUiAssets,
  opts: { title: string; body: string; user: string | null; here: string; active: string; flash?: string; withEditor?: boolean },
): string {
  return renderPage(assets, {
    site: "work",
    title: opts.title,
    body: opts.body + (opts.withEditor ? EDITOR_SCRIPT : ""),
    links: WORK_LINKS,
    active: opts.active,
    user: opts.user,
    here: opts.here,
    flash: opts.flash,
    extraCss: workCss,
    accountMenuItems: opts.user ? [["/settings", "Settings", "settings"]] : undefined,
  });
}

/* Renders / — Projects list with namespace tabs, search, Import from git, New project. */
export function renderProjectsPage(
  assets: SiteUiAssets,
  allProjects: ProjectSummary[],
  opts: { ns: string; q: string },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const spaces = [...new Set(allProjects.map((p) => p.namespace).filter(Boolean))].sort();
  const needle = opts.q.trim().toLowerCase();
  const shown = allProjects
    .filter((p) => (!opts.ns || p.namespace === opts.ns) && (!needle || `${p.namespace}/${p.name} ${p.description}`.toLowerCase().includes(needle)))
    .sort((a, b) => Date.parse(b.pushed || b.updated) - Date.parse(a.pushed || a.updated));

  const tabItems: TabItem[] = [
    ["/", "All", "folder", allProjects.length, "", !opts.ns],
    ...spaces.map((s): TabItem => [`/?ns=${encodeURIComponent(s)}`, s, "org", allProjects.filter((p) => p.namespace === s).length, "", s === opts.ns]),
  ];
  const bandHtml = band(assets, "Projects", "folder", { items: tabItems });
  const keepNs = opts.ns ? `<input type=hidden name=ns value="${e(opts.ns)}">` : "";
  const toolbar =
    `<div class=tb><form method=get class=joined>${keepNs}<input name=q value="${e(opts.q)}" placeholder="Search projects…">` +
    `<button class=ghost>${icon(assets, "search")}</button></form>` +
    `${btn(assets, "/import", "Import from git", "download")}${btn(assets, "/new", "New project", "plus", { primary: true })}</div>`;

  const rows = shown.map((p) => {
    const ns = p.namespace ? `${e(p.namespace)} <span class=sep>/</span> ` : "";
    const desc = p.description ? `<span class=desc>${e(p.description)}</span>` : "";
    const st = p.build ? BUILD_STATE[p.build] : undefined;
    const aside =
      (p.language ? `<span class=chip>${e(p.language)}</span>` : "") +
      (p.version ? `<span class=chip>${e(p.version)}</span>` : "") +
      `<span title="doing / to do">${STATE_ICON.doing} ${p.doing} · ${STATE_ICON.todo} ${p.todo}</span>` +
      (st && p.build ? pill(st, p.build) : "");
    return `<div class=it><span class=ic>${icon(assets, "repo")}</span><div class=main><a class=ttl href="${purl(p.name)}">${ns}${e(p.name)}</a>${desc}<div class=sub>Updated ${e(ago(p.pushed || p.updated))}</div></div><div class=aside>${aside}</div></div>`;
  });

  const listing = rows.length
    ? `<div class=list>${rows.join("")}</div>`
    : '<div class=empty-it>No projects yet: register one with <code>work project add</code>, make one, or import from git.</div>';

  return renderWorkPage(assets, { ...ctx, title: "projects", body: bandHtml + toolbar + listing, active: "projects" });
}

/* Renders /new — Create new project form. */
export function renderNewProjectPage(assets: SiteUiAssets, ctx: { user: string | null; here: string; flash?: string }): string {
  const bandHtml = band(assets, "New project", "plus", { crumbs: [["/", "projects"]] });
  const fields =
    field("Name", '<input name=name required pattern="[A-Za-z0-9._-]+" autofocus>') +
    `<div class=two>${field("Namespace", "<input name=namespace>")}${field("Language", "<input name=language>")}</div>` +
    field("Description", "<input name=description>") +
    field("Remote", '<input name=remote placeholder="https://git.bresilla.com/owner/name">');
  return renderWorkPage(assets, {
    ...ctx,
    title: "new project",
    body: bandHtml + `<div class=cols><div>${box(assets, "Project", formWrap("/projects", fields, "Create"), "folder")}</div></div>`,
    active: "projects",
  });
}

/* Renders /import — Import repositories from git.bresilla.com grouped by owner. */
export function renderImportPage(assets: SiteUiAssets, repos: ImportableRepo[], ctx: { user: string | null; here: string; flash?: string }): string {
  const e = escapeHtml;
  const bandHtml = band(assets, "Import from git", "download", { crumbs: [["/", "projects"]] });
  if (!repos.length) {
    return renderWorkPage(assets, {
      ...ctx,
      title: "import",
      body: bandHtml + '<div class=box><div class=empty-it>Every repository on git is registered.</div></div>',
      active: "projects",
    });
  }
  const byOwner = new Map<string, ImportableRepo[]>();
  for (const r of [...repos].sort((a, b) => a.fullName.localeCompare(b.fullName))) {
    const list = byOwner.get(r.owner) ?? [];
    list.push(r);
    byOwner.set(r.owner, list);
  }
  const groups = [...byOwner.entries()]
    .map(([owner, list]) =>
      box(
        assets,
        owner,
        `<div class=picks>${list.map((r) => `<label><input type=checkbox name=repo value="${e(r.fullName)}"><span>${e(r.name)}</span></label>`).join("")}</div>`,
        "org",
        String(list.length),
      ),
    )
    .join("");
  const bar = `<div class=tb><span class=mute>${repos.length} repositories on git are not projects here yet.</span><span class=spacer></span><button>${icon(assets, "download")}Import selected</button></div>`;
  return renderWorkPage(assets, { ...ctx, title: "import", body: bandHtml + `<form method=post action="/import">${bar}${groups}</form>`, active: "projects" });
}

function projectBand(
  assets: SiteUiAssets,
  p: ProjectSummary,
  view: "tasks" | "plans" | "docs" | "rules" | "builds" | "git" | "edit",
  openTasks: number,
  openPlans: number,
): string {
  const e = escapeHtml;
  const base = purl(p.name);
  const tabItems: TabItem[] = [
    [base, "Tasks", "check", openTasks, "", view === "tasks"],
    [`${base}/plans`, "Plans", "pin", openPlans, "", view === "plans"],
    [`${base}/docs`, "Docs", "news", "", "", view === "docs"],
    [`${base}/rules`, "Rules", "check", "", "", view === "rules"],
    [`${base}?v=builds`, "Builds", "builds", "", "", view === "builds"],
    [`${base}?v=git`, "Git", "code", "", "", view === "git"],
    [`${base}?v=edit`, "Settings", "settings", "", "", view === "edit"],
  ];
  const ns = p.namespace ? `<a href="/?ns=${encodeURIComponent(p.namespace)}">${e(p.namespace)}</a> <span class=sep>/</span> ` : "";
  const st = p.build ? BUILD_STATE[p.build] : undefined;
  const links =
    (st && p.build ? pill(st, p.build) : "") +
    (p.version ? `<span class=chip>${e(p.version)}</span>` : "") +
    (p.gitea ? btn(assets, `https://git.bresilla.com/${p.gitea}`, "git", "repo", { small: true }) : "") +
    (p.buildUrl ? btn(assets, p.buildUrl, "build", "builds", { small: true }) : "");
  const head = `<div class=head><div class=title>${icon(assets, "repo")}${ns}<a href="${base}">${e(p.name)}</a></div><div class=summary>${links}</div></div>`;
  return `<div class=band>${head}${tabs(assets, tabItems)}</div>`;
}

function projectSide(assets: SiteUiAssets, p: ProjectSummary): string {
  const e = escapeHtml;
  const facts: [string, string][] = [
    ["language", p.language],
    ["version", p.version || ""],
    ["pushed", p.pushed ? ago(p.pushed) : ""],
    ["issues", p.gitea ? `${p.issues} open` : ""],
    ["pulls", p.gitea ? `${p.pulls} open` : ""],
  ].filter(([, v]) => Boolean(v)) as [string, string][];
  const kv = facts.map(([k, v]) => `<dt>${k}</dt><dd>${e(v)}</dd>`).join("");
  const tagChips = p.tags.length ? `<div class=chips style="margin-top:var(--s3)">${p.tags.map((t) => `<span class=chip>${e(t)}</span>`).join("")}</div>` : "";
  const aboutBody = (p.description ? `<div class=notes style="margin-bottom:var(--s3)">${e(p.description)}</div>` : "") + `<dl class=kv>${kv}</dl>${tagChips}`;

  const agentChips = p.agents.map((a) => `<a class=chip href="/agents/${encodeURIComponent(a)}">${e(a)}</a>`).join("");
  const teamBox = box(
    assets,
    "Agents",
    agentChips ? `<div class=chips>${agentChips}</div>` : `<span class=mute>none chosen · <a href="${purl(p.name, "?v=edit")}">pick in settings</a></span>`,
    "user",
  );

  const remoteRows = p.remotes.map((r) => itemRow(icon(assets, "globe"), e(shortUrl(r.url)), e(r.name), "", r.url.startsWith("http") ? r.url : undefined));
  if (p.buildUrl) remoteRows.push(itemRow(icon(assets, "builds"), e(shortUrl(p.buildUrl)), "build", "", p.buildUrl));

  const checkoutRows = Object.entries(p.checkouts)
    .sort(([, a], [, b]) => Date.parse(b.seen) - Date.parse(a.seen))
    .map(([machine, c]) => itemRow(icon(assets, "drive"), e(machine), `<code>${e(c.path)}</code> · seen ${e(ago(c.seen))}`));

  return (
    `<div class=side>${box(assets, "About", aboutBody, "book")}${teamBox}` +
    `${box(assets, "Remotes", itemsWrap(remoteRows, "no remotes"), "globe", "", false)}` +
    `${box(assets, "Checkouts", itemsWrap(checkoutRows, "not checked out by work yet"), "drive", "", false)}</div>`
  );
}

function taskRowHtml(t: TaskItem, back: string, every: boolean): string {
  const e = escapeHtml;
  const href = `${purl(t.project)}/t/${t.number}`;
  const nextState: TaskState = t.state === "todo" ? "doing" : t.state === "doing" ? "done" : "todo";
  const nextLabel = t.state === "todo" ? "Start" : t.state === "doing" ? "Done" : "Reopen";
  const projPrefix = every ? `<a href="${purl(t.project)}">${e(t.project)}</a> ` : "";
  const subParts = [
    `#${t.number}`,
    t.plan !== null ? `<a href="${purl(t.project)}/plans/${t.plan}">${e(t.planTitle || `plan #${t.plan}`)}</a>` : "",
    t.issue !== null ? `issue #${t.issue}` : "",
    t.due ? `due ${e(t.due)}` : "",
    `updated ${e(ago(t.updated))}`,
  ].filter(Boolean);
  const aside =
    (t.priority >= 2 ? pill("fail", "high") : t.priority <= 0 ? pill("none", "low") : "") +
    `<form class=inline method=post action="${e(href)}"><input type=hidden name=state value="${nextState}"><input type=hidden name=back value="${e(back)}"><button class="ghost small">${nextLabel}</button></form>`;
  return itemRow(STATE_ICON[t.state], `${projPrefix}${e(t.title)}`, subParts.join(" · "), aside, href, t.state);
}

function taskBoxHtml(allItems: TaskItem[], show: string, back: string, every = false): string {
  const openItems = allItems.filter((t) => t.state !== "done");
  const doneItems = allItems.filter((t) => t.state === "done");
  const baseBack = back.replace(/[?&]show=done/, "");
  const sep = baseBack.includes("?") ? "&" : "?";
  const switcher = segSwitch([
    [baseBack || "/", STATE_ICON.todo, `${openItems.length} Open`, show !== "done"],
    [`${baseBack}${sep}show=done`, STATE_ICON.done, `${doneItems.length} Done`, show === "done"],
  ]);
  const shown = show === "done" ? doneItems : openItems;
  return `<div class=tb>${switcher}</div><div class=box>${itemsWrap(shown.map((t) => taskRowHtml(t, back, every)), "no tasks here")}</div>`;
}

/* Renders /p/<name> across Tasks, Builds, Git, and Settings views. */
export function renderProjectView(
  assets: SiteUiAssets,
  p: ProjectSummary,
  view: "tasks" | "builds" | "git" | "edit",
  data: {
    tasks: TaskItem[];
    plans: PlanItem[];
    builds?: ProjectBuildRun[];
    git?: ProjectGitInfo | null;
    allAgents?: string[];
    hasGiteaToken?: boolean;
    show?: string;
  },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = purl(p.name);
  const openTasks = data.tasks.filter((t) => t.state !== "done").length;
  const openPlans = data.plans.filter((l) => l.state === "open").length;
  let main = "";

  if (view === "builds") {
    const runs = data.builds ?? [];
    const rows = runs.map((r) => {
      const st = BUILD_STATE[r.status] ?? "none";
      const ic = st === "ok" ? STATE_ICON.done : st === "fail" ? icon(assets, "x") : STATE_ICON.doing;
      return itemRow(ic, e(r.status), `<code>${e(r.commit.slice(0, 8))}</code> · ${e(r.branch)} · ${e(ago(r.createdAt))}`, e((r.error || "").slice(0, 80)), undefined, st);
    });
    main = box(
      assets,
      "Builds",
      itemsWrap(rows, p.gitea ? "no builds yet" : "build.bresilla.com does not build this project."),
      "builds",
      p.buildUrl ? `<a href="${e(p.buildUrl)}">${e(p.gitea || p.name)}</a>` : "",
      false,
    );
  } else if (view === "git") {
    const g = data.git;
    if (!p.gitea || !g) {
      main = box(
        assets,
        "Git",
        `<div class=empty-it>No repository on git.bresilla.com yet · <a href="${base}?v=edit">create it in settings</a></div>`,
        "code",
        "",
        false,
      );
    } else {
      const web = `https://git.bresilla.com/${p.gitea}`;
      const commits = g.commits.map((c) => itemRow(icon(assets, "history"), e(c.message), `<code>${e(c.sha.slice(0, 10))}</code> · ${e(c.author)} · ${e(ago(c.date))}`, "", c.url));
      const tagChips = g.tags.map((t) => `<a class=chip href="${e(web)}/src/tag/${encodeURIComponent(t.name)}">${e(t.name)}</a>`).join("");
      const issues = g.issues.map((i) => itemRow(STATE_ICON.todo, e(i.title), `#${i.number} · ${e(ago(i.updatedAt))}`, "", i.url));
      const pulls = g.pulls.map((pr) => itemRow(icon(assets, "pull"), e(pr.title), `#${pr.number} · ${e(ago(pr.updatedAt))}`, "", pr.url));
      main =
        box(assets, "Commits", itemsWrap(commits, "no commits"), "history", `<a href="${e(web)}/commits/branch/${encodeURIComponent(g.branch)}">${e(g.branch)}</a>`, false) +
        box(assets, "Tags", tagChips ? `<div class=chips>${tagChips}</div>` : '<span class=mute>no tags</span>', "pin") +
        box(
          assets,
          "Issues",
          itemsWrap(issues, "no open issues"),
          "news",
          `<form method=post action="${base}/import-issues" style="display:inline"><button class="ghost small">Import as tasks</button></form> <a href="${e(web)}/issues">all</a>`,
          false,
        ) +
        box(assets, "Pull requests", itemsWrap(pulls, "no open pull requests"), "pull", `<a href="${e(web)}/pulls">all</a>`, false);
    }
  } else if (view === "edit") {
    const remotesText = p.remotes.map((r) => `${r.name} ${r.url}`).join("\n");
    const agentNames = [...new Set([...(data.allAgents ?? []), ...p.agents])].sort();
    const picks = agentNames
      .map((a) => `<label><input type=checkbox name=agents value="${e(a)}"${p.agents.includes(a) ? " checked" : ""}><span>${e(a)}</span></label>`)
      .join("");
    const fields =
      `<div class=two>${field("Namespace", `<input name=namespace value="${e(p.namespace)}">`)}${field("Language", `<input name=language value="${e(p.language)}">`)}</div>` +
      field("Description", `<input name=description value="${e(p.description)}">`) +
      field("Tags", `<input name=tags value="${e(p.tags.join(", "))}" placeholder="comma, separated">`) +
      field("Remotes, one per line: name url", `<textarea name=remotes rows=4 placeholder="origin https://git.bresilla.com/owner/name">${e(remotesText)}</textarea>`) +
      `<div class=group>Agents for this project — named in its AGENTS.md<div class=picks>${picks || '<span class=mute>no agents yet</span>'}</div></div><input type=hidden name=agents_form value=1>`;
    main = box(assets, "Settings", formWrap(base, fields, "Save", `Delete ${p.name} with all its tasks and plans?`), "settings");
    if (!p.gitea) {
      const repoFields =
        `<div class=two>${field("Owner — you, or an organisation", `<input name=owner value="${e(p.namespace)}" placeholder="your name">`)}` +
        `<label>Visibility<span style="display:flex;align-items:center;gap:8px;height:var(--h)"><input type=checkbox name=private value=1 style="width:auto" checked> private</span></label></div>`;
      const hint = data.hasGiteaToken ? "" : '<p class=mute style="margin-top:0">Needs a git.bresilla.com token with write access, on the Settings page.</p>';
      main += `<div style="height:var(--s4)"></div>${box(assets, "Repository", hint + formWrap(`${base}/repo`, repoFields, "Create on git.bresilla.com"), "repo")}`;
    }
  } else {
    const show = data.show || "open";
    const here = base + (show === "done" ? "?show=done" : "");
    const toolbar = `<div class=tb>${adderBar(assets, `${base}/tasks`, "New task — +plan !high", { back: here })}${btn(assets, `${base}/plans`, "Plans", "pin")}</div>`;
    main = toolbar + taskBoxHtml(data.tasks, show, here);
  }

  const body = projectBand(assets, p, view, openTasks, openPlans) + `<div class=cols><div>${main}</div>${projectSide(assets, p)}</div>`;
  return renderWorkPage(assets, { ...ctx, title: view === "tasks" ? p.name : `${view} · ${p.name}`, body, active: "projects" });
}

/* Renders /p/<name>/t/<n> — Task detail with markdown editor and Status sidebar. */
export function renderTaskPage(
  assets: SiteUiAssets,
  p: ProjectSummary,
  t: TaskItem,
  plans: PlanItem[],
  openTasks: number,
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = purl(p.name);
  const here = `${base}/t/${t.number}`;
  const statePill = pill(t.state === "done" ? "ok" : t.state === "doing" ? "warn" : "none", STATE_NAMES[t.state]);
  const titleRow =
    `<div class=title-row><h2>${e(t.title)} <span class=num>#${t.number}</span></h2><span class=end>${btn(assets, base, "All tasks", "check")}</span></div>` +
    `<div class=meta-row>${statePill}<span>opened ${e(ago(t.created))} · updated ${e(ago(t.updated))}${t.doneAt ? ` · done ${e(ago(t.doneAt))}` : ""}</span></div>`;

  const fields =
    field("Title", `<input name=title value="${e(t.title)}" required>`) +
    field("Notes — markdown", mdEditor("notes", t.notes, "What it takes, links, decisions…")) +
    `<div class=two>` +
    field("State", `<select name=state>${optionsHtml([["todo", "To do"], ["doing", "Doing"], ["done", "Done"]], t.state, null)}</select>`) +
    field("Priority", `<select name=priority>${optionsHtml([["2", "high"], ["1", "normal"], ["0", "low"]], String(t.priority), null)}</select>`) +
    field("Plan", `<select name=plan>${optionsHtml(plans.map((l) => [String(l.number), l.title]), t.plan !== null ? String(t.plan) : "")}</select>`) +
    field("Due", `<input type=date name=due value="${e(t.due || "")}">`) +
    field("Issue on git — closes when done", `<input name=issue value="${t.issue ?? ""}" placeholder="#" inputmode=numeric>`) +
    `</div><input type=hidden name=back value="${e(here)}">`;

  const moves = NEXT_MOVES[t.state]
    .map(
      ([to, label]) =>
        `<form method=post action="${here}"><input type=hidden name=state value=${to}><input type=hidden name=back value="${e(here)}"><button class=ghost style="width:100%">${label}</button></form>`,
    )
    .join("");
  const sideFacts: [string, string][] = [
    ["state", STATE_NAMES[t.state]],
    ["priority", PRIORITIES[t.priority] ?? "normal"],
    ["plan", t.planTitle || "none"],
    ["due", t.due || "none"],
  ];
  const side = box(
    assets,
    "Status",
    `<dl class=kv>${sideFacts.map(([k, v]) => `<dt>${k}</dt><dd>${e(v)}</dd>`).join("")}</dl><div style="display:grid;gap:var(--s2);margin-top:var(--s4)">${moves}</div>`,
    "check",
  );

  const openPlans = plans.filter((l) => l.state === "open").length;
  const body =
    projectBand(assets, p, "tasks", openTasks, openPlans) +
    titleRow +
    `<div class=cols><div>${box(assets, "", formWrap(here, fields, "Save", `Delete task #${t.number}?`))}</div><div class=side>${side}</div></div>`;
  return renderWorkPage(assets, { ...ctx, title: `#${t.number} ${t.title} · ${p.name}`, body, active: "projects", withEditor: true });
}

/* Renders /p/<name>/plans — Open/Closed plans list + inline create bar. */
export function renderPlansPage(
  assets: SiteUiAssets,
  p: ProjectSummary,
  plans: PlanItem[],
  openTasks: number,
  show: string,
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = purl(p.name);
  const openPlans = plans.filter((l) => l.state === "open");
  const closedPlans = plans.filter((l) => l.state === "closed");
  const switcher = segSwitch([
    [`${base}/plans`, PLAN_ICON, `${openPlans.length} Open`, show !== "closed"],
    [`${base}/plans?show=closed`, STATE_ICON.done, `${closedPlans.length} Closed`, show === "closed"],
  ]);
  const rows = (show === "closed" ? closedPlans : openPlans).map((l) =>
    itemRow(PLAN_ICON, e(l.title), `${l.total - l.done} open · ${l.done} done · updated ${e(ago(l.updated))}`, planProgress(l), `${base}/plans/${l.number}`),
  );
  const createBar = `<div class=tb><form method=post action="${base}/plans" class=joined><input name=title placeholder="New plan — a title; notes after" autocomplete=off required><button>${icon(assets, "plus")}Create</button></form></div>`;
  const main = createBar + `<div class=tb>${switcher}</div><div class=box>${itemsWrap(rows, "no plans here")}</div>`;
  const body = projectBand(assets, p, "plans", openTasks, openPlans.length) + `<div class=cols><div>${main}</div>${projectSide(assets, p)}</div>`;
  return renderWorkPage(assets, { ...ctx, title: `plans · ${p.name}`, body, active: "projects" });
}

/* Renders /p/<name>/plans/<n> (+ ?v=edit) — Plan detail, markdown notes, plan-scoped tasks. */
export function renderPlanPage(
  assets: SiteUiAssets,
  p: ProjectSummary,
  plan: PlanItem,
  tasks: TaskItem[],
  counts: { openTasks: number; openPlans: number },
  opts: { editing: boolean; show: string },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = purl(p.name);
  const here = `${base}/plans/${plan.number}`;
  const statePill = pill(plan.state === "closed" ? "ok" : "warn", plan.state);
  const titleRow =
    `<div class=title-row><h2>${e(plan.title)}</h2><span class=end>${
      opts.editing ? btn(assets, here, "Back to plan") : btn(assets, `${here}?v=edit`, "Edit", "settings")
    }${btn(assets, `${base}/plans`, "All plans", "pin")}</span></div>` +
    `<div class=meta-row>${statePill}${planProgress(plan)}<span>${plan.total - plan.done} open · ${plan.done} done · updated ${e(ago(plan.updated))}</span></div>`;

  let main: string;
  if (opts.editing) {
    const fields =
      field("Title", `<input name=title value="${e(plan.title)}" required>`) +
      field("State", `<select name=state>${optionsHtml([["open", "open"], ["closed", "closed"]], plan.state, null)}</select>`) +
      field("Notes — markdown", mdEditor("notes", plan.notes, "Why this plan, what done looks like…"));
    main = titleRow + box(assets, "", formWrap(here, fields, "Save", "Delete this plan? Its tasks stay."));
  } else {
    const viewUrl = here + (opts.show === "done" ? "?show=done" : "");
    const notes = plan.notes ? box(assets, "Notes", `<div class=md>${renderMarkdown(plan.notes)}</div>`, "book") + '<div style="height:var(--s4)"></div>' : "";
    const bar = `<div class=tb>${adderBar(assets, `${base}/tasks`, "New task in this plan — !high", { plan: String(plan.number), back: viewUrl })}</div>`;
    main = titleRow + notes + bar + taskBoxHtml(tasks, opts.show, viewUrl);
  }
  const body = projectBand(assets, p, "plans", counts.openTasks, counts.openPlans) + main;
  return renderWorkPage(assets, { ...ctx, title: `${plan.title} · ${p.name}`, body, active: "projects", withEditor: opts.editing });
}

/* Renders /tasks — All tasks across projects with per-project tabs and Open/Done switch. */
export function renderAllTasksPage(
  assets: SiteUiAssets,
  allTasks: TaskItem[],
  projects: ProjectSummary[],
  opts: { project: string; show: string },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const openBy = new Map<string, number>();
  for (const t of allTasks) {
    if (t.state !== "done") openBy.set(t.project, (openBy.get(t.project) ?? 0) + 1);
  }
  const totalOpen = [...openBy.values()].reduce((a, b) => a + b, 0);
  const tabItems: TabItem[] = [
    ["/tasks", "All", "check", totalOpen, "", !opts.project],
    ...projects
      .filter((p) => (openBy.get(p.name) ?? 0) > 0 || p.name === opts.project)
      .map((p): TabItem => [`/tasks?project=${encodeURIComponent(p.name)}`, p.name, "folder", openBy.get(p.name) ?? 0, "", p.name === opts.project]),
  ];
  const here = `/tasks${opts.project ? `?project=${encodeURIComponent(opts.project)}` : ""}`;
  const viewUrl = here + (opts.show === "done" ? `${opts.project ? "&" : "?"}show=done` : "");
  const bandHtml = band(assets, "Tasks", "check", {
    summary: opts.project ? btn(assets, purl(opts.project), opts.project, "repo", { small: true }) : "",
    items: tabItems,
  });

  let bar = "";
  if (projects.length) {
    if (opts.project) {
      bar = `<div class=tb>${adderBar(assets, purl(opts.project, "/tasks"), `New task in ${opts.project} — +plan !high`, { back: viewUrl })}</div>`;
    } else {
      const pick = `<select name=project required style="border-radius:var(--site-radius) 0 0 var(--site-radius);border-right:0;max-width:180px">${optionsHtml(
        projects.map((p) => [p.name, p.name]),
        "",
        "project…",
      )}</select>`;
      bar = `<div class=tb>${adderBar(assets, "/tasks", "New task — +plan !high", { back: viewUrl }, pick)}</div>`;
    }
  }
  const shown = opts.project ? allTasks.filter((t) => t.project === opts.project) : allTasks;
  return renderWorkPage(assets, {
    ...ctx,
    title: "tasks",
    body: bandHtml + bar + taskBoxHtml(shown, opts.show, viewUrl, !opts.project),
    active: "tasks",
  });
}

function agentsHubBand(assets: SiteUiAssets, activeKind: BundleKind, counts: { agent: number; skill: number; rule: number }): string {
  const tabItems: TabItem[] = [
    ["/agents", "Profiles", "user", counts.agent, "", activeKind === "agent"],
    ["/skills", "Skills", "book", counts.skill, "", activeKind === "skill"],
    ["/rules", "Rules", "check", counts.rule, "", activeKind === "rule"],
  ];
  return `<div class=band><div class=head><div class=title>${icon(assets, "user")}<span>Agents</span></div></div>${tabs(assets, tabItems)}</div>`;
}

/* Renders /agents, /skills, /rules, /templates bundle index pages. */
export function renderBundlesPage(
  assets: SiteUiAssets,
  kind: BundleKind,
  bundles: BundleSummary[],
  query: string,
  hubCounts: { agent: number; skill: number; rule: number },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const k = KINDS[kind];
  const needle = query.trim().toLowerCase();
  const shown = bundles.filter((b) => !needle || `${b.name} ${b.description}`.toLowerCase().includes(needle));
  const bandHtml =
    kind === "agent" || kind === "skill" || kind === "rule"
      ? agentsHubBand(assets, kind, hubCounts)
      : band(assets, k.title, k.icon, { summary: `${bundles.length} ${k.plural}` });

  const extra = kind === "skill" ? btn(assets, "/skills/import", "Import", "download") : "";
  const make = extra + btn(assets, `/${k.plural}/new`, `New ${kind}`, "plus", { primary: true });
  const bar = `<div class=tb><form method=get class=joined><input name=q value="${e(query)}" placeholder="Search ${k.plural}…"><button class=ghost>${icon(assets, "search")}</button></form>${make}</div>`;

  const rows = shown.map(
    (b) =>
      `<div class=it><span class=ic>${icon(assets, k.icon)}</span><div class=main><a class=ttl href="${burl(kind, b.name)}">${e(b.name)}</a>${
        b.description ? `<span class=desc>${e(b.description)}</span>` : ""
      }<div class=sub>${b.filesCount} files · ${sizeText(b.size)} · updated ${e(ago(b.updated))}</div></div><div class=aside>${btn(assets, burl(kind, b.name, ".tar.gz"), "", "download", { small: true })}</div></div>`,
  );
  const listing = rows.length
    ? `<div class=list>${rows.join("")}</div>`
    : `<div class=empty-it>No ${k.plural} yet. Push the ones you have with <code>work ${kind} push --all DIR</code>, or make one.</div>`;
  const active = kind === "doc" ? "projects" : kind === "template" ? "templates" : "agents";
  return renderWorkPage(assets, { ...ctx, title: k.plural, body: bandHtml + bar + listing, active });
}

/* Renders /<kind>s/new — New bundle creation form. */
export function renderNewBundlePage(assets: SiteUiAssets, kind: BundleKind, ctx: { user: string | null; here: string; flash?: string }): string {
  const k = KINDS[kind];
  const bandHtml = band(assets, `New ${kind}`, "plus", { crumbs: [[`/${k.plural}`, k.plural]] });
  const example = kind === "template" ? "rust-cli" : "release-notes";
  const fields =
    field("Name", `<input name=name required pattern="[A-Za-z0-9._-]+" autofocus placeholder="e.g. ${example}">`) +
    field("Description", "<input name=description>");
  const note = `<p class=mute style="margin:0">It starts with a <code>${k.manifest}</code>; add more files after.</p>`;
  const inner = box(assets, kind.slice(0, 1).toUpperCase() + kind.slice(1), `${note}<br>${formWrap(`/${k.plural}`, fields, "Create")}`, k.icon);
  const active = kind === "template" ? "templates" : "agents";
  return renderWorkPage(assets, { ...ctx, title: `new ${kind}`, body: bandHtml + `<div class=cols><div>${inner}</div></div>`, active });
}

/* Renders /skills/import — Git repository skill import form. */
export function renderSkillImportPage(assets: SiteUiAssets, ctx: { user: string | null; here: string; flash?: string }): string {
  const bandHtml = band(assets, "Import skills", "download", { crumbs: [["/skills", "skills"]] });
  const fields =
    field("Git repository URL", '<input name=url required autofocus placeholder="https://github.com/owner/repo or owner/repo">') +
    `<div class=two>${field("Branch, tag, or commit (optional)", '<input name=ref placeholder="default branch">')}${field("Subpath (optional)", '<input name=subpath placeholder="e.g. skills/diagram-design">')}</div>` +
    field("Custom skill name (optional)", '<input name=name placeholder="auto-detected from SKILL.md">');
  const note = '<p class=mute style="margin:0">Checks <code>skills/</code> first (plus <code>.agents/skills</code> and root <code>SKILL.md</code>).</p>';
  const inner = box(assets, "From a git repository", `${note}<br>${formWrap("/skills/import", fields, "Import skill")}`, "download");
  return renderWorkPage(assets, { ...ctx, title: "import skills", body: bandHtml + `<div class=cols><div>${inner}</div></div>`, active: "agents" });
}

function bundleBand(
  assets: SiteUiAssets,
  kind: BundleKind,
  bname: string,
  view: "profile" | "edit" | "files" | "settings",
  files: BundleFile[],
  projectCtx?: { project: ProjectSummary; openTasks: number; openPlans: number },
): string {
  if ((kind === "doc" || kind === "rule") && bname !== GLOBAL_RULES && projectCtx) {
    return projectBand(assets, projectCtx.project, kind === "doc" ? "docs" : "rules", projectCtx.openTasks, projectCtx.openPlans);
  }
  const e = escapeHtml;
  const k = KINDS[kind];
  const base = burl(kind, bname);
  const tabItems: TabItem[] =
    kind === "agent"
      ? [
          [base, "Profile", "user", "", "", view === "profile" || view === "edit"],
          [`${base}?v=files`, "Files", "box", files.length, "", view === "files"],
          [`${base}?v=settings`, "Settings", "settings", "", "", view === "settings"],
        ]
      : [
          [base, "Files", k.icon, files.length, "", view === "files"],
          [`${base}?v=settings`, "Settings", "settings", "", "", view === "settings"],
        ];
  const totalBytes = files.reduce((a, f) => a + f.size, 0);
  const head = `<div class=head><div class=title>${icon(assets, k.icon)}<a href="/${k.plural}">${k.plural}</a> <span class=sep>/</span> <a href="${base}">${e(bname)}</a></div><div class=summary><span class=chip>${sizeText(totalBytes)}</span>${btn(assets, `${base}.tar.gz`, "Download", "download", { small: true })}</div></div>`;
  return `<div class=band>${head}${tabs(assets, tabItems)}</div>`;
}

/* Renders /agents/<name> (Profile view & ?v=edit profile editor). */
export function renderAgentProfilePage(
  assets: SiteUiAssets,
  aname: string,
  profile: AgentProfile,
  files: BundleFile[],
  allSkills: string[],
  editing: boolean,
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = burl("agent", aname);
  const ruleChip = (r: string, a: ToolAction) =>
    `<span class="pill ${a === "allow" ? "ok" : a === "ask" ? "warn" : "fail"}" style="font-family:var(--site-code-font)">${e(r)}</span>`;

  if (editing) {
    const skillNames = [...new Set([...allSkills, ...profile.skills])].sort();
    const picks = skillNames
      .map((s) => `<label><input type=checkbox name=skills value="${e(s)}"${profile.skills.includes(s) ? " checked" : ""}><span>${e(s)}</span></label>`)
      .join("");
    const rulesAreas = AGENT_ACTIONS.map((a) =>
      field(
        `${a.slice(0, 1).toUpperCase() + a.slice(1)} — one rule per line`,
        `<textarea name=${a} rows=6 spellcheck=false style="font-family:var(--site-code-font)">${e(profile[a].join("\n"))}</textarea>`,
      ),
    ).join("");
    const fields =
      `<input type=hidden name=name value="${e(aname)}">` +
      field("Role — when to use this agent", `<input name=description value="${e(profile.description)}" required>`) +
      field("Model", `<input name=model value="${e(profile.model)}" placeholder="empty: the default model">`) +
      `<div class=two>${rulesAreas}${field("Anything not listed", `<select name=default>${optionsHtml(AGENT_ACTIONS.map((a) => [a, a]), profile.defaultAction, null)}</select>`)}</div>` +
      `<p class=mute style="margin:0">Rules: ${AGENT_VOCABULARY.map((v) => `<code>${e(v)}</code>`).join(", ")}. Deny wins over ask, ask over allow.</p>` +
      `<div class=group>Skills it loads<div class=picks>${picks || '<span class=mute>no skills yet</span>'}</div></div>` +
      field("Prompt — markdown", mdEditor("prompt", profile.prompt, "Who it is, how it works, what it never does…"));
    const body = bundleBand(assets, "agent", aname, "edit", files) + box(assets, "Profile", formWrap(`${base}/profile`, fields, "Save profile"), "user");
    return renderWorkPage(assets, { ...ctx, title: `edit · ${aname}`, body, active: "agents", withEditor: true });
  }

  const columns = AGENT_ACTIONS.map(
    (a) =>
      `<div><div class=mute style="margin-bottom:6px">${a}</div><div class=chips>${
        profile[a].length ? profile[a].map((r) => ruleChip(r, a)).join("") : '<span class=mute>—</span>'
      }</div></div>`,
  ).join("");
  const tools = `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s4)">${columns}</div><p class=mute style="margin:var(--s4) 0 0">Anything not listed: ${ruleChip(profile.defaultAction, profile.defaultAction)}</p>`;
  const skillSet = new Set(allSkills);
  const skillChips = profile.skills
    .map((s) => (skillSet.has(s) ? `<a class=chip href="/skills/${encodeURIComponent(s)}">${e(s)}</a>` : `<span class=chip style="color:var(--bad)">${e(s)} ?</span>`))
    .join("");
  const side =
    box(assets, "Model", `<span>${profile.model ? e(profile.model) : '<span class=mute>the default</span>'}</span>`, "user") +
    box(assets, "Skills", `<div class=chips>${skillChips || '<span class=mute>none</span>'}</div>`, "book");
  const main =
    box(assets, "Tools", tools, "check") +
    '<div style="height:var(--s3)"></div>' +
    box(assets, "Prompt", `<div class=md>${profile.prompt ? renderMarkdown(profile.prompt) : '<span class=mute>no prompt</span>'}</div>`, "news");
  const head =
    `<div class=title-row><h2>${e(aname)}</h2><span class=end>${btn(assets, `${base}?v=edit`, "Edit profile", "settings")}${btn(assets, burl("agent", aname, "/f/AGENT.md?edit=1"), "AGENT.md", "news")}</span></div>` +
    `<div class=meta-row><span>${e(profile.description)}</span></div>`;
  const body = bundleBand(assets, "agent", aname, "profile", files) + head + `<div class=cols><div>${main}</div><div class=side>${side}</div></div>`;
  return renderWorkPage(assets, { ...ctx, title: aname, body, active: "agents" });
}

/* Renders bundle file tree, settings (?v=settings), and README/SKILL preview. */
export function renderBundlePage(
  assets: SiteUiAssets,
  kind: BundleKind,
  bname: string,
  files: BundleFile[],
  settingsView: boolean,
  projectCtx: { project: ProjectSummary; openTasks: number; openPlans: number } | undefined,
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const k = KINDS[kind];
  const base = burl(kind, bname);
  const active = kind === "doc" ? "projects" : kind === "template" ? "templates" : "agents";

  if (settingsView && kind !== "doc") {
    const fields =
      field("Name", `<input name=rename value="${e(bname)}" required pattern="[A-Za-z0-9._-]+">`) +
      `<p class=mute style="margin:0">The description comes from <code>${k.manifest}</code>.</p>`;
    const main = box(assets, "Settings", formWrap(base, fields, "Save", `Delete the ${kind} ${bname} and all its files?`), "settings");
    return renderWorkPage(assets, {
      ...ctx,
      title: `settings · ${bname}`,
      body: bundleBand(assets, kind, bname, "settings", files, projectCtx) + `<div class=cols><div>${main}</div></div>`,
      active,
    });
  }

  const addForm = `<form method=post action="${base}/new" class=joined><input name=path placeholder="New file — ${e(k.hint)} · end with / for a folder" required autocomplete=off><button>${icon(assets, "plus")}New</button></form>`;
  const uploadForm = `<form method=post action="${base}/upload" enctype="multipart/form-data"><label class=btn style="cursor:pointer">${icon(assets, "download")}Upload<input type=file name=files multiple data-auto hidden></label></form>`;
  const refreshForm =
    kind === "skill" && files.some((f) => f.path === ".work-origin.json")
      ? `<form method=post action="${base}/refresh"><button class=ghost>${icon(assets, "refresh")}Refresh from git</button></form>`
      : "";

  const rows: string[] = [];
  const seenDirs = new Set<string>();
  for (const f of files) {
    const segs = f.path.split("/");
    for (let depth = 1; depth < segs.length; depth++) {
      const folder = segs.slice(0, depth).join("/");
      if (!seenDirs.has(folder)) {
        seenDirs.add(folder);
        const del = `<form method=post action="${burl(kind, bname, `/f/${encodeURIComponent(folder)}`)}"><button class="ghost small" name=delete value=1 data-confirm="Delete ${e(folder)}/?">Delete</button></form>`;
        rows.push(`<div class="it dir" data-dir="${e(folder)}" style="padding-left:calc(var(--s4) + ${(depth - 1) * 18}px)"><span class=ic>${FOLDER_ICON}</span><div class=main><span class=ttl>${e(segs[depth - 1])}/</span></div><div class="aside reveal-hover">${del}</div></div>`);
      }
    }
    if (segs[segs.length - 1] === ".keep") continue;
    const indent = (segs.length - 1) * 18;
    const isMd = /\.(md|markdown)$/i.test(f.path);
    const encPath = f.path.split("/").map(encodeURIComponent).join("/");
    const edit = `<a class="btn sm reveal-hover" href="${burl(kind, bname, `/f/${encPath}?edit=1`)}">Edit</a>`;
    const exec = f.mode & 0o111 ? ' <span class=chip>exec</span>' : "";
    rows.push(`<div class=it style="padding-left:calc(var(--s4) + ${indent}px)"><span class=ic>${isMd ? MD_ICON : FILE_ICON}</span><div class=main><a class=ttl href="${burl(kind, bname, `/f/${encPath}`)}">${e(segs[segs.length - 1])}</a></div><div class=aside>${edit}<span class=hide-sm>${sizeText(f.size)} · ${e(ago(f.updated))}</span>${exec}</div></div>`);
  }

  const realCount = files.filter((f) => !f.path.endsWith(".keep")).length;
  const tree = `<div class="box tree dropzone" data-upload="${base}/upload"><div class=bh>${FOLDER_ICON}<b>${realCount} files</b><span class=end>drop files here</span></div>${itemsWrap(rows, "no files yet")}</div>`;
  const readme = files.find((f) => /^(readme|skill|agents)\.md$/i.test(f.path));
  const preview = readme
    ? `<div class=box style="margin-top:var(--s4)"><div class=bh>${MD_ICON}<b>${e(readme.path)}</b><span class=end><a href="${burl(kind, bname, `/f/${encodeURIComponent(readme.path)}?edit=1`)}">edit</a></span></div><div class="md bb">${renderMarkdown(new TextDecoder().decode(readme.data))}</div></div>`
    : "";

  const body = bundleBand(assets, kind, bname, "files", files, projectCtx) + `<div class=tb>${addForm}${uploadForm}${refreshForm}</div>` + tree + preview;
  return renderWorkPage(assets, { ...ctx, title: bname, body, active, withEditor: true });
}

/* Renders /<kind>s/<name>/f/<path> — File viewer and inline editor (?edit=1). */
export function renderBundleFilePage(
  assets: SiteUiAssets,
  kind: BundleKind,
  bname: string,
  file: BundleFile,
  files: BundleFile[],
  editing: boolean,
  projectCtx: { project: ProjectSummary; openTasks: number; openPlans: number } | undefined,
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = burl(kind, bname);
  const encPath = file.path.split("/").map(encodeURIComponent).join("/");
  const here = burl(kind, bname, `/f/${encPath}`);
  const text = new TextDecoder().decode(file.data);
  const isMd = /\.(md|markdown)$/i.test(file.path);
  const segs = file.path.split("/");
  const trail = `<a href="${base}">${e(bname)}</a> / ${segs.slice(0, -1).map((s) => `${e(s)} / `).join("")}`;
  const actions =
    (editing ? btn(assets, here, "View", "search", { small: true }) : btn(assets, `${here}?edit=1`, "Edit", "settings", { small: true })) +
    btn(assets, `${here}?raw=1`, "Raw", "download", { small: true }) +
    btn(assets, base, "All files", KINDS[kind].icon, { small: true });
  const titleRow = `<div class=title-row><div class=crumbpath>${trail}<b>${e(segs[segs.length - 1])}</b></div><span class=end>${actions}</span></div>`;
  const metaRow = `<div class=meta-row><span>${sizeText(file.size)} · updated ${e(ago(file.updated))}${editing ? " · Ctrl+S saves" : ""}</span></div>`;

  let content: string;
  if (editing) {
    const common =
      `<div class=two>${field("Path — change it to rename or move", `<input name=rename value="${e(file.path)}" required>`)}` +
      `<label>Executable<span style="display:flex;align-items:center;gap:8px;height:var(--h)"><input type=checkbox name=exec value=1${file.mode & 0o111 ? " checked" : ""} style="width:auto"> run as a program</span></label></div>`;
    const area = isMd
      ? mdEditor("content", text)
      : `<textarea class=editor name=content spellcheck=false>${e(text)}</textarea>`;
    content = box(assets, "", formWrap(here, area + common, "Save", `Delete ${file.path}?`));
  } else if (isMd) {
    content = `<div class=viewer><div class=md>${renderMarkdown(text)}</div></div>`;
  } else {
    content = `<div class=viewer><pre class=code>${e(text)}</pre></div>`;
  }

  const active = kind === "doc" ? "projects" : kind === "template" ? "templates" : "agents";
  const body = bundleBand(assets, kind, bname, "files", files, projectCtx) + titleRow + metaRow + content;
  return renderWorkPage(assets, { ...ctx, title: `${file.path} · ${bname}`, body, active, withEditor: editing });
}

/* Renders /search — Unified search across projects, tasks, plans, docs, agents, skills, templates. */
export function renderSearchPage(assets: SiteUiAssets, query: string, hits: SearchHit[], ctx: { user: string | null; here: string; flash?: string }): string {
  const e = escapeHtml;
  const bandHtml = band(assets, "Search", "search", { summary: query ? pill("none", `${hits.length} results`) : "" });
  const bar = `<div class=tb><form method=get action="/search" class=joined style="flex:1"><input type=search name=q value="${e(query)}" placeholder="Search projects, tasks, plans, docs, agents, skills…" autofocus><button>${icon(assets, "search")}Search</button></form></div>`;
  const rows = hits.map((h) => itemRow(pill("none", h.kind), e(h.title), e(h.snippet), "", h.href));
  const results = query ? `<div class=box>${itemsWrap(rows, "nothing matched")}</div>` : "";
  return renderWorkPage(assets, { ...ctx, title: "search", body: bandHtml + bar + results, active: "search" });
}

/* Renders /settings — CLI token minting/list/revoke + git.bresilla.com token form. */
export function renderSettingsPage(
  assets: SiteUiAssets,
  data: { tokens: CliToken[]; giteaLast4: string | null; freshToken?: string | null; domain: string; status: WorkServerStatus },
  ctx: { user: string | null; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const freshBox = data.freshToken
    ? box(
        assets,
        "New token",
        `<p style="margin-top:0">Copy it now; it is not shown again.</p><div class=token>${e(data.freshToken)}</div><p class=mute style="margin-bottom:0">On your machine: <code>work server login https://${e(data.domain)} --token …</code></p>`,
        "key",
      ) + '<div style="height:var(--s4)"></div>'
    : "";

  const tokenRows = data.tokens.map((r) => {
    const used = r.used ? `used ${e(ago(r.used))}${r.machine ? ` from ${e(r.machine)}` : ""}` : "never used";
    const expired = Boolean(r.expires && Date.parse(r.expires) < Date.now());
    const expiry = r.expires ? (expired ? "expired" : `expires ${e(r.expires.slice(0, 10))}`) : "never expires";
    const badges = (r.scope === "read" ? pill("none", "read-only") : "") + (expired ? pill("fail", "expired") : "");
    return itemRow(
      icon(assets, "key"),
      e(r.name),
      `made ${e(ago(r.created))} · ${used} · ${expiry}`,
      `${badges}<form method=post action="/settings" class=inline><input type=hidden name=revoke value=${r.id}><button class="danger small">Revoke</button></form>`,
    );
  });

  const makeBar =
    `<div class=tb><form method=post action="/settings" class="joined token-form" style="flex:1">` +
    `<input name=token placeholder="Token name — the machine, e.g. core" autocomplete=off required>` +
    `<select name=scope style="max-width:170px;border-radius:0"><option value=full>full access</option><option value=read>read only</option></select>` +
    `<select name=days style="max-width:150px;border-radius:0"><option value=0>never expires</option><option value=30>30 days</option><option value=90>90 days</option><option value=365>a year</option></select>` +
    `<button>${icon(assets, "key")}Make a token</button></form></div>`;

  const gitState = data.giteaLast4
    ? `<span class=chip>set, ending ${e(data.giteaLast4)}</span>`
    : '<span class=mute>not set: only public repositories are seen</span>';
  const gitClear = data.giteaLast4
    ? '<form method=post action="/settings" class=inline><input type=hidden name=gitea_token value=""><input type=hidden name=gitea value=1><button class="danger small">Clear</button></form>'
    : "";
  const gitBox = box(
    assets,
    "git.bresilla.com",
    `<p style="margin-top:0">A token from git.bresilla.com (Settings → Applications, read access to repositories) lets projects show private repositories: version, commits, issues.</p>` +
      `<div class=tb style="margin-bottom:var(--s3)">${gitState}<span class=spacer></span>${gitClear}</div>` +
      `<form method=post action="/settings" class=joined><input type=hidden name=gitea value=1><input type=password name=gitea_token placeholder="Paste a token" autocomplete=off required><button>${icon(assets, "key")}Save</button></form>`,
    "repo",
  );

  const body =
    band(assets, "Settings", "settings", { summary: pill(data.status.loggedIn ? "ok" : "warn", data.status.loggedIn ? "connected" : "disconnected") }) +
    freshBox +
    makeBar +
    box(assets, "Tokens for the work CLI", itemsWrap(tokenRows, "no tokens yet"), "key", "", false) +
    '<div style="height:var(--s5)"></div>' +
    gitBox;

  return renderWorkPage(assets, { ...ctx, title: "settings", body, active: "settings" });
}
