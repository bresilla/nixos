import uiCss from "./ui.css" with { type: "text" };
import type { Crumb, NavLink, SiteUiAssets, State, TabItem } from "../../../lib";
import {
  band,
  dot,
  escapeHtml,
  pill,
  renderPage,
  reveal,
  section,
  spark,
  table,
  tile,
  worst,
} from "../../../lib";
import type {
  BuildersState,
  BuildStatus,
  DaemonHealth,
  JobDetail,
  RepoRulesConfig,
  RepoSettingsPayload,
  RepoSummary,
  RunDetail,
  RunSummary,
  SecretStatus,
} from "./types";
import { isActiveStatus } from "./types";

const UI_CSS = uiCss;

export type RepoWithRuns = readonly [RepoSummary, RunSummary[]];

const STATES: Partial<Record<BuildStatus, State>> = {
  succeeded: "ok",
  cached: "ok",
  failed: "fail",
  cancelled: "none",
  skipped: "none",
};

export function stateOf(status: BuildStatus): State {
  return STATES[status] ?? "warn";
}

function statusPill(status: BuildStatus): string {
  return pill(stateOf(status), status);
}

function pills(parts: readonly (readonly [State | "", string])[]): string {
  return parts
    .filter(([, text]) => Boolean(text))
    .map(([st, text]) => `<span class="pill ${st}">${escapeHtml(text)}</span>`)
    .join("");
}

function plural(n: number, word: string, many?: string): string {
  return `${n} ${n === 1 ? word : many ?? `${word}s`}`;
}

export function when(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const ago = Math.max(0, (Date.now() - ms) / 1000);
  for (const [unit, size] of [
    ["d", 86400],
    ["h", 3600],
    ["m", 60],
  ] as const) {
    if (ago >= size) return `${Math.floor(ago / size)}${unit} ago`;
  }
  return "just now";
}

function durationSec(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const f = Date.parse(end);
  if (!Number.isFinite(s) || !Number.isFinite(f)) return null;
  return Math.max(0, (f - s) / 1000);
}

export function took(start: string | null, end: string | null, active = false): string {
  const sec = durationSec(start, end ?? (active ? new Date().toISOString() : null));
  if (sec === null) return "";
  return sec >= 60 ? `${Math.floor(sec / 60)}m ${Math.floor(sec % 60)}s` : `${Math.floor(sec)}s`;
}

export function pageUrl(forge: string, owner: string, name?: string): string {
  const base = `/-/repo/${encodeURIComponent(forge)}/${encodeURIComponent(owner)}`;
  return name ? `${base}/${encodeURIComponent(name)}` : base;
}

export function runLabel(run: Pick<RunSummary, "id" | "number">): string {
  if (run.number !== null) return `#${run.number}`;
  return run.id.length > 10 ? `#${run.id.slice(0, 8)}` : `#${run.id}`;
}

export function runSlug(run: Pick<RunSummary, "id" | "number">): string {
  return run.number !== null ? String(run.number) : encodeURIComponent(run.id);
}

function postButton(action: string, label: string, cls = "ghost small", confirmMsg = ""): string {
  const e = escapeHtml;
  const check = confirmMsg ? ` data-confirm="${e(confirmMsg)}"` : "";
  return `<form class=inline method=post action="${e(action)}"${check}><button class="${cls}">${e(label)}</button></form>`;
}

export interface ActiveRunEntry {
  repo: RepoSummary;
  detail: RunDetail;
}

export function buildNavLinks(isAdminUser: boolean): NavLink[] {
  const links: NavLink[] = [
    ["repos", "/", "Repositories"],
    ["queues", "/-/queues", "Queues"],
  ];
  if (isAdminUser) {
    links.push(["builders", "/-/builders", "Builders"]);
  }
  return links;
}

export function layout(
  assets: SiteUiAssets,
  opts: {
    title: string;
    body: string;
    user: string | null;
    isAdmin: boolean;
    here: string;
    flash?: string;
    nav?: string;
    bandHtml?: string;
  },
): string {
  const e = escapeHtml;
  let body = opts.body;
  let flash = opts.flash || "";
  if (opts.bandHtml) {
    body = opts.bandHtml + (flash ? `<div class=flash>${e(flash)}</div>` : "") + body;
    flash = "";
  }
  return renderPage(assets, {
    site: "build",
    title: opts.title,
    body,
    links: buildNavLinks(opts.isAdmin),
    active: opts.nav || "repos",
    user: opts.user,
    here: opts.here,
    flash,
    extraCss: UI_CSS,
    accountMenuItems: opts.isAdmin ? [["/-/settings", "Settings", "settings"]] : undefined,
  });
}

function repoState(repo: RepoSummary, runs: RunSummary[]): State {
  return repo.enabled && runs.length ? stateOf(runs[0].status) : "none";
}

function tally(entries: readonly RepoWithRuns[]): string {
  const counts: Record<State, number> = { fail: 0, warn: 0, ok: 0, none: 0 };
  for (const [repo, runs] of entries) counts[repoState(repo, runs)]++;
  return pills([
    ["fail", counts.fail ? `${counts.fail} failed` : ""],
    ["warn", counts.warn ? `${counts.warn} building` : ""],
    ["ok", counts.ok ? `${counts.ok} ok` : ""],
    ["none", counts.none ? `${counts.none} idle` : ""],
  ]);
}

function addRepoForm(assets: SiteUiAssets): string {
  const form =
    '<p class=mute>Any git URL this server can fetch. Its <code>flake.nix</code> is built from the ' +
    '<code>checks</code> output, for every system it lists; new commits on the branch are picked up within ' +
    'the interval.</p><form method=post action="/-/repos/add" class=fields>' +
    '<label for=add-url>git URL</label><input id=add-url name=url required ' +
    'placeholder="https://git.bresilla.com/bresilla/termworks">' +
    '<label for=add-branch>branch</label><input id=add-branch name=branch value=main>' +
    '<label for=add-interval>check every</label><input id=add-interval name=interval value=60 ' +
    'title="seconds between checks, 30 to 86400">' +
    '<span></span><button>Add repository</button></form>';
  return reveal(assets, "Add repository", form);
}

