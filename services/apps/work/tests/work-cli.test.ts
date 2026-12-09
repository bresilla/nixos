import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { WorkCliBackend } from "../src/backend";

function makeMockWork() {
  const dir = mkdtempSync(join(tmpdir(), "work-cli-mock-"));
  const bin = join(dir, "work");
  const logFile = join(dir, "calls.log");
  const envFile = join(dir, "env.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(logFile)}
echo "SERVER=$WORK_SERVER HAS_TOKEN=$([ -n "$WORK_TOKEN" ] && echo yes || echo no)" >> ${JSON.stringify(envFile)}
case "$1 $2" in
  "server status")
    printf '◆ work.bresilla.com  logged in\n  server        https://work.bresilla.com\n  projects      1\n  tasks         1 open · 0 doing\n  templates     19\n  skills        6\n  this machine  tron\n'
    ;;
  "skill install"|"skill update")
    echo "ok"
    ;;
  *)
    echo "unexpected: $*" >&2
    exit 2
    ;;
esac
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { dir, bin, logFile, envFile };
}

describe("apps/work WorkCliBackend", () => {
  test("uses work server API and work CLI with env-scoped credentials and secrets file", async () => {
    const mock = makeMockWork();
    const secretsFile = join(mock.dir, "secrets.json");
    const apiLog: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (req.headers.get("authorization") !== "Bearer secret-work-token-value") {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        apiLog.push(`${req.method} ${u.pathname}${u.search}`);
        if (req.method === "GET" && u.pathname === "/api/projects") {
          return Response.json([
            { name: "nixos", description: "NixOS fleet", tags: ["nix"], gitea: "bresilla/nixos", version: "26.05", build: "succeeded", todo: 1, doing: 0 },
          ]);
        }
        if (req.method === "GET" && u.pathname === "/api/projects/nixos/tasks") {
          return Response.json([{ number: 1, project: "nixos", title: "Test", state: "todo", priority: 1 }]);
        }
        if (req.method === "POST" && u.pathname === "/api/projects/nixos/tasks") {
          return Response.json({ number: 2, project: "nixos", title: "Added", state: "todo", priority: 2 }, { status: 201 });
        }
        if (req.method === "PATCH" && u.pathname === "/api/projects/nixos/tasks/1") {
          return Response.json({ number: 1, project: "nixos", title: "Updated", state: "done", priority: 1 });
        }
        if (req.method === "PATCH" && u.pathname === "/api/projects/nixos/plans/1") {
          return Response.json({ number: 1, project: "nixos", title: "Closed plan", state: "closed" });
        }
        if (req.method === "GET" && u.pathname === "/api/docs/nixos") {
          return Response.json({
            name: "nixos",
            updated: "2026-12-08T00:00:00Z",
            files: [{ path: "README.md", mode: 0o644, size: 9, data: Buffer.from("# README\n").toString("base64") }],
          });
        }
        if (req.method === "GET" && u.pathname === "/api/search") {
          return Response.json({
            projects: [{ name: "nixos", namespace: "bresilla", description: "NixOS fleet" }],
            tasks: [],
            plans: [],
            files: [{ kind: "template", name: "c", path: "template.lua", snippet: "C starter" }],
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
    try {
      const backend = new WorkCliBackend({
        bin: mock.bin,
        serverUrl: `http://127.0.0.1:${server.port}`,
        token: "secret-work-token-value",
        secretsFile,
      });

      const projects = await backend.listProjects();
      expect(projects[0].name).toBe("nixos");

      const tasks = await backend.listTasks({ project: "nixos" });
      expect(tasks[0].number).toBe(1);

      const added = await backend.addTask("nixos", "Added !high");
      expect(added.number).toBe(2);

      await backend.saveTask("nixos", 1, { state: "done", title: "Updated" });
      await backend.savePlan("nixos", 1, { state: "closed", title: "Closed plan" });
      await backend.importSkillFromGit("https://git.bresilla.com/bresilla/s", "main", "skills/a", "a");
      await backend.refreshSkill("a");

      const doc = await backend.getBundleFile("doc", "nixos", "README.md");
      expect(new TextDecoder().decode(doc!.data)).toBe("# README\n");
      expect(await backend.getBundleFile("doc", "nixos", "missing.md")).toBeNull();

      const hits = await backend.search("nix");
      expect(hits.length).toBe(2);
      expect(hits[1].href).toBe("/templates/c/f/template.lua");

      const minted = await backend.createToken("laptop", "full", 30);
      expect(minted.startsWith("work_")).toBe(true);
      const tokens = await backend.listTokens();
      expect(tokens.length).toBe(1);
      expect(tokens[0].name).toBe("laptop");
      await backend.revokeToken(tokens[0].id);
      expect((await backend.listTokens()).length).toBe(0);

      const status = await backend.serverStatus();
      expect(status.templates).toBe(19);
      expect(status.loggedIn).toBe(true);

      const calls = readFileSync(mock.logFile, "utf8");
      expect(calls).not.toContain("secret-work-token-value");
      expect(calls).toContain("skill install --all --no-pull --ref main --path skills/a --name a -- https://git.bresilla.com/bresilla/s");
      expect(calls).toContain("skill update --no-pull -- a");
      const envLog = readFileSync(mock.envFile, "utf8");
      expect(envLog).toContain(`SERVER=http://127.0.0.1:${server.port} HAS_TOKEN=yes`);
      expect(apiLog).toContain("GET /api/projects?summary=1");
      expect(apiLog).toContain("PATCH /api/projects/nixos/tasks/1");

      await expect(backend.importSkillFromGit("--upload-pack=sh", "", "", "")).rejects.toThrow(CliError);
      await expect(backend.importSkillFromGit("http://example.com/repo", "", "", "")).rejects.toThrow(CliError);
      await expect(backend.importSkillFromGit("https://git.bresilla.com/bresilla/s", "-bad", "", "")).rejects.toThrow(CliError);
      await expect(backend.importSkillFromGit("https://git.bresilla.com/bresilla/s", "a..b", "", "")).rejects.toThrow(CliError);
      await expect(backend.importSkillFromGit("https://git.bresilla.com/bresilla/s", "", "../etc", "")).rejects.toThrow(CliError);
      await expect(backend.importSkillFromGit("https://git.bresilla.com/bresilla/s", "", "", "-bad")).rejects.toThrow(CliError);
      await expect(backend.refreshSkill("-bad")).rejects.toThrow(CliError);
    } finally {
      server.stop(true);
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });
});
