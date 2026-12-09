import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureGitBackend, GiteaServerBackend, LiveGitBackend } from "../src/backend";
import { renderMarkdown } from "../src/markdown";
import { createGitApp } from "../src/server";
import { renderOrgDetailPage, renderRepoCodePage, renderUserProfilePage, type ViewContext } from "../src/views";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeLiveApp(origin?: string) {
  const config: BaseConfig = {
    site: "git",
    listen: "127.0.0.1:4180",
    hostname: "127.0.0.1",
    port: 4180,
    mode: "live",
    siteUiDir,
    fixturesDir,
    devUser: null,
    devRoles: [],
  };
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureGitBackend(fixturesDir);
  const csrf = createCsrfManager("git-ui", Buffer.alloc(32, 17));
  return {
    config,
    assets,
    backend,
    csrf,
    fetch: createGitApp({ config, assets, backend, csrf, origin }),
  };
}

async function sessionFor(
  fetch: (req: Request) => Promise<Response>,
  user: string,
  groups: string,
  path = "/",
  baseUrl = "http://127.0.0.1:4180",
) {
  const res = await fetch(
    new Request(`${baseUrl}${path}`, {
      headers: {
        "x-forwarded-preferred-username": user,
        "x-forwarded-groups": groups,
      },
    }),
  );
  const html = await res.text();
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const token = /name="?csrf"?\s+value="([^"]+)"/.exec(html)?.[1] ?? "";
  return { res, html, cookie, token };
}

