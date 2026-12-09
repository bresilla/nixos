import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureGitBackend } from "../src/backend";
import { createGitApp } from "../src/server";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeConfig(mode: "fixture" | "live" = "fixture"): BaseConfig {
  return {
    site: "git",
    listen: "127.0.0.1:4180",
    hostname: "127.0.0.1",
    port: 4180,
    mode,
    siteUiDir,
    fixturesDir,
    devUser: mode === "fixture" ? "bresilla" : null,
    devRoles: mode === "fixture" ? ["admin"] : [],
  };
}

function makeApp(mode: "fixture" | "live" = "fixture") {
  const config = makeConfig(mode);
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureGitBackend(fixturesDir);
  const csrf = createCsrfManager("git-ui", Buffer.alloc(32, 7));
  return { config, backend, csrf, fetch: createGitApp({ config, assets, backend, csrf }) };
}

async function getSession(fetch: (req: Request) => Promise<Response>, path = "/") {
  const res = await fetch(new Request(`http://127.0.0.1:4180${path}`));
  const html = await res.text();
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const match = /name="?csrf"?\s+value="([^"]+)"/.exec(html);
  return { res, html, cookie, token: match?.[1] ?? "" };
}

async function postForm(
  fetch: (req: Request) => Promise<Response>,
  path: string,
  cookie: string,
  fields: Record<string, string>,
) {
  return fetch(
    new Request(`http://127.0.0.1:4180${path}`, {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:4180",
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

describe("apps/git routes", () => {
  test("renders Gitea-authentic dashboard, explore, code, books, wiki, issues, patches, releases, mirrors, radicle, settings, and admin", async () => {
    const { fetch } = makeApp();

    const dash = await getSession(fetch, "/");
    expect(dash.res.status).toBe(200);
    expect(dash.html).toContain("<title>dashboard · git</title>");
    expect(dash.html).toContain("bresilla/warp");
    expect(dash.html).toContain("diverged");

    const explore = await getSession(fetch, "/explore/repos");
    expect(explore.res.status).toBe(200);
    expect(explore.html).toContain("flex-list");
    expect(explore.html).toContain("oslo");

    const globalIssues = await getSession(fetch, "/issues");
    expect(globalIssues.res.status).toBe(200);
    expect(globalIssues.html).toContain("Support ACME DNS-01");

    const globalPatches = await getSession(fetch, "/pulls");
    expect(globalPatches.res.status).toBe(200);
    expect(globalPatches.html).toContain("asciinema session recordings");

    const code = await getSession(fetch, "/bresilla/warp");
    expect(code.res.status).toBe(200);
    expect(code.html).toContain("rad clone rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");
    expect(code.html).toContain("sidebar-section");
    expect(code.html).toContain("github.com/bresilla/warp");
    expect(code.html).toContain("README.md");

    const blob = await getSession(fetch, "/bresilla/warp/-/blob/main/src/main.rs");
    expect(blob.res.status).toBe(200);
    expect(blob.html).toContain("Cli::parse()");

    const blame = await getSession(fetch, "/bresilla/warp/-/blame/main/src/main.rs");
    expect(blame.res.status).toBe(200);
    expect(blame.html).toContain("e64d634");

    const raw = await fetch(new Request("http://127.0.0.1:4180/bresilla/warp/-/raw/main/.muros.lua"));
    expect(raw.status).toBe(200);
    expect(await raw.text()).toContain('require("muros")');

    expect((await getSession(fetch, "/bresilla/warp/-/commits/main")).html).toContain("chore: add .muros.lua release config");
    expect((await getSession(fetch, "/bresilla/warp/-/commit/c491da4")).html).toContain("diff-add");
    expect((await getSession(fetch, "/bresilla/warp/-/branches")).html).toContain("feat/ssh-recording");
    expect((await getSession(fetch, "/bresilla/warp/-/tags")).html).toContain("v0.9.0");
    expect((await getSession(fetch, "/bresilla/warp/-/compare?base=main&head=feat/ssh-recording")).res.status).toBe(200);
    expect((await getSession(fetch, "/bresilla/warp/-/activity")).res.status).toBe(200);

    // Exact book.css / book.js mdBook renderer: book/book.toml & docs/docs.toml + classic Wiki
    const warpBook = await getSession(fetch, "/bresilla/warp/-/wiki");
    expect(warpBook.res.status).toBe(200);
    expect(warpBook.html).toContain("repo-book-sidebar");
    expect(warpBook.html).toContain("repo-book-filter");
    expect(warpBook.html).toContain("Warp Documentation");
    expect(warpBook.html).toContain("Central vs Direct P2P");

    const warpChap = await getSession(fetch, "/bresilla/warp/-/wiki/000_overview%2F200_modes");
    expect(warpChap.res.status).toBe(200);
    expect(warpChap.html).toContain("upgrade-to-managed");

    const folBook = await getSession(fetch, "/fol-lang/fol/-/wiki");
    expect(folBook.res.status).toBe(200);
    expect(folBook.html).toContain("FOL Language Guide");

    const atticWiki = await getSession(fetch, "/nix/attic/-/wiki");
    expect(atticWiki.res.status).toBe(200);
    expect(atticWiki.html).toContain("Attic Operations");

    // Issues, 3-tab Patches (Conversation, Commits, Files Changed), Releases
    expect((await getSession(fetch, "/bresilla/warp/-/issues")).html).toContain("Support ACME DNS-01");
    expect((await getSession(fetch, "/bresilla/warp/-/issues/12")).html).toContain("Bridged from Radicle peer");
    expect((await getSession(fetch, "/bresilla/warp/-/patches")).html).toContain("asciinema session recordings");
    expect((await getSession(fetch, "/bresilla/warp/-/patches/14")).html).toContain("build.bresilla.com / clippy");
    expect((await getSession(fetch, "/bresilla/warp/-/patches/14/commits")).res.status).toBe(200);
    expect((await getSession(fetch, "/bresilla/warp/-/patches/14/files")).html).toContain("AsciinemaRecorder");
    expect((await getSession(fetch, "/bresilla/warp/-/releases")).html).toContain("warp-v0.9.0-x86_64-linux.tar.zst");

    // Vertical Settings sidebars: Mirrors, Radicle, Labels, User, Org, Site Admin
    expect((await getSession(fetch, "/-/mirrors")).html).toContain("git@github.com:bresilla/muros.git");
    expect((await getSession(fetch, "/-/radicle")).html).toContain("iris.radicle.network");
    expect((await getSession(fetch, "/bresilla/warp/-/settings/mirrors")).html).toContain("settings-menu");
    expect((await getSession(fetch, "/bresilla/warp/-/settings/radicle")).html).toContain("Publish this repository on Radicle");
    expect((await getSession(fetch, "/bresilla/warp/-/settings/labels")).html).toContain("enhancement");
    expect((await getSession(fetch, "/bresilla/private-infra/-/settings/radicle")).html).toContain("the repository is private");
    expect((await getSession(fetch, "/orgs")).html).toContain("nixify");
    expect((await getSession(fetch, "/orgs/nixify/settings")).res.status).toBe(200);
    expect((await getSession(fetch, "/u/bresilla")).html).toContain("z6MkrLMM");
    expect((await getSession(fetch, "/-/settings/keys")).html).toContain("yubikey-5c-primary");
    expect((await getSession(fetch, "/-/admin/mirrors")).html).toContain("github.com");

    // Legacy 302 compatibility redirects for flat /owner/repo/<action> links
    const legacy = await fetch(new Request("http://127.0.0.1:4180/bresilla/warp/issues?state=closed"));
    expect(legacy.status).toBe(302);
    expect(legacy.headers.get("location")).toBe("/bresilla/warp/-/issues?state=closed");
  });

  test("supports full mutations: repos, stars, branches, files, issues, patches, releases, wiki, labels, two-way mirrors, radicle, settings, keys, tokens", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/explore/repos?new=1");
    expect(token.length).toBeGreaterThan(10);

    expect((await postForm(fetch, "/-/repos/create", cookie, { csrf: "bad", owner: "bresilla", name: "x" })).status).toBe(403);
    expect((await postForm(fetch, "/-/repos/create", cookie, { csrf: token, owner: "bresilla", name: "demo-forge", description: "Test repo", private: "0" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/star", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/watch", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/branches/create", cookie, { csrf: token, branch: "feat/demo", from_ref: "main" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/files/save", cookie, { csrf: token, path: "notes.md", message: "docs: add notes", content: "# Hello\n" })).status).toBe(303);

    // Issues + comment + close
    expect((await postForm(fetch, "/bresilla/demo-forge/issues/create", cookie, { csrf: token, title: "First bug", body: "Details", labels: "bug" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/issues/1/comment", cookie, { csrf: token, body: "Reproduced" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/issues/1/close", cookie, { csrf: token })).status).toBe(303);

    // Patches + review + merge
    expect((await postForm(fetch, "/bresilla/demo-forge/patches/create", cookie, { csrf: token, title: "Fix bug", body: "Closes #1", head_branch: "feat/demo", base_branch: "main" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/patches/2/review", cookie, { csrf: token, verdict: "approved", body: "Ship it", path: "README.md", line: "2" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/patches/2/merge", cookie, { csrf: token, method: "squash" })).status).toBe(303);

    // Release, Wiki, Labels, Milestones
    expect((await postForm(fetch, "/bresilla/demo-forge/releases/create", cookie, { csrf: token, tag_name: "v0.1.0", title: "Initial", body: "First release" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/wiki/save", cookie, { csrf: token, slug: "Guide", title: "Guide", content: "# Guide" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/labels/add", cookie, { csrf: token, name: "priority", color: "#da3633", description: "Urgent" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/milestones/add", cookie, { csrf: token, title: "v1.0", due_on: "2027-01-01" })).status).toBe(303);

    // Two-Way Mirror: probe unknown host -> trust hostkey -> save two-way -> sync -> namespace
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/mirrors/probe", cookie, { csrf: token, url: "git@gitlab.com:bresilla/demo-forge.git" })).status).toBe(303);
    expect((await postForm(fetch, "/-/mirrors/hostkey", cookie, { csrf: token, host: "gitlab.com", key_type: "ssh-ed25519", fingerprint: "SHA256:testfp" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/mirrors/save", cookie, { csrf: token, url: "git@gitlab.com:bresilla/demo-forge.git", mode: "two-way" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/mirrors/sync", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/-/mirrors/namespace", cookie, { csrf: token, owner: "bresilla", namespace: "git@github.com:bresilla" })).status).toBe(303);

    // Radicle + branch protection + webhook + GPG key + token
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/radicle", cookie, { csrf: token, publish: "1", scope: "followed" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/branches/add", cookie, { csrf: token, branch_pattern: "main", block_force_push: "1", require_approvals: "1", require_ci: "1" })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/demo-forge/settings/hooks/add", cookie, { csrf: token, url: "https://build.bresilla.com/hooks/gitea", events: "push,pull_request" })).status).toBe(303);
    expect((await postForm(fetch, "/-/settings/gpg-keys/add", cookie, { csrf: token, key_id: "AABBCCDD11223344", email: "trim@bresilla.com" })).status).toBe(303);

    const mkTok = await postForm(fetch, "/-/settings/tokens/create", cookie, { csrf: token, name: "ci-bot", scopes: "write:repository" });
    expect(mkTok.status).toBe(303);
    const tokHtml = await (await fetch(new Request(`http://127.0.0.1:4180${mkTok.headers.get("location")}`))).text();
    expect(tokHtml).toContain("GITEA_TOKEN=&quot;gt_");

    const snap = (await (await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).json()) as {
      repos: Array<{
        name: string;
        stars: number;
        branches: string[];
        issues: Array<{ state: string }>;
        patches: Array<{ state: string }>;
        labels: Array<{ name: string }>;
        mirror_links: Array<{ url: string; mode: string }>;
        radicle: { scope: string; published: boolean };
      }>;
    };
    const demo = snap.repos.find((r) => r.name === "demo-forge");
    expect(demo?.stars).toBe(1);
    expect(demo?.branches).toContain("feat/demo");
    expect(demo?.issues[0]?.state).toBe("closed");
    expect(demo?.patches[0]?.state).toBe("merged");
    expect(demo?.labels.some((l) => l.name === "priority")).toBe(true);
    expect(demo?.mirror_links[0]?.mode).toBe("two-way");
    expect(demo?.radicle.scope).toBe("followed");
    expect(demo?.radicle.published).toBe(true);
  });

  test("allows anonymous public reads (explore on /) while gating private repos, settings, and admin in live mode", async () => {
    const { fetch } = makeApp("live");
    const anonHome = await fetch(new Request("http://127.0.0.1:4180/"));
    expect(anonHome.status).toBe(200);
    expect(await anonHome.text()).toContain("flex-list");
    expect((await fetch(new Request("http://127.0.0.1:4180/bresilla/warp"))).status).toBe(200);
    expect((await fetch(new Request("http://127.0.0.1:4180/bresilla/private-infra"))).status).toBe(403);
    expect((await fetch(new Request("http://127.0.0.1:4180/bresilla/private-infra/issues"))).status).toBe(403);
    expect((await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).status).toBe(403);
    expect((await fetch(new Request("http://127.0.0.1:4180/-/admin"))).status).toBe(403);

    const adminRes = await fetch(
      new Request("http://127.0.0.1:4180/-/admin", {
        headers: {
          "x-forwarded-preferred-username": "bresilla",
          "x-forwarded-groups": "git_admin",
        },
      }),
    );
    expect(adminRes.status).toBe(200);
  });

  test("supports file tree, syntax highlighting, code search, split diffs, archives, fork, file delete, inline meta edits, and profile updates", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/explore/repos?new=1");

    const treeRoot = await getSession(fetch, "/bresilla/warp?tree=1");
    expect(treeRoot.res.status).toBe(200);
    expect(treeRoot.html).toContain("tree-sidebar");

    const blob = await getSession(fetch, "/bresilla/warp/-/blob/main/src/main.rs");
    expect(blob.html).toContain("tree-sidebar");
    expect(blob.html).toContain("hl-kw");
    expect(blob.html).toContain('id="L1"');

    const mdRendered = await getSession(fetch, "/bresilla/warp/-/blob/main/README.md");
    expect(mdRendered.html).toContain("readme-body prose");
    const mdCode = await getSession(fetch, "/bresilla/warp/-/blob/main/README.md?view=code");
    expect(mdCode.html).toContain("code-table");

    const search = await getSession(fetch, "/bresilla/warp/-/search?q=warp");
    expect(search.res.status).toBe(200);
    expect(search.html).toContain("search-hit");

    const splitPatch = await getSession(fetch, "/bresilla/warp/-/patches/14/files?style=split");
    expect(splitPatch.res.status).toBe(200);
    expect(splitPatch.html).toContain("diff-split");
    expect(splitPatch.html).toContain("hl-kw");

    const tgz = await fetch(new Request("http://127.0.0.1:4180/bresilla/warp/-/archive/main.tar.gz"));
    expect(tgz.status).toBe(200);
    const tgzBytes = new Uint8Array(await tgz.arrayBuffer());
    expect(tgzBytes[0]).toBe(0x1f);
    expect(tgzBytes[1]).toBe(0x8b);

    const zip = await fetch(new Request("http://127.0.0.1:4180/bresilla/warp/-/archive/main.zip"));
    expect(zip.status).toBe(200);
    const zipBytes = new Uint8Array(await zip.arrayBuffer());
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);

    // Fork repo, delete a file inside fork, edit issue & patch metadata, reopen patch, update user profile
    const forkRes = await postForm(fetch, "/bresilla/warp/-/fork", cookie, { csrf: token });
    expect(forkRes.status).toBe(303);
    expect(forkRes.headers.get("location")).toContain("/bresilla/warp-fork");

    const delFileRes = await postForm(fetch, "/bresilla/warp-fork/-/files/delete", cookie, {
      csrf: token,
      path: ".env.lua",
      message: "chore: remove .env.lua",
    });
    expect(delFileRes.status).toBe(303);

    expect(
      (
        await postForm(fetch, "/bresilla/warp/-/issues/12/meta", cookie, {
          csrf: token,
          labels: "bug, edge",
          milestone: "v0.10",
          assignees: "bresilla",
        })
      ).status,
    ).toBe(303);

    expect(
      (
        await postForm(fetch, "/bresilla/warp/-/patches/14/meta", cookie, {
          csrf: token,
          labels: "ssh, security, ready",
        })
      ).status,
    ).toBe(303);
    expect((await postForm(fetch, "/bresilla/warp/-/patches/14/close", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/bresilla/warp/-/patches/14/reopen", cookie, { csrf: token })).status).toBe(303);

    expect(
      (
        await postForm(fetch, "/-/settings/profile", cookie, {
          csrf: token,
          full_name: "Trim Bresilla",
          bio: "Updated bio",
          location: "Zurich",
          website: "https://bresilla.com",
          radicle_did: "did:key:z6MkrLMMsiPWUcNPHcRajuMi9mDfYckSoJyPwwnknocNYPm7",
        })
      ).status,
    ).toBe(303);

    const repoHome = await getSession(fetch, "/bresilla/warp");
    expect(repoHome.html).toContain('class="repo-stats-bar"');
    expect(repoHome.html).toContain('class="side-search"');
    expect(repoHome.html).toContain('class="fi fi-dir"');
    expect(repoHome.html).toContain('class="branch-pop"');
    expect(repoHome.html).toContain('class="goto-file-box"');
    expect(repoHome.html).toContain('class="addfile-pop"');
    const bodyHtml = repoHome.html.split("<body>")[1] ?? repoHome.html;
    const navMatch = /<nav id="site-sections"[^>]*>([\s\S]*?)<\/nav>/.exec(bodyHtml);
    expect(navMatch?.[1]).toContain(">Dashboard</a>");
    expect(navMatch?.[1]).toContain(">Issues</a>");
    expect(navMatch?.[1]).toContain(">Patches</a>");
    expect(navMatch?.[1]).toContain(">Explore</a>");
    expect(navMatch?.[1]).not.toContain(">Orgs</a>");
    expect(navMatch?.[1]).not.toContain(">Profile</a>");
    expect(navMatch?.[1]).not.toContain(">Settings</a>");
    expect(navMatch?.[1]).not.toContain(">Admin</a>");
    expect(repoHome.html).toContain('href="/u/bresilla"');
    expect(repoHome.html).toContain(">Your Profile</span>");
    expect(repoHome.html).toContain('href="/-/settings"');
    expect(repoHome.html).toContain('href="/-/admin"');
    expect(repoHome.html).toContain(">Site Administration</span>");
    expect(repoHome.html).toContain('href="/explore/repos?new=1"');
    expect(repoHome.html).toContain('href="/orgs?new=1"');

    const blobPage = await getSession(fetch, "/bresilla/warp/-/blob/main/src/main.rs");
    expect(blobPage.html).toContain('class="blob-commit-bar"');
    expect(blobPage.html).toContain('class="blob-btn-group"');
    expect(blobPage.html).toContain(">Permalink</a>");

    const compareSpec = await getSession(fetch, "/bresilla/warp/-/compare/main...feat%2Fssh-recording");
    expect(compareSpec.res.status).toBe(200);
    expect(compareSpec.html).toContain('class="branch-pop"');

    const commitsPage = await getSession(fetch, "/bresilla/warp/-/commits/main");
    expect(commitsPage.html).toContain('class="commits-table"');

    const commitDetail = await getSession(fetch, "/bresilla/warp/-/commit/c491da4");
    expect(commitDetail.html).toContain("Browse Source");
    expect(commitDetail.html).toContain("diffstat-bar");

    const pulse = await getSession(fetch, "/bresilla/warp/-/activity");
    expect(pulse.html).toContain("pulse-stats-4");
    expect(pulse.html).toContain("Active Patches");

    const explore = await getSession(fetch, "/explore/repos");
    expect(explore.html).toContain(">Repositories</span>");
    expect(explore.html).toContain(">Organizations</span>");
    expect(explore.html).toContain('class="ns-browser-grid"');
    expect(explore.html).toContain('class="ns-tree-panel ns-tree-side"');
    expect(explore.html).not.toContain('href="/-/mirrors"');

    const profile = await getSession(fetch, "/u/bresilla");
    expect(profile.html).toContain('id="radicle-profile-row"');
    expect(profile.html).toContain('class="profile-copy-row"');
    expect(profile.html).toContain('class="profile-rail"');
    expect(profile.html).toContain('class="ns-tree-panel ns-tree-side"');
    expect(profile.html).toContain('class="ns-path-bar"');
    expect(profile.html).toContain('class="ns-subcard"');
    expect(profile.html).not.toContain("contrib-svg");
    expect(profile.html).toContain("Updated bio");
    expect(profile.html).toContain("Zurich");

    const directOnly = await getSession(fetch, "/bresilla?depth=direct");
    expect(directOnly.res.status).toBe(200);
    expect(directOnly.html).toContain("warp");
    expect(directOnly.html).not.toContain("dotfiles");

    const directProfile = await fetch(new Request("http://git.local/bresilla"));
    expect(directProfile.status).toBe(200);
    const directOrg = await fetch(new Request("http://git.local/nixify"));
    expect(directOrg.status).toBe(200);
    const giteaSettings = await fetch(new Request("http://git.local/user/settings"));
    expect(giteaSettings.status).toBe(200);
    const giteaAdmin = await fetch(new Request("http://git.local/admin"));
    expect(giteaAdmin.status).toBe(200);
    const branchFile = await fetch(new Request("http://git.local/bresilla/oslo/-/src/branch/main/README.md"));
    expect(branchFile.status).toBe(200);
    const branchCommits = await fetch(new Request("http://git.local/bresilla/oslo/-/commits/branch/main"));
    expect(branchCommits.status).toBe(200);
    const rssRes = await fetch(new Request("http://git.local/bresilla/oslo/-/rss"));
    expect(rssRes.status).toBe(200);
    expect(await rssRes.text()).toContain("<rss");

    // Nested folder tree, nested repositories under personal & org namespaces, flattened mirror names, move/rename/delete
    const mkFolder = await postForm(fetch, "/-/folders/create", cookie, { csrf: token, root: "bresilla", name: "infra/nix" });
    expect(mkFolder.status).toBe(303);
    const folderView = await getSession(fetch, "/bresilla/infra/nix");
    expect(folderView.res.status).toBe(200);
    expect(folderView.html).toContain("ns-tree-side");
    expect(folderView.html).toContain("infra");
    expect(folderView.html).toContain("nix");

    const mkNestedRepo = await postForm(fetch, "/-/repos/create", cookie, {
      csrf: token,
      owner: "bresilla",
      folder: "infra/nix",
      name: "dot",
      description: "Nested NixOS dots",
      private: "0",
    });
    expect(mkNestedRepo.status).toBe(303);
    expect(mkNestedRepo.headers.get("location")).toContain("/bresilla/infra/nix/dot");

    const nestedHome = await getSession(fetch, "/bresilla/infra/nix/dot");
    expect(nestedHome.res.status).toBe(200);
    expect(nestedHome.html).toContain("git@ssh-git.bresilla.com:bresilla/infra/nix/dot.git");
    expect(nestedHome.html).toContain('href="/bresilla/infra/nix"');

    const nestedMirrors = await getSession(fetch, "/bresilla/infra/nix/dot/-/settings/mirrors");
    expect(nestedMirrors.res.status).toBe(200);
    expect(nestedMirrors.html).toContain("infra-nix-dot.git");

    const moveRes = await postForm(fetch, "/bresilla/infra/nix/dot/-/settings/move", cookie, {
      csrf: token,
      target_root: "nixify",
      target_folder: "core/dots",
      target_name: "dot-main",
    });
    expect(moveRes.status).toBe(303);
    expect(moveRes.headers.get("location")).toContain("/nixify/core/dots/dot-main");
    expect((await getSession(fetch, "/nixify/core/dots/dot-main")).res.status).toBe(200);
    expect((await getSession(fetch, "/nixify/core/dots")).res.status).toBe(200);

    // Rename and delete empty nested folder
    const rnFolder = await postForm(fetch, "/-/folders/rename", cookie, {
      csrf: token,
      root: "bresilla",
      old_path: "infra/nix",
      new_path: "infra/archive",
    });
    expect(rnFolder.status).toBe(303);
    const delFolder = await postForm(fetch, "/-/folders/delete", cookie, {
      csrf: token,
      root: "bresilla",
      path: "infra/archive",
    });
    expect(delFolder.status).toBe(303);
    expect((await getSession(fetch, "/bresilla/infra/archive")).res.status).toBe(404);
  });
});
