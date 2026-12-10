import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadBaseConfig, loadSiteUi } from "../../../lib";
import { FixtureBuildBackend } from "../src/backend";
import { createLegacyRunMap } from "../src/legacy";
import { createBuildApp } from "../src/server";
import { GIT_URL_RE } from "../src/types";

const appRoot = resolve(dirname(import.meta.path), "..");

function makeApp(opts: { auditLog?: Record<string, unknown>[]; legacyDb?: string; fixturesDir?: string; origin?: string } = {}) {
  const config = loadBaseConfig("build", 8091, opts.fixturesDir ?? resolve(appRoot, "fixtures"), {
    WEB_MODE: "fixture",
    SITE_UI: process.env.SITE_UI,
  });
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureBuildBackend(config.fixturesDir);
  const legacyMap = createLegacyRunMap(opts.legacyDb ?? null);
  return createBuildApp({
    config,
    assets,
    backend,
    legacyMap,
    origin: opts.origin,
    audit: (entry) => opts.auditLog?.push(entry),
  });
}

async function getAdminCsrf(app: (req: Request) => Promise<Response>) {
  const res = await app(
    new Request("http://127.0.0.1:8091/", {
      headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
    }),
  );
  const html = await res.text();
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  const token = html.match(/name=csrf value="([a-f0-9]+)"/)?.[1] || "";
  return { cookie, token };
}

