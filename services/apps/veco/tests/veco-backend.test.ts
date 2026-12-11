import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VecoGitBackend } from "../src/veco-backend";

interface RecordedCall {
  method: string;
  path: string;
  user: string | null;
  groups: string | null;
  body: unknown;
}

describe("VecoGitBackend", () => {
  const calls: RecordedCall[] = [];
  let server: ReturnType<typeof Bun.serve>;
  let stateDir: string;
  let backend: VecoGitBackend;

  beforeAll(() => {
    stateDir = mkdtempSync(join(tmpdir(), "veco-backend-test-"));
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname + url.search;
        const bodyText = req.method === "GET" || req.method === "DELETE" ? "" : await req.text();
        let body: unknown = null;
        if (bodyText) {
          try {
            body = JSON.parse(bodyText);
          } catch {
            body = bodyText;
          }
        }
        calls.push({
          method: req.method,
          path,
          user: req.headers.get("x-forwarded-preferred-username"),
          groups: req.headers.get("x-forwarded-groups"),
          body,
        });

        const p = url.pathname;
        if (p === "/api/v1/veco/whoami") {
          return Response.json({ username: req.headers.get("x-forwarded-preferred-username") });
        }
        if (p === "/api/v1/veco/users" && req.method === "GET") {
          return Response.json([
            {
              username: "bresilla",
              display_name: "Bresilla",
              email: "b@bresilla.com",
              is_admin: true,
              did: "did:key:z6MkTest",
              mirror_namespace: "git@github.com:bresilla",
              created_at: "2026-01-01T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/users/bresilla/keys" && req.method === "GET") {
          return Response.json([
            {
              id: "k1",
              fingerprint: "SHA256:abc",
              public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest",
              title: "laptop",
              kind: { kind: "user", username: "bresilla" },
              created_at: "2026-01-01T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/users/bresilla/keys" && req.method === "POST") {
          return Response.json(
            {
              id: "k2",
              fingerprint: "SHA256:def",
              public_key: (body as { key: string }).key,
              title: (body as { title: string }).title,
              kind: { kind: "user", username: "bresilla" },
              created_at: "2026-01-02T00:00:00Z",
            },
            { status: 201 },
          );
        }
        if (p === "/api/v1/veco/tokens" && req.method === "GET") {
          return Response.json([
            {
              id: "t1",
              name: "ci",
              username: "bresilla",
              prefix: "veco_1234",
              scopes: ["write"],
              created_at: "2026-01-01T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/tokens" && req.method === "POST") {
          return Response.json(
            {
              token: "veco_secret_token",
              record: { id: "t2", name: (body as { name: string }).name, username: "bresilla", prefix: "veco_sec", scopes: ["write"], created_at: "2026-01-02T00:00:00Z" },
            },
            { status: 201 },
          );
        }
        if (p === "/api/v1/veco/orgs" && req.method === "GET") {
          return Response.json([
            {
              name: "servworks",
              display_name: "Servworks",
              description: "Infra services",
              visibility: "public",
              members: [{ username: "bresilla", role: "owner" }],
              teams: [],
            },
          ]);
        }
        if (p === "/api/v1/veco/orgs" && req.method === "POST") {
          const b = body as { name: string; display_name: string; description: string };
          return Response.json({ name: b.name, display_name: b.display_name, description: b.description, visibility: "public", members: [{ username: "bresilla", role: "owner" }], teams: [] }, { status: 201 });
        }
        if (p === "/api/v1/veco/repos" && req.method === "GET") {
          return Response.json([
            {
              uuid: "11111111-1111-1111-1111-111111111111",
              path: "servworks/core/veco",
              rid: "rad:zTest123",
              private: false,
              archived: false,
              description: "Unified forge",
              default_branch: "main",
              topics: ["rust", "git"],
              stars: ["bresilla"],
              watchers: [],
              webhooks: [{ id: "w1", url: "https://build.bresilla.com/hook", events: ["push"], active: true }],
              mirrors: [
                {
                  id: "m1",
                  name: "github",
                  remote_url: "git@github.com:servworks/veco.git",
                  direction: "two_way",
                  enabled: true,
                  state: "synced",
                  last_sync_at: "2026-01-02T00:00:00Z",
                  last_error: null,
                },
              ],
              radicle: { published: true, rid: "rad:zTest123", delegates: ["did:key:z6MkTest"], last_sync_at: "2026-01-02T00:00:00Z" },
              updated_at: "2026-01-02T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/repos" && req.method === "POST") {
          const b = body as { path: string; description: string; private: boolean };
          return Response.json(
            {
              uuid: "22222222-2222-2222-2222-222222222222",
              path: b.path,
              private: b.private,
              archived: false,
              description: b.description,
              default_branch: "main",
              topics: [],
              stars: [],
              watchers: [],
              webhooks: [],
              mirrors: [],
              radicle: { published: false, delegates: [] },
              updated_at: "2026-01-02T00:00:00Z",
            },
            { status: 201 },
          );
        }
        if (p === "/api/v1/veco/rad/status") {
          return Response.json({ enabled: true, nid: "z6MkTest", node_online: true, seeds: ["iris.radicle.network:8776"] });
        }
        if (p === "/api/v1/veco/folders" && req.method === "GET") {
          const fp = url.searchParams.get("path");
          if (fp === "servworks") {
            return Response.json([{ name: "core", path: "servworks/core", kind: "folder" }]);
          }
          return Response.json([]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/summary") {
          return Response.json({
            repo: {
              uuid: "11111111-1111-1111-1111-111111111111",
              path: "servworks/core/veco",
              rid: "rad:zTest123",
              private: false,
              archived: false,
              description: "Unified forge",
              default_branch: "main",
              topics: ["rust"],
              stars: ["bresilla"],
              watchers: [],
              webhooks: [],
              mirrors: [],
              radicle: { published: true, rid: "rad:zTest123", delegates: [] },
              updated_at: "2026-01-02T00:00:00Z",
            },
            languages: [{ language: "Rust", bytes: 4200 }],
          });
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/branches") {
          return Response.json([{ name: "main" }, { name: "develop" }]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/tags") {
          return Response.json([{ name: "v0.1.2" }]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/commits") {
          return Response.json([
            { oid: "abcdef1234567890", author_name: "bresilla", authored_at: "2026-01-02T00:00:00Z", subject: "init", message: "init" },
          ]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/tree") {
          return Response.json([{ name: "README.md", path: "README.md", kind: "blob", size: 12 }]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/blob") {
          return Response.json({ path: "README.md", is_binary: false, text: "# veco\n" });
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/issues" && req.method === "GET") {
          return Response.json([
            {
              id: "cob1",
              number: 1,
              title: "First COB",
              description: "Native issue",
              state: "open",
              author: "bresilla",
              labels: ["bug"],
              assignees: [],
              comments: [],
              created_at: "2026-01-02T00:00:00Z",
              updated_at: "2026-01-02T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/issues" && req.method === "POST") {
          const b = body as { title: string; body: string; labels: string[] };
          return Response.json({
            id: "cob2",
            number: 2,
            title: b.title,
            description: b.body,
            state: "open",
            author: "bresilla",
            labels: b.labels,
            assignees: [],
            comments: [],
            created_at: "2026-01-02T00:00:00Z",
            updated_at: "2026-01-02T00:00:00Z",
          });
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/patches" && req.method === "GET") {
          return Response.json([
            {
              id: "pat1",
              number: 1,
              title: "Add feature",
              description: "desc",
              state: "open",
              author: "bresilla",
              base_branch: "main",
              head_branch: "develop",
              labels: [],
              reviews: [{ id: "r1", reviewer: "bresilla", verdict: "accept", summary: "LGTM", created_at: "2026-01-02T00:00:00Z" }],
              comments: [],
              created_at: "2026-01-02T00:00:00Z",
              updated_at: "2026-01-02T00:00:00Z",
            },
          ]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/releases") {
          return Response.json([{ tag: "v0.1.2", title: "v0.1.2", body: "Release notes", author: "bresilla", created_at: "2026-01-02T00:00:00Z", links: [] }]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/wiki") {
          return Response.json([]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/deploy-keys") {
          return Response.json([]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/mirrors/probe") {
          return Response.json({ remote_url: (body as { url: string }).url, reachable: true, latency_ms: 42, ref_count: 5 });
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/mirrors" && req.method === "GET") {
          return Response.json([["servworks/core/veco", { id: "m1", name: "github", remote_url: "git@github.com:servworks/veco.git", direction: "two_way", enabled: true, state: "synced" }]]);
        }
        if (p === "/api/v1/veco/repo/servworks/core/veco/-/archive") {
          return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-type": "application/gzip" } });
        }
        return Response.json({ ok: true });
      },
    });

    backend = new VecoGitBackend({
      baseUrl: `http://127.0.0.1:${server.port}`,
      stateDir,
      adminUser: "bresilla",
      adminGroup: "git_admin",
      domain: "git.bresilla.com",
    });
  });

  afterAll(() => {
    server.stop(true);
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("snapshot loads users, orgs, nested repos, folders, mirrors, and radicle state", async () => {
    const snap = await backend.snapshot();
    expect(snap.users).toHaveLength(1);
    expect(snap.users[0]!.ssh_keys).toHaveLength(1);
    expect(snap.users[0]!.tokens).toHaveLength(1);
    expect(snap.orgs).toHaveLength(1);
    expect(snap.orgs[0]!.teams[0]!.permission).toBe("admin");
    expect(snap.repos).toHaveLength(1);
    expect(snap.repos[0]!.owner).toBe("servworks/core");
    expect(snap.repos[0]!.name).toBe("veco");
    expect(snap.repos[0]!.mirror_links[0]!.mode).toBe("two-way");
    expect(snap.repos[0]!.mirror_links[0]!.status).toBe("ok");
    expect(snap.repos[0]!.radicle.published).toBe(true);
    expect(snap.repos[0]!.radicle.seeds).toContain("iris.radicle.network:8776");
    expect(snap.folders?.some((f) => f.full_path === "servworks/core")).toBe(true);
  });

  test("hydrateRepo fetches summary, files, branches, COBs, and releases", async () => {
    const snap = await backend.snapshot();
    const full = await backend.hydrateRepo(snap.repos[0]!);
    expect(full.languages.Rust).toBe(4200);
    expect(full.branches).toEqual(["main", "develop"]);
    expect(full.tags).toEqual(["v0.1.2"]);
    expect(full.files).toHaveLength(1);
    expect(full.files[0]!.content).toBe("# veco\n");
    expect(full.issues).toHaveLength(1);
    expect(full.issues[0]!.radicle_id).toBe("cob1");
    expect(full.patches).toHaveLength(1);
    expect(full.patches[0]!.reviews[0]!.verdict).toBe("approved");
    expect(full.releases[0]!.tag_name).toBe("v0.1.2");
  });

  test("mutations forward actor and admin group headers accurately", async () => {
    calls.length = 0;
    const created = await backend.createRepo("servworks", "new-tool", "desc", true, "bresilla");
    expect(created.owner).toBe("servworks");
    expect(created.name).toBe("new-tool");
    expect(calls[0]!.user).toBe("bresilla");
    expect(calls[0]!.groups).toBe("git_admin");

    const issue = await backend.createIssue("servworks/core", "veco", "Bug", "Body", ["bug"], null, "bresilla");
    expect(issue.number).toBe(2);

    const probe = await backend.probeMirror("servworks/core", "veco", "git@github.com:servworks/veco.git");
    expect(probe.kind).toBe("ok");
    expect(probe.reason).toContain("5 refs");

    const tok = await backend.createAccessToken("bresilla", "cli", ["write"]);
    expect(tok.token).toBe("veco_secret_token");

    await backend.trustMirrorHostkey("example.com", "ssh-ed25519", "AAAAC3TestKey");
    expect(readFileSync(join(stateDir, "mirror", "known_hosts"), "utf8")).toContain("example.com ssh-ed25519 AAAAC3TestKey");
  });

  test("archiveRepo streams bytes from veco archive endpoint", async () => {
    const stream = backend.archiveRepo("servworks/core", "veco", "main", "tar.gz", "veco-main");
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    expect(Array.from(buf)).toEqual([1, 2, 3, 4]);
  });
});
