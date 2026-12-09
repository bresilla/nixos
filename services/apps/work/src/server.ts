import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  DEFAULT_PORT,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  sanitizeDispositionFilename,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import type { WorkBackend } from "./backend";
import { FixtureWorkBackend, WorkCliBackend } from "./backend";
import { renderMarkdown } from "./markdown";
import type { BundleKind, TaskState, ToolAction } from "./types";
import { BY_PLURAL, composeAgentProfile, GLOBAL_RULES, parseAgentProfile } from "./types";
import {
  burl,
  purl,
  renderAgentProfilePage,
  renderAllTasksPage,
  renderBundleFilePage,
  renderBundlePage,
  renderBundlesPage,
  renderImportPage,
  renderNewBundlePage,
  renderNewProjectPage,
  renderPlanPage,
  renderPlansPage,
  renderProjectView,
  renderProjectsPage,
  renderSearchPage,
  renderSettingsPage,
  renderSkillImportPage,
  renderTaskPage,
  renderWorkPage,
} from "./views";

export interface WorkAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: WorkBackend;
  csrf?: CsrfManager;
  domain?: string;
  origin?: string;
  audit?: AuditFn;
}

function redirect(to: string, flash = ""): Response {
  const sep = to.includes("?") ? "&" : "?";
  const location = flash ? `${to}${sep}m=${encodeURIComponent(flash)}` : to;
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

/* Normalizes /p/<project>/docs[...] and /p/<project>/rules[...] to /docs/<project>[...] and /rules/<project>[...]. */
function normalizeDocsParts(parts: string[]): string[] {
  if (parts.length >= 3 && parts[0] === "p" && (parts[2] === "docs" || parts[2] === "rules")) {
    return [parts[2], parts[1], ...parts.slice(3)];
  }
  return parts;
}

/* Creates the HTTP handler for the standalone work.bresilla.com web app. */
export function createWorkApp(deps: WorkAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("work-ui");
  const domain = deps.domain ?? "work.bresilla.com";

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const expectedOrigin = deps.origin ?? url.origin;
      const secure = expectedOrigin.startsWith("https:");
      const admin = isAdmin(identity, "work_admin");
      const flash = url.searchParams.get("m") || "";
      const path = url.pathname;
      const rawParts = path
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .filter(Boolean)
        .map((p) => safeDecodeSegment(p));
      const parts = normalizeDocsParts(rawParts);

      const replyPage = (html: string, status = 200): Response => {
        const state = identity.user ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };
        return secureHtmlResponse(csrf.injectForms(html, state.token), status, state.setCookie);
      };

      const denyAdmin = (action: string): Response => {
        audit({ action, path, actor: identity.user, outcome: "forbidden" });
        return secureHtmlResponse(
          renderWorkPage(deps.assets, { title: "forbidden", body: '<div class="card empty">admin role required</div>', user: identity.user, here: path, active: "projects" }),
          403,
        );
      };

      if (req.method === "GET" && deps.config.mode === "live" && !identity.user) {
        audit({ action: "get", path, actor: null, outcome: "denied" });
        if (path.startsWith("/-/api/")) {
          return jsonResponse({ error: "authentication required" }, 403);
        }
        return secureHtmlResponse(
          renderWorkPage(deps.assets, { title: "sign in", body: '<div class="card empty">sign in required</div>', user: null, here: path, active: "projects" }),
          403,
        );
      }

      const projectContextFor = async (kind: BundleKind, bname: string) => {
        if ((kind !== "doc" && kind !== "rule") || bname === GLOBAL_RULES) return undefined;
        const proj = await deps.backend.getProject(bname, req.signal);
        if (!proj) return undefined;
        const [tasks, plans] = await Promise.all([
          deps.backend.listTasks({ project: bname, state: "all" }, req.signal),
          deps.backend.listPlans(bname, req.signal),
        ]);
        return {
          project: proj,
          openTasks: tasks.filter((t) => t.state !== "done").length,
          openPlans: plans.filter((l) => l.state === "open").length,
        };
      };

      /* JSON API endpoints for checks */
      if (req.method === "GET" && path === "/-/api/projects") return jsonResponse(await deps.backend.listProjects(req.signal));
      if (req.method === "GET" && path === "/-/api/tasks") {
        const project = url.searchParams.get("project") || undefined;
        const state = (url.searchParams.get("state") as TaskState | "all" | null) || "all";
        return jsonResponse(await deps.backend.listTasks({ project, state }, req.signal));
      }
      if (req.method === "GET" && path === "/-/api/search") return jsonResponse(await deps.backend.search(url.searchParams.get("q") || "", req.signal));

      /* GET HTML routes matching services/work/work.py */
      if (req.method === "GET") {
        if (parts.length === 0) {
          const projects = await deps.backend.listProjects(req.signal);
          return replyPage(
            renderProjectsPage(
              deps.assets,
              projects,
              { ns: url.searchParams.get("ns") || "", q: url.searchParams.get("q") || "" },
              { user: identity.user, here: path + url.search, flash },
            ),
          );
        }

        if (parts.length === 1 && parts[0] === "new") {
          return replyPage(renderNewProjectPage(deps.assets, { user: identity.user, here: path, flash }));
        }

        if (parts.length === 1 && parts[0] === "import") {
          const repos = await deps.backend.listImportableRepos(req.signal);
          return replyPage(renderImportPage(deps.assets, repos, { user: identity.user, here: path, flash }));
        }

        if (parts.length === 1 && parts[0] === "tasks") {
          const [allTasks, projects] = await Promise.all([
            deps.backend.listTasks({ state: "all" }, req.signal),
            deps.backend.listProjects(req.signal),
          ]);
          return replyPage(
            renderAllTasksPage(
              deps.assets,
              allTasks,
              projects,
              { project: url.searchParams.get("project") || "", show: url.searchParams.get("show") || "open" },
              { user: identity.user, here: path + url.search, flash },
            ),
          );
        }

        if (parts.length === 1 && parts[0] === "search") {
          const q = url.searchParams.get("q") || "";
          const hits = q ? await deps.backend.search(q, req.signal) : [];
          return replyPage(renderSearchPage(deps.assets, q, hits, { user: identity.user, here: path + url.search, flash }));
        }

        if (parts.length === 1 && parts[0] === "settings") {
          if (!admin) return denyAdmin("settings.view");
          const [tokens, giteaLast4, status] = await Promise.all([
            deps.backend.listTokens(req.signal),
            deps.backend.getGiteaTokenLast4(req.signal),
            deps.backend.serverStatus(req.signal),
          ]);
          return replyPage(renderSettingsPage(deps.assets, { tokens, giteaLast4, domain, status }, { user: identity.user, here: path, flash }));
        }

        if (parts[0] in BY_PLURAL) {
          const kind = BY_PLURAL[parts[0]];
          if (kind === "rule" && parts.length === 2 && parts[1] === "new") return redirect(burl("rule", GLOBAL_RULES));
          if (kind === "doc" && (parts.length === 1 || (parts.length === 2 && parts[1] === "new"))) return redirect("/");

          if (parts.length === 1) {
            const [bundles, agents, skills, rules] = await Promise.all([
              deps.backend.listBundles(kind, req.signal),
              deps.backend.listBundles("agent", req.signal),
              deps.backend.listBundles("skill", req.signal),
              deps.backend.listBundles("rule", req.signal),
            ]);
            return replyPage(
              renderBundlesPage(
                deps.assets,
                kind,
                bundles,
                url.searchParams.get("q") || "",
                { agent: agents.length, skill: skills.length, rule: rules.length },
                { user: identity.user, here: path + url.search, flash },
              ),
            );
          }

          if (parts.length === 2 && parts[1] === "new") {
            return replyPage(renderNewBundlePage(deps.assets, kind, { user: identity.user, here: path, flash }));
          }

          if (kind === "skill" && parts.length === 2 && parts[1] === "import") {
            return replyPage(renderSkillImportPage(deps.assets, { user: identity.user, here: path, flash }));
          }

          if (parts.length === 2 && parts[1].endsWith(".tar.gz")) {
            const bname = parts[1].slice(0, -".tar.gz".length);
            const files = await deps.backend.listBundleFiles(kind, bname, req.signal);
            const manifest = JSON.stringify(files.map((f) => ({ path: f.path, size: f.size })));
            return new Response(manifest, {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
                "content-disposition": `attachment; filename="${sanitizeDispositionFilename(`${bname}.json`, "bundle.json")}"`,
                "x-content-type-options": "nosniff",
                "cache-control": "no-store",
              },
            });
          }

          if (parts.length === 2) {
            const bname = parts[1];
            if (kind === "doc" || kind === "rule") await deps.backend.ensureProjectBundle(kind, bname, req.signal);
            const v = url.searchParams.get("v") || "";
            const files = await deps.backend.listBundleFiles(kind, bname, req.signal);
            if (kind === "agent" && v !== "files" && v !== "settings") {
              const manifest = files.find((f) => f.path === "AGENT.md");
              const profile = parseAgentProfile(manifest ? new TextDecoder().decode(manifest.data) : "", bname);
              const skills = (await deps.backend.listBundles("skill", req.signal)).map((s) => s.name);
              return replyPage(
                renderAgentProfilePage(deps.assets, bname, profile, files, skills, v === "edit", { user: identity.user, here: path + url.search, flash }),
              );
            }
            const pctx = await projectContextFor(kind, bname);
            return replyPage(renderBundlePage(deps.assets, kind, bname, files, v === "settings", pctx, { user: identity.user, here: path + url.search, flash }));
          }

          if (parts.length >= 4 && parts[2] === "f") {
            const bname = parts[1];
            const fpath = parts.slice(3).join("/");
            const file = await deps.backend.getBundleFile(kind, bname, fpath, req.signal);
            if (!file) return secureHtmlResponse(renderWorkPage(deps.assets, { title: "not found", body: '<div class=empty>File not found.</div>', user: identity.user, here: path, active: "projects" }), 404);
            if (url.searchParams.get("raw")) {
              return new Response(new Uint8Array(file.data), {
                status: 200,
                headers: {
                  "content-type": "text/plain; charset=utf-8",
                  "content-disposition": `inline; filename="${sanitizeDispositionFilename(fpath, "file")}"`,
                  "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                  "x-content-type-options": "nosniff",
                  "cache-control": "no-store",
                },
              });
            }
            const [files, pctx] = await Promise.all([deps.backend.listBundleFiles(kind, bname, req.signal), projectContextFor(kind, bname)]);
            return replyPage(
              renderBundleFilePage(deps.assets, kind, bname, file, files, Boolean(url.searchParams.get("edit")), pctx, { user: identity.user, here: path + url.search, flash }),
            );
          }
        }

        if (parts[0] === "p" && parts.length >= 2) {
          const pname = parts[1];
          const rest = parts.slice(2);
          const proj = await deps.backend.getProject(pname, req.signal);
          if (!proj) {
            return replyPage(renderWorkPage(deps.assets, { title: "not found", body: '<div class=empty>Project not found.</div>', user: identity.user, here: path, active: "projects" }), 404);
          }

          if (rest.length === 0) {
            const v = url.searchParams.get("v") || "tasks";
            const view = v === "builds" || v === "git" || v === "edit" ? v : "tasks";
            const [tasks, plans, builds, git, agents, giteaLast4] = await Promise.all([
              deps.backend.listTasks({ project: pname, state: "all" }, req.signal),
              deps.backend.listPlans(pname, req.signal),
              view === "builds" ? deps.backend.getProjectBuilds(pname, req.signal) : Promise.resolve([]),
              view === "git" ? deps.backend.getProjectGit(pname, req.signal) : Promise.resolve(null),
              view === "edit" ? deps.backend.listBundles("agent", req.signal).then((b) => b.map((x) => x.name)) : Promise.resolve([]),
              view === "edit" ? deps.backend.getGiteaTokenLast4(req.signal) : Promise.resolve(null),
            ]);
            return replyPage(
              renderProjectView(
                deps.assets,
                proj,
                view,
                { tasks, plans, builds, git, allAgents: agents, hasGiteaToken: Boolean(giteaLast4), show: url.searchParams.get("show") || "open" },
                { user: identity.user, here: path + url.search, flash },
              ),
            );
          }

          if (rest.length === 2 && rest[0] === "t" && /^\d+$/.test(rest[1])) {
            const [task, tasks, plans] = await Promise.all([
              deps.backend.getTask(pname, Number(rest[1]), req.signal),
              deps.backend.listTasks({ project: pname, state: "all" }, req.signal),
              deps.backend.listPlans(pname, req.signal),
            ]);
            return replyPage(
              renderTaskPage(deps.assets, proj, task, plans, tasks.filter((t) => t.state !== "done").length, { user: identity.user, here: path, flash }),
            );
          }

          if (rest.length === 1 && rest[0] === "plans") {
            const [tasks, plans] = await Promise.all([
              deps.backend.listTasks({ project: pname, state: "all" }, req.signal),
              deps.backend.listPlans(pname, req.signal),
            ]);
            return replyPage(
              renderPlansPage(deps.assets, proj, plans, tasks.filter((t) => t.state !== "done").length, url.searchParams.get("show") || "open", {
                user: identity.user,
                here: path + url.search,
                flash,
              }),
            );
          }

          if (rest.length === 2 && rest[0] === "plans" && /^\d+$/.test(rest[1])) {
            const [{ plan, tasks }, allTasks, allPlans] = await Promise.all([
              deps.backend.getPlan(pname, Number(rest[1]), req.signal),
              deps.backend.listTasks({ project: pname, state: "all" }, req.signal),
              deps.backend.listPlans(pname, req.signal),
            ]);
            return replyPage(
              renderPlanPage(
                deps.assets,
                proj,
                plan,
                tasks,
                { openTasks: allTasks.filter((t) => t.state !== "done").length, openPlans: allPlans.filter((l) => l.state === "open").length },
                { editing: url.searchParams.get("v") === "edit", show: url.searchParams.get("show") || "open" },
                { user: identity.user, here: path + url.search, flash },
              ),
            );
          }
        }
      }

      /* POST mutations — authenticated user + same-origin + HMAC CSRF */
      if (req.method === "POST") {
        if (!checkSameOrigin(req, expectedOrigin)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_origin_rejected" });
          return secureHtmlResponse(
            renderWorkPage(deps.assets, { title: "refused", body: '<div class="card empty">cross-site request refused</div>', user: null, here: path, active: "projects" }),
            403,
          );
        }
        if (!identity.user) {
          audit({ action: "post", path, actor: null, outcome: "denied" });
          return redirect(`/oauth2/start?rd=${encodeURIComponent(path)}`);
        }

        const contentType = req.headers.get("content-type") || "";
        if (parts.length === 3 && parts[0] in BY_PLURAL && parts[2] === "upload" && contentType.includes("multipart/form-data")) {
          const kind = BY_PLURAL[parts[0]];
          const bname = parts[1];
          const formData = await req.formData();
          if (!csrf.verify(req, identity.user, String(formData.get("csrf") || ""), secure)) {
            return secureHtmlResponse(renderWorkPage(deps.assets, { title: "refused", body: '<div class="card empty">reload this page and try again</div>', user: identity.user, here: path, active: "projects" }), 403);
          }
          const folder = String(formData.get("dir") || "").trim().replace(/^\/+|\/+$/g, "");
          for (const entry of formData.getAll("files")) {
            if (entry instanceof File && entry.name) {
              const target = folder ? `${folder}/${entry.name}` : entry.name;
              await deps.backend.saveBundleFile(kind, bname, target, new Uint8Array(await entry.arrayBuffer()), {}, req.signal);
            }
          }
          audit({ action: "bundle.upload", kind, name: bname, actor: identity.user, outcome: "ok" });
          return redirect(burl(kind, bname));
        }

        const isBundleFileSave = parts[0] in BY_PLURAL && parts.length >= 4 && parts[2] === "f";
        const bodyText = await readBoundedText(req, isBundleFileSave ? 4_194_304 : 262_144);
        const rawParams = new URLSearchParams(bodyText);
        const form: Record<string, string> = {};
        for (const [k, v] of rawParams.entries()) form[k] = v;

        if (!csrf.verify(req, identity.user, form.csrf || "", secure)) {
          audit({ action: "post", path, actor: identity.user, outcome: "csrf_token_rejected" });
          return secureHtmlResponse(
            renderWorkPage(deps.assets, { title: "refused", body: '<div class="card empty">reload this page and try again</div>', user: identity.user, here: path, active: "projects" }),
            403,
          );
        }

        if (parts.length === 1 && parts[0] === "render") {
          return new Response(renderMarkdown(form.text || ""), {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "x-content-type-options": "nosniff",
              "cache-control": "no-store",
            },
          });
        }

        const back = form.back ? safeRedirectPath(form.back, "") : "";

        if (parts.length === 1 && parts[0] === "projects") {
          const remote = (form.remote || "").trim();
          const saved = await deps.backend.saveProject(
            {
              name: (form.name || "").trim(),
              namespace: (form.namespace || "").trim(),
              language: (form.language || "").trim(),
              description: (form.description || "").trim(),
              remotes: remote ? [{ name: "origin", url: remote }] : [],
            },
            req.signal,
          );
          audit({ action: "project.create", resource: saved.name, actor: identity.user, outcome: "ok" });
          return redirect(purl(saved.name));
        }

        if (parts.length === 1 && parts[0] === "import") {
          const repos = rawParams.getAll("repo").filter(Boolean);
          await deps.backend.importRepos(repos, req.signal);
          audit({ action: "project.import", count: repos.length, actor: identity.user, outcome: "ok" });
          return redirect("/", `imported ${repos.length}`);
        }

        if (parts.length === 1 && parts[0] === "tasks") {
          const project = (form.project || "").trim();
          const item = await deps.backend.addTask(project, (form.quick || "").trim(), {}, req.signal);
          audit({ action: "task.add", project, task: item.number, actor: identity.user, outcome: "ok" });
          return redirect(safeRedirectPath(back, "/tasks"), `added #${item.number}`);
        }

        if (parts.length === 1 && parts[0] === "settings") {
          if (!admin) return denyAdmin("settings.update");
          if (form.gitea) {
            await deps.backend.setGiteaToken(form.gitea_token || "", req.signal);
            audit({ action: "settings.gitea_token", actor: identity.user, outcome: "ok" });
            return redirect("/settings", form.gitea_token ? "gitea token saved" : "gitea token cleared");
          }
          if (form.revoke) {
            await deps.backend.revokeToken(Number(form.revoke), req.signal);
            audit({ action: "token.revoke", id: Number(form.revoke), actor: identity.user, outcome: "ok" });
            return redirect("/settings", "token revoked");
          }
          const scope = form.scope === "read" ? "read" : "full";
          const days = /^\d+$/.test(form.days || "") ? Number(form.days) : 0;
          const freshToken = await deps.backend.createToken((form.token || "").trim(), scope, days, req.signal);
          audit({ action: "token.create", name: form.token, scope, days, actor: identity.user, outcome: "ok" });
          const [tokens, giteaLast4, status] = await Promise.all([
            deps.backend.listTokens(req.signal),
            deps.backend.getGiteaTokenLast4(req.signal),
            deps.backend.serverStatus(req.signal),
          ]);
          return replyPage(renderSettingsPage(deps.assets, { tokens, giteaLast4, freshToken, domain, status }, { user: identity.user, here: path }));
        }

        if (parts[0] in BY_PLURAL) {
          const kind = BY_PLURAL[parts[0]];
          if (kind === "skill" && parts.length === 2 && parts[1] === "import") {
            if (!admin) return denyAdmin("skill.import");
            const imported = await deps.backend.importSkillFromGit(
              (form.url || "").trim(),
              (form.ref || "").trim(),
              (form.subpath || "").trim(),
              (form.name || "").trim(),
              req.signal,
            );
            audit({ action: "skill.import", imported, actor: identity.user, outcome: "ok" });
            return redirect(imported.length === 1 ? burl("skill", imported[0]) : "/skills", `imported ${imported.join(", ")}`);
          }
          if (kind === "skill" && parts.length === 3 && parts[2] === "refresh") {
            if (!admin) return denyAdmin("skill.refresh");
            await deps.backend.refreshSkill(parts[1], req.signal);
            audit({ action: "skill.refresh", resource: parts[1], actor: identity.user, outcome: "ok" });
            return redirect(burl("skill", parts[1]), "refreshed from git");
          }
          if (kind === "agent" && parts.length === 3 && parts[2] === "profile") {
            const lines = (k: string) =>
              (form[k] || "")
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean);
            const def = form.default === "allow" || form.default === "deny" ? (form.default as ToolAction) : "ask";
            const text = composeAgentProfile({
              name: parts[1],
              description: (form.description || "").trim(),
              model: (form.model || "").trim(),
              skills: rawParams.getAll("skills").filter(Boolean),
              allow: lines("allow"),
              ask: lines("ask"),
              deny: lines("deny"),
              defaultAction: def,
              prompt: form.prompt || "",
            });
            await deps.backend.saveBundleFile("agent", parts[1], "AGENT.md", new TextEncoder().encode(text), {}, req.signal);
            audit({ action: "agent.profile_save", resource: parts[1], actor: identity.user, outcome: "ok" });
            return redirect(burl("agent", parts[1]), "profile saved");
          }
          if (parts.length === 1) {
            const created = await deps.backend.createBundle(kind, (form.name || "").trim(), (form.description || "").trim(), req.signal);
            audit({ action: "bundle.create", kind, resource: created.name, actor: identity.user, outcome: "ok" });
            return redirect(burl(kind, created.name));
          }
          if (parts.length === 2) {
            if (form.delete) {
              if (!admin) return denyAdmin("bundle.delete");
              await deps.backend.deleteBundle(kind, parts[1], req.signal);
              audit({ action: "bundle.delete", kind, resource: parts[1], actor: identity.user, outcome: "ok" });
              return redirect(`/${parts[0]}`);
            }
            const nextName = (form.rename || "").trim();
            await deps.backend.renameBundle(kind, parts[1], nextName, req.signal);
            audit({ action: "bundle.rename", kind, from: parts[1], to: nextName, actor: identity.user, outcome: "ok" });
            return redirect(burl(kind, nextName, "?v=settings"));
          }
          if (parts.length === 3 && parts[2] === "new") {
            if (kind === "doc" || kind === "rule") await deps.backend.ensureProjectBundle(kind, parts[1], req.signal);
            const wanted = (form.path || "").trim();
            const fpath = wanted.endsWith("/") ? `${wanted}.keep` : wanted;
            await deps.backend.saveBundleFile(kind, parts[1], fpath, new Uint8Array(0), {}, req.signal);
            audit({ action: "bundle.file_new", kind, name: parts[1], path: fpath, actor: identity.user, outcome: "ok" });
            const encPath = fpath.split("/").map(encodeURIComponent).join("/");
            return redirect(wanted.endsWith("/") ? burl(kind, parts[1]) : burl(kind, parts[1], `/f/${encPath}?edit=1`));
          }
          if (parts.length >= 4 && parts[2] === "f") {
            const fpath = parts.slice(3).join("/");
            if (form.delete) {
              if (!admin) return denyAdmin("bundle.file_delete");
              await deps.backend.deleteBundleFile(kind, parts[1], fpath, req.signal);
              audit({ action: "bundle.file_delete", kind, name: parts[1], path: fpath, actor: identity.user, outcome: "ok" });
              return redirect(burl(kind, parts[1]));
            }
            const data = new TextEncoder().encode((form.content ?? "").replaceAll("\r\n", "\n"));
            const savedPath = await deps.backend.saveBundleFile(
              kind,
              parts[1],
              fpath,
              data,
              { exec: Boolean(form.exec), rename: (form.rename || "").trim() || undefined },
              req.signal,
            );
            audit({ action: "bundle.file_save", kind, name: parts[1], path: savedPath, actor: identity.user, outcome: "ok" });
            return redirect(burl(kind, parts[1], `/f/${savedPath.split("/").map(encodeURIComponent).join("/")}`));
          }
        }

        if (parts[0] === "p" && parts.length >= 2) {
          const pname = parts[1];
          const rest = parts.slice(2);
          const pbase = purl(pname);

          if (rest.length === 0) {
            if (form.delete) {
              if (!admin) return denyAdmin("project.delete");
              await deps.backend.deleteProject(pname, req.signal);
              audit({ action: "project.delete", resource: pname, actor: identity.user, outcome: "ok" });
              return redirect("/");
            }
            const remotes = (form.remotes || "")
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .map((l) => {
                const segs = l.split(/\s+/);
                return segs.length >= 2 ? { name: segs[0], url: segs.slice(1).join(" ") } : { name: "origin", url: segs[0] };
              });
            const tags = (form.tags || "")
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean);
            const agents = form.agents_form ? rawParams.getAll("agents").filter(Boolean) : undefined;
            await deps.backend.saveProject(
              {
                name: pname,
                namespace: (form.namespace || "").trim(),
                language: (form.language || "").trim(),
                description: (form.description || "").trim(),
                tags,
                remotes,
                ...(agents !== undefined ? { agents } : {}),
              },
              req.signal,
            );
            audit({ action: "project.save", resource: pname, actor: identity.user, outcome: "ok" });
            return redirect(`${pbase}?v=edit`, "saved");
          }

          if (rest.length === 1 && rest[0] === "repo") {
            await deps.backend.createGiteaRepo(pname, (form.owner || "").trim(), Boolean(form.private), req.signal);
            audit({ action: "project.create_repo", resource: pname, actor: identity.user, outcome: "ok" });
            return redirect(`${pbase}?v=git`, "repository created");
          }

          if (rest.length === 1 && rest[0] === "import-issues") {
            const count = await deps.backend.importIssues(pname, req.signal);
            audit({ action: "project.import_issues", resource: pname, count, actor: identity.user, outcome: "ok" });
            return redirect(pbase, `imported ${count} issues`);
          }

          if (rest.length === 1 && rest[0] === "tasks") {
            const planNum = form.plan && /^\d+$/.test(form.plan) ? Number(form.plan) : undefined;
            const item = await deps.backend.addTask(pname, (form.quick || "").trim(), { plan: planNum }, req.signal);
            audit({ action: "task.add", project: pname, task: item.number, actor: identity.user, outcome: "ok" });
            return redirect(safeRedirectPath(back, pbase), `added #${item.number}`);
          }

          if (rest.length === 2 && rest[0] === "t" && /^\d+$/.test(rest[1])) {
            const num = Number(rest[1]);
            if (form.delete) {
              if (!admin) return denyAdmin("task.delete");
              await deps.backend.deleteTask(pname, num, req.signal);
              audit({ action: "task.delete", project: pname, task: num, actor: identity.user, outcome: "ok" });
              return redirect(pbase, `deleted task #${num}`);
            }
            const state = form.state === "todo" || form.state === "doing" || form.state === "done" ? form.state : undefined;
            const priority = form.priority !== undefined && form.priority !== "" ? Number(form.priority) : undefined;
            await deps.backend.saveTask(
              pname,
              num,
              {
                title: form.title,
                notes: form.notes,
                state,
                priority,
                due: form.due,
                plan: form.plan,
                issue: form.issue,
              },
              req.signal,
            );
            audit({ action: "task.save", project: pname, task: num, state, actor: identity.user, outcome: "ok" });
            return redirect(safeRedirectPath(back, `${pbase}/t/${num}`));
          }

          if (rest.length === 1 && rest[0] === "plans") {
            const plan = await deps.backend.addPlan(pname, (form.title || "").trim(), form.notes || "", req.signal);
            audit({ action: "plan.add", project: pname, plan: plan.number, actor: identity.user, outcome: "ok" });
            return redirect(`${pbase}/plans/${plan.number}`);
          }

          if (rest.length === 2 && rest[0] === "plans" && /^\d+$/.test(rest[1])) {
            const num = Number(rest[1]);
            if (form.delete) {
              if (!admin) return denyAdmin("plan.delete");
              await deps.backend.deletePlan(pname, num, req.signal);
              audit({ action: "plan.delete", project: pname, plan: num, actor: identity.user, outcome: "ok" });
              return redirect(`${pbase}/plans`);
            }
            const state = form.state === "closed" ? "closed" : form.state === "open" ? "open" : undefined;
            await deps.backend.savePlan(pname, num, { title: form.title, state, notes: form.notes }, req.signal);
            audit({ action: "plan.save", project: pname, plan: num, actor: identity.user, outcome: "ok" });
            return redirect(`${pbase}/plans/${num}`);
          }
        }
      }

      return null;
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const defaultFixtures = resolve(dirname(import.meta.path), "..", "fixtures");
  const config = loadBaseConfig("work", DEFAULT_PORT, defaultFixtures);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: WorkBackend =
    config.mode === "live"
      ? new WorkCliBackend({
          bin: process.env.WORK_BIN || "",
          serverUrl: process.env.WORK_SERVER || null,
          token: process.env.WORK_TOKEN || null,
          secretsFile: process.env.WORK_SECRETS || null,
        })
      : new FixtureWorkBackend(config.fixturesDir);
  serveWebApp(config, createWorkApp({ config, assets, backend, domain: process.env.WORK_DOMAIN || "work.bresilla.com", origin: process.env.WORK_ORIGIN || undefined }));
}
