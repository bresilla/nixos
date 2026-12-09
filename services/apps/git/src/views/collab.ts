import { dot, escapeHtml, pill, table, type State } from "../../../../lib";
import { renderMarkdown } from "../markdown";
import {
  fmtBytes,
  repoHref,
  shortDid,
  shortRid,
  type GitIssue,
  type GitPatch,
  type GitRepo,
  type GitSnapshot,
  type PatchCheck,
  type PatchReview,
  type RepoLabel,
} from "../types";
import {
  csrfField,
  fmtWhen,
  gitBtn,
  gitIcon,
  gitReveal,
  gitTabs,
  relTime,
  renderSplitDiff,
  renderUnifiedDiff,
  repoShell,
  type BandTab,
  type GitIconName,
  type ViewContext,
} from "./layout";

function encodePath(relPath: string): string {
  return relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function safeColor(raw: string | undefined): string {
  return raw && /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : "#6e7681";
}

function safeHref(raw: string): string {
  return /^https?:\/\/|^\//.test(raw) ? raw : "#";
}

function sideBox(title: string, body: string, ico: GitIconName, end = ""): string {
  const head =
    `<div class="gbox-head">` +
    `<span class="inline-actions">${gitIcon(ico, 15)}<span>${escapeHtml(title)}</span></span>` +
    (end ? `<span class="gbox-head-end" style="font-weight:400;font-size:var(--site-font-tiny)">${end}</span>` : "") +
    `</div>`;
  return `<div class="gbox">${head}<div class="gbox-body">${body}</div></div>`;
}

function labelBadge(name: string, labels: readonly RepoLabel[]): string {
  const e = escapeHtml;
  const meta = labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
  const color = safeColor(meta?.color);
  const titleAttr = meta?.description ? ` title="${e(meta.description)}"` : "";
  return (
    `<span class="label-pill"${titleAttr} style="--lbl:${color};display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border-radius:999px;font-size:var(--site-font-tiny);font-weight:500;background:color-mix(in srgb,${color} 18%,transparent);border:1px solid color-mix(in srgb,${color} 45%,transparent);color:var(--fg)">` +
    `<span style="width:7px;height:7px;border-radius:50%;background:${color};flex:none"></span>${e(name)}</span>`
  );
}

function verdictPill(verdict: PatchReview["verdict"]): string {
  if (verdict === "approved") return pill("ok", "approved");
  if (verdict === "changes_requested") return pill("fail", "changes requested");
  return pill("none", "commented");
}

function checkState(state: PatchCheck["state"]): State {
  if (state === "success") return "ok";
  if (state === "pending") return "warn";
  return "fail";
}

function patchStatePill(state: GitPatch["state"]): string {
  if (state === "open") return pill("ok", "open");
  if (state === "merged") return pill("none", "merged");
  return pill("fail", "closed");
}

function issueQueryUrl(base: string, params: { state?: string; label?: string; milestone?: string; q?: string }): string {
  const qs = new URLSearchParams();
  if (params.state) qs.set("state", params.state);
  if (params.label) qs.set("label", params.label);
  if (params.milestone) qs.set("milestone", params.milestone);
  if (params.q) qs.set("q", params.q);
  const s = qs.toString();
  return s ? `${base}/issues?${s}` : `${base}/issues`;
}

function patchQueryUrl(base: string, params: { state?: string; q?: string }): string {
  const qs = new URLSearchParams();
  if (params.state) qs.set("state", params.state);
  if (params.q) qs.set("q", params.q);
  const s = qs.toString();
  return s ? `${base}/patches?${s}` : `${base}/patches`;
}

/* Renders repository Issues list with state tabs, label/milestone filters, search, and creation drawer. */
export function renderIssuesPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  filter: { state: "open" | "closed" | "all"; label: string; milestone: string; q: string },
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const qLower = filter.q.trim().toLowerCase();
  const labelLower = filter.label.trim().toLowerCase();
  const msLower = filter.milestone.trim().toLowerCase();

  const matchesFacets = (i: GitIssue): boolean => {
    if (labelLower && !i.labels.some((l) => l.toLowerCase() === labelLower)) return false;
    if (msLower && (i.milestone ?? "").toLowerCase() !== msLower) return false;
    if (qLower) {
      const hay = `#${i.number} ${i.title} ${i.body} ${i.author} ${i.labels.join(" ")} ${i.milestone ?? ""} ${i.radicle_id ?? ""}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  };

  const facetMatched = repo.issues.filter(matchesFacets);
  const openCount = facetMatched.filter((i) => i.state === "open").length;
  const closedCount = facetMatched.filter((i) => i.state === "closed").length;
  const shown = facetMatched.filter((i) => filter.state === "all" || i.state === filter.state);

  const labelOpts =
    `<option value="">Label</option>` +
    repo.labels
      .map((l) => `<option value="${e(l.name)}"${l.name.toLowerCase() === labelLower ? " selected" : ""}>${e(l.name)}</option>`)
      .join("");
  const milestoneOpts =
    `<option value="">Milestone</option>` +
    repo.milestones
      .map((m) => `<option value="${e(m.title)}"${m.title.toLowerCase() === msLower ? " selected" : ""}>${e(m.title)}</option>`)
      .join("");

  const createMilestoneField = repo.milestones.length
    ? `<select name="milestone"><option value="">No milestone</option>${repo.milestones
        .map((m) => `<option value="${e(m.title)}">${e(m.title)} (${e(m.state)})</option>`)
        .join("")}</select>`
    : `<input name="milestone" placeholder="v0.10">`;

  const newForm =
    `<form class="stack" method="post" action="${base}/issues/create">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>title</label><input name="title" required placeholder="Short summary of the issue">` +
    `<label>labels</label><input name="labels" placeholder="${e(repo.labels.slice(0, 3).map((l) => l.name).join(", ") || "bug, enhancement")}">` +
    `<label>milestone</label>${createMilestoneField}` +
    `</div>` +
    `<textarea name="body" placeholder="Describe the issue in Markdown…"></textarea>` +
    `<div class="actions"><button>Open issue</button></div></form>`;

  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="${base}/issues" class="joined">` +
    `<input type="hidden" name="state" value="${e(filter.state)}">` +
    (filter.label ? `<input type="hidden" name="label" value="${e(filter.label)}">` : "") +
    (filter.milestone ? `<input type="hidden" name="milestone" value="${e(filter.milestone)}">` : "") +
    `<input name="q" value="${e(filter.q)}" placeholder="Search...">` +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    gitBtn(`${base}/settings/labels`, "Labels", "tag") +
    gitBtn(`${base}/settings/labels`, "Milestones", "milestone") +
    (ctx.identity.user ? gitReveal("New Issue", newForm, { icon: "plus", kind: "primary" }) : "") +
    `</div>`;

  const hasFilters = Boolean(filter.q || filter.label || filter.milestone);
  const openHref = issueQueryUrl(base, { state: "open", label: filter.label, milestone: filter.milestone, q: filter.q });
  const closedHref = issueQueryUrl(base, { state: "closed", label: filter.label, milestone: filter.milestone, q: filter.q });

  const stateSeg =
    `<div class="seg" role="group" aria-label="Issue state">` +
    `<a href="${openHref}" class="${filter.state === "open" ? "on" : ""}">${gitIcon("issue", 14)}<span>${openCount} Open</span></a>` +
    `<a href="${closedHref}" class="${filter.state === "closed" ? "on" : ""}">${gitIcon("issue-closed", 14)}<span>${closedCount} Closed</span></a>` +
    `</div>`;

  const filterForm =
    `<form method="get" action="${base}/issues" class="inline ghost-selects">` +
    `<input type="hidden" name="state" value="${e(filter.state)}">` +
    (filter.q ? `<input type="hidden" name="q" value="${e(filter.q)}">` : "") +
    `<select name="label" aria-label="Filter by label" onchange="this.form.submit()">${labelOpts}</select>` +
    `<select name="milestone" aria-label="Filter by milestone" onchange="this.form.submit()">${milestoneOpts}</select>` +
    (hasFilters
      ? `<a class="mute" href="${base}/issues?state=${e(filter.state)}" style="font-size:var(--site-font-tiny)">Clear</a>`
      : "") +
    `</form>`;

  const filterBar = `<div class="issue-filter-bar">${stateSeg}${filterForm}</div>`;

  const rowsHtml = shown.length
    ? shown
        .map((i) => {
          const labelsHtml = i.labels.map((l) => labelBadge(l, repo.labels)).join("");
          const msHtml = i.milestone
            ? `<span class="pill none">${gitIcon("milestone", 12)}<span>${e(i.milestone)}</span></span>`
            : "";
          const radHtml = i.radicle_id ? pill("ok", "radicle") : "";
          const tagsHtml = `${labelsHtml}${msHtml}${radHtml}`;
          const assigneesHtml = i.assignees.length
            ? `<span class="mute inline-actions" style="gap:4px" title="Assignees">${gitIcon("user", 13)}<span>${e(i.assignees.join(", "))}</span></span>`
            : "";
          const commentsHtml = `<a class="mute inline-actions" style="gap:4px;text-decoration:none" href="${base}/issues/${i.number}" title="${i.comments.length} comment(s)">${gitIcon("comment", 14)}<span>${i.comments.length}</span></a>`;
          return (
            `<div class="issue-row">` +
            `<span class="issue-icon ${i.state}" title="${e(i.state)}">${gitIcon(i.state === "open" ? "issue" : "issue-closed", 16)}</span>` +
            `<div class="issue-main">` +
            `<div class="issue-title-line">` +
            `<a class="issue-title" href="${base}/issues/${i.number}">${e(i.title)}</a>` +
            `<span class="mute">#${i.number}</span>` +
            (tagsHtml ? `<span class="tag-list">${tagsHtml}</span>` : "") +
            `</div>` +
            `<div class="issue-sub">` +
            `<span>opened <span title="${e(fmtWhen(i.created_at))}">${e(relTime(i.created_at))}</span> by <a href="/u/${encodeURIComponent(i.author)}">${e(i.author)}</a></span>` +
            `</div>` +
            `</div>` +
            `<div class="issue-meta">${assigneesHtml}${commentsHtml}</div>` +
            `</div>`
          );
        })
        .join("")
    : `<div class="gbox-body empty" style="text-align:center;padding:var(--s6) var(--s4)">` +
      `<strong>No results</strong>` +
      `<div class="mute" style="font-size:var(--site-font-small)">Try adjusting your search filters.</div>` +
      `</div>`;

  return repoShell(ctx, snap, repo, "issues", `${toolbar}${filterBar}<div class="issue-box">${rowsHtml}</div>`);
}

/* Renders Issue detail view with chronological timeline, comment form, and right metadata sidebar. */
export function renderIssueDetailPage(ctx: ViewContext, snap: GitSnapshot, repo: GitRepo, issue: GitIssue): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const msMeta = issue.milestone
    ? repo.milestones.find((m) => m.title.toLowerCase() === issue.milestone!.toLowerCase())
    : null;

  const header =
    `<div class="detail-head" style="margin-bottom:var(--s4)">` +
    `<h2>${e(issue.title)} <span class="mute">#${issue.number}</span></h2>` +
    `<div class="inline-actions mute">` +
    pill(issue.state === "open" ? "ok" : "none", issue.state) +
    (issue.radicle_id ? pill("ok", `radicle:${issue.radicle_id.slice(0, 7)}`) : "") +
    `<span><a href="/u/${encodeURIComponent(issue.author)}"><b>${e(issue.author)}</b></a> opened this issue <span title="${e(fmtWhen(issue.created_at))}">${e(relTime(issue.created_at))}</span> · ${issue.comments.length} comment(s)</span>` +
    `</div></div>`;

  const opCard =
    `<div class="tcard">` +
    `<div class="th">` +
    `<span class="inline-actions"><a href="/u/${encodeURIComponent(issue.author)}"><b>${e(issue.author)}</b></a>` +
    (issue.radicle_did ? `<span title="${e(issue.radicle_did)}">${pill("ok", shortDid(issue.radicle_did))}</span>` : "") +
    `<span class="mute" title="${e(fmtWhen(issue.created_at))}">commented ${e(relTime(issue.created_at))}</span></span>` +
    pill("none", "author") +
    `</div>` +
    `<div class="tb prose">${renderMarkdown(issue.body || "_No description provided._", { repoBase: base })}</div>` +
    `</div>`;

  const commentCards = issue.comments
    .map(
      (c) =>
        `<div class="tcard">` +
        `<div class="th">` +
        `<span class="inline-actions"><a href="/u/${encodeURIComponent(c.author)}"><b>${e(c.author)}</b></a>` +
        (c.radicle_did ? `<span title="${e(c.radicle_did)}">${pill("ok", shortDid(c.radicle_did))}</span>` : "") +
        `<span class="mute" title="${e(fmtWhen(c.created_at))}">commented ${e(relTime(c.created_at))}</span></span>` +
        `</div>` +
        `<div class="tb prose">${renderMarkdown(c.body, { repoBase: base })}</div>` +
        `</div>`,
    )
    .join("");

  const commentForm = ctx.identity.user
    ? `<div class="gbox">` +
      `<div class="gbox-head"><span>Add comment</span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">Markdown supported</span></div>` +
      `<div class="gbox-body">` +
      `<form class="stack" method="post" action="${base}/issues/${issue.number}/comment">${csrfField(ctx.csrfToken)}` +
      `<textarea name="body" required placeholder="Leave a comment in Markdown…"></textarea>` +
      `<div class="actions"><button>Comment</button></div>` +
      `</form></div></div>`
    : "";

  const metaAction = `${base}/issues/${issue.number}/meta`;
  const labelsCsv = issue.labels.join(", ");
  const assigneesCsv = issue.assignees.join(", ");
  const labelHint = repo.labels.slice(0, 3).map((l) => l.name).join(", ") || "bug, enhancement";
  const availableLabelsHint = repo.labels.length
    ? `<div class="mute" style="font-size:var(--site-font-tiny)">Available: ${repo.labels.map((l) => `<code>${e(l.name)}</code>`).join(" ")}</div>`
    : "";

  const labelsEdit = ctx.identity.user
    ? `<details class="inline-meta-edit">` +
      `<summary>${gitIcon("edit", 12)}<span>Edit</span></summary>` +
      `<form class="stack meta-form" method="post" action="${metaAction}">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="milestone" value="${e(issue.milestone ?? "")}">` +
      `<input type="hidden" name="assignees" value="${e(assigneesCsv)}">` +
      `<input name="labels" value="${e(labelsCsv)}" placeholder="${e(labelHint)}" aria-label="Labels">` +
      availableLabelsHint +
      `<div class="actions"><button class="small">Save</button></div>` +
      `</form></details>`
    : "";

  const labelsBox = sideBox(
    "Labels",
    (issue.labels.length
      ? `<div class="tag-list">${issue.labels.map((l) => labelBadge(l, repo.labels)).join("")}</div>`
      : `<span class="mute">None yet</span>`) + labelsEdit,
    "tag",
    `<a class="mute" href="${base}/settings/labels">Manage</a>`,
  );

  const msOptions = [
    `<option value="">No milestone</option>`,
    ...repo.milestones.map(
      (m) =>
        `<option value="${e(m.title)}"${issue.milestone?.toLowerCase() === m.title.toLowerCase() ? " selected" : ""}>${e(m.title)} (${e(m.state)})</option>`,
    ),
  ];
  if (issue.milestone && !msMeta) {
    msOptions.push(`<option value="${e(issue.milestone)}" selected>${e(issue.milestone)}</option>`);
  }
  const milestoneControl = repo.milestones.length
    ? `<select name="milestone" aria-label="Milestone">${msOptions.join("")}</select>`
    : `<input name="milestone" value="${e(issue.milestone ?? "")}" placeholder="v0.10" aria-label="Milestone">`;

  const milestoneEdit = ctx.identity.user
    ? `<details class="inline-meta-edit">` +
      `<summary>${gitIcon("edit", 12)}<span>Edit</span></summary>` +
      `<form class="stack meta-form" method="post" action="${metaAction}">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="labels" value="${e(labelsCsv)}">` +
      `<input type="hidden" name="assignees" value="${e(assigneesCsv)}">` +
      milestoneControl +
      `<div class="actions"><button class="small">Save</button></div>` +
      `</form></details>`
    : "";

  const milestoneBox = sideBox(
    "Milestone",
    (issue.milestone
      ? `<div><b>${e(issue.milestone)}</b>${msMeta ? ` ${pill(msMeta.state === "open" ? "ok" : "none", msMeta.state)}` : ""}` +
        (msMeta?.due_on ? `<div class="mute" style="margin-top:4px">Due ${e(msMeta.due_on)}</div>` : "") +
        `</div>`
      : `<span class="mute">No milestone</span>`) + milestoneEdit,
    "milestone",
  );

  const assigneesEdit = ctx.identity.user
    ? `<details class="inline-meta-edit">` +
      `<summary>${gitIcon("edit", 12)}<span>Edit</span></summary>` +
      `<form class="stack meta-form" method="post" action="${metaAction}">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="labels" value="${e(labelsCsv)}">` +
      `<input type="hidden" name="milestone" value="${e(issue.milestone ?? "")}">` +
      `<input name="assignees" value="${e(assigneesCsv)}" placeholder="${e(ctx.identity.user || "bresilla")}" aria-label="Assignees">` +
      `<div class="actions"><button class="small">Save</button></div>` +
      `</form></details>`
    : "";

  const assigneesBox = sideBox(
    "Assignees",
    (issue.assignees.length
      ? `<div class="tag-list">${issue.assignees
          .map((a) => `<a class="fpill" href="/u/${encodeURIComponent(a)}">${gitIcon("user", 13)}<span>${e(a)}</span></a>`)
          .join("")}</div>`
      : `<span class="mute">No one assigned</span>`) + assigneesEdit,
    "user",
  );

  const radicleBox = issue.radicle_id
    ? sideBox(
        "Radicle COB",
        `<dl class="kv">` +
          `<dt>Issue ID</dt><dd><code>${e(issue.radicle_id.slice(0, 12))}</code></dd>` +
          (repo.radicle.rid ? `<dt>Repo RID</dt><dd><code>${e(shortRid(repo.radicle.rid))}</code></dd>` : "") +
          `</dl>`,
        "radicle",
      )
    : "";

  const stateActionBox = ctx.identity.user
    ? sideBox(
        "Status",
        `<form method="post" action="${base}/issues/${issue.number}/${issue.state === "open" ? "close" : "reopen"}">${csrfField(ctx.csrfToken)}` +
          `<button class="small ${issue.state === "open" ? "danger" : ""}">${gitIcon(issue.state === "open" ? "issue-closed" : "issue", 14)}<span>${issue.state === "open" ? "Close issue" : "Reopen issue"}</span></button>` +
          `</form>`,
        "issue",
      )
    : "";

  const cols =
    `<div class="cols detail-cols" style="grid-template-columns:minmax(0,1fr) 260px">` +
    `<div><div class="timeline">${opCard}${commentCards}</div>${commentForm}</div>` +
    `<aside class="side">${labelsBox}${milestoneBox}${assigneesBox}${radicleBox}${stateActionBox}</aside>` +
    `</div>`;

  return repoShell(ctx, snap, repo, "issues", header + cols);
}

/* Renders repository Patches (pull requests) list with state filters, search, and creation drawer. */
export function renderPatchesPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  filter: { state: "open" | "merged" | "closed" | "all"; q: string },
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const qLower = filter.q.trim().toLowerCase();

  const matchedQ = repo.patches.filter((p) => {
    if (!qLower) return true;
    const hay = `#${p.number} ${p.title} ${p.body} ${p.author} ${p.head_branch} ${p.base_branch} ${p.labels.join(" ")} ${p.radicle_patch_id ?? ""}`.toLowerCase();
    return hay.includes(qLower);
  });

  const shown = matchedQ.filter((p) => {
    if (filter.state === "all") return true;
    if (filter.state === "closed") return p.state === "closed" || p.state === "merged";
    return p.state === filter.state;
  });

  const nonDefault = repo.branches.filter((b) => b !== repo.default_branch);
  const headBranches = nonDefault.length ? [...nonDefault, repo.default_branch] : repo.branches;
  const headOpts = headBranches.map((b) => `<option value="${e(b)}">${e(b)}</option>`).join("");
  const baseOpts = repo.branches
    .map((b) => `<option value="${e(b)}"${b === repo.default_branch ? " selected" : ""}>${e(b)}</option>`)
    .join("");

  const newForm =
    `<form class="stack" method="post" action="${base}/patches/create">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>title</label><input name="title" required placeholder="feat: describe patch">` +
    `<label>head branch</label><select name="head_branch">${headOpts}</select>` +
    `<label>base branch</label><select name="base_branch">${baseOpts}</select>` +
    `</div>` +
    `<textarea name="body" placeholder="Patch summary in Markdown…"></textarea>` +
    `<div class="actions"><button>Open Patch</button></div></form>`;

  const toolbar =
    `<div class="toolbar">` +
    `<form method="get" action="${base}/patches" class="joined">` +
    `<input type="hidden" name="state" value="${e(filter.state)}">` +
    `<input name="q" value="${e(filter.q)}" placeholder="Search...">` +
    `<button class="ghost" aria-label="Search">${gitIcon("search", 15)}</button>` +
    `</form>` +
    gitBtn(`${base}/settings/labels`, "Labels", "tag") +
    gitBtn(`${base}/settings/labels`, "Milestones", "milestone") +
    (ctx.identity.user ? gitReveal("New Patch", newForm, { icon: "plus", kind: "primary" }) : "") +
    `</div>`;

  const openCount = matchedQ.filter((p) => p.state === "open").length;
  const closedOrMergedCount = matchedQ.filter((p) => p.state === "closed" || p.state === "merged").length;

  const stateSeg =
    `<div class="seg" role="group" aria-label="Patch state">` +
    `<a href="${patchQueryUrl(base, { state: "open", q: filter.q })}" class="${filter.state === "open" ? "on" : ""}">${gitIcon("pr", 14)}<span>${openCount} Open</span></a>` +
    `<a href="${patchQueryUrl(base, { state: "closed", q: filter.q })}" class="${filter.state === "closed" || filter.state === "merged" ? "on" : ""}">${gitIcon("issue-closed", 14)}<span>${closedOrMergedCount} Closed</span></a>` +
    `</div>`;

  const patchFilterRight =
    `<form method="get" action="${base}/patches" class="inline ghost-selects">` +
    (filter.q ? `<input type="hidden" name="q" value="${e(filter.q)}">` : "") +
    `<select name="state" aria-label="Patch status" onchange="this.form.submit()">` +
    `<option value="open"${filter.state === "open" ? " selected" : ""}>Status: Open</option>` +
    `<option value="merged"${filter.state === "merged" ? " selected" : ""}>Status: Merged</option>` +
    `<option value="closed"${filter.state === "closed" ? " selected" : ""}>Status: Closed</option>` +
    `<option value="all"${filter.state === "all" ? " selected" : ""}>Status: All</option>` +
    `</select>` +
    (filter.q
      ? `<a class="mute" href="${base}/patches?state=${e(filter.state)}" style="font-size:var(--site-font-tiny)">Clear</a>`
      : "") +
    `</form>`;

  const filterBar = `<div class="issue-filter-bar">${stateSeg}${patchFilterRight}</div>`;

  const rowsHtml = shown.length
    ? shown
        .map((p) => {
          const labelsHtml = p.labels.map((l) => labelBadge(l, repo.labels)).join("");
          const radHtml = p.radicle_patch_id ? pill("ok", "radicle") : "";
          const stateExtra = p.state === "merged" ? pill("none", "merged") : "";
          const commentsHtml = `<a class="mute inline-actions" style="gap:4px;text-decoration:none" href="${base}/patches/${p.number}" title="${p.comments.length + p.reviews.length} comment(s)">${gitIcon("comment", 14)}<span>${p.comments.length + p.reviews.length}</span></a>`;
          const ico: GitIconName = p.state === "merged" ? "pr-merged" : p.state === "closed" ? "pr-closed" : "pr";
          return (
            `<div class="issue-row">` +
            `<span class="issue-icon ${p.state}" title="${e(p.state)}">${gitIcon(ico, 16)}</span>` +
            `<div class="issue-main">` +
            `<div class="issue-title-line">` +
            `<a class="issue-title" href="${base}/patches/${p.number}">${e(p.title)}</a>` +
            `<span class="mute">#${p.number}</span>` +
            `<span class="tag-list">${stateExtra}${labelsHtml}${radHtml}</span>` +
            `</div>` +
            `<div class="issue-sub">` +
            `<span><code>${e(p.head_branch)}</code> &rarr; <code>${e(p.base_branch)}</code> · opened <span title="${e(fmtWhen(p.created_at))}">${e(relTime(p.created_at))}</span> by <a href="/u/${encodeURIComponent(p.author)}">${e(p.author)}</a></span>` +
            `</div>` +
            `</div>` +
            `<div class="issue-meta">${commentsHtml}</div>` +
            `</div>`
          );
        })
        .join("")
    : `<div class="gbox-body empty" style="text-align:center;padding:var(--s6) var(--s4)">` +
      `<strong>No results</strong>` +
      `<div class="mute" style="font-size:var(--site-font-small)">Try adjusting your search filters.</div>` +
      `</div>`;

  return repoShell(ctx, snap, repo, "patches", `${toolbar}${filterBar}<div class="issue-box">${rowsHtml}</div>`);
}