function recentTable(entries: readonly RepoWithRuns[], limit = 10, includeOwner = true): string {
  const e = escapeHtml;
  const found: [RepoSummary, RunSummary][] = [];
  for (const [repo, runs] of entries) {
    for (const run of runs.slice(0, limit)) found.push([repo, run]);
  }
  found.sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt));
  const rows = found.slice(0, limit).map(([r, b]) => {
    const url = pageUrl(r.forge, r.owner, r.name);
    const target = b.prNumber ? `PR #${b.prNumber}` : b.branch;
    const label = includeOwner ? `${r.owner}/${r.name}` : r.name;
    return [
      `<a href="${e(url)}">${e(label)}</a>`,
      `<a href="${e(url)}/${runSlug(b)}">${e(runLabel(b))}</a>`,
      statusPill(b.status),
      e(target),
      `<span class=mute>${e(when(b.createdAt))}</span>`,
      e(took(b.startedAt, b.finishedAt, isActiveStatus(b.status))),
    ];
  });
  return table(["repository", "build", "status", "for", "started", "took"], rows, [5]);
}

function repoBand(
  assets: SiteUiAssets,
  isAdmin: boolean,
  forge: string,
  owner: string,
  name: string,
  tab: "builds" | "rules",
  opts: { title?: string; ico?: string; crumbs?: readonly Crumb[]; summary?: string; small?: string; count?: number; state?: State } = {},
): string {
  const base = pageUrl(forge, owner, name);
  const trail: Crumb[] = [["/", "Repositories"], [pageUrl(forge, owner), owner], ...(opts.crumbs ?? [])];
  const items: TabItem[] = [[base, "Builds", "builds", opts.count ?? "", opts.state ?? "", tab === "builds"]];
  if (isAdmin) {
    items.push([`${base}/settings`, "Rules", "settings", "", "", tab === "rules"]);
  }
  return band(assets, opts.title ?? name, opts.ico ?? "repo", {
    crumbs: trail,
    summary: opts.summary ?? "",
    items,
    small: opts.small,
  });
}