describe("apps/build routes", () => {
  test("renders exact build.bresilla.com pages for anonymous and signed-in admin", async () => {
    const app = makeApp();

    const rootAnon = await app(new Request("http://127.0.0.1:8091/"));
    expect(rootAnon.status).toBe(200);
    const rootHtml = await rootAnon.text();
    expect(rootHtml).toContain("Repositories");
    expect(rootHtml).toContain("termworks");
    expect(rootHtml).toContain("Recent builds");
    expect(rootHtml).not.toContain("/-/builders");
    expect(rootHtml).not.toContain("Add repository");

    const ownerHtml = await (await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks"))).text();
    expect(ownerHtml).toContain("work");
    expect(ownerHtml).toContain("v0.12.1");

    const repoHtml = await (await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work"))).text();
    expect(repoHtml).toContain("Latest build");
    expect(repoHtml).toContain("Duration");
    expect(repoHtml).toContain("02acf2e427");

    const detailHtml = await (
      await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a"))
    ).text();
    expect(detailHtml).toContain("release::x86_64-linux.work");
    expect(detailHtml).toContain("work-x86_64-linux");
    expect(detailHtml).not.toContain("Restart");

    const failedHtml = await (
      await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/bresilla/nixos/01J9RUN003"))
    ).text();
    expect(failedHtml).toContain("exited with code 1");
    expect(failedHtml).toContain("packages.x86_64-linux.tunnet-dashboard");

    const logHtml = await (
      await app(
        new Request(
          "http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/log/release%3A%3Ax86_64-linux.work",
        ),
      )
    ).text();
    expect(logHtml).toContain("pushed closure to bresilla cache");
    expect(logHtml).toContain("Follow live");

    const streamRes = await app(new Request("http://127.0.0.1:8091/-/stream/job/9f8927e3-0ee3-4f8c-b1c8-b2ecd10372f4"));
    expect(streamRes.status).toBe(200);
    expect(await streamRes.text()).toContain("work-x86_64-linux");
  });

  test("gates /-/builders, /-/settings, and repo rules to admins", async () => {
    const app = makeApp();
    const anonBuilders = await app(new Request("http://127.0.0.1:8091/-/builders"));
    expect(anonBuilders.status).toBe(303);
    expect(anonBuilders.headers.get("location")).toContain("/oauth2/start");

    const viewerSettings = await app(
      new Request("http://127.0.0.1:8091/-/settings", {
        headers: { "x-forwarded-preferred-username": "guest", "x-forwarded-groups": "viewer" },
      }),
    );
    expect(viewerSettings.status).toBe(303);
    expect(viewerSettings.headers.get("location")).toContain("only%20build%20admins");

    const adminHeaders = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" };
    const buildersHtml = await (await app(new Request("http://127.0.0.1:8091/-/builders", { headers: adminHeaders }))).text();
    expect(buildersHtml).toContain("tron");
    expect(buildersHtml).toContain("lama");
    expect(buildersHtml).toContain("x86_64-linux");

    const settingsHtml = await (await app(new Request("http://127.0.0.1:8091/-/settings", { headers: adminHeaders }))).text();
    expect(settingsHtml).toContain("cast.service");
    expect(settingsHtml).toContain("2 of 2 secrets saved");

    const rulesHtml = await (
      await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/settings", { headers: adminHeaders }))
    ).text();
    expect(rulesHtml).toContain("Triggers");
    expect(rulesHtml).toContain("Publish");
    expect(rulesHtml).toContain("Save rules");
    expect(rulesHtml).toContain("Allowed caches");
  });

  test("resolves legacy per-repo build numbers via read-only frontend.db", async () => {
    const dir = mkdtempSync(join(tmpdir(), "build-legacy-"));
    const dbPath = join(dir, "frontend.db");
    try {
      const db = new Database(dbPath);
      db.run("CREATE TABLE numbers (repo TEXT NOT NULL, run TEXT NOT NULL UNIQUE, number INTEGER NOT NULL, UNIQUE(repo, number))");
      db.run("INSERT INTO numbers VALUES (?, ?, ?)", ["bresilla/nixos", "01J9RUN003", 14]);
      db.close();

      const app = makeApp({ legacyDb: dbPath });
      const res = await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/bresilla/nixos/14"));
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("Build #14");
      expect(html).toContain("packages.x86_64-linux.tunnet-dashboard");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces same-origin, CSRF token, and admin role on POST mutations", async () => {
    const auditLog: Record<string, unknown>[] = [];
    const app = makeApp({ auditLog });
    const { cookie, token } = await getAdminCsrf(app);
    expect(cookie).toContain("cast-ui=");
    expect(token.length).toBe(64);

    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      origin: "http://127.0.0.1:8091",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const crossSite = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/restart", {
        method: "POST",
        headers: { ...adminHeaders, origin: "https://evil.example" },
        body: `csrf=${token}`,
      }),
    );
    expect(crossSite.status).toBe(403);

    const badCsrf = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/restart", {
        method: "POST",
        headers: adminHeaders,
        body: "csrf=wrong",
      }),
    );
    expect(badCsrf.status).toBe(403);

    const restartRes = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/restart", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}`,
      }),
    );
    expect(restartRes.status).toBe(303);
    expect(restartRes.headers.get("location")).toContain("restart%20sent");

    const repeatRestart = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/restart", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}`,
      }),
    );
    expect(repeatRestart.status).toBe(303);
    expect(repeatRestart.headers.get("location")).toContain("already%20queued");

    const addRepo = await app(
      new Request("http://127.0.0.1:8091/-/repos/add", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&url=https://git.bresilla.com/bresilla/demo&branch=main&interval=60`,
      }),
    );
    expect(addRepo.status).toBe(303);
    expect(addRepo.headers.get("location")).toContain("added%20bresilla%2Fdemo");

    const saveRules = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/settings", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&mode=tag&manual=yes&branches=main&tags=v*&cache=bresilla&pin=yes&pin_name=%7Bname%7D-%7Bsystem%7D&cache_rules=release%3A%3A*=bresilla`,
      }),
    );
    expect(saveRules.status).toBe(303);
    expect(saveRules.headers.get("location")).toContain("rules%20saved");

    const testBuild = await app(
      new Request("http://127.0.0.1:8091/-/builders/test", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&system=x86_64-linux`,
      }),
    );
    expect(testBuild.status).toBe(303);
    expect(testBuild.headers.get("location")).toContain("test%20build%20queued");

    expect(auditLog.map((e) => `${e.action}:${e.outcome}`)).toEqual([
      "post:csrf_origin_rejected",
      "post:csrf_token_rejected",
      "run.restart:ok",
      "run.restart:ok",
      "repo.add:ok",
      "repo.rules_save:ok",
      "builder.test:ok",
    ]);
  });

  test("fixes GIT_URL_RE precedence and validates caches and builder mutation inputs", async () => {
    expect(GIT_URL_RE.test("https://git.bresilla.com/bresilla/demo")).toBe(true);
    expect(GIT_URL_RE.test("ssh://git@git.bresilla.com/bresilla/demo.git")).toBe(true);
    expect(GIT_URL_RE.test("git@git.bresilla.com:bresilla/demo.git")).toBe(true);
    expect(GIT_URL_RE.test("https://git.bresilla.com/bresilla/demo;rm -rf /")).toBe(false);
    expect(GIT_URL_RE.test("https://git.bresilla.com/a/b --evil")).toBe(false);
    expect(GIT_URL_RE.test("prefix git@git.bresilla.com:bresilla/demo.git")).toBe(false);

    const app = makeApp();
    const { cookie, token } = await getAdminCsrf(app);
    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      origin: "http://127.0.0.1:8091",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const badCache = await app(
      new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work/caches", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&caches=--bad-flag`,
      }),
    );
    expect(badCache.status).toBe(303);
    expect(badCache.headers.get("location")).toContain("cache%20names");

    const badMachine = await app(
      new Request("http://127.0.0.1:8091/-/builders/system", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&system=x86_64-linux&machine=--evil`,
      }),
    );
    expect(badMachine.status).toBe(303);
    expect(badMachine.headers.get("location")).toContain("names");

    for (const action of ["remove", "check", "hostkey"]) {
      const res = await app(
        new Request(`http://127.0.0.1:8091/-/builders/${action}`, {
          method: "POST",
          headers: adminHeaders,
          body: `csrf=${token}&name=--evil`,
        }),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toContain("names");
    }
  });

  test("hides private repos and streams from anonymous users and blocks cross-repo IDOR", async () => {
    const dir = mkdtempSync(join(tmpdir(), "build-priv-"));
    try {
      cpSync(resolve(appRoot, "fixtures"), dir, { recursive: true });
      const repos = JSON.parse(readFileSync(join(dir, "repos.json"), "utf8")) as Record<string, unknown>[];
      repos.push({
        id: "priv-repo-1",
        owner: "secretorg",
        name: "vault-ops",
        url: "https://git.bresilla.com/secretorg/vault-ops",
        default_branch: "main",
        enabled: true,
        private: true,
        poll_interval: 60,
        created_at: 1796200943973,
      });
      writeFileSync(join(dir, "repos.json"), JSON.stringify(repos, null, 2));

      const runs = JSON.parse(readFileSync(join(dir, "runs.json"), "utf8")) as Record<string, unknown>[];
      runs.push({
        id: "priv-run-1",
        repo_id: "priv-repo-1",
        branch: "main",
        commit: "deadbeef01",
        status: "succeeded",
        created_at: 1796592145280,
      });
      writeFileSync(join(dir, "runs.json"), JSON.stringify(runs, null, 2));
      writeFileSync(
        join(dir, "run-priv-run-1.json"),
        JSON.stringify({
          run: { id: "priv-run-1", repo_id: "priv-repo-1", branch: "main", commit: "deadbeef01", status: "succeeded", created_at: 1796592145280 },
          jobs: [{ id: "priv-job-1", run_id: "priv-run-1", attr: "checks.x86_64-linux.secret", system: "x86_64-linux", status: "succeeded" }],
        }),
      );
      writeFileSync(join(dir, "job-priv-job-1.log"), "super-secret-job-log\n");
      writeFileSync(join(dir, "eval-priv-run-1.log"), "super-secret-eval-log\n");

      const app = makeApp({ fixturesDir: dir });

      const rootAnon = await (await app(new Request("http://127.0.0.1:8091/"))).text();
      expect(rootAnon).not.toContain("secretorg");
      expect(rootAnon).not.toContain("vault-ops");
      expect(rootAnon).not.toContain("priv-run-1");

      const ownerAnon = await (await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/secretorg"))).text();
      expect(ownerAnon).not.toContain("vault-ops");

      expect((await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/secretorg/vault-ops"))).status).toBe(403);
      expect((await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/secretorg/vault-ops/priv-run-1"))).status).toBe(403);
      expect(
        (await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/secretorg/vault-ops/priv-run-1/log/checks.x86_64-linux.secret"))).status,
      ).toBe(403);
      expect((await app(new Request("http://127.0.0.1:8091/-/stream/job/priv-job-1"))).status).toBe(403);
      expect((await app(new Request("http://127.0.0.1:8091/-/stream/eval/priv-run-1"))).status).toBe(403);

      /* Cross-repo IDOR: run belongs to termworks/work, not bresilla/nixos. */
      expect((await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/bresilla/nixos/14aad5d7-1505-4b2e-9400-334aae62f27a"))).status).toBe(404);
      expect(
        (await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/bresilla/nixos/14aad5d7-1505-4b2e-9400-334aae62f27a/log/release%3A%3Ax86_64-linux.work")))
          .status,
      ).toBe(404);

      /* Signed-in user can view private repo and streams. */
      const userHeaders = { "x-forwarded-preferred-username": "alice", "x-forwarded-groups": "build_users" };
      expect((await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/secretorg/vault-ops", { headers: userHeaders }))).status).toBe(200);
      expect((await app(new Request("http://127.0.0.1:8091/-/stream/job/priv-job-1", { headers: userHeaders }))).status).toBe(200);
      expect((await app(new Request("http://127.0.0.1:8091/-/stream/eval/priv-run-1", { headers: userHeaders }))).status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("attaches CSP nonce, uses data-confirm instead of inline onsubmit, and bounds POST bodies", async () => {
    const app = makeApp();
    const adminHeaders = { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" };

    const logRes = await app(
      new Request(
        "http://127.0.0.1:8091/-/repo/pull_based/termworks/work/14aad5d7-1505-4b2e-9400-334aae62f27a/log/release%3A%3Ax86_64-linux.work",
      ),
    );
    const csp = logRes.headers.get("content-security-policy") || "";
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1] || "";
    expect(nonce.length).toBeGreaterThan(10);
    const logHtml = await logRes.text();
    expect(logHtml).toContain(`<script nonce="${nonce}">`);
    expect(logHtml).not.toContain("<script>");

    const buildersHtml = await (await app(new Request("http://127.0.0.1:8091/-/builders", { headers: adminHeaders }))).text();
    expect(buildersHtml).toContain('data-confirm="Remove ');
    expect(buildersHtml).not.toContain("onsubmit=");

    const repoHtml = await (
      await app(new Request("http://127.0.0.1:8091/-/repo/pull_based/termworks/work", { headers: adminHeaders }))
    ).text();
    expect(repoHtml).toContain('data-confirm="Remove termworks/work?"');
    expect(repoHtml).not.toContain("onsubmit=");

    const { cookie, token } = await getAdminCsrf(app);
    const tooBig = await app(
      new Request("http://127.0.0.1:8091/-/repos/add", {
        method: "POST",
        headers: {
          ...adminHeaders,
          origin: "http://127.0.0.1:8091",
          cookie,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `csrf=${token}&url=${"a".repeat(70_000)}`,
      }),
    );
    expect(tooBig.status).toBe(413);
  });

  test("renders /-/queues and lets admins stop individual or all active builds", async () => {
    const app = makeApp();
    const anonRes = await app(new Request("http://127.0.0.1:8091/-/queues"));
    expect(anonRes.status).toBe(200);
    const anonHtml = await anonRes.text();
    expect(anonHtml).toContain("Active builds");
    expect(anonHtml).toContain("Publish queue");
    expect(anonHtml).toContain("Build jobs");
    expect(anonHtml).toContain("01J9RUN002");
    expect(anonHtml).not.toContain("/-/queues/cancel/");

    const { cookie, token } = await getAdminCsrf(app);
    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      origin: "http://127.0.0.1:8091",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    };

    const adminRes = await app(new Request("http://127.0.0.1:8091/-/queues", { headers: adminHeaders }));
    expect(adminRes.status).toBe(200);
    const adminHtml = await adminRes.text();
    expect(adminHtml).toContain("/-/queues/priority/01J9RUN002");
    expect(adminHtml).toContain("/-/queues/cancel/01J9RUN002");
    expect(adminHtml).toContain("/-/queues/cancel-all");
    expect(adminHtml).toContain('data-confirm="Stop ');

    const setPrio = await app(
      new Request("http://127.0.0.1:8091/-/queues/priority/01J9RUN002", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&priority=20`,
      }),
    );
    expect(setPrio.status).toBe(303);
    expect(setPrio.headers.get("location")).toContain("/-/queues?m=set%20priority%2020");

    const prioHtml = await (await app(new Request("http://127.0.0.1:8091/-/queues", { headers: adminHeaders }))).text();
    expect(prioHtml).toContain('value="20" class="prio-btn on prio-urgent"');
    expect(prioHtml).not.toContain("<select name=priority");

    const badPrio = await app(
      new Request("http://127.0.0.1:8091/-/queues/priority/01J9RUN002", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}&priority=999`,
      }),
    );
    expect(badPrio.status).toBe(303);
    expect(badPrio.headers.get("location")).toContain("priority%20must%20be%20between");

    const stopOne = await app(
      new Request("http://127.0.0.1:8091/-/queues/cancel/01J9RUN002", {
        method: "POST",
        headers: adminHeaders,
        body: `csrf=${token}`,
      }),
    );
    expect(stopOne.status).toBe(303);
    expect(stopOne.headers.get("location")).toContain("/-/queues?m=stopped%20build");

    const afterHtml = await (await app(new Request("http://127.0.0.1:8091/-/queues", { headers: adminHeaders }))).text();
    expect(afterHtml).toContain("no active builds");
    expect(afterHtml).not.toContain("01J9RUN002");
  });
});
