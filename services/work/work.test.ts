import { describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("services/work/work.ts", () => {
  test("runs vault init, seed, auth, projects/plans/tasks, bundles, agent/rule render, search, and webhook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "work-ts-test-"));
    const vault = join(dir, "vault");
    const secrets = join(dir, "secrets.json");
    const seedDir = join(dir, "seed-skills");
    mkdirSync(join(seedDir, "demo-skill"), { recursive: true });
    writeFileSync(join(seedDir, "demo-skill", "SKILL.md"), "---\nname: demo-skill\ndescription: A seeded demo skill\n---\n\n# Demo\n");

    const fullToken = "work_test_full_token_1234567890";
    const readToken = "work_test_read_token_1234567890";
    const fullHash = createHash("sha256").update(fullToken).digest("hex");
    const readHash = createHash("sha256").update(readToken).digest("hex");
    writeFileSync(
      secrets,
      JSON.stringify({
        settings: {},
        next_token_id: 3,
        tokens: [
          { id: 1, name: "full", hash: fullHash, created: "2026-01-01T00:00:00Z", used: "", scope: "full", expires: "", machine: "" },
          { id: 2, name: "ro", hash: readHash, created: "2026-01-01T00:00:00Z", used: "", scope: "read", expires: "", machine: "" },
        ],
      }),
    );

    const port = 19898;
    const base = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      WORK_LISTEN: `127.0.0.1:${port}`,
      WORK_VAULT: vault,
      WORK_SECRETS: secrets,
      WORK_DATABASE: join(dir, "work.db"),
      WORK_WEBHOOK_SECRET: "whsec-test",
    };

    // Exercise CLI `seed` subcommand first.
    const seedRes = Bun.spawnSync(["bun", "/home/bresilla/.dot/services/work/work.ts", "seed", "skill", seedDir], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(seedRes.exitCode).toBe(0);
    expect(seedRes.stdout.toString("utf8")).toContain("skill: 1 imported (demo-skill)");

    const proc = Bun.spawn(["bun", "/home/bresilla/.dot/services/work/work.ts"], { env, stdout: "pipe", stderr: "pipe" });
    try {
      let up = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${base}/healthz`);
          if (r.ok) {
            up = true;
            break;
          }
        } catch {}
        await Bun.sleep(100);
      }
      expect(up).toBe(true);

      const api = (method: string, path: string, body?: unknown, tok = fullToken) =>
        fetch(`${base}${path}`, {
          method,
          headers: {
            ...(tok ? { authorization: `Bearer ${tok}` } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
            "x-work-machine": "test-box",
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });

      // Auth checks: missing token -> 401; read-only token on POST -> 403.
      expect((await api("GET", "/api/projects", undefined, "")).status).toBe(401);
      expect((await api("POST", "/api/projects", { name: "nope" }, readToken)).status).toBe(403);

      // Seeded agent presets + seeded skill.
      const agentsRes = await api("GET", "/api/agents", undefined, readToken);
      expect(agentsRes.status).toBe(200);
      const agents = (await agentsRes.json()) as Array<{ name: string }>;
      expect(agents.map((a) => a.name).sort()).toEqual(["implementer", "planner", "releaser", "reviewer"]);

      const renderRes = await api("GET", "/api/agents/reviewer/render");
      expect(renderRes.status).toBe(200);
      const rendered = (await renderRes.json()) as { targets: Record<string, { path: string; content: string }> };
      expect(rendered.targets.claude!.path).toBe(".claude/agents/reviewer.md");
      expect(rendered.targets.codex!.content).toContain('sandbox_mode = "read-only"');
      expect(rendered.targets.gemini!.path).toBe(".gemini/agents/reviewer.md");
      expect(rendered.targets.opencode!.path).toBe(".config/opencode/agents/reviewer.md");
      expect(rendered.targets.muse!.path).toBe(".config/muse/agents/reviewer.md");

      // Projects, Plans, Tasks (including quick syntax).
      const pCreate = await api("POST", "/api/projects", {
        name: "forge-core",
        namespace: "bresilla",
        description: "Pure git forge",
        agents: ["reviewer"],
        checkout: { machine: "laptop", path: "/home/bresilla/forge-core" },
      });
      expect(pCreate.status).toBe(200);
      const proj = (await pCreate.json()) as { name: string; checkouts: Record<string, { path: string }> };
      expect(proj.checkouts.laptop?.path).toBe("/home/bresilla/forge-core");

      const plCreate = await api("POST", "/api/projects/forge-core/plans", { title: "v1-launch", notes: "Ship without gitea" });
      expect(plCreate.status).toBe(201);
      const plan = (await plCreate.json()) as { number: number };
      expect(plan.number).toBe(1);

      const tCreate = await api("POST", "/api/projects/forge-core/tasks", { quick: "Remove gitea +v1-launch !" });
      expect(tCreate.status).toBe(201);
      const task = (await tCreate.json()) as { number: number; title: string; priority: number; plan: number };
      expect(task.title).toBe("Remove gitea");
      expect(task.priority).toBe(2);
      expect(task.plan).toBe(1);

      const tPatch = await api("PATCH", `/api/projects/forge-core/tasks/${task.number}`, { state: "done" });
      expect(tPatch.status).toBe(200);
      expect(((await tPatch.json()) as { done_at: string }).done_at).not.toBe("");

      // Auto-created project docs & rules + rulesRender with attached agents.
      const docsMeta = await api("GET", "/api/docs/forge-core?meta=1");
      expect(docsMeta.status).toBe(200);
      const docsJson = (await docsMeta.json()) as { files: Array<{ path: string; data?: string }> };
      expect(docsJson.files[0]?.path).toBe("README.md");
      expect(docsJson.files[0]?.data).toBeUndefined();

      const rulesRes = await api("GET", "/api/rules/forge-core/render");
      expect(rulesRes.status).toBe(200);
      const rulesJson = (await rulesRes.json()) as { content: string; write: boolean };
      expect(rulesJson.write).toBe(true);
      expect(rulesJson.content).toContain("## Agents for this project");
      expect(rulesJson.content).toContain("**reviewer**");

      // Search across projects, tasks, plans, and bundle files.
      const searchRes = await api("GET", "/api/search?q=gitea");
      expect(searchRes.status).toBe(200);
      const found = (await searchRes.json()) as { tasks: any[]; plans: any[] };
      expect(found.tasks.length).toBeGreaterThanOrEqual(1);
      expect(found.plans.length).toBeGreaterThanOrEqual(1);

      // Webhook HMAC check.
      const badHook = await fetch(`${base}/webhook/vault`, { method: "POST", body: "{}", headers: { "x-gitea-signature": "bad" } });
      expect(badHook.status).toBe(403);
      const sig = createHmac("sha256", "whsec-test").update("{}").digest("hex");
      const okHook = await fetch(`${base}/webhook/vault`, { method: "POST", body: "{}", headers: { "x-gitea-signature": sig } });
      expect(okHook.status).toBe(200);
    } finally {
      proc.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