/* Renders / — owner tiles + Add repository + Recent builds table. */
export function renderReposPage(
  assets: SiteUiAssets,
  entries: readonly RepoWithRuns[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const owners = new Map<string, { forge: string; owner: string; group: RepoWithRuns[] }>();
  for (const entry of entries) {
    const [r] = entry;
    const key = `${r.forge}\0${r.owner}`;
    const bucket = owners.get(key) ?? { forge: r.forge, owner: r.owner, group: [] };
    bucket.group.push(entry);
    owners.set(key, bucket);
  }

  let tiles = "";
  for (const { forge, owner, group } of owners.values()) {
    const newest = group
      .map(([, runs]) => runs[0]?.createdAt ?? null)
      .filter((v): v is string => Boolean(v))
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    const off = group.filter(([r]) => !r.enabled).length;
    const rows: [string, string][] = [
      ["repositories", `${e(String(group.length))}${off ? ` <span class=mute>· ${off} off</span>` : ""}`],
      ["latest build", newest ? e(when(newest)) : '<span class=mute>none yet</span>'],
    ];
    const state = worst(group.map(([r, runs]) => repoState(r, runs)));
    tiles += tile(owner, rows, state, { href: pageUrl(forge, owner), foot: tally(group) });
  }

  const summary =
    pills([
      ["", plural(owners.size, "owner")],
      ["", plural(entries.length, "repository", "repositories")],
    ]) + tally(entries);
  const bandHtml = band(assets, "Repositories", "overview", { summary });
  let body = (ctx.isAdmin ? addRepoForm(assets) : "") + (tiles ? `<div class=grid>${tiles}</div>` : '<div class="card empty">no repositories yet</div>');
  if (entries.length) {
    body += section("Recent builds", recentTable(entries), undefined, "across every repository");
  }
  return layout(assets, { ...ctx, title: "repositories", body, nav: "repos", bandHtml });
}

function repoTile(repo: RepoSummary, runs: RunSummary[]): string {
  const e = escapeHtml;
  const url = pageUrl(repo.forge, repo.owner, repo.name);
  const latest = runs[0];
  const note = (repo.private ? pill("none", "private") : "") + (repo.enabled ? "" : pill("none", "off"));
  const rows: [string, string][] = latest
    ? [
        ["latest", `${statusPill(latest.status)} <span class=mute>${e(runLabel(latest))}</span>`],
        ["branch", e(latest.branch)],
        ["started", e(when(latest.createdAt))],
        ["took", e(took(latest.startedAt, latest.finishedAt, isActiveStatus(latest.status)) || "—")],
      ]
    : [
        ["latest", `<span class=mute>${repo.enabled ? "no builds yet" : "off: no builds"}</span>`],
        ["branch", e(repo.defaultBranch)],
      ];
  return tile(repo.name, rows, repoState(repo, runs), { href: url, note });
}

/* Renders /-/repo/<forge>/<owner> — owner repository tiles/table + recent builds. */
export function renderOwnerPage(
  assets: SiteUiAssets,
  forge: string,
  owner: string,
  entries: readonly RepoWithRuns[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  let reposHtml: string;
  if (entries.length > 12) {
    const rows = entries.map(([r, runs]) => {
      const b = runs[0];
      const url = pageUrl(forge, owner, r.name);
      return [
        `<span class=nowrap>${dot(repoState(r, runs))}<a href="${e(url)}">${e(r.name)}</a></span>`,
        b ? statusPill(b.status) : pill("none", r.enabled ? "no builds" : "off"),
        b ? `<a href="${e(url)}/${runSlug(b)}">${e(runLabel(b))}</a>` : "",
        e(b ? b.branch : r.defaultBranch),
        b ? `<span class=mute>${e(when(b.createdAt))}</span>` : "",
        b ? e(took(b.startedAt, b.finishedAt, isActiveStatus(b.status))) : "",
      ];
    });
    reposHtml = section("Repositories", table(["repository", "status", "build", "branch", "started", "took"], rows, [5]));
  } else if (entries.length) {
    reposHtml = `<div class=grid>${entries.map(([r, runs]) => repoTile(r, runs)).join("")}</div>`;
  } else {
    reposHtml = '<div class="card empty">no repositories for this owner</div>';
  }

  const summary = pills([["", plural(entries.length, "repository", "repositories")]]) + tally(entries);
  const bandHtml = band(assets, owner, "org", { crumbs: [["/", "Repositories"]], summary });
  let body = (ctx.isAdmin ? addRepoForm(assets) : "") + reposHtml;
  if (entries.some(([, runs]) => runs.length > 0)) {
    body += section("Recent builds", recentTable(entries, 10, false), undefined, `across ${owner}'s repositories`);
  }
  return layout(assets, { ...ctx, title: owner, body, nav: "repos", bandHtml });
}

/* Renders /-/repo/<forge>/<owner>/<name> — summary tiles + Builds table. */
export function renderRepoPage(
  assets: SiteUiAssets,
  repo: RepoSummary,
  runs: RunSummary[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = pageUrl(repo.forge, repo.owner, repo.name);
  const rows = runs.map((b) => {
    const target = b.prNumber ? `PR #${b.prNumber}` : b.branch;
    return [
      `<a href="${e(base)}/${runSlug(b)}">${e(runLabel(b))}</a>`,
      statusPill(b.status),
      e(target),
      `<code>${e(b.commit.slice(0, 10))}</code>`,
      `<span class=mute>${e(when(b.createdAt))}</span>`,
      e(took(b.startedAt, b.finishedAt, isActiveStatus(b.status))),
    ];
  });
  const buildsTable = rows.length
    ? table(["build", "status", "for", "commit", "started", "took"], rows, [5])
    : '<div class=empty>no builds yet: push a commit</div>';

  const latest = runs[0];
  const failed = runs.filter((b) => stateOf(b.status) === "fail").length;
  const summary =
    (latest ? statusPill(latest.status) : "") +
    (repo.enabled ? "" : pill("none", "off")) +
    (repo.private ? pill("none", "private") : "") +
    (repo.url ? `<code>${e(repo.url)}</code>` : "");
  const bandHtml = repoBand(assets, ctx.isAdmin, repo.forge, repo.owner, repo.name, "builds", {
    summary,
    count: runs.length || undefined,
    state: latest && stateOf(latest.status) === "fail" ? "fail" : undefined,
  });

  const recent = runs.slice(0, 20);
  const durations = [...recent].reverse().map((b) => durationSec(b.startedAt, b.finishedAt));
  const passed = recent.filter((b) => stateOf(b.status) === "ok").length;
  const broken = recent.filter((b) => stateOf(b.status) === "fail").length;
  const tiles = latest
    ? tile(
        "Latest build",
        [
          ["build", `<a href="${e(base)}/${runSlug(latest)}">${e(runLabel(latest))}</a> ${statusPill(latest.status)}`],
          ["branch", e(latest.branch)],
          ["started", e(when(latest.createdAt))],
        ],
        stateOf(latest.status),
      ) +
      tile(
        `Last ${plural(recent.length, "build")}`,
        [
          ["passed", e(String(passed))],
          ["failed", e(String(broken))],
          ["other", e(String(recent.length - passed - broken))],
        ],
        broken ? (stateOf(latest.status) === "fail" ? "fail" : "warn") : "ok",
      ) +
      tile("Duration", [
        ["last", e(took(latest.startedAt, latest.finishedAt, isActiveStatus(latest.status)) || "—")],
        ["trend", spark(durations)],
      ])
    : tile("Repository", [
        ["branch", e(repo.defaultBranch)],
        ["checks", e(`every ${repo.pollInterval}s`)],
      ]);

  const actions = ctx.isAdmin
    ? '<div class=actions>' +
      (repo.enabled ? postButton(`${base}/trigger`, "Build now", "small") : "") +
      postButton(`${base}/toggle`, repo.enabled ? "Disable" : "Enable", repo.enabled ? "ghost small" : "small") +
      postButton(`${base}/remove`, "Remove", "danger small", `Remove ${repo.owner}/${repo.name}?`) +
      "</div>"
    : "";

  const note = plural(runs.length, "build") + (failed ? ` · ${failed} failed` : "");
  const body = `${actions}<div class=grid>${tiles}</div>` + section("Builds", buildsTable, undefined, note);
  return layout(assets, { ...ctx, title: `${repo.owner}/${repo.name}`, body, nav: "repos", bandHtml });
}

function shortError(text: string, limit = 240): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return "";
  const errIdx = lines.map((l, i) => (l.toLowerCase().startsWith("error:") ? i : -1)).filter((i) => i >= 0);
  const picked = errIdx.length ? lines.slice(errIdx[errIdx.length - 1], errIdx[errIdx.length - 1] + 2) : lines.slice(-1);
  const msg = picked.filter((l) => /^(error:|reason:)/i.test(l)).join(" ") || picked[0];
  return msg.length <= limit ? msg : `${msg.slice(0, limit - 1)}…`;
}

/* Renders /-/repo/<forge>/<owner>/<name>/<id> — build detail + Attributes table. */
export function renderBuildPage(
  assets: SiteUiAssets,
  forge: string,
  owner: string,
  name: string,
  detail: RunDetail,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = pageUrl(forge, owner, name);
  const slug = runSlug(detail);
  const label = runLabel(detail);

  const actions = ctx.isAdmin
    ? '<div class=actions>' +
      postButton(`${base}/${slug}/restart`, "Restart", "small") +
      postButton(`${base}/${slug}/cancel`, "Cancel", "danger small", "Cancel this build?") +
      "</div>"
    : "";

  const jobOrder = (st: BuildStatus): number => {
    const s = stateOf(st);
    if (s === "fail") return 0;
    if (s === "warn") return 1;
    if (s === "none") return 2;
    return 3;
  };
  const sortedJobs = [...detail.jobs].sort((a, b) => {
    const ao = jobOrder(a.status);
    const bo = jobOrder(b.status);
    if (ao !== bo) return ao - bo;
    return a.attr.localeCompare(b.attr);
  });

  const rows = sortedJobs.map((a) => {
    const logHref = `${base}/${slug}/log/${encodeURIComponent(a.attr)}`;
    const logLink = `<a href="${e(logHref)}">log</a>`;
    const redo = ctx.isAdmin ? postButton(`${base}/${slug}/attr/${encodeURIComponent(a.attr)}/restart`, "Restart") : "";
    const cached = a.cached ? " <span class=mute>cached</span>" : "";
    const pin = a.pin ? ` <span class=mute>pin ${e(a.pin)}</span>` : "";
    const pendingPub = a.publications.find((p) => p.status && p.status !== "succeeded" && p.status !== "published");
    const pubBadge = pendingPub
      ? ` <span class=mute>publish ${e(pendingPub.status)}${pendingPub.attempts ? ` (#${pendingPub.attempts})` : ""}</span>`
      : "";
    const pubErr = pendingPub?.lastError
      ? `<div class="mute attr-error" title="cache upload error">publish: ${e(shortError(pendingPub.lastError))}</div>`
      : "";
    const err = a.error ? `<div class="mute attr-error" title="the full error is in the log">${e(shortError(a.error))}</div>` : "";
    return [
      `${dot(stateOf(a.status))}<code>${e(a.attr)}</code>${err}${pubErr}`,
      `<span class=nowrap>${e(a.system)}</span>`,
      statusPill(a.status) + cached + pin + pubBadge,
      e(took(a.startedAt, a.finishedAt, isActiveStatus(a.status))),
      `<span class=actions>${logLink}${redo}</span>`,
    ];
  });

  const attrTable = rows.length
    ? table(["attribute", "system", "status", "took", ""], rows, [3, 4])
    : '<div class=empty>nothing evaluated yet</div>';

  const errorBox = detail.error
    ? `<section class="set danger"><h3>${dot("fail")}error</h3><div><pre>${e(detail.error)}</pre></div></section>`
    : "";
  const warnings = detail.evalWarnings
    .map((w) => `<div class=flash>${e(w.level)}: ${e(w.message)} ×${w.count}</div>`)
    .join("");
  const target = detail.prNumber ? `PR #${detail.prNumber}` : detail.branch;
  const counts: Record<State, number> = { fail: 0, warn: 0, ok: 0, none: 0 };
  for (const job of sortedJobs) counts[stateOf(job.status)]++;
  const note = (
    [
      ["fail", "failed"],
      ["warn", "building"],
      ["ok", "ok"],
      ["none", "other"],
    ] as const
  )
    .filter(([st]) => counts[st] > 0)
    .map(([st, word]) => `${counts[st]} ${word}`)
    .join(" · ");

  const summary =
    statusPill(detail.status) +
    `<span>${e(target)}</span><code>${e(detail.commit)}</code>` +
    `<span>started ${e(when(detail.startedAt))}</span><span>took ${e(took(detail.startedAt, detail.finishedAt, isActiveStatus(detail.status)) || "—")}</span>`;
  const bandHtml = repoBand(assets, ctx.isAdmin, forge, owner, name, "builds", {
    title: `Build ${label}`,
    ico: "builds",
    crumbs: [[base, name]],
    summary,
  });

  const body = `${actions}${errorBox}${warnings}` + section("Attributes", attrTable, undefined, note);
  return layout(assets, { ...ctx, title: `${owner}/${name} ${label}`, body, nav: "repos", bandHtml });
}

/* Renders /-/repo/<forge>/<owner>/<name>/<id>/log/<attr> with optional live follow stream. */
export function renderLogPage(
  assets: SiteUiAssets,
  forge: string,
  owner: string,
  name: string,
  run: RunDetail,
  job: JobDetail | null,
  attr: string,
  text: string,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = pageUrl(forge, owner, name);
  const slug = runSlug(run);
  const label = runLabel(run);
  const isLive = Boolean(job && isActiveStatus(job.status));

  const summary =
    `<a href="${e(base)}/${slug}">back to build ${e(label)}</a>` +
    (job ? ` <button type=button class="ghost small" id="follow-btn" data-job="${e(job.id)}">${isLive ? "Stop follow" : "Follow live"}</button>` : "") +
    ` <button type=button class="ghost small" data-copy="build-log">Copy</button>` +
    ` <button type=button class="ghost small" data-save="build-log" data-name="${e(attr)}.log">Save</button>`;

  const bandHtml = repoBand(assets, ctx.isAdmin, forge, owner, name, "builds", {
    title: attr,
    ico: "attrs",
    small: "last 2000 lines",
    crumbs: [
      [base, name],
      [`${base}/${slug}`, label],
    ],
    summary,
  });

  const followScript = job
    ? `<script data-site-csp>
      (() => {
        const btn = document.getElementById("follow-btn");
        const pre = document.getElementById("build-log");
        let ctrl = null;
        async function startFollow() {
          if (ctrl) ctrl.abort();
          ctrl = new AbortController();
          btn.textContent = "Stop follow";
          pre.textContent = "";
          try {
            const res = await fetch("/-/stream/job/" + encodeURIComponent(btn.dataset.job), { signal: ctrl.signal });
            if (!res.ok || !res.body) { btn.textContent = "Follow live"; return; }
            const reader = res.body.getReader();
            const dec = new TextDecoder();
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              pre.textContent += dec.decode(value, { stream: true });
            }
          } catch {}
          ctrl = null;
          btn.textContent = "Follow live";
        }
        btn.addEventListener("click", () => {
          if (ctrl) { ctrl.abort(); ctrl = null; btn.textContent = "Follow live"; }
          else startFollow();
        });
        window.addEventListener("beforeunload", () => { if (ctrl) ctrl.abort(); });
        ${isLive ? "startFollow();" : ""}
      })();
    </script>`
    : "";

  return layout(assets, {
    ...ctx,
    title: `${attr} log`,
    body: `<pre id="build-log" class=log>${e(text)}</pre>${followScript}`,
    nav: "repos",
    bandHtml,
  });
}

const RULE_MODES: readonly [RepoRulesConfig["trigger"]["mode"], string][] = [
  ["push", "Branch updates"],
  ["tag", "Tags only"],
  ["push_or_tag", "Branch updates and tags"],
  ["manual", "Manual only"],
];

/* Renders /-/repo/<forge>/<owner>/<name>/settings — full repo_rules.py form + Allowed caches. */
export function renderRulesPage(
  assets: SiteUiAssets,
  repo: RepoSummary,
  settings: RepoSettingsPayload,
  allowedCaches: string[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const base = pageUrl(repo.forge, repo.owner, repo.name);
  const bandHtml = repoBand(assets, ctx.isAdmin, repo.forge, repo.owner, repo.name, "rules");
  const cfg = settings.config;
  const trigger = cfg.trigger;
  const cache = cfg.cache;

  const modeOpts = RULE_MODES.map(
    ([val, label]) => `<option value="${val}"${trigger.mode === val ? " selected" : ""}>${label}</option>`,
  ).join("");

  const patterns = (key: keyof RepoRulesConfig["trigger"], title: string, hint = "") => {
    const vals = (trigger[key] as string[]) ?? [];
    const rows = Math.min(3, Math.max(1, vals.length));
    return (
      `<label>${title}<textarea name="${key}" rows="${rows}" spellcheck=false>${e(vals.join("\n"))}</textarea>` +
      (hint ? `<small class=mute>${e(hint)}</small>` : "") +
      "</label>"
    );
  };

  const field = (key: string, title: string, value: string, hint = "") =>
    `<label>${title}<input class=wide name="${key}" value="${e(value)}">` +
    (hint ? `<small class=mute>${e(hint)}</small>` : "") +
    "</label>";

  const manual = `<label class=rules-check><input type=checkbox name=manual value=yes${trigger.manual ? " checked" : ""}> Allow Build now</label>`;
  const filtersCount =
    trigger.branches_ignore.length + trigger.tags_ignore.length + trigger.paths.length + trigger.paths_ignore.length;
  const filters =
    patterns("branches_ignore", "Ignore branches") +
    patterns("tags_ignore", "Ignore tags") +
    patterns("paths", "Only when these files change", "Empty matches any file.") +
    patterns("paths_ignore", "Ignore changed files", "Examples: docs/** or *.md");

  const triggerFields =
    `<div class=rules-grid><label>Build when<select name=mode>${modeOpts}</select></label>${manual}` +
    patterns("branches", "Branches", `Empty uses ${settings.defaultBranch}. One pattern per line.`) +
    patterns("tags", "Tag patterns", "For tag builds. The tagged commit must belong to a selected branch.") +
    "</div>" +
    `<details class=rules-extra><summary>Filters <span class=mute>${filtersCount} configured</span></summary><div class=rules-grid>${filters}</div></details>`;

  const pinName = !cache.pin && cache.pin_name === "{name}" ? "{name}-{system}" : cache.pin_name;
  const publish =
    `<div class=rules-grid>` +
    field("cache", "Cache", cache.default || "", "Empty uses the server default.") +
    field("pin_name", "Pin name", pinName, "{name}-{system} keeps architectures separate.") +
    "</div>" +
    `<label class=rules-check><input type=checkbox name=pin value=yes${cache.pin ? " checked" : ""}> Update pins after successful builds on ${e(settings.defaultBranch)}</label>` +
    `<details class=rules-extra><summary>Cache routing and pin exclusions</summary><div class=rules-grid>` +
    `<label>Do not pin these outputs<textarea name=no_pin rows=2>${e(cache.no_pin.join("\n"))}</textarea></label>` +
    `<label>Route outputs to caches<textarea name=cache_rules rows=2>${e(cache.rules.map(([a, b]) => `${a}=${b}`).join("\n"))}</textarea><small class=mute>One pattern=cache per line; first match wins.</small></label>` +
    "</div></details>";

  const buildFields =
    field("flake_dir", "Flake directory", cfg.flake_dir) +
    field("attribute", "Output attribute", cfg.attribute) +
    field("lock_file", "Lock file", cfg.lock_file);

  const source = settings.effective ? settings.source : "pending refresh";
  const note =
    source === ".cast.lua" || source === ".muros.lua"
      ? "<code>.cast.lua</code> overrides these fallback settings. Edit the file to change the active rules."
      : "No file required. A <code>.cast.lua</code> file takes precedence when present.";
  const errorHtml = settings.error ? `<p class=bad>${e(settings.error)}</p>` : "";
  const effectiveJson = JSON.stringify(settings.effective, null, 2);

  const allowedForm = section(
    "Allowed caches",
    `<form class=rules-grid method=post action="${e(base)}/caches">` +
      field("caches", "Caches this repository may publish to", allowedCaches.join(" "), "Comma or space separated. Without a list, only the server default.") +
      `<div class=rules-actions><button>Set caches</button></div></form>` +
      `<form method=post action="${e(base)}/caches/clear"><button class="ghost small">Reset to the server default</button></form>`,
  );

  const rulesForm =
    `<form class=repo-rules method=post action="${e(base)}/settings">` +
    `<p class=rules-source><span class=pill>${e(source)}</span> ${note}</p>${errorHtml}` +
    section("Triggers", triggerFields) +
    section("Publish", publish) +
    `<details class=rules-extra><summary>Build settings <span class=mute>flake, output, lock file</span></summary><div class=rules-grid>${buildFields}</div></details>` +
    `<div class=rules-actions><button>Save rules</button><span class=mute>Applies on the next poll or Build now.</span></div>` +
    `<details class=rules-extra><summary>Effective configuration</summary><p>Source: ${e(source)}</p><p>${e(settings.decision)}</p><pre>${e(effectiveJson)}</pre></details></form>`;

  return layout(assets, {
    ...ctx,
    title: `${repo.owner}/${repo.name} rules`,
    body: rulesForm + allowedForm,
    nav: "repos",
    bandHtml,
  });
}

function whenNext(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diff = Math.round((ms - Date.now()) / 1000);
  if (diff <= 0) return "now";
  return diff >= 60 ? `in ${Math.floor(diff / 60)}m ${diff % 60}s` : `in ${diff}s`;
}

const PRIORITY_OPTIONS: readonly [number, string][] = [
  [20, "Urgent"],
  [10, "High"],
  [0, "Normal"],
  [-10, "Low"],
];

function priorityBadge(priority: number): string {
  if (priority >= 20) return pill("fail", priority === 20 ? "urgent" : `urgent (${priority})`);
  if (priority > 0) return pill("warn", priority === 10 ? "high" : `high (${priority})`);
  if (priority < 0) return pill("none", priority === -10 ? "low" : `low (${priority})`);
  return pill("none", "normal");
}

function priorityControl(runId: string, priority: number, isAdminUser: boolean): string {
  if (!isAdminUser) return priorityBadge(priority);
  const hasExact = PRIORITY_OPTIONS.some(([v]) => v === priority);
  const options = [
    ...(hasExact ? [] : ([[priority, `Custom (${priority})`]] as [number, string][])),
    ...PRIORITY_OPTIONS,
  ]
    .map(([v, label]) => `<option value="${v}"${v === priority ? " selected" : ""}>${label}</option>`)
    .join("");
  return (
    `<form class=inline method=post action="/-/queues/priority/${encodeURIComponent(runId)}">` +
    `<select name=priority aria-label="Priority">${options}</select>` +
    '<button class="ghost small">Set</button>' +
    "</form>"
  );
}

/* Renders /-/queues — active runs, build jobs, and cache publish queue with priority and stop controls. */
export function renderQueuesPage(
  assets: SiteUiAssets,
  activeRuns: readonly ActiveRunEntry[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;

  const runRows = activeRuns.map(({ repo, detail }) => {
    const base = pageUrl(repo.forge, repo.owner, repo.name);
    const slug = runSlug(detail);
    const label = runLabel(detail);
    const target = detail.prNumber ? `PR #${detail.prNumber}` : detail.branch;
    let activeJobs = 0;
    let okJobs = 0;
    let failJobs = 0;
    let pendingPubs = 0;
    for (const j of detail.jobs) {
      const st = stateOf(j.status);
      if (st === "warn") activeJobs++;
      else if (st === "ok") okJobs++;
      else if (st === "fail") failJobs++;
      for (const p of j.publications) {
        if (p.status && p.status !== "succeeded" && p.status !== "published") pendingPubs++;
      }
    }
    const progress = [
      activeJobs ? `${activeJobs} active` : "",
      pendingPubs ? `${pendingPubs} publish` : "",
      okJobs ? `${okJobs} ok` : "",
      failJobs ? `${failJobs} failed` : "",
    ]
      .filter(Boolean)
      .join(" · ") || "evaluating";
    const stop = ctx.isAdmin
      ? postButton(`/-/queues/cancel/${encodeURIComponent(detail.id)}`, "Stop", "danger small", `Stop ${repo.fullName} ${label}?`)
      : "";
    return [
      `<a href="${e(base)}">${e(repo.fullName)}</a>`,
      `<a href="${e(base)}/${slug}">${e(label)}</a>`,
      priorityControl(detail.id, detail.priority, ctx.isAdmin),
      statusPill(detail.status),
      e(target),
      `<span class=mute>${e(progress)}</span>`,
      `<span class=mute>${e(when(detail.createdAt))}</span>`,
      e(took(detail.startedAt, detail.finishedAt, true) || "—"),
      stop,
    ];
  });

  const jobRows: string[][] = [];
  const pubRows: string[][] = [];
  let pubErrors = 0;

  for (const { repo, detail } of activeRuns) {
    const base = pageUrl(repo.forge, repo.owner, repo.name);
    const slug = runSlug(detail);
    const label = runLabel(detail);
    for (const j of detail.jobs) {
      const logHref = `${base}/${slug}/log/${encodeURIComponent(j.attr)}`;
      const stopRun = ctx.isAdmin
        ? postButton(`/-/queues/cancel/${encodeURIComponent(detail.id)}`, "Stop run", "danger small", `Stop ${repo.fullName} ${label}?`)
        : "";
      const pendingPubs = j.publications.filter((p) => p.status && p.status !== "succeeded" && p.status !== "published");
      if (isActiveStatus(j.status)) {
        const pubNote = pendingPubs.length ? ` <span class=mute>publish ${e(pendingPubs[0].status)}</span>` : "";
        jobRows.push([
          `<a href="${e(base)}/${slug}">${e(repo.fullName)}</a> <span class=mute>${e(label)}</span>`,
          `${dot(stateOf(j.status))}<code>${e(j.attr)}</code>`,
          `<span class=nowrap>${e(j.system)}</span>`,
          j.builder ? e(j.builder) : '<span class=mute>—</span>',
          statusPill(j.status) + pubNote,
          e(took(j.startedAt, j.finishedAt, true) || "—"),
          `<span class=actions><a href="${e(logHref)}">log</a>${stopRun}</span>`,
        ]);
      }
      for (const p of pendingPubs) {
        const pubState: State = p.lastError ? "fail" : "warn";
        if (p.lastError) pubErrors++;
        const cacheLabel = `<code>${e(p.targetCache || "default")}</code>` + (p.pinName ? ` <span class=mute>pin ${e(p.pinName)}</span>` : "");
        const attemptsText = p.attempts ? ` #${p.attempts}` : "";
        const errHtml = p.lastError ? `<div class="mute attr-error">${e(shortError(p.lastError))}</div>` : "";
        pubRows.push([
          `<a href="${e(base)}/${slug}">${e(repo.fullName)}</a> <span class=mute>${e(label)}</span>`,
          `<code>${e(j.attr)}</code>${errHtml}`,
          cacheLabel,
          `${pill(pubState, `${p.status}${attemptsText}`)}`,
          `<span class=mute>${e(whenNext(p.nextAttemptAt))}</span>`,
          stopRun,
        ]);
      }
    }
  }

  const summary = pills([
    [activeRuns.length ? "warn" : "none", plural(activeRuns.length, "active build")],
    [jobRows.length ? "warn" : "none", plural(jobRows.length, "active job")],
    [pubErrors ? "fail" : pubRows.length ? "warn" : "none", plural(pubRows.length, "queued upload")],
  ]);
  const bandHtml = band(assets, "Queues", "builds", { summary });

  const actions =
    '<div class=actions>' +
    '<a class="btn ghost sm" href="/-/queues">Refresh</a>' +
    (ctx.isAdmin && activeRuns.length
      ? postButton("/-/queues/cancel-all", `Stop all (${activeRuns.length})`, "danger small", `Stop all ${activeRuns.length} active builds?`)
      : "") +
    "</div>";

  const runsSection = section(
    "Active builds",
    runRows.length
      ? table(["repository", "build", "priority", "status", "for", "progress", "started", "elapsed", ""], runRows, [7, 8])
      : '<div class=empty>no active builds</div>',
    activeRuns.length ? "warn" : undefined,
    "ordered by priority then age across queued, evaluating, building, and publishing runs",
  );
  const pubSection = section(
    "Publish queue",
    pubRows.length
      ? table(["repository", "attribute", "cache", "status", "retry", ""], pubRows, [5])
      : '<div class=empty>no pending cache uploads</div>',
    pubErrors ? "fail" : pubRows.length ? "warn" : undefined,
    "pending and retrying uploads to cache.bresilla.com",
  );
  const jobsSection = section(
    "Build jobs",
    jobRows.length
      ? table(["repository", "attribute", "system", "builder", "status", "elapsed", ""], jobRows, [5, 6])
      : '<div class=empty>no active jobs</div>',
    jobRows.length ? "warn" : undefined,
  );

  return layout(assets, {
    ...ctx,
    title: "queues",
    body: actions + runsSection + pubSection + jobsSection,
    nav: "queues",
    bandHtml,
  });
}

/* Renders /-/builders — Systems assignment table + Machines grid. */
export function renderBuildersPage(
  assets: SiteUiAssets,
  state: BuildersState,
  defaultSystems: readonly string[],
  checkResults: ReadonlyMap<string, readonly [string, string]>,
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const machineMap = new Map(state.builders.map((b) => [b.name, b]));
  const systemOwner = new Map(state.systems.map((s) => [s.system, s.builderName]));
  const allSystems = [...new Set([...systemOwner.keys(), ...defaultSystems])].sort();
  const machineNames = [...machineMap.keys()].sort();

  const options = (chosen: string) =>
    machineNames.map((n) => `<option value="${e(n)}"${n === chosen ? " selected" : ""}>${e(n)}</option>`).join("");

  const renderCheck = (key: string) => {
    const entry = checkResults.get(key);
    if (!entry) return pill("none", "not checked");
    const [text, at] = entry;
    if (text.startsWith("failed")) {
      const reason = text.replace(/^failed:?\s*/, "");
      return `${pill("fail", "failed")} <span class=mute>${e(at)}</span><div class=reason>${e(reason)}</div>`;
    }
    return `${pill(text === "running" || text === "queued" || text === "building" ? "warn" : "ok", text)} <span class=mute>${e(at)}</span>`;
  };

  const rows = allSystems.map((system) => {
    const on = systemOwner.get(system) || "";
    const machine = on ? machineMap.get(on) : undefined;
    const record = on ? state.capabilities[on]?.[system] : undefined;
    let status = "unassigned";
    if (machine) {
      if (!machine.hostKey) status = "needs host key";
      else if (!machine.enabled) status = "disabled";
      else if (record?.ready) status = "ready";
      else status = record?.current ? record.status : "needs verification";
    }
    const color: State =
      status === "ready" ? "ok" : status === "failed" ? "fail" : status === "disabled" || status === "unassigned" ? "none" : "warn";
    let verification = pill(color, status);
    if (status === "failed" && record?.error) verification += `<div class=reason>${e(record.error)}</div>`;
    if (status === "failed" || status === "cancelled" || status === "needs verification") {
      verification += ` <form method=post action="/-/builders/verify" class=inline><input type=hidden name=system value="${e(system)}"><button class="ghost small">Verify</button></form>`;
    }
    return [
      `<span class=nowrap>${dot(color)}<code>${e(system)}</code></span>`,
      `<form method=post action="/-/builders/system" class="row inline"><input type=hidden name=system value="${e(system)}"><select name=machine><option value="">nobody</option>${options(on)}</select><button class="ghost small">Set</button></form>`,
      verification,
      renderCheck(`system:${system}`),
      `<form method=post action="/-/builders/test" class=inline><input type=hidden name=system value="${e(system)}"><button class="ghost small">Test build</button></form>`,
    ];
  });

  const addSystem = reveal(
    assets,
    "Add system",
    `<form method=post action="/-/builders/system" class=fields>
      <label for=new-system>system</label><input id=new-system name=system placeholder="e.g. riscv64-linux" required>
      <label>builds on</label><select name=machine><option value="">nobody</option>${options("")}</select>
      <span></span><button>Add system</button></form>`,
  );

  let tiles = "";
  for (const name of machineNames) {
    const m = machineMap.get(name)!;
    const used = [...systemOwner.entries()]
      .filter(([, owner]) => owner === name)
      .map(([sys]) => sys)
      .sort()
      .join(", ");
    const hidden = `<input type=hidden name=name value="${e(name)}">`;
    const tileState: State = !m.enabled ? "none" : !m.hostKey ? "warn" : "ok";
    const edit = reveal(
      assets,
      "Edit",
      `<form method=post action="/-/builders/machine" class=fields>${hidden}
        <label>address</label><input name=address value="${e(m.address)}">
        <label>ssh user</label><input name=user value="${e(m.user)}">
        <label>jobs</label><input name=jobs value="${e(String(m.jobs))}" title="parallel jobs">
        <label>speed</label><input name=speed value="${e(String(m.speed))}" title="speed factor">
        <label>features</label><input name=features value="${e(m.features.join(","))}">
        <label>enabled</label><label class=check><input type=checkbox name=enabled${m.enabled ? " checked" : ""}> builds</label>
        <span></span><button class=small>Save</button></form>`,
      { ico: "settings", kind: "ghost" },
    );
    const foot =
      `<form method=post action="/-/builders/check" class=inline>${hidden}<button class="ghost small">Check</button></form>` +
      `<form method=post action="/-/builders/hostkey" class=inline>${hidden}<button class="ghost small">Fetch host key</button></form>` +
      `<form method=post action="/-/builders/remove" class=inline data-confirm="Remove ${e(name)}?">${hidden}<button class="danger small">Remove</button></form>${edit}`;

    tiles += tile(
      name,
      [
        ["address", `<code>${e(m.address)}</code>`],
        ["user", e(m.user)],
        ["jobs", `${e(String(m.jobs))} <span class=mute>· speed ${e(String(m.speed))}</span>`],
        ["features", m.features.length ? e(m.features.join(", ")) : '<span class=mute>none</span>'],
        ["builds", used ? e(used) : '<span class=mute>nothing yet</span>'],
        ["host key", m.hostKey ? `<code>${e(m.hostKey.slice(0, 24))}…</code>` : pill("warn", "none, fetch it")],
        ["check", renderCheck(`machine:${name}`)],
      ],
      tileState,
      { note: m.enabled ? "" : pill("none", "off"), foot },
    );
  }

  const addMachine = reveal(
    assets,
    "Add machine",
    `<form method=post action="/-/builders/machine" class=fields>
      <label for=new-name>name</label><input id=new-name name=name placeholder="a-z 0-9 -" required>
      <label for=new-address>address</label><input id=new-address name=address placeholder="e.g. 10.20.3.8" required>
      <label>ssh user</label><input name=user value=cast-worker>
      <label>SSH host public key</label><input name=hostkey placeholder="Fetch on first connection">
      <label>build system</label><input name=system placeholder="Auto-detect if unassigned">
      <label>jobs</label><input name=jobs value=4><label>speed</label><input name=speed value=1>
      <label>features</label><input name=features value="big-parallel,kvm,nixos-test,benchmark">
      <input type=hidden name=enabled value=on><span></span><button>Add machine</button></form>`,
  );

  const idle = allSystems.filter((s) => !machineMap.has(systemOwner.get(s) || "")).length;
  const keyless = state.builders.filter((m) => !m.hostKey).length;
  const summary = pills([
    ["", plural(state.builders.length, "machine")],
    ["", plural(allSystems.length, "system")],
    ["warn", idle ? `${idle} without a machine` : ""],
    ["warn", keyless ? `${keyless} without a host key` : ""],
  ]);

  const bandHtml = band(assets, "Builders", "cpu", { summary });
  const body =
    section(
      "Systems",
      table(["system", "builds on", "verification", "last test", ""], rows, [4]),
      undefined,
      "Assigned systems are verified after a settings change.",
    ) +
    addSystem +
    section(
      "Machines",
      '<p class=mute>Hive connects with the configured SSH user and a pinned host key. Any IP ' +
        'address Hive reaches works (Innernet, LAN or NetBird). Set a machine up with <code>ci-builder setup</code>, ' +
        'or <code>bresilla.nix.ciBuilder</code> on NixOS.</p>' +
        (tiles ? `<div class="grid machines">${tiles}</div>` : '<div class=empty>no machines yet</div>') +
        addMachine,
    );

  return layout(assets, { ...ctx, title: "builders", body, nav: "builders", bandHtml });
}

/* Renders /-/settings — Muros health, Accounts info, and Secrets form. */
export function renderSettingsPage(
  assets: SiteUiAssets,
  health: DaemonHealth,
  secrets: SecretStatus[],
  ctx: { user: string | null; isAdmin: boolean; here: string; flash?: string },
): string {
  const e = escapeHtml;
  const savedCount = secrets.filter((s) => s.saved).length;
  const active = health.status === "ok" || health.status === "active";
  const running: State = active ? "ok" : "fail";

  const fields = secrets
    .map(
      (s) =>
        `<label for="secret-${e(s.name)}">${e(s.label)} ${s.saved ? pill("ok", "saved") : pill("fail", "missing")}</label>` +
        `<input type=password id="secret-${e(s.name)}" name="${e(s.name)}" autocomplete=off placeholder="${s.saved ? "saved; type to replace" : "not set"}">`,
    )
    .join("");

  const summary = pills([
    [running, `Cast ${health.status}`],
    [savedCount === secrets.length ? "ok" : "fail", `${savedCount} of ${secrets.length} secrets saved`],
  ]);
  const bandHtml = band(assets, "Settings", "settings", { summary });

  const tiles =
    tile(
      "Cast",
      [
        ["service", "<code>cast.service</code>"],
        ["state", pill(running, health.status)],
        ["version", e(health.version || "—")],
      ],
      running,
    ) +
    tile("Accounts", [
      ["sign in", '<a href="https://id.bresilla.com">id.bresilla.com</a>'],
      ["build_users", "may sign in"],
      ["build_admins", "may run things"],
    ]);

  const where = table(
    ["token", "where to get it"],
    [
      [
        "bank token",
        '<span class=mute>cache.bresilla.com → Settings → auth tokens, all caches: name <code>ci</code>, pull and push</span>',
      ],
      ["pin token", '<span class=mute>cache.bresilla.com → Settings → pin token</span>'],
    ],
  );

  const secretsForm =
    '<p class=mute>Saving restarts Cast with them; an empty field keeps what is saved, and nothing ' +
    `saved is shown again.</p><form method=post action="/-/settings" class="fields secrets">${fields}` +
    '<span></span><button>Save and restart Cast</button></form>' +
    reveal(assets, "Where the tokens come from", where, { ico: "key", kind: "ghost" });

  const body = `<div class=grid>${tiles}</div>` + section("Secrets", secretsForm, savedCount === secrets.length ? "ok" : "fail");
  return layout(assets, { ...ctx, title: "settings", body, nav: "settings", bandHtml });
}