async function postAs(
  fetch: (req: Request) => Promise<Response>,
  user: string,
  groups: string,
  path: string,
  cookie: string,
  fields: Record<string, string>,
  origin = "http://127.0.0.1:4180",
) {
  return fetch(
    new Request(`${origin}${path}`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "x-forwarded-preferred-username": user,
        "x-forwarded-groups": groups,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

describe("apps/git security hardening", () => {
  test("G-1: prevents markdown XSS via backtick placeholder expansion in href/src", () => {
    const linkPayload = '[click](https://example.com/`" onclick="alert(1)`)';
    const imgPayload = '![pic](https://example.com/`" onerror="alert(1)`)';
    const autoPayload = 'https://example.com/`" onclick="alert(1)`';

    const linkHtml = renderMarkdown(linkPayload);
    expect(linkHtml).not.toContain('onclick="alert(1)"');
    expect(linkHtml).not.toMatch(/href="[^"]*<code>/);

    const imgHtml = renderMarkdown(imgPayload);
    expect(imgHtml).not.toContain('onerror="alert(1)"');
    expect(imgHtml).not.toMatch(/src="[^"]*<code>/);

    const autoHtml = renderMarkdown(autoPayload);
    expect(autoHtml).not.toContain('onclick="alert(1)"');
    expect(autoHtml).not.toMatch(/href="[^"]*<code>/);

    const okHtml = renderMarkdown("[`code`](https://example.com/docs)");
    expect(okHtml).toContain('<a href="https://example.com/docs"');
    expect(okHtml).toContain("<code>code</code>");
  });

  test("G-2: isolates private repos, secrets, probes, and settings per caller", async () => {
    const { fetch } = makeLiveApp();

    const snapRes = await fetch(
      new Request("http://127.0.0.1:4180/api/snapshot", {
        headers: { "x-forwarded-preferred-username": "alice", "x-forwarded-groups": "git_users" },
      }),
    );
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      repos: Array<{ name: string; private: boolean; webhooks: unknown[]; deploy_keys: unknown[] }>;
      users: Array<{ username: string; email: string; ssh_keys: unknown[]; gpg_keys: unknown[]; tokens: unknown[] }>;
      probes: unknown[];
      activity?: Array<{ repo_name: string }>;
    };
    expect(snap.repos.some((r) => r.name === "private-infra")).toBe(false);
    expect(snap.repos.every((r) => r.webhooks.length === 0 && r.deploy_keys.length === 0)).toBe(true);
    expect(snap.probes.length).toBe(0);
    expect((snap.activity ?? []).some((a) => a.repo_name === "private-infra")).toBe(false);
    const bresillaUser = snap.users.find((u) => u.username === "bresilla");
    expect(bresillaUser?.email).toBe("");
    expect(bresillaUser?.ssh_keys.length).toBe(0);
    expect(bresillaUser?.gpg_keys.length).toBe(0);
    expect(bresillaUser?.tokens.length).toBe(0);

    const privRepo = await sessionFor(fetch, "alice", "git_users", "/bresilla/private-infra");
    expect(privRepo.res.status).toBe(403);

    const privLegacy = await sessionFor(fetch, "alice", "git_users", "/bresilla/private-infra/issues");
    expect(privLegacy.res.status).toBe(403);

    const repoSettings = await sessionFor(fetch, "alice", "git_users", "/bresilla/warp/-/settings");
    expect(repoSettings.res.status).toBe(403);

    const orgSettings = await sessionFor(fetch, "alice", "git_users", "/orgs/nixify/settings");
    expect(orgSettings.res.status).toBe(403);

    const unknownUserSettings = await sessionFor(fetch, "alice", "git_users", "/-/settings");
    expect(unknownUserSettings.res.status).toBe(404);
  });

  test("G-3: enforces repo/org admin auth on mirror, radicle, and namespace POSTs and blocks path traversal", async () => {
    const { fetch } = makeLiveApp();
    const { cookie, token } = await sessionFor(fetch, "alice", "git_users", "/explore/repos?new=1");
    expect(token.length).toBeGreaterThan(10);

    for (const [path, extra] of [
      ["/bresilla/warp/-/settings/mirrors/probe", { url: "git@github.com:bresilla/warp.git" }],
      ["/bresilla/warp/-/settings/mirrors/save", { url: "git@github.com:bresilla/warp.git", mode: "push" }],
      ["/bresilla/warp/-/settings/mirrors/remove", { url: "git@github.com:bresilla/warp.git" }],
      ["/bresilla/warp/-/settings/mirrors/sync", {}],
      ["/bresilla/warp/-/settings/radicle", { publish: "0", scope: "all" }],
      ["/orgs/nixify/settings/options", { full_name: "Hacked" }],
      ["/-/mirrors/namespace", { owner: "bresilla", namespace: "git@github.com:evil" }],
    ] as const) {
      const res = await postAs(fetch, "alice", "git_users", path, cookie, { csrf: token, ...extra });
      expect(res.status).toBe(403);
    }

    const tmpDir = mkdtempSync(join(tmpdir(), "gitea-sec-"));
    try {
      const gitea = new GiteaServerBackend({ mirrorConfigDir: tmpDir });
      await expect(gitea.setOwnerMirrorNamespace("../outside", "git@github.com:a")).rejects.toThrow(/Invalid owner/i);
      await expect(gitea.setOwnerMirrorNamespace("foo/bar", "git@github.com:a")).rejects.toThrow(/Invalid owner/i);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("G-4: LiveGitBackend rejects non-SSH mirror URLs and flag-like refs/tags/slugs", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "live-git-sec-"));
    try {
      const live = new LiveGitBackend({ reposDir: tmpDir, stateDir: join(tmpDir, ".forge") });
      await live.createRepo("bresilla", "demo", "demo repo", false, "bresilla");

      await expect(live.probeMirror("bresilla", "demo", "file:///etc/passwd")).rejects.toThrow(/SSH URL/i);
      await expect(live.probeMirror("bresilla", "demo", "https://example.com/a.git")).rejects.toThrow(/SSH URL/i);
      await expect(live.saveMirrorLink("bresilla", "demo", "--upload-pack=id", "push", "bresilla")).rejects.toThrow(/SSH URL/i);

      await expect(live.createBranch("bresilla", "demo", "-flag", "main", "bresilla")).rejects.toThrow(/Invalid branch/i);
      await expect(live.createBranch("bresilla", "demo", "a..b", "main", "bresilla")).rejects.toThrow(/Invalid branch/i);
      await expect(live.createBranch("bresilla", "demo", "main@{0}", "main", "bresilla")).rejects.toThrow(/Invalid branch/i);
      await expect(live.deleteBranch("bresilla", "demo", "-D", "bresilla")).rejects.toThrow(/Invalid branch/i);
      await expect(live.deleteRelease("bresilla", "demo", "--all", "bresilla")).rejects.toThrow(/Invalid release tag/i);
      await expect(live.deleteWikiPage("bresilla", "demo", "../secret", "bresilla")).rejects.toThrow(/Invalid wiki slug/i);
      await expect(live.deleteWikiPage("bresilla", "demo", "-flag", "bresilla")).rejects.toThrow(/Invalid wiki slug/i);
      await expect(live.readFilesAtRef("bresilla", "demo", "--exec=id")).rejects.toThrow(/Invalid git ref/i);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("G-5: blocks javascript: website URLs on write and on render", async () => {
    const { assets, backend } = makeLiveApp();
    await expect(backend.updateRepo("bresilla", "warp", { website: "javascript:alert(1)" }, "bresilla")).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );
    await expect(backend.updateOrg("nixify", { website: "javascript:alert(1)" }, "bresilla")).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );

    const gitea = new GiteaServerBackend();
    await expect(gitea.updateRepo("bresilla", "warp", { website: "javascript:alert(1)" }, "bresilla")).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );
    await expect(gitea.updateUserProfile("bresilla", { website: "javascript:alert(1)" })).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );
    await expect(gitea.updateOrg("nixify", { website: "javascript:alert(1)" }, "bresilla")).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );

    const snap = await backend.snapshot();
    const repo = { ...snap.repos[0]!, website: "javascript:alert(1)" };
    const org = { ...snap.orgs[0]!, website: "javascript:alert(1)" };
    const user = { ...snap.users[0]!, website: "javascript:alert(1)" };
    const ctx: ViewContext = {
      assets,
      identity: { user: "bresilla", roles: new Set(["admin"]) },
      isAdmin: true,
      csrfToken: "tok",
      here: "/",
    };
    expect(renderRepoCodePage(ctx, snap, repo, { ref: repo.default_branch, dirPath: "" })).not.toContain("javascript:");
    expect(renderOrgDetailPage(ctx, snap, org)).not.toContain("javascript:");
    expect(renderUserProfilePage(ctx, snap, user)).not.toContain("javascript:");
  });

  test("G-6: GiteaServerBackend validates refs, hostkeys, radicle DID, and loads CREDENTIALS_DIRECTORY token", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "gitea-g6-"));
    const prevCred = process.env.CREDENTIALS_DIRECTORY;
    try {
      writeFileSync(join(tmpDir, "token"), "secret-systemd-token\n", "utf8");
      process.env.CREDENTIALS_DIRECTORY = tmpDir;
      const gitea = new GiteaServerBackend({ mirrorConfigDir: tmpDir, radicleSyncDir: tmpDir });

      await expect(gitea.trustMirrorHostkey("github.com\nevil.com", "ssh-ed25519", "AAAAC3NzaC1lZDI1NTE5AAAA")).rejects.toThrow();
      await expect(gitea.trustMirrorHostkey("@cert-authority", "ssh-ed25519", "AAAAC3NzaC1lZDI1NTE5AAAA")).rejects.toThrow();
      await expect(gitea.trustMirrorHostkey("github.com", "ssh-dss", "AAAAC3NzaC1lZDI1NTE5AAAA")).rejects.toThrow();
      await expect(gitea.updateUserProfile("bresilla", { radicle_did: "not-a-did" })).rejects.toThrow(/Radicle DID/i);

      // Verify CREDENTIALS_DIRECTORY/token fallback is wired up.
      const resolved = (gitea as unknown as { resolveToken(): string }).resolveToken();
      expect(resolved).toBe("secret-systemd-token");
    } finally {
      if (prevCred === undefined) delete process.env.CREDENTIALS_DIRECTORY;
      else process.env.CREDENTIALS_DIRECTORY = prevCred;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("G-7: emits CSP nonces without inline onchange handlers, binds issued tokens to user, and rejects open redirects", async () => {
    const { fetch } = makeLiveApp("https://git.bresilla.com");

    const explore = await sessionFor(fetch, "bresilla", "git_admin", "/explore/repos", "https://git.bresilla.com");
    expect(explore.res.status).toBe(200);
    const csp = explore.res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' 'nonce-");
    expect(explore.html).not.toContain('onchange="');
    expect(explore.html).toContain('data-autosubmit="1"');
    expect(explore.html).not.toContain("<script>");

    const repoPage = await sessionFor(fetch, "bresilla", "git_admin", "/bresilla/warp", "https://git.bresilla.com");
    expect(repoPage.token.length).toBeGreaterThan(10);

    const issues = await sessionFor(fetch, "bresilla", "git_admin", "/bresilla/warp/-/issues", "https://git.bresilla.com");
    expect(issues.html).not.toContain('onchange="');

    // Cross-scheme POST to https-configured origin must be rejected.
    const badScheme = await postAs(
      fetch,
      "bresilla",
      "git_admin",
      "/bresilla/warp/-/star",
      repoPage.cookie,
      { csrf: repoPage.token },
      "http://git.bresilla.com",
    );
    expect(badScheme.status).toBe(403);

    // Open redirect via back=//evil.com falls back to safe path.
    const starRes = await postAs(
      fetch,
      "bresilla",
      "git_admin",
      "/bresilla/warp/-/star",
      repoPage.cookie,
      { csrf: repoPage.token, back: "//evil.com/phish" },
      "https://git.bresilla.com",
    );
    expect(starRes.status).toBe(303);
    expect(starRes.headers.get("location")?.startsWith("/bresilla/warp")).toBe(true);

    // Issued token cannot be consumed by a different user.
    const mkTok = await postAs(
      fetch,
      "bresilla",
      "git_admin",
      "/-/settings/tokens/create",
      repoPage.cookie,
      { csrf: repoPage.token, name: "owner-tok", scopes: "read:repository" },
      "https://git.bresilla.com",
    );
    expect(mkTok.status).toBe(303);
    const loc = mkTok.headers.get("location")!;
    const aliceSteal = await sessionFor(fetch, "radicle", "git_users", loc, "https://git.bresilla.com");
    expect(aliceSteal.html).not.toContain("GITEA_TOKEN=");
    const ownerView = await sessionFor(fetch, "bresilla", "git_admin", loc, "https://git.bresilla.com");
    expect(ownerView.html).toContain("GITEA_TOKEN=");
  });
});