/* Renders Patch detail with Conversation, Commits, and Files Changed tabs, CI checks, merge controls, and inline reviews. */
export function renderPatchDetailPage(
  ctx: ViewContext,
  snap: GitSnapshot,
  repo: GitRepo,
  patch: GitPatch,
  tab: "conversation" | "commits" | "files",
  diffStyle: "unified" | "split" = "unified",
): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const branchCommits = repo.commits.filter((c) => c.branch === patch.head_branch);
  const totalAdd = patch.files.reduce((sum, f) => sum + f.additions, 0);
  const totalDel = patch.files.reduce((sum, f) => sum + f.deletions, 0);

  const header =
    `<div class="detail-head" style="margin-bottom:var(--s3)">` +
    `<h2>${e(patch.title)} <span class="mute">#${patch.number}</span></h2>` +
    `<div class="inline-actions mute">` +
    patchStatePill(patch.state) +
    `<span><code>${e(patch.head_branch)}</code> &rarr; <code>${e(patch.base_branch)}</code></span>` +
    (patch.radicle_patch_id ? pill("ok", `rad:${patch.radicle_patch_id.slice(0, 7)}`) : "") +
    `<span>by <a href="/u/${encodeURIComponent(patch.author)}"><b>${e(patch.author)}</b></a> · <span title="${e(fmtWhen(patch.created_at))}">${e(relTime(patch.created_at))}</span> · <span class="diff-stat-add">+${totalAdd}</span> / <span class="diff-stat-del">-${totalDel}</span></span>` +
    `</div></div>`;

  const subTabItems: BandTab[] = [
    {
      href: `${base}/patches/${patch.number}`,
      label: "Conversation",
      icon: "comment",
      count: patch.reviews.length + patch.comments.length,
      active: tab === "conversation",
    },
    {
      href: `${base}/patches/${patch.number}/commits`,
      label: "Commits",
      icon: "commit",
      count: branchCommits.length || 1,
      active: tab === "commits",
    },
    {
      href: `${base}/patches/${patch.number}/files`,
      label: "Files Changed",
      icon: "file-diff",
      count: patch.files.length,
      active: tab === "files",
    },
  ];
  const subTabsHtml = `<div class="patch-subtabs">${gitTabs(subTabItems, "Patch sections")}</div>`;

  const reviewBack =
    tab === "files"
      ? `${base}/patches/${patch.number}/files${diffStyle === "split" ? "?style=split" : ""}`
      : `${base}/patches/${patch.number}`;

  const renderReviewForm = (heading: string, defaultPath = ""): string => {
    if (!ctx.identity.user) return "";
    const opts =
      `<option value="">General review (no file)</option>` +
      patch.files
        .map((f) => `<option value="${e(f.path)}"${f.path === defaultPath ? " selected" : ""}>${e(f.path)}</option>`)
        .join("");
    return (
      `<div class="gbox">` +
      `<div class="gbox-head"><span>${e(heading)}</span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">Markdown supported</span></div>` +
      `<div class="gbox-body">` +
      `<form class="stack" method="post" action="${base}/patches/${patch.number}/review">${csrfField(ctx.csrfToken)}` +
      `<input type="hidden" name="back" value="${e(reviewBack)}">` +
      `<div class="fields">` +
      `<label>verdict</label><select name="verdict"><option value="comment">Comment</option><option value="approved">Approve</option><option value="changes_requested">Request changes</option></select>` +
      `<label>file path</label><select name="path">${opts}</select>` +
      `<label>line</label><input type="number" name="line" min="1" placeholder="Optional line number">` +
      `</div>` +
      `<textarea name="body" required placeholder="Leave review feedback…"></textarea>` +
      `<div class="actions"><button>Submit review</button></div>` +
      `</form></div></div>`
    );
  };

  let tabBody = "";

  if (tab === "commits") {
    if (branchCommits.length) {
      const rows = branchCommits.map((c) => [
        `<a class="row-link" href="${base}/commit/${encodeURIComponent(c.sha)}">${e(c.message)}</a>` +
          `<span class="sub">by <a href="/u/${encodeURIComponent(c.author)}">${e(c.author)}</a> · <span title="${e(fmtWhen(c.date))}">${e(relTime(c.date))}</span></span>`,
        `<code>${e(c.sha.slice(0, 7))}</code>`,
        `<span class="mute">${c.files_changed} file(s)</span>`,
        `<span class="nowrap"><span class="diff-stat-add">+${c.additions}</span> / <span class="diff-stat-del">-${c.deletions}</span></span>`,
      ]);
      tabBody = `<div class="gbox"><div class="gbox-head"><span class="inline-actions">${gitIcon("commit", 15)}<span>Commits on <code>${e(patch.head_branch)}</code></span></span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">${branchCommits.length} commit(s)</span></div><div class="gbox-body flush">${table(["commit", "sha", "files", "changes"], rows)}</div></div>`;
    } else {
      tabBody =
        `<div class="gbox">` +
        `<div class="gbox-head"><span class="inline-actions">${gitIcon("branch", 15)}<span>Patch branch tip: <code>${e(patch.head_branch)}</code></span></span>${gitBtn(`${base}?ref=${encodeURIComponent(patch.head_branch)}`, "Browse branch", "code", { small: true, ghost: true })}</div>` +
        `<div class="gbox-body">` +
        `<p style="margin:0 0 var(--s2)"><b>${e(patch.title)}</b></p>` +
        `<p class="mute" style="margin:0">Proposed by <a href="/u/${encodeURIComponent(patch.author)}">${e(patch.author)}</a> · updated <span title="${e(fmtWhen(patch.updated_at))}">${e(relTime(patch.updated_at))}</span> · ${patch.files.length} file(s), +${totalAdd} / -${totalDel}</p>` +
        `</div></div>`;
    }
  } else if (tab === "files") {
    const diffStyleSwitcher =
      `<div class="seg diff-style-seg" role="group" aria-label="Diff layout">` +
      `<a href="${base}/patches/${patch.number}/files?style=unified" class="${diffStyle === "unified" ? "on" : ""}">${gitIcon("list", 13)}<span>Unified</span></a>` +
      `<a href="${base}/patches/${patch.number}/files?style=split" class="${diffStyle === "split" ? "on" : ""}">${gitIcon("split", 13)}<span>Split</span></a>` +
      `</div>`;

    const jumpList = patch.files.length
      ? `<div class="gbox" style="margin-bottom:var(--s4)">` +
        `<div class="gbox-head">` +
        `<span class="inline-actions">${gitIcon("file-diff", 15)}<span>Changed files (${patch.files.length})</span></span>` +
        `<span class="inline-actions"><span class="nowrap" style="font-weight:400"><span class="diff-stat-add">+${totalAdd}</span> / <span class="diff-stat-del">-${totalDel}</span></span>${diffStyleSwitcher}</span>` +
        `</div>` +
        `<div class="gbox-body"><div class="tag-list">` +
        patch.files
          .map(
            (f, idx) =>
              `<a class="fpill" href="#diff-${idx}"><code>${e(f.path)}</code> <span class="diff-stat-add">+${f.additions}</span> <span class="diff-stat-del">-${f.deletions}</span></a>`,
          )
          .join("") +
        `</div></div></div>`
      : "";

    const diffCards = patch.files.length
      ? patch.files
          .map((f, idx) => {
            const stState: State = f.status === "added" ? "ok" : f.status === "deleted" ? "fail" : "none";
            const fileReviews = patch.reviews.filter((r) => r.path === f.path);
            const annotationsHtml = fileReviews.length
              ? `<div style="border-top:1px solid var(--line);padding:var(--s3) var(--s4);background:var(--panel);display:grid;gap:var(--s2)">` +
                fileReviews
                  .map(
                    (r) =>
                      `<div class="tcard">` +
                      `<div class="th">` +
                      `<span class="inline-actions"><a href="/u/${encodeURIComponent(r.author)}"><b>${e(r.author)}</b></a>${verdictPill(r.verdict)}` +
                      (r.line ? pill("none", `line ${r.line}`) : "") +
                      (r.radicle_did ? `<span title="${e(r.radicle_did)}">${pill("ok", shortDid(r.radicle_did))}</span>` : "") +
                      `</span><span class="mute" title="${e(fmtWhen(r.created_at))}">${e(relTime(r.created_at))}</span></div>` +
                      `<div class="tb prose">${renderMarkdown(r.body, { repoBase: base })}</div></div>`,
                  )
                  .join("") +
                `</div>`
              : "";
            const viewBlobHref = `${base}/blob/${encodeURIComponent(patch.head_branch)}/${encodePath(f.path)}`;
            const diffHtml = diffStyle === "split" ? renderSplitDiff(f.patch, f.path) : renderUnifiedDiff(f.patch, f.path);
            return (
              `<details class="diff-card" id="diff-${idx}" open>` +
              `<summary class="diff-head">` +
              `<span class="inline-actions">${gitIcon("chevron-down", 14, "diff-chev")}${gitIcon("file", 14)}<code>${e(f.path)}</code>${pill(stState, f.status)}</span>` +
              `<span class="inline-actions"><span class="nowrap"><span class="diff-stat-add">+${f.additions}</span> / <span class="diff-stat-del">-${f.deletions}</span></span>` +
              gitBtn(viewBlobHref, "View file", "code", { small: true, ghost: true }) +
              `</span></summary>` +
              diffHtml +
              annotationsHtml +
              `</details>`
            );
          })
          .join("")
      : `<div class="gbox"><div class="gbox-body empty">No file diffs attached to this patch.</div></div>`;

    tabBody = jumpList + diffCards + renderReviewForm("Submit Inline Review", patch.files[0]?.path ?? "");
  } else {
    const fileIndexByPath = new Map(patch.files.map((f, idx) => [f.path, idx]));
    const timelineEvents: Array<{ at: string; html: string }> = [
      ...patch.reviews.map((r) => {
        const fileIdx = r.path ? fileIndexByPath.get(r.path) : undefined;
        const locBadge = r.path
          ? fileIdx !== undefined
            ? ` on <a href="${base}/patches/${patch.number}/files#diff-${fileIdx}"><code>${e(r.path)}${r.line ? `:${r.line}` : ""}</code></a>`
            : ` on <code>${e(r.path)}${r.line ? `:${r.line}` : ""}</code>`
          : "";
        return {
          at: r.created_at,
          html:
            `<div class="tcard">` +
            `<div class="th">` +
            `<span class="inline-actions"><a href="/u/${encodeURIComponent(r.author)}"><b>${e(r.author)}</b></a>${verdictPill(r.verdict)}${locBadge}` +
            (r.radicle_did ? `<span title="${e(r.radicle_did)}">${pill("ok", shortDid(r.radicle_did))}</span>` : "") +
            `</span><span class="mute" title="${e(fmtWhen(r.created_at))}">${e(relTime(r.created_at))}</span></div>` +
            `<div class="tb prose">${renderMarkdown(r.body, { repoBase: base })}</div></div>`,
        };
      }),
      ...patch.comments.map((c) => ({
        at: c.created_at,
        html:
          `<div class="tcard">` +
          `<div class="th">` +
          `<span class="inline-actions"><a href="/u/${encodeURIComponent(c.author)}"><b>${e(c.author)}</b></a>` +
          (c.radicle_did ? `<span title="${e(c.radicle_did)}">${pill("ok", shortDid(c.radicle_did))}</span>` : "") +
          `</span><span class="mute" title="${e(fmtWhen(c.created_at))}">${e(relTime(c.created_at))}</span></div>` +
          `<div class="tb prose">${renderMarkdown(c.body, { repoBase: base })}</div></div>`,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at));

    const descCard =
      `<div class="tcard">` +
      `<div class="th">` +
      `<span class="inline-actions"><a href="/u/${encodeURIComponent(patch.author)}"><b>${e(patch.author)}</b></a>` +
      (patch.radicle_did ? `<span title="${e(patch.radicle_did)}">${pill("ok", shortDid(patch.radicle_did))}</span>` : "") +
      `<span class="mute">proposed <code>${e(patch.head_branch)}</code> &rarr; <code>${e(patch.base_branch)}</code></span></span>` +
      `<span class="mute" title="${e(fmtWhen(patch.created_at))}">${e(relTime(patch.created_at))}</span>` +
      `</div>` +
      `<div class="tb prose">${renderMarkdown(patch.body || "_No description provided._", { repoBase: base })}</div></div>`;

    const okChecks = patch.checks.filter((c) => c.state === "success").length;
    const anyFail = patch.checks.some((c) => c.state === "failure");
    const checkSummaryState: State = anyFail ? "fail" : okChecks === patch.checks.length ? "ok" : "warn";
    const checksBox = patch.checks.length
      ? `<div class="checks-box">` +
        `<div class="gbox-head"><span class="inline-actions">${dot(checkSummaryState)}<span>CI Checks</span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">${e(snap.meta.ci_url.replace(/^https?:\/\//, ""))}</span></span>` +
        pill(checkSummaryState, `${okChecks}/${patch.checks.length} passed`) +
        `</div>` +
        patch.checks
          .map(
            (c) =>
              `<div class="issue-row">` +
              `<span class="issue-icon">${dot(checkState(c.state))}</span>` +
              `<div class="issue-main"><span><b>${e(c.context)}</b> <span class="mute">${e(c.description)}</span></span></div>` +
              `<div class="issue-meta">${pill(checkState(c.state), c.state)}<a href="${e(safeHref(c.target_url))}" target="_blank" rel="noreferrer noopener">Details</a></div>` +
              `</div>`,
          )
          .join("") +
        `</div>`
      : "";

    const mergeBox =
      ctx.identity.user && patch.state === "open"
        ? `<div class="gbox" style="margin-bottom:var(--s4)">` +
          `<div class="gbox-head"><span class="inline-actions">${dot(patch.mergeable ? "ok" : "warn")}<span>${patch.mergeable ? "Ready to merge" : "Conflicts detected"}</span></span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)"><code>${e(patch.head_branch)}</code> &rarr; <code>${e(patch.base_branch)}</code></span></div>` +
          `<div class="gbox-body">` +
          `<div class="inline-actions" style="justify-content:space-between">` +
          `<form class="inline" method="post" action="${base}/patches/${patch.number}/merge">${csrfField(ctx.csrfToken)}` +
          `<select name="method" aria-label="Merge strategy"><option value="merge">Merge commit</option><option value="squash">Squash &amp; merge</option><option value="rebase">Rebase &amp; merge</option></select>` +
          `<button class="small">${gitIcon("pr-merged", 14)}<span>Merge Patch</span></button></form>` +
          `<form class="inline" method="post" action="${base}/patches/${patch.number}/close">${csrfField(ctx.csrfToken)}` +
          `<button class="small danger">${gitIcon("pr-closed", 14)}<span>Close Patch</span></button></form>` +
          `</div></div></div>`
        : "";

    const reopenBox =
      ctx.identity.user && patch.state === "closed"
        ? `<div class="gbox" style="margin-bottom:var(--s4)">` +
          `<div class="gbox-head"><span class="inline-actions">${dot("fail")}<span>Patch closed</span></span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)"><code>${e(patch.head_branch)}</code> &rarr; <code>${e(patch.base_branch)}</code></span></div>` +
          `<div class="gbox-body">` +
          `<div class="inline-actions" style="justify-content:space-between">` +
          `<span class="mute">This patch was closed without merging.</span>` +
          `<form class="inline" method="post" action="${base}/patches/${patch.number}/reopen">${csrfField(ctx.csrfToken)}` +
          `<button class="small">${gitIcon("pr", 14)}<span>Reopen Patch</span></button></form>` +
          `</div></div></div>`
        : "";

    const latestByReviewer = new Map<string, PatchReview>();
    for (const r of patch.reviews) latestByReviewer.set(r.author, r);
    const reviewersBox = sideBox(
      "Reviewers",
      latestByReviewer.size
        ? `<dl class="kv">${[...latestByReviewer.entries()]
            .map(([author, r]) => `<dt><a href="/u/${encodeURIComponent(author)}">${e(author)}</a></dt><dd>${verdictPill(r.verdict)}</dd>`)
            .join("")}</dl>`
        : `<span class="mute">No reviews yet</span>`,
      "user",
    );

    const patchLabelHint = repo.labels.slice(0, 3).map((l) => l.name).join(", ") || "bug, enhancement";
    const patchLabelsEdit = ctx.identity.user
      ? `<details class="inline-meta-edit">` +
        `<summary>${gitIcon("edit", 12)}<span>Edit</span></summary>` +
        `<form class="stack meta-form" method="post" action="${base}/patches/${patch.number}/meta">${csrfField(ctx.csrfToken)}` +
        `<input name="labels" value="${e(patch.labels.join(", "))}" placeholder="${e(patchLabelHint)}" aria-label="Labels">` +
        (repo.labels.length
          ? `<div class="mute" style="font-size:var(--site-font-tiny)">Available: ${repo.labels.map((l) => `<code>${e(l.name)}</code>`).join(" ")}</div>`
          : "") +
        `<div class="actions"><button class="small">Save</button></div>` +
        `</form></details>`
      : "";

    const labelsBox = sideBox(
      "Labels",
      (patch.labels.length
        ? `<div class="tag-list">${patch.labels.map((l) => labelBadge(l, repo.labels)).join("")}</div>`
        : `<span class="mute">No labels</span>`) + patchLabelsEdit,
      "tag",
      `<a class="mute" href="${base}/settings/labels">Manage</a>`,
    );

    const branchesBox = sideBox(
      "Branches",
      `<dl class="kv">` +
        `<dt>Head</dt><dd><code>${e(patch.head_branch)}</code></dd>` +
        `<dt>Base</dt><dd><code>${e(patch.base_branch)}</code></dd>` +
        `<dt>Mergeable</dt><dd>${pill(patch.mergeable ? "ok" : "warn", patch.mergeable ? "clean" : "check")}</dd>` +
        `<dt>Diff</dt><dd><a href="${base}/patches/${patch.number}/files">${patch.files.length} files (+${totalAdd} / -${totalDel})</a></dd>` +
        `</dl>`,
      "branch",
    );

    const radicleBox =
      patch.radicle_patch_id || repo.radicle.published
        ? sideBox(
            "Radicle Bridge",
            `<dl class="kv">` +
              (patch.radicle_patch_id ? `<dt>Patch ID</dt><dd><code>${e(patch.radicle_patch_id.slice(0, 12))}</code></dd>` : "") +
              (patch.radicle_did ? `<dt>Author DID</dt><dd><code title="${e(patch.radicle_did)}">${e(shortDid(patch.radicle_did))}</code></dd>` : "") +
              (repo.radicle.rid ? `<dt>Repo RID</dt><dd><code>${e(shortRid(repo.radicle.rid))}</code></dd>` : "") +
              `<dt>Seeds</dt><dd>${repo.radicle.seeds.length} connected</dd>` +
              `</dl>`,
            "radicle",
          )
        : "";

    tabBody =
      `<div class="cols detail-cols" style="grid-template-columns:minmax(0,1fr) 260px">` +
      `<div><div class="timeline">${descCard}${timelineEvents.map((ev) => ev.html).join("")}</div>${checksBox}${mergeBox}${reopenBox}${renderReviewForm("Submit Review or Comment")}</div>` +
      `<aside class="side">${reviewersBox}${labelsBox}${branchesBox}${radicleBox}</aside>` +
      `</div>`;
  }

  return repoShell(ctx, snap, repo, "patches", header + subTabsHtml + tabBody);
}

/* Renders repository Releases and Tags view with creation drawer, release cards, and asset tables. */
export function renderReleasesPage(ctx: ViewContext, snap: GitSnapshot, repo: GitRepo): string {
  const e = escapeHtml;
  const base = `${repoHref(repo.owner, repo.name)}/-`;
  const showTags = ctx.here.includes("tab=tags");

  const switcher =
    `<div class="seg">` +
    `<a href="${base}/releases" class="${!showTags ? "on" : ""}">${repo.releases.length} Releases</a>` +
    `<a href="${base}/tags" class="${showTags ? "on" : ""}">${repo.tags.length} Tags</a>` +
    `</div>`;

  const newForm =
    `<form class="stack" method="post" action="${base}/releases/create">${csrfField(ctx.csrfToken)}` +
    `<div class="fields">` +
    `<label>tag name</label><input name="tag_name" required placeholder="v0.9.1">` +
    `<label>title</label><input name="title" required placeholder="Release v0.9.1">` +
    `</div>` +
    `<textarea name="body" placeholder="Release notes in Markdown…"></textarea>` +
    `<div class="options">` +
    `<label class="choice"><input type="checkbox" name="prerelease" value="1"> <b>Pre-release</b><span>mark this release as not production ready</span></label>` +
    `<label class="choice"><input type="checkbox" name="draft" value="1"> <b>Draft</b><span>save without publishing publicly</span></label>` +
    `</div>` +
    `<div class="actions"><button>Publish release</button></div></form>`;

  const toolbar =
    `<div class="release-switch-bar">` +
    switcher +
    `<div class="inline-actions" style="gap:8px">` +
    `<a class="gbtn sm" href="${base}/rss">${gitIcon("rss", 14)}<span>RSS Feed</span></a>` +
    (ctx.identity.user ? gitReveal("New Release", newForm, { icon: "plus", kind: "primary" }) : "") +
    `</div>` +
    `</div>`;

  if (showTags) {
    const releaseByTag = new Map(repo.releases.map((r) => [r.tag_name, r]));
    const rows = repo.tags.map((t) => {
      const rel = releaseByTag.get(t);
      const encTag = encodeURIComponent(t);
      return [
        `<span class="inline-actions">${gitIcon("tag", 14)}<code>${e(t)}</code>${rel ? pill("ok", rel.title) : ""}</span>`,
        `<div class="inline-actions">` +
          gitBtn(`${base}?ref=${encTag}`, "Browse code", "code", { small: true, ghost: true }) +
          gitBtn(`${base}/commits/${encTag}`, "Commits", "history", { small: true, ghost: true }) +
          gitBtn(`${base}/archive/${encTag}.tar.gz`, ".tar.gz", "download", { small: true, ghost: true }) +
          gitBtn(`${base}/archive/${encTag}.zip`, ".zip", "download", { small: true, ghost: true }) +
          `</div>`,
      ];
    });
    const tagsBox = `<div class="gbox"><div class="gbox-head"><span class="inline-actions">${gitIcon("tag", 15)}<span>Tags</span></span><span class="mute" style="font-weight:400;font-size:var(--site-font-tiny)">${repo.tags.length} tag(s)</span></div><div class="gbox-body flush">${table(["tag", ""], rows)}</div></div>`;
    return repoShell(ctx, snap, repo, "releases", toolbar + tagsBox);
  }

  const releaseCards = repo.releases.length
    ? `<div class="release-list">` +
      repo.releases
        .map((rel) => {
          const encTag = encodeURIComponent(rel.tag_name);
          const commit = repo.commits[0];
          const assetItems = [
            ...rel.assets.map(
              (a) =>
                `<div class="gbox-row">` +
                `<span class="inline-actions" style="gap:7px">${gitIcon("download", 14)}<span class="mono">${e(a.name)}</span></span>` +
                `<span class="mute nowrap" style="font-size:var(--site-font-tiny)">${fmtBytes(a.size_bytes)} · ${a.download_count} downloads</span>` +
                `</div>`,
            ),
            `<div class="gbox-row">` +
              `<a class="inline-actions" style="gap:7px" href="${base}/archive/${encTag}.zip">${gitIcon("download", 14)}<span>Source code (ZIP)</span></a>` +
              `<span class="mute nowrap" style="font-size:var(--site-font-tiny)">archive</span>` +
              `</div>`,
            `<div class="gbox-row">` +
              `<a class="inline-actions" style="gap:7px" href="${base}/archive/${encTag}.tar.gz">${gitIcon("download", 14)}<span>Source code (TAR.GZ)</span></a>` +
              `<span class="mute nowrap" style="font-size:var(--site-font-tiny)">archive</span>` +
              `</div>`,
          ];
          const assetsBox =
            `<details class="release-assets-box" open>` +
            `<summary class="release-assets-sum">${gitIcon("chevron-right", 13)}<span>Assets</span><span class="tab-count">${assetItems.length}</span></summary>` +
            `<div class="gbox" style="margin-top:8px">${assetItems.join("")}</div>` +
            `</details>`;

          const deleteForm = ctx.identity.user
            ? `<form class="inline" method="post" action="${base}/releases/${encodeURIComponent(rel.id)}/delete">${csrfField(ctx.csrfToken)}` +
              `<button class="blob-icon-btn danger" title="Delete release" aria-label="Delete release">${gitIcon("trash", 14)}</button></form>`
            : "";

          return (
            `<article class="release-entry">` +
            `<div class="release-meta-col">` +
            `<a class="release-tag-link" href="${base}/src/${encTag}">${gitIcon("tag", 14)}<span>${e(rel.tag_name)}</span></a>` +
            (commit ? `<a class="mute mono" style="font-size:var(--site-font-tiny)" href="${base}/commit/${encodeURIComponent(commit.sha)}">${gitIcon("commit", 13)} ${e(commit.sha.slice(0, 10))}</a>` : "") +
            `<span class="mute" style="font-size:var(--site-font-tiny)" title="${e(fmtWhen(rel.published_at))}">${e(relTime(rel.published_at))}</span>` +
            `</div>` +
            `<div class="release-detail-col">` +
            `<div class="release-title-row">` +
            `<div class="inline-actions" style="gap:8px">` +
            `<h3 class="release-title">${e(rel.title)}</h3>` +
            (rel.prerelease ? pill("warn", "pre-release") : "") +
            (rel.draft ? pill("none", "draft") : "") +
            `</div>` +
            deleteForm +
            `</div>` +
            `<div class="mute" style="font-size:var(--site-font-tiny);margin-bottom:var(--s3)">by <a href="/u/${encodeURIComponent(rel.author)}">${e(rel.author)}</a> · released ${e(relTime(rel.published_at))}</div>` +
            `<div class="prose">${renderMarkdown(rel.body || "_No release notes._", { repoBase: base })}</div>` +
            assetsBox +
            `</div>` +
            `</article>`
          );
        })
        .join("") +
      `</div>`
    : `<div class="gbox-body empty" style="text-align:center;padding:var(--s6) var(--s4)"><strong>No releases published yet.</strong></div>`;

  return repoShell(ctx, snap, repo, "releases", toolbar + releaseCards);
}
