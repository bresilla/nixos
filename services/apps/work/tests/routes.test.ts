import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureWorkBackend } from "../src/backend";
import { createWorkApp } from "../src/server";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(auditLog: Record<string, unknown>[] = [], mode: "fixture" | "live" = "fixture") {
  const config = loadBaseConfig("work", 8098, resolve(appRoot, "fixtures"), {
    WEB_MODE: mode,
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureWorkBackend(config.fixturesDir);
  return createWorkApp({ config, assets, backend, audit: (e) => auditLog.push(e) });
}

async function getCsrf(app: (req: Request) => Promise<Response>, groups = "work_admin") {
  const res = await app(
    new Request("http://127.0.0.1:8098/p/nixos", {
      headers: {
        "x-forwarded-preferred-username": "bresilla",
        ...(groups ? { "x-forwarded-groups": groups } : {}),
      },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/work routes", () => {
  test("renders full work.bresilla.com pages across all nav tabs and 7 project tabs", async () => {
    const app = makeApp();
    const headers = { "x-forwarded-preferred-username": "bresilla" };

    const rootHtml = await (await app(new Request("http://127.0.0.1:8098/", { headers }))).text();
    expect(rootHtml).toContain("Projects");
    expect(rootHtml).toContain("nixos");
    expect(rootHtml).toContain("Import from git");
    expect(rootHtml).toContain("New project");
    expect(rootHtml).toContain("/tasks");
    expect(rootHtml).toContain("/agents");
    expect(rootHtml).toContain("/templates");
    expect(rootHtml).toContain("/search");
    expect(rootHtml).toContain("/settings");

    const nsHtml = await (await app(new Request("http://127.0.0.1:8098/?ns=bresilla", { headers }))).text();
    expect(nsHtml).toContain("nixos");

    const newProjHtml = await (await app(new Request("http://127.0.0.1:8098/new", { headers }))).text();
    expect(newProjHtml).toContain("New project");

    const importHtml = await (await app(new Request("http://127.0.0.1:8098/import", { headers }))).text();
    expect(importHtml).toContain("bresilla/eva");
    expect(importHtml).toContain("termworks/oslo");

    const projHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos", { headers }))).text();
    expect(projHtml).toContain("Wire build-web unit in hive-ci.nix");
    expect(projHtml).toContain("About");
    expect(projHtml).toContain("Agents");
    expect(projHtml).toContain("Remotes");
    expect(projHtml).toContain("Checkouts");
    expect(projHtml).toContain("/p/nixos/plans");
    expect(projHtml).toContain("/p/nixos/docs");
    expect(projHtml).toContain("/p/nixos/rules");
    expect(projHtml).toContain("/p/nixos?v=builds");
    expect(projHtml).toContain("/p/nixos?v=git");
    expect(projHtml).toContain("/p/nixos?v=edit");

    const buildsHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos?v=builds", { headers }))).text();
    expect(buildsHtml).toContain("a0fc2001");

    const gitHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos?v=git", { headers }))).text();
    expect(gitHtml).toContain("Commits");
    expect(gitHtml).toContain("Import as tasks");
    expect(gitHtml).toContain("Pull requests");

    const editProjHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos?v=edit", { headers }))).text();
    expect(editProjHtml).toContain("Agents for this project");

    const taskHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/t/1", { headers }))).text();
    expect(taskHtml).toContain("Notes — markdown");
    expect(taskHtml).toContain("Status");

    const plansHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/plans", { headers }))).text();
    expect(plansHtml).toContain("Service web unification");

    const planHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/plans/1", { headers }))).text();
    expect(planHtml).toContain("Verify rc upload streaming");

    const planEditHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/plans/1?v=edit", { headers }))).text();
    expect(planEditHtml).toContain("Back to plan");

    const docsHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/docs", { headers }))).text();
    expect(docsHtml).toContain("cutover.md");

    const docFileHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/docs/f/runbooks/cutover.md", { headers }))).text();
    expect(docFileHtml).toContain("Cutover Checklist");

    const rawRes = await app(new Request("http://127.0.0.1:8098/p/nixos/docs/f/runbooks/cutover.md?raw=1", { headers }));
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(await rawRes.text()).toContain("Cutover Checklist");

    const projRulesHtml = await (await app(new Request("http://127.0.0.1:8098/p/nixos/rules", { headers }))).text();
    expect(projRulesHtml).toContain("AGENTS.md");

    const tasksHtml = await (await app(new Request("http://127.0.0.1:8098/tasks", { headers }))).text();
    expect(tasksHtml).toContain("Add builder probe auto-trigger");
    const tasksDoneHtml = await (await app(new Request("http://127.0.0.1:8098/tasks?show=done", { headers }))).text();
    expect(tasksDoneHtml).toContain("0 Done");

    const agentsHtml = await (await app(new Request("http://127.0.0.1:8098/agents", { headers }))).text();
    expect(agentsHtml).toContain("Profiles");
    expect(agentsHtml).toContain("Skills");
    expect(agentsHtml).toContain("Rules");
    expect(agentsHtml).toContain("reviewer");

    const profileHtml = await (await app(new Request("http://127.0.0.1:8098/agents/reviewer", { headers }))).text();
    expect(profileHtml).toContain("Edit profile");
    expect(profileHtml).toContain("Tools");
    expect(profileHtml).toContain("Prompt");

    const profileEditHtml = await (await app(new Request("http://127.0.0.1:8098/agents/reviewer?v=edit", { headers }))).text();
    expect(profileEditHtml).toContain("Save profile");
    expect(profileEditHtml).toContain("Skills it loads");

    const skillsHtml = await (await app(new Request("http://127.0.0.1:8098/skills/doccleanup", { headers }))).text();
    expect(skillsHtml).toContain("SKILL.md");

    const skillImportHtml = await (await app(new Request("http://127.0.0.1:8098/skills/import", { headers }))).text();
    expect(skillImportHtml).toContain("From a git repository");

    const rulesHtml = await (await app(new Request("http://127.0.0.1:8098/rules", { headers }))).text();
    expect(rulesHtml).toContain("/rules/global");
    expect(rulesHtml).toContain("/p/nixos/rules");

    const templatesHtml = await (await app(new Request("http://127.0.0.1:8098/templates", { headers }))).text();
    expect(templatesHtml).toContain("rust");

    const searchHtml = await (await app(new Request("http://127.0.0.1:8098/search?q=muros", { headers }))).text();
    expect(searchHtml).toContain("muros");

    const adminHeaders = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "work_admin" };
    const settingsHtml = await (await app(new Request("http://127.0.0.1:8098/settings", { headers: adminHeaders }))).text();
    expect(settingsHtml).toContain("Tokens for the work CLI");
    expect(settingsHtml).toContain("git.bresilla.com");
    expect(settingsHtml).toContain("9f4a");
  });

  test("handles task, plan, project, agent profile, bundle, render, and token mutations with CSRF", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp(auditLog);
    const { cookie, token } = await getCsrf(app);
    const headers = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "work_admin",
      origin: "http://127.0.0.1:8098",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const cross = await app(
      new Request("http://127.0.0.1:8098/p/nixos/tasks", {
        method: "POST",
        headers: { ...headers, origin: "https://evil.example" },
        body: `csrf=${token}&quick=bad`,
      }),
    );
    expect(cross.status).toBe(403);

    const renderedUnauth = await app(
      new Request("http://127.0.0.1:8098/render", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "text=%23%20Hello",
      }),
    );
    expect(renderedUnauth.status).toBe(403);

    const rendered = await app(
      new Request("http://127.0.0.1:8098/render", {
        method: "POST",
        headers,
        body: `csrf=${token}&text=%23%20Hello%0A%0A-+%5Bx%5D+done`,
      }),
    );
    expect(rendered.status).toBe(200);
    expect(await rendered.text()).toContain("<h1>Hello</h1>");

    const createProj = await app(
      new Request("http://127.0.0.1:8098/projects", {
        method: "POST",
        headers,
        body: `csrf=${token}&name=demo-app&namespace=bresilla&language=TypeScript&description=Demo`,
      }),
    );
    expect(createProj.status).toBe(303);
    expect(createProj.headers.get("location")).toBe("/p/demo-app");

    const importRepo = await app(
      new Request("http://127.0.0.1:8098/import", {
        method: "POST",
        headers,
        body: `csrf=${token}&repo=bresilla%2Feva`,
      }),
    );
    expect(importRepo.status).toBe(303);

    const addTask = await app(
      new Request("http://127.0.0.1:8098/p/nixos/tasks", {
        method: "POST",
        headers,
        body: `csrf=${token}&quick=Test+smoke+!high+%2B1`,
      }),
    );
    expect(addTask.status).toBe(303);

    const doneTask = await app(
      new Request("http://127.0.0.1:8098/p/nixos/t/2", {
        method: "POST",
        headers,
        body: `csrf=${token}&state=done`,
      }),
    );
    expect(doneTask.status).toBe(303);

    const addPlan = await app(
      new Request("http://127.0.0.1:8098/p/nixos/plans", {
        method: "POST",
        headers,
        body: `csrf=${token}&title=Milestone+C`,
      }),
    );
    expect(addPlan.status).toBe(303);
    expect(addPlan.headers.get("location")).toContain("/p/nixos/plans/2");

    const saveProfile = await app(
      new Request("http://127.0.0.1:8098/agents/reviewer/profile", {
        method: "POST",
        headers,
        body: `csrf=${token}&description=Strict+reviewer&model=opus&allow=read&deny=bash(rm+*)&default=ask&skills=doccleanup&prompt=Be+strict`,
      }),
    );
    expect(saveProfile.status).toBe(303);

    const newDoc = await app(
      new Request("http://127.0.0.1:8098/p/nixos/docs/new", {
        method: "POST",
        headers,
        body: `csrf=${token}&path=notes%2Fplan.md`,
      }),
    );
    expect(newDoc.status).toBe(303);
    expect(newDoc.headers.get("location")).toBe("/p/nixos/docs/f/notes/plan.md?edit=1");

    const saveDoc = await app(
      new Request("http://127.0.0.1:8098/p/nixos/docs/f/notes/plan.md", {
        method: "POST",
        headers,
        body: `csrf=${token}&rename=notes%2Fplan.md&content=%23+Saved+Doc`,
      }),
    );
    expect(saveDoc.status).toBe(303);

    const importSkill = await app(
      new Request("http://127.0.0.1:8098/skills/import", {
        method: "POST",
        headers,
        body: `csrf=${token}&url=https%3A%2F%2Fgit.bresilla.com%2Fbresilla%2Fmy-skill`,
      }),
    );
    expect(importSkill.status).toBe(303);
    expect(importSkill.headers.get("location")).toContain("/skills/my-skill");

    const mintToken = await app(
      new Request("http://127.0.0.1:8098/settings", {
        method: "POST",
        headers,
        body: `csrf=${token}&token=laptop&scope=read&days=30`,
      }),
    );
    expect(mintToken.status).toBe(200);
    const mintHtml = await mintToken.text();
    expect(mintHtml).toContain("New token");
    expect(mintHtml).toContain("wk_");

    const tasks = (await (await app(new Request("http://127.0.0.1:8098/-/api/tasks?project=nixos&state=all"))).json()) as {
      number: number;
      state: string;
      title: string;
    }[];
    expect(tasks.find((t) => t.number === 2)?.state).toBe("done");
    expect(tasks.some((t) => t.title === "Test smoke")).toBe(true);
    expect(auditLog.some((e) => e.action === "post" && e.outcome === "csrf_origin_rejected")).toBe(true);
    expect(auditLog.some((e) => e.action === "agent.profile_save" && e.outcome === "ok")).toBe(true);
    expect(auditLog.some((e) => e.action === "token.create" && e.outcome === "ok")).toBe(true);
  });

  test("enforces live GET auth, RBAC, CSP nonces, data-confirm, safe redirects, and bounded /render", async () => {
    const liveApp = makeApp([], "live");
    const anonGet = await liveApp(new Request("http://127.0.0.1:8098/"));
    expect(anonGet.status).toBe(403);
    const anonApi = await liveApp(new Request("http://127.0.0.1:8098/-/api/projects"));
    expect(anonApi.status).toBe(403);

    const authedTaskRes = await liveApp(
      new Request("http://127.0.0.1:8098/p/nixos/t/1", {
        headers: { "x-forwarded-preferred-username": "bresilla" },
      }),
    );
    expect(authedTaskRes.status).toBe(200);
    const csp = authedTaskRes.headers.get("content-security-policy") || "";
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    const taskHtml = await authedTaskRes.text();
    expect(taskHtml).toContain(`<script nonce="${nonce}">`);
    expect(taskHtml).not.toContain("onclick=");
    expect(taskHtml).toContain("data-confirm=");

    const nonAdminSettings = await liveApp(
      new Request("http://127.0.0.1:8098/settings", {
        headers: { "x-forwarded-preferred-username": "bresilla" },
      }),
    );
    expect(nonAdminSettings.status).toBe(403);

    const { cookie, token } = await getCsrf(liveApp, "");
    const userHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      origin: "http://127.0.0.1:8098",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const nonAdminPostSettings = await liveApp(
      new Request("http://127.0.0.1:8098/settings", {
        method: "POST",
        headers: userHeaders,
        body: `csrf=${token}&token=bad`,
      }),
    );
    expect(nonAdminPostSettings.status).toBe(403);

    const nonAdminSkillImport = await liveApp(
      new Request("http://127.0.0.1:8098/skills/import", {
        method: "POST",
        headers: userHeaders,
        body: `csrf=${token}&url=https%3A%2F%2Fgit.bresilla.com%2Fbresilla%2Fs`,
      }),
    );
    expect(nonAdminSkillImport.status).toBe(403);

    const nonAdminDelete = await liveApp(
      new Request("http://127.0.0.1:8098/p/nixos", {
        method: "POST",
        headers: userHeaders,
        body: `csrf=${token}&delete=1`,
      }),
    );
    expect(nonAdminDelete.status).toBe(403);

    const openRedirect = await liveApp(
      new Request("http://127.0.0.1:8098/p/nixos/tasks", {
        method: "POST",
        headers: userHeaders,
        body: `csrf=${token}&quick=Redirect+check&back=%2F%2Fevil.example`,
      }),
    );
    expect(openRedirect.status).toBe(303);
    expect(openRedirect.headers.get("location")).toMatch(/^\/p\/nixos\?m=/);

    const hugeRender = await liveApp(
      new Request("http://127.0.0.1:8098/render", {
        method: "POST",
        headers: userHeaders,
        body: `csrf=${token}&text=${"a".repeat(300_000)}`,
      }),
    );
    expect(hugeRender.status).toBe(413);
  });
});
