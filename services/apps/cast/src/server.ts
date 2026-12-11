import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  band,
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  DEFAULT_PORT,
  escapeHtml,
  isAdmin,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  secureHtmlResponse,
  serveWebApp,
  textStreamResponse,
} from "../../../lib";
import { join } from "node:path";
import type { BuildBackend } from "./backend";
import { FixtureBuildBackend, MurosHttpBackend, SECRET_FIELDS } from "./backend";
import type { LegacyRunMap } from "./legacy";
import { createLegacyRunMap } from "./legacy";
import type { RepoRulesConfig, RepoSummary, RunSummary } from "./types";
import {
  ADDRESS_RE,
  BRANCH_RE,
  CACHE_NAME_RE,
  FEATURES_RE,
  GIT_URL_RE,
  HOST_KEY_RE,
  IDENTIFIER_RE,
  isActiveStatus,
  NAME_RE,
  parseRepoNameFromUrl,
  SEGMENT_RE,
  SYSTEM_RE,
} from "./types";
import type { ActiveRunEntry, RepoWithRuns } from "./views";
import {
  layout,
  pageUrl,
  renderBuildersPage,
  renderBuildPage,
  renderLogPage,
  renderOwnerPage,
  renderQueuesPage,
  renderRepoPage,
  renderReposPage,
  renderRulesPage,
  renderSettingsPage,
  runSlug,
} from "./views";

const ADMINS_ONLY = "only build admins on gate.bresilla.com may do that";
const DEFAULT_SYSTEMS = ["x86_64-linux", "aarch64-linux", "riscv64-linux"];

export interface BuildAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: BuildBackend;
  legacyMap?: LegacyRunMap;
  csrf?: CsrfManager;
  defaultSystems?: string[];
  origin?: string;
  audit?: AuditFn;
}

function redirect(to: string, flash = ""): Response {
  const safeTo = safeRedirectPath(to, "/");
  const sep = safeTo.includes("?") ? "&" : "?";
  const location = flash ? `${safeTo}${sep}m=${encodeURIComponent(flash)}` : safeTo;
  return new Response(null, { status: 303, headers: { location } });
}

