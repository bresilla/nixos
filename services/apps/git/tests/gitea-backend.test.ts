import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GiteaServerBackend } from "../src/gitea-backend";

const tmpRoots: string[] = [];

afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

function createGiteaTestDb(dbPath: string): void {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE user (
      id INTEGER PRIMARY KEY,
      lower_name TEXT, name TEXT, full_name TEXT, email TEXT,
      type INTEGER DEFAULT 0, is_admin INTEGER DEFAULT 0,
      description TEXT DEFAULT '', location TEXT DEFAULT '', website TEXT DEFAULT '',
      visibility INTEGER DEFAULT 0, created_unix INTEGER DEFAULT 1700000000
    );
    CREATE TABLE repository (
      id INTEGER PRIMARY KEY,
      owner_id INTEGER, owner_name TEXT, lower_name TEXT, name TEXT,
      description TEXT DEFAULT '', website TEXT DEFAULT '', default_branch TEXT DEFAULT 'main',
      is_private INTEGER DEFAULT 0, is_empty INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0,
      is_fork INTEGER DEFAULT 0, fork_id INTEGER DEFAULT 0, is_mirror INTEGER DEFAULT 0,
      num_stars INTEGER DEFAULT 0, num_watches INTEGER DEFAULT 1, num_forks INTEGER DEFAULT 0,
      num_issues INTEGER DEFAULT 0, num_pulls INTEGER DEFAULT 0,
      topics TEXT DEFAULT '[]', created_unix INTEGER DEFAULT 1700000000, updated_unix INTEGER DEFAULT 1700000100
    );
    CREATE TABLE language_stat (repo_id INTEGER, language TEXT, size INTEGER);
    CREATE TABLE label (id INTEGER PRIMARY KEY, repo_id INTEGER, name TEXT, color TEXT, description TEXT);
    CREATE TABLE milestone (id INTEGER PRIMARY KEY, repo_id INTEGER, name TEXT, is_closed INTEGER DEFAULT 0, deadline_unix INTEGER DEFAULT 0, num_issues INTEGER DEFAULT 0, num_closed_issues INTEGER DEFAULT 0);
    CREATE TABLE issue (id INTEGER PRIMARY KEY, repo_id INTEGER, "index" INTEGER, poster_id INTEGER, original_author TEXT DEFAULT '', name TEXT, content TEXT, is_pull INTEGER DEFAULT 0, is_closed INTEGER DEFAULT 0, milestone_id INTEGER DEFAULT 0, created_unix INTEGER DEFAULT 1700000000, updated_unix INTEGER DEFAULT 1700000050);
    CREATE TABLE issue_label (issue_id INTEGER, label_id INTEGER);
    CREATE TABLE issue_assignees (issue_id INTEGER, assignee_id INTEGER);
    CREATE TABLE comment (id INTEGER PRIMARY KEY, type INTEGER DEFAULT 0, poster_id INTEGER, original_author TEXT DEFAULT '', issue_id INTEGER, content TEXT, created_unix INTEGER DEFAULT 1700000060);
    CREATE TABLE pull_request (id INTEGER PRIMARY KEY, issue_id INTEGER, head_branch TEXT, base_branch TEXT, has_merged INTEGER DEFAULT 0, status INTEGER DEFAULT 0, merged_unix INTEGER DEFAULT 0, merge_base TEXT DEFAULT '');
    CREATE TABLE review (id INTEGER PRIMARY KEY, type INTEGER, reviewer_id INTEGER, original_author TEXT DEFAULT '', issue_id INTEGER, content TEXT, created_unix INTEGER DEFAULT 1700000070, updated_unix INTEGER DEFAULT 1700000070);
    CREATE TABLE "release" (id INTEGER PRIMARY KEY, repo_id INTEGER, publisher_id INTEGER DEFAULT 1, tag_name TEXT, title TEXT, note TEXT, is_draft INTEGER DEFAULT 0, is_prerelease INTEGER DEFAULT 0, is_tag INTEGER DEFAULT 0, created_unix INTEGER DEFAULT 1700000080);
    CREATE TABLE public_key (id INTEGER PRIMARY KEY, owner_id INTEGER, name TEXT, fingerprint TEXT, content TEXT, type INTEGER DEFAULT 1, created_unix INTEGER DEFAULT 1700000000);
    CREATE TABLE deploy_key (id INTEGER PRIMARY KEY, key_id INTEGER, repo_id INTEGER, name TEXT, fingerprint TEXT DEFAULT '', mode INTEGER DEFAULT 1, created_unix INTEGER DEFAULT 1700000000);
    CREATE TABLE gpg_key (id INTEGER PRIMARY KEY, owner_id INTEGER, key_id TEXT, primary_key_id TEXT, emails TEXT DEFAULT '', expired_unix INTEGER DEFAULT 0, created_unix INTEGER DEFAULT 1700000000);
    CREATE TABLE access_token (id INTEGER PRIMARY KEY, uid INTEGER, name TEXT, token_last_eight TEXT DEFAULT '', scope TEXT DEFAULT '', created_unix INTEGER DEFAULT 1700000000, updated_unix INTEGER DEFAULT 1700000000);
    CREATE TABLE collaboration (id INTEGER PRIMARY KEY, repo_id INTEGER, user_id INTEGER, mode INTEGER DEFAULT 2);
    CREATE TABLE protected_branch (id INTEGER PRIMARY KEY, repo_id INTEGER, branch_name TEXT, can_force_push INTEGER DEFAULT 0, required_approvals INTEGER DEFAULT 0, enable_status_check INTEGER DEFAULT 0);
    CREATE TABLE webhook (id INTEGER PRIMARY KEY, repo_id INTEGER, url TEXT, events TEXT DEFAULT '{}', is_active INTEGER DEFAULT 1, last_status INTEGER DEFAULT 0);
    CREATE TABLE org_user (id INTEGER PRIMARY KEY, uid INTEGER, org_id INTEGER, is_public INTEGER DEFAULT 1);
    CREATE TABLE team (id INTEGER PRIMARY KEY, org_id INTEGER, lower_name TEXT, name TEXT, authorize INTEGER DEFAULT 2);
    CREATE TABLE team_user (id INTEGER PRIMARY KEY, org_id INTEGER, team_id INTEGER, uid INTEGER);
    CREATE TABLE action (id INTEGER PRIMARY KEY, user_id INTEGER, op_type INTEGER, act_user_id INTEGER, repo_id INTEGER, ref_name TEXT DEFAULT '', content TEXT DEFAULT '', is_deleted INTEGER DEFAULT 0, is_private INTEGER DEFAULT 0, created_unix INTEGER DEFAULT 1700000090);

    INSERT INTO user (id, lower_name, name, full_name, email, type, is_admin) VALUES
      (1, 'bresilla', 'bresilla', 'Trim Bresilla', 'trim@bresilla.com', 0, 1),
      (2, 'nix', 'nix', 'Nix Org', '', 1, 0);
    INSERT INTO org_user (id, uid, org_id) VALUES (1, 1, 2);
    INSERT INTO team (id, org_id, lower_name, name, authorize) VALUES (1, 2, 'owners', 'Owners', 4);
    INSERT INTO team_user (id, org_id, team_id, uid) VALUES (1, 2, 1, 1);

    INSERT INTO repository (id, owner_id, owner_name, lower_name, name, description, default_branch, is_private, num_stars, topics) VALUES
      (10, 2, 'nix', 'attic', 'attic', 'Nix binary cache', 'main', 0, 5, '["nix","cache"]'),
      (11, 1, 'bresilla', 'secret-ops', 'secret-ops', 'Private ops', 'main', 1, 0, '[]');
    INSERT INTO language_stat VALUES (10, 'Rust', 4000), (10, 'Nix', 1000);
    INSERT INTO issue (id, repo_id, "index", poster_id, name, content, is_pull, is_closed) VALUES
      (100, 10, 1, 1, 'Cache pruning', 'Check LRU eviction', 0, 0);
    INSERT INTO public_key (id, owner_id, name, fingerprint, content, type) VALUES
      (1, 1, 'yubikey', 'SHA256:abc', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA test', 1);
    INSERT INTO webhook (id, repo_id, url, events, is_active) VALUES
      (1, 10, 'https://build.bresilla.com/hook', '{"push_only":true}', 1);
  `);
  db.close();
}

function initBareRepo(gitBin: string, barePath: string, files: Record<string, string>): void {
  const work = mkdtempSync(join(tmpdir(), "git-work-"));
  tmpRoots.push(work);
  mkdirSync(barePath, { recursive: true });
  Bun.spawnSync([gitBin, "init", "--bare", "--initial-branch=main", barePath]);
  Bun.spawnSync([gitBin, "init", "--initial-branch=main", work]);
  for (const [rel, body] of Object.entries(files)) {
    writeFileSync(join(work, rel), body);
  }
  Bun.spawnSync([gitBin, "-C", work, "add", "."]);
  Bun.spawnSync([
    gitBin,
    "-C",
    work,
    "-c",
    "user.name=Trim",
    "-c",
    "user.email=trim@bresilla.com",
    "commit",
    "-m",
    "initial commit",
  ]);
  Bun.spawnSync([gitBin, "-C", work, "remote", "add", "origin", barePath]);
  Bun.spawnSync([gitBin, "-C", work, "push", "origin", "main"]);
}

describe("apps/git GiteaServerBackend", () => {
  test("reads gitea.db, enforces is_private, hydrates bare repo on demand, integrates mirror/radicle state and loopback API", async () => {
    const gitBin = Bun.which("git") ?? "/run/current-system/sw/bin/git";
    const root = mkdtempSync(join(tmpdir(), "gitea-backend-test-"));
    tmpRoots.push(root);

    const dbPath = join(root, "gitea.db");
    const reposDir = join(root, "repositories");
    const mirrorConfigDir = join(root, "git-mirror-config");
    const mirrorStateDir = join(root, "git-mirror");
    const radicleSyncDir = join(root, "radicle-sync");
    const tokenFile = join(root, "token");
    writeFileSync(tokenFile, "test-admin-token\n");

    createGiteaTestDb(dbPath);
    initBareRepo(gitBin, join(reposDir, "nix", "attic.git"), { "README.md": "# Attic\n" });

    mkdirSync(join(mirrorConfigDir, "links"), { recursive: true });
    mkdirSync(join(mirrorConfigDir, "owners"), { recursive: true });
    mkdirSync(join(mirrorStateDir, "public", "nix"), { recursive: true });
    mkdirSync(join(radicleSyncDir, "public", "nix"), { recursive: true });
    mkdirSync(join(radicleSyncDir, "settings"), { recursive: true });

    writeFileSync(
      join(mirrorConfigDir, "links", "10.json"),
      JSON.stringify({ links: [{ url: "git@github.com:nix/attic.git", mode: "push" }] }),
    );
    writeFileSync(
      join(mirrorStateDir, "public", "nix", "attic.json"),
      JSON.stringify({ mirrors: [{ url: "git@github.com:nix/attic.git", health: "ok", pushed_at: "2026-12-09T00:00:00Z" }] }),
    );
    writeFileSync(
      join(radicleSyncDir, "public", "nix", "attic.json"),
      JSON.stringify({ rid: "rad:z3gqcJUoA1n9HaHKufZs5FCSGgv5", seeds: [{ alias: "iris", host: "iris.radicle.network" }] }),
    );

    const apiCalls: Array<{ method: string; path: string; sudo: string | null; auth: string | null; body: unknown }> = [];
    const mockApi = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        const raw = await req.text();
        apiCalls.push({
          method: req.method,
          path: u.pathname,
          sudo: req.headers.get("sudo"),
          auth: req.headers.get("authorization"),
          body: raw ? JSON.parse(raw) : null,
        });
        if (req.method === "GET" && u.pathname.endsWith("/labels")) {
          return new Response(JSON.stringify([{ id: 7, name: "nix" }]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ id: 200, number: 2 }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      },
    });

    try {
      const backend = new GiteaServerBackend({
        dbPath,
        reposDir,
        apiUrl: `http://127.0.0.1:${mockApi.port}`,
        tokenFile,
        gitBin,
        mirrorConfigDir,
        mirrorStateDir,
        radicleSyncDir,
      });

      const snap = await backend.snapshot();
      expect(snap.users.map((u) => u.username)).toEqual(["bresilla"]);
      expect(snap.orgs.map((o) => o.name)).toEqual(["nix"]);
      const attic = snap.repos.find((r) => r.owner === "nix" && r.name === "attic");
      const secret = snap.repos.find((r) => r.owner === "bresilla" && r.name === "secret-ops");
      expect(attic?.private).toBe(false);
      expect(secret?.private).toBe(true);
      expect(attic?.files).toEqual([]);
      expect(attic?.mirror_links[0]?.url).toBe("git@github.com:nix/attic.git");
      expect(attic?.radicle.rid).toBe("rad:z3gqcJUoA1n9HaHKufZs5FCSGgv5");
      expect(attic?.issues[0]?.title).toBe("Cache pruning");

      const hydrated = await backend.hydrateRepo(attic!);
      expect(hydrated.files.map((f) => f.path)).toEqual(["README.md"]);
      expect(hydrated.commits.length).toBe(1);

      await backend.updateRadicleSettings("nix", "attic", true, "followed");
      const savedRad = JSON.parse(readFileSync(join(radicleSyncDir, "settings", "10.json"), "utf8"));
      expect(savedRad).toEqual({ publish: true, scope: "followed" });

      await backend.createIssue("nix", "attic", "Add metrics", "Expose counters", ["nix"], null, "bresilla");
      const postCall = apiCalls.find((c) => c.method === "POST");
      expect(postCall).toMatchObject({
        method: "POST",
        path: "/api/v1/repos/nix/attic/issues",
        sudo: "bresilla",
        auth: "token test-admin-token",
      });
    } finally {
      mockApi.stop(true);
    }
  });
});