async function parseForm(req: Request): Promise<Record<string, string>> {
  const text = await readBoundedText(req, 65_536);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function withLegacyNumbers(repo: string, runs: RunSummary[], legacyMap: LegacyRunMap): RunSummary[] {
  return runs.map((r) => (r.number !== null ? r : { ...r, number: legacyMap.resolveNumber(repo, r.id) }));
}

function groupReposWithRuns(
  repos: RepoSummary[],
  runs: RunSummary[],
  legacyMap: LegacyRunMap,
  forge?: string,
  owner?: string,
): RepoWithRuns[] {
  const byRepo = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const list = byRepo.get(run.repo) ?? [];
    list.push(run);
    byRepo.set(run.repo, list);
  }
  const filtered = repos
    .filter((r) => (!forge || r.forge === forge) && (!owner || r.owner === owner))
    .sort((a, b) => {
      const o = a.owner.toLowerCase().localeCompare(b.owner.toLowerCase());
      if (o !== 0) return o;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

  return filtered.map((r) => {
    const repoRuns = r.enabled ? withLegacyNumbers(r.fullName, byRepo.get(r.fullName) ?? [], legacyMap) : [];
    repoRuns.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return [r, repoRuns] as const;
  });
}

function parseRepoRulesForm(form: Record<string, string>): RepoRulesConfig {
  const lines = (key: string) =>
    (form[key] || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  const routing: [string, string][] = [];
  for (const line of lines("cache_rules")) {
    const idx = line.indexOf("=");
    if (idx <= 0 || idx === line.length - 1) {
      throw new Error("cache routing needs pattern=cache on each line");
    }
    const pattern = line.slice(0, idx).trim();
    const cache = line.slice(idx + 1).trim();
    if (!pattern || !cache) throw new Error("cache routing needs pattern=cache on each line");
    routing.push([pattern, cache]);
  }
  const modeRaw = form.mode || "push";
  const mode =
    modeRaw === "tag" || modeRaw === "push_or_tag" || modeRaw === "manual" ? modeRaw : "push";
  return {
    trigger: {
      mode,
      manual: form.manual === "yes",
      branches: lines("branches"),
      branches_ignore: lines("branches_ignore"),
      tags: lines("tags"),
      tags_ignore: lines("tags_ignore"),
      paths: lines("paths"),
      paths_ignore: lines("paths_ignore"),
    },
    flake_dir: form.flake_dir || ".",
    attribute: form.attribute || "checks",
    lock_file: form.lock_file || "flake.lock",
    cache: {
      default: (form.cache || "").trim() || null,
      pin: form.pin === "yes",
      pin_name: form.pin_name || "{name}-{system}",
      no_pin: lines("no_pin"),
      rules: routing,
    },
  };
}

function resolveRunTarget(repoFullName: string, segment: string, legacyMap: LegacyRunMap): string {
  if (/^\d+$/.test(segment)) {
    const mapped = legacyMap.resolveRunId(repoFullName, Number(segment));
    if (mapped) return mapped;
  }
  return segment;
}

/* Creates the HTTP handler for the standalone build.bresilla.com web app. */
export function createBuildApp(deps: BuildAppDeps): (req: Request) => Promise<Response> {
  const legacyMap = deps.legacyMap ?? createLegacyRunMap(null);
  const csrf = deps.csrf ?? createCsrfManager("cast-ui");
  const defaultSystems = deps.defaultSystems ?? DEFAULT_SYSTEMS;
  const checkResults = new Map<string, readonly [string, string]>();

  const needAdmin = (user: string | null, path: string): Response => {
    if (!user) return redirect(`/oauth2/start?rd=${encodeURIComponent(path)}`);
    return redirect("/", ADMINS_ONLY);
  };

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "cast_admin") || isAdmin(identity, "build_admin");
      const backend = admin && identity.user && deps.backend.withActor ? deps.backend.withActor(identity.user) : deps.backend;
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("m") || "";
      const path = url.pathname;
      const parts = path
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .filter(Boolean)
        .map((p) => safeDecodeSegment(p));

      const replyPage = (html: string, status = 200): Response => {
        const state = admin ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
        return secureHtmlResponse(csrf.injectForms(html, state.token), status, state.setCookie);
      };

      const renderForbiddenPage = (): Response =>
        replyPage(
          layout(deps.assets, {
            title: "forbidden",
            body: '<div class="card empty">sign in to view this private repository</div>',
            user: identity.user,
            isAdmin: admin,
            here: path,
            bandHtml: band(deps.assets, "Private repository", "paths", { crumbs: [["/", "Repositories"]] }),
          }),
          403,
        );

      const renderNotFoundPage = (message = "nothing at this address"): Response =>
        replyPage(
          layout(deps.assets, {
            title: "not found",
            body: `<div class="card empty">${escapeHtml(message)}</div>`,
            user: identity.user,
            isAdmin: admin,
            here: path,
            bandHtml: band(deps.assets, "Not found", "paths", { crumbs: [["/", "Repositories"]] }),
          }),
          404,
        );

      const filterVisible = (repos: RepoSummary[], runs: RunSummary[]): { repos: RepoSummary[]; runs: RunSummary[] } => {
        if (identity.user) return { repos, runs };
        const visibleRepos = repos.filter((r) => !r.private);
        const visibleNames = new Set(visibleRepos.map((r) => r.fullName));
        const visibleIds = new Set(visibleRepos.map((r) => r.id));
        const visibleRuns = runs.filter((run) => visibleNames.has(run.repo) || (run.repoId && visibleIds.has(run.repoId)));
        return { repos: visibleRepos, runs: visibleRuns };
      };

      const renderErrorPage = (err: unknown): Response => {
        const msg = err instanceof Error ? err.message : String(err);
        const html = layout(deps.assets, {
          title: "Muros",
          body: `<div class="card empty">Muros is not answering: ${escapeHtml(msg)}<br>Check its secrets on <a href="/-/settings">Settings</a>.</div>`,
          user: identity.user,
          isAdmin: admin,
          here: path,
          bandHtml: band(deps.assets, "Muros is not answering", "x", { crumbs: [["/", "Repositories"]] }),
        });
        return replyPage(html, 502);
      };

      /* Streaming log endpoints (reap muros log --follow on client disconnect) */
      if (req.method === "GET" && parts[0] === "-" && parts[1] === "stream" && parts.length === 4) {
        if (parts[2] === "job" || parts[2] === "eval") {
          const targetId = parts[3];
          if (!IDENTIFIER_RE.test(targetId)) {
            return new Response("invalid identifier\n", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
          }
          if (!identity.user) {
            const repos = await deps.backend.listRepos(req.signal);
            if (parts[2] === "eval") {
              const detail = await deps.backend.showRun(targetId, req.signal);
              const repo = repos.find((r) => r.fullName === detail.repo || r.id === detail.repoId);
              if (!repo || repo.private) {
                return new Response("forbidden\n", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
              }
            } else {
              const runs = await deps.backend.listRuns({}, req.signal);
              const publicRepos = repos.filter((r) => !r.private);
              const publicNames = new Set(publicRepos.map((r) => r.fullName));
              const publicIds = new Set(publicRepos.map((r) => r.id));
              const publicRuns = runs.filter((run) => publicNames.has(run.repo) || (run.repoId && publicIds.has(run.repoId)));
              const details = await Promise.all(publicRuns.map((run) => deps.backend.showRun(run.id, req.signal).catch(() => null)));
              const isPublicJob = details.some((d) => d?.jobs.some((j) => j.id === targetId));
              if (!isPublicJob) {
                return new Response("forbidden\n", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
              }
            }
          }
          if (parts[2] === "job") {
            return textStreamResponse(deps.backend.streamJobLog(targetId, req.signal));
          }
          return textStreamResponse(deps.backend.streamEvalLog(targetId, req.signal));
        }
      }

      /* GET HTML routes matching build.bresilla.com */
      if (req.method === "GET") {
        try {
          if (parts.length === 0) {
            const [repos, runs] = await Promise.all([
              deps.backend.listRepos(req.signal),
              deps.backend.listRuns({}, req.signal),
            ]);
            const visible = filterVisible(repos, runs);
            const entries = groupReposWithRuns(visible.repos, visible.runs, legacyMap);
            return replyPage(renderReposPage(deps.assets, entries, { user: identity.user, isAdmin: admin, here: path, flash }));
          }

          if (parts[0] === "-" && parts[1] === "queues" && parts.length === 2) {
            const [repos, runs] = await Promise.all([
              deps.backend.listRepos(req.signal),
              deps.backend.listRuns({}, req.signal),
            ]);
            const visible = filterVisible(repos, runs);
            const repoByName = new Map(visible.repos.map((r) => [r.fullName, r]));
            const repoById = new Map(visible.repos.map((r) => [r.id, r]));
            const active = visible.runs
              .filter((r) => isActiveStatus(r.status))
              .sort((a, b) => (b.priority - a.priority) || (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
            const loaded = await Promise.all(
              active.map(async (run) => {
                const repo = repoByName.get(run.repo) ?? repoById.get(run.repoId);
                if (!repo) return null;
                try {
                  const detail = await deps.backend.showRun(run.id, req.signal);
                  if (detail.number === null) detail.number = legacyMap.resolveNumber(repo.fullName, detail.id);
                  return { repo, detail } as ActiveRunEntry;
                } catch {
                  return null;
                }
              }),
            );
            const entries = loaded.filter((e): e is ActiveRunEntry => Boolean(e));
            return replyPage(renderQueuesPage(deps.assets, entries, { user: identity.user, isAdmin: admin, here: path, flash }));
          }

          if (parts[0] === "-" && (parts[1] === "builders" || parts[1] === "settings") && parts.length === 2) {
            if (!admin) return needAdmin(identity.user, path);
            if (parts[1] === "builders") {
              const state = await backend.loadBuilders(req.signal);
              return replyPage(
                renderBuildersPage(deps.assets, state, defaultSystems, checkResults, {
                  user: identity.user,
                  isAdmin: admin,
                  here: path,
                  flash,
                }),
              );
            }
            const health = await backend.health(req.signal).catch(() => ({ status: "unreachable", version: null }));
            const secrets = backend.listSecrets();
            return replyPage(
              renderSettingsPage(deps.assets, health, secrets, { user: identity.user, isAdmin: admin, here: path, flash }),
            );
          }

          if (parts[0] === "-" && parts[1] === "repo" && parts.length === 4 && SEGMENT_RE.test(parts[2]) && SEGMENT_RE.test(parts[3])) {
            const [forge, owner] = [parts[2], parts[3]];
            const [repos, runs] = await Promise.all([
              deps.backend.listRepos(req.signal),
              deps.backend.listRuns({}, req.signal),
            ]);
            const visible = filterVisible(repos, runs);
            const entries = groupReposWithRuns(visible.repos, visible.runs, legacyMap, forge, owner);
            return replyPage(
              renderOwnerPage(deps.assets, forge, owner, entries, { user: identity.user, isAdmin: admin, here: path, flash }),
            );
          }

          if (
            parts[0] === "-" &&
            parts[1] === "repo" &&
            parts.length >= 5 &&
            SEGMENT_RE.test(parts[2]) &&
            SEGMENT_RE.test(parts[3]) &&
            SEGMENT_RE.test(parts[4])
          ) {
            const [, , forge, owner, name, ...rest] = parts;
            const fullName = `${owner}/${name}`;

            if (rest.length === 0) {
              const repos = await deps.backend.listRepos(req.signal);
              const repo = repos.find((r) => r.fullName === fullName);
              if (!repo) return renderNotFoundPage("repository not found");
              if (repo.private && !identity.user) return renderForbiddenPage();
              const runs = await deps.backend.listRuns({ repo: fullName }, req.signal);
              const enriched = withLegacyNumbers(fullName, runs, legacyMap).sort(
                (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
              );
              return replyPage(renderRepoPage(deps.assets, repo, enriched, { user: identity.user, isAdmin: admin, here: path, flash }));
            }

            if (rest.length === 1 && rest[0] === "settings") {
              if (!admin) return needAdmin(identity.user, path);
              const [repos, settings, caches] = await Promise.all([
                backend.listRepos(req.signal),
                backend.getRepoSettings(fullName, req.signal),
                backend.getRepoCaches(fullName, req.signal).catch(() => []),
              ]);
              const repo = repos.find((r) => r.fullName === fullName);
              if (!repo) return redirect("/", `repository not found: ${fullName}`);
              return replyPage(
                renderRulesPage(deps.assets, repo, settings, caches, {
                  user: identity.user,
                  isAdmin: admin,
                  here: path,
                  flash,
                }),
              );
            }

            if (rest.length === 1) {
              const targetId = resolveRunTarget(fullName, rest[0], legacyMap);
              const repos = await deps.backend.listRepos(req.signal);
              const repo = repos.find((r) => r.fullName === fullName);
              if (!repo) return renderNotFoundPage("repository not found");
              if (repo.private && !identity.user) return renderForbiddenPage();
              const detail = await deps.backend.showRun(targetId, req.signal);
              if (detail.repo !== fullName) return renderNotFoundPage("build not found");
              if (detail.number === null) detail.number = legacyMap.resolveNumber(fullName, detail.id);
              return replyPage(
                renderBuildPage(deps.assets, forge, owner, name, detail, { user: identity.user, isAdmin: admin, here: path, flash }),
              );
            }

            if (rest.length === 3 && rest[1] === "log") {
              const targetId = resolveRunTarget(fullName, rest[0], legacyMap);
              const attr = rest[2];
              const repos = await deps.backend.listRepos(req.signal);
              const repo = repos.find((r) => r.fullName === fullName);
              if (!repo) return renderNotFoundPage("repository not found");
              if (repo.private && !identity.user) return renderForbiddenPage();
              const detail = await deps.backend.showRun(targetId, req.signal);
              if (detail.repo !== fullName) return renderNotFoundPage("build not found");
              if (detail.number === null) detail.number = legacyMap.resolveNumber(fullName, detail.id);
              const job = detail.jobs.find((j) => j.attr === attr) ?? null;
              let text = "no log for this attribute (yet)";
              if (job) {
                try {
                  text = await deps.backend.readJobLog(job.id, 2000, req.signal);
                } catch {
                  text = "no log for this attribute (yet)";
                }
              }
              return replyPage(
                renderLogPage(deps.assets, forge, owner, name, detail, job, attr, text, {
                  user: identity.user,
                  isAdmin: admin,
                  here: path,
                  flash,
                }),
              );
            }
          }
        } catch (err) {
          return renderErrorPage(err);
        }

        return renderNotFoundPage();
      }

      /* POST mutations — same-origin + admin + HMAC CSRF token */
      if (req.method === "POST") {
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_origin_rejected" });
          return secureHtmlResponse(
            layout(deps.assets, {
              title: "refused",
              body: '<div class="card empty">cross-site request refused</div>',
              user: null,
              isAdmin: false,
              here: path,
            }),
            403,
          );
        }
        if (!admin) {
          audit({ action: "post", path, actor: identity.user, outcome: "denied" });
          return redirect("/", ADMINS_ONLY);
        }

        const form = await parseForm(req);
        if (!csrf.verify(req, identity.user, form.csrf || "", secure)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_token_rejected" });
          return secureHtmlResponse(
            layout(deps.assets, {
              title: "refused",
              body: '<div class="card empty">reload this page and try again</div>',
              user: identity.user,
              isAdmin: admin,
              here: path,
            }),
            403,
          );
        }

        const backPath = () => {
          const ref = req.headers.get("referer");
          if (!ref) return "/";
          try {
            return safeRedirectPath(new URL(ref).pathname, "/");
          } catch {
            return "/";
          }
        };

        try {
          if (path === "/-/settings") {
            const values: Record<string, string> = {};
            for (const [key] of SECRET_FIELDS) {
              const v = (form[key] || "").trim();
              if (v && !/\s/.test(v)) values[key] = v;
            }
            const saved = Object.keys(values).length ? backend.saveSecrets(values) : 0;
            audit({ action: "settings.save", actor: identity.user, count: saved, outcome: "ok" });
            return redirect("/-/settings", saved ? `saved ${saved}; Muros restarts with them` : "nothing changed");
          }

          if (path === "/-/repos/add") {
            const repoUrl = (form.url || "").trim();
            const branch = (form.branch || "main").trim();
            const intervalStr = (form.interval || "60").trim();
            const parsed = parseRepoNameFromUrl(repoUrl);
            const interval = Number(intervalStr);
            if (
              !GIT_URL_RE.test(repoUrl) ||
              !parsed ||
              !BRANCH_RE.test(branch) ||
              !/^\d+$/.test(intervalStr) ||
              interval < 30 ||
              interval > 86400
            ) {
              return redirect("/", "needs a git URL (https://, ssh:// or git@host:path), a branch, and 30 to 86400 seconds");
            }
            await backend.addRepo(repoUrl, branch, interval, req.signal);
            audit({ action: "repo.add", resource: parsed, actor: identity.user, outcome: "ok" });
            return redirect("/", `added ${parsed}; Muros checks it now`);
          }

          if (
            parts[0] === "-" &&
            parts[1] === "repo" &&
            parts.length >= 6 &&
            SEGMENT_RE.test(parts[2]) &&
            SEGMENT_RE.test(parts[3]) &&
            SEGMENT_RE.test(parts[4])
          ) {
            const [, , forge, owner, name, ...rest] = parts;
            const fullName = `${owner}/${name}`;
            const base = pageUrl(forge, owner, name);

            if (rest.length === 1 && rest[0] === "settings") {
              const parsed = parseRepoRulesForm(form);
              await backend.saveRepoSettings(fullName, parsed, req.signal);
              audit({ action: "repo.rules_save", resource: fullName, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, "rules saved; .cast.lua takes precedence when present");
            }

            if (rest.length === 1 && rest[0] === "caches") {
              const caches = (form.caches || "")
                .replaceAll(",", " ")
                .split(/\s+/)
                .filter(Boolean);
              if (caches.length < 1 || caches.length > 32) {
                return redirect(`${base}/settings`, "list between 1 and 32 caches");
              }
              if (!caches.every((c) => CACHE_NAME_RE.test(c))) {
                return redirect(`${base}/settings`, "cache names are a-z, 0-9 and -, up to 50");
              }
              await backend.setRepoCaches(fullName, caches, req.signal);
              audit({ action: "repo.caches", resource: fullName, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, `allowed caches: ${caches.join(" ")}`);
            }

            if (rest.length === 2 && rest[0] === "caches" && rest[1] === "clear") {
              await backend.setRepoCaches(fullName, [], req.signal);
              audit({ action: "repo.caches_clear", resource: fullName, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/settings`, "allowed caches reset to the server default");
            }

            if (rest.length === 1 && rest[0] === "trigger") {
              const res = await backend.triggerRepo(fullName, req.signal);
              audit({ action: "repo.trigger", resource: fullName, runId: res.runId, actor: identity.user, outcome: "ok" });
              const actionText = res.action === "active" ? "already active" : res.action;
              return redirect(res.runId ? `${base}/${encodeURIComponent(res.runId)}` : base, `build: ${actionText}`);
            }

            if (rest.length === 1 && rest[0] === "toggle") {
              const repos = await backend.listRepos(req.signal);
              const repo = repos.find((r) => r.fullName === fullName);
              const nextEnabled = !(repo?.enabled ?? true);
              await backend.setRepoEnabled(fullName, nextEnabled, req.signal);
              audit({ action: "repo.toggle", resource: fullName, enabled: nextEnabled, actor: identity.user, outcome: "ok" });
              return redirect(base, `${fullName} ${nextEnabled ? "enabled" : "disabled"}`);
            }

            if (rest.length === 1 && rest[0] === "remove") {
              await backend.removeRepo(fullName, req.signal);
              audit({ action: "repo.remove", resource: fullName, actor: identity.user, outcome: "ok" });
              return redirect(pageUrl(forge, owner), `removed ${fullName}`);
            }

            if (rest.length === 2 && (rest[1] === "restart" || rest[1] === "cancel")) {
              const targetId = resolveRunTarget(fullName, rest[0], legacyMap);
              if (rest[1] === "restart") {
                const res = await backend.restartRun(targetId, req.signal);
                audit({ action: "run.restart", resource: targetId, actor: identity.user, alreadyInFlight: res.alreadyInFlight, outcome: "ok" });
                const msg = res.alreadyInFlight ? `build already ${res.status}` : `build: restart sent`;
                return redirect(`${base}/${runSlug({ id: res.runId, number: null })}`, msg);
              }
              await backend.cancelRun(targetId, req.signal);
              audit({ action: "run.cancel", resource: targetId, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/${encodeURIComponent(rest[0])}`, "build: cancel sent");
            }

            if (rest.length === 4 && rest[1] === "attr" && rest[3] === "restart") {
              const targetId = resolveRunTarget(fullName, rest[0], legacyMap);
              const attr = rest[2];
              const detail = await backend.showRun(targetId, req.signal);
              if (detail.repo !== fullName) return renderNotFoundPage("build not found");
              const job = detail.jobs.find((j) => j.attr === attr);
              if (!job) return redirect(`${base}/${encodeURIComponent(rest[0])}`, `no such attribute: ${attr}`);
              await backend.restartJob(job.id, req.signal);
              audit({ action: "job.restart", resource: job.id, attr, actor: identity.user, outcome: "ok" });
              return redirect(`${base}/${encodeURIComponent(rest[0])}`, `${attr}: restart sent`);
            }
          }

          if (parts[0] === "-" && parts[1] === "queues") {
            if (parts.length === 4 && parts[2] === "priority") {
              const runId = parts[3];
              if (!IDENTIFIER_RE.test(runId)) return redirect("/-/queues", "invalid build identifier");
              const raw = (form.priority || "").trim();
              const priority = /^-?\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
              if (!Number.isInteger(priority) || priority < -100 || priority > 100) {
                return redirect("/-/queues", "priority must be between -100 and 100");
              }
              await backend.setRunPriority(runId, priority, req.signal);
              audit({ action: "queue.priority", resource: runId, priority, actor: identity.user, outcome: "ok" });
              return redirect("/-/queues", `set priority ${priority} for build ${runId.slice(0, 8)}`);
            }
            if (parts.length === 4 && parts[2] === "cancel") {
              const runId = parts[3];
              if (!IDENTIFIER_RE.test(runId)) return redirect("/-/queues", "invalid build identifier");
              await backend.cancelRun(runId, req.signal);
              audit({ action: "queue.cancel", resource: runId, actor: identity.user, outcome: "ok" });
              return redirect("/-/queues", `stopped build ${runId.slice(0, 8)}`);
            }
            if (parts.length === 3 && parts[2] === "cancel-all") {
              const runs = await backend.listRuns({}, req.signal);
              const active = runs.filter((r) => isActiveStatus(r.status));
              await Promise.all(active.map((r) => backend.cancelRun(r.id, req.signal).catch(() => {})));
              audit({ action: "queue.cancel_all", count: active.length, actor: identity.user, outcome: "ok" });
              return redirect("/-/queues", active.length ? `stopped ${active.length} active build(s)` : "no active builds");
            }
          }

          if (parts[0] === "-" && parts[1] === "builders" && parts.length === 3) {
            const action = parts[2];
            if (action === "system") {
              const system = (form.system || "").trim();
              const machine = (form.machine || "").trim();
              if (!SYSTEM_RE.test(system)) return redirect("/-/builders", "systems look like x86_64-linux");
              if (machine && !NAME_RE.test(machine)) return redirect("/-/builders", "names: a-z 0-9 -");
              await backend.setSystem(system, machine, req.signal);
              audit({ action: "builder.set_system", system, machine, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `${system} builds on ${machine || "nobody"}`);
            }

            if (action === "verify" || action === "test") {
              const system = (form.system || "").trim();
              if (!SYSTEM_RE.test(system)) return redirect("/-/builders", "systems look like x86_64-linux");
              const state = await backend.loadBuilders(req.signal);
              const assigned = state.systems.find((s) => s.system === system)?.builderName;
              if (!assigned) return redirect("/-/builders", `${system} has no assigned builder`);
              const inspected = await backend.inspectBuilder(assigned, req.signal).catch(() => ({ packageSystem: null }));
              const emulatedOn = inspected.packageSystem && inspected.packageSystem !== system ? inspected.packageSystem : undefined;
              await backend.probeBuilder(assigned, system, emulatedOn, req.signal);
              checkResults.set(`system:${system}`, ["queued", new Date().toTimeString().slice(0, 8)]);
              audit({ action: action === "test" ? "builder.test" : "builder.probe", system, machine: assigned, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `${action === "test" ? "test build" : "verification"} queued for ${system} on ${assigned}`);
            }

            const name = (form.name || "").trim();
            if (action === "machine") {
              const address = (form.address || "").trim();
              const user = (form.user || "cast-worker").trim();
              const jobsStr = (form.jobs || "4").trim();
              const speedStr = (form.speed || "1").trim();
              const featuresStr = (form.features || "").trim();
              const enabled = form.enabled === "on";
              if (
                !NAME_RE.test(name) ||
                !ADDRESS_RE.test(address) ||
                !NAME_RE.test(user) ||
                !/^\d+$/.test(jobsStr) ||
                !/^\d+$/.test(speedStr) ||
                !FEATURES_RE.test(featuresStr)
              ) {
                return redirect("/-/builders", "names: a-z 0-9 -; jobs and speed: numbers");
              }
              const supplied = (form.hostkey || "").trim().split(/\s+/).slice(0, 2).join(" ");
              if (supplied && !HOST_KEY_RE.test(supplied)) {
                return redirect("/-/builders", "Enter an SSH host public key in OpenSSH format.");
              }
              const current = await backend.loadBuilders(req.signal);
              const old = current.builders.find((b) => b.name === name);
              const existingSystems = current.systems.filter((s) => s.builderName === name).map((s) => s.system);
              const requestedSystem = (form.system || "").trim();
              const systems = requestedSystem && SYSTEM_RE.test(requestedSystem)
                ? [...new Set([...existingSystems, requestedSystem])]
                : existingSystems;
              await backend.saveBuilder(
                {
                  name,
                  address,
                  user,
                  jobs: Number(jobsStr),
                  speed: Number(speedStr),
                  features: featuresStr ? featuresStr.split(",").filter(Boolean) : [],
                  systems,
                  hostKey: old?.hostKey || supplied || "",
                  enabled,
                },
                req.signal,
              );
              audit({ action: "builder.save", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `saved ${name}`);
            }

            if (action === "remove") {
              if (!NAME_RE.test(name)) return redirect("/-/builders", "names: a-z 0-9 -");
              await backend.removeBuilder(name, req.signal);
              audit({ action: "builder.remove", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `removed ${name}`);
            }

            if (action === "check") {
              if (!NAME_RE.test(name)) return redirect("/-/builders", "names: a-z 0-9 -");
              const result = await backend.checkBuilder(name, req.signal);
              checkResults.set(`machine:${name}`, [result, new Date().toTimeString().slice(0, 8)]);
              audit({ action: "builder.check", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `checked ${name}: ${result}`);
            }

            if (action === "hostkey") {
              if (!NAME_RE.test(name)) return redirect("/-/builders", "names: a-z 0-9 -");
              const key = await backend.fetchHostKey(name, req.signal);
              if (!HOST_KEY_RE.test(key)) return redirect("/-/builders", `${name} did not answer with an ed25519 host key`);
              const state = await backend.loadBuilders(req.signal);
              const existing = state.builders.find((b) => b.name === name);
              if (existing) {
                await backend.saveBuilder({ ...existing, hostKey: key }, req.signal);
              }
              audit({ action: "builder.hostkey", resource: name, actor: identity.user, outcome: "ok" });
              return redirect("/-/builders", `saved ${name}'s host key`);
            }
          }

          return redirect("/", "not found");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit({ action: "post", path, actor: identity.user, outcome: "error", error: msg });
          return redirect(backPath(), `failed: ${msg}`);
        }
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("build", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const origin = process.env.CI_ORIGIN || "https://cast.bresilla.com";
  const credDir = process.env.CREDENTIALS_DIRECTORY || "/run/credentials/cast-ui.service";
  const backend: BuildBackend =
    config.mode === "live"
      ? new MurosHttpBackend({
          apiUrl: process.env.CI_API || "http://127.0.0.1:8090",
          origin,
          secretsDir: process.env.CI_SECRETS || "/var/lib/ci/secrets",
          builderKeyPath: join(credDir, "builder-key"),
        })
      : new FixtureBuildBackend(config.fixturesDir);
  const legacyMap = createLegacyRunMap(process.env.LEGACY_BUILD_DB || "/var/lib/cast-ui/frontend.db");
  const defaultSystems = (process.env.CI_SYSTEMS || "").split(/\s+/).filter(Boolean);

  serveWebApp(
    config,
    createBuildApp({
      config,
      assets,
      backend,
      legacyMap,
      defaultSystems: defaultSystems.length ? defaultSystems : DEFAULT_SYSTEMS,
      origin,
    }),
  );
}
