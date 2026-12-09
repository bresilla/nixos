import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { loadSiteUi } from "../../../lib";
import { MurosHttpBackend, normalizeStatus, parseRunShow } from "../src/backend";
import { renderBuildPage, stateOf } from "../src/views";

describe("apps/build MurosHttpBackend", () => {
  test("uses murosd loopback REST API with trusted-proxy admin sessions, CSRF, and log streaming", async () => {
    const dir = mkdtempSync(join(tmpdir(), "muros-http-test-"));
    const calls: { method: string; path: string; csrf: string | null; user: string | null; body: string }[] = [];
    let loggedOut = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        const body = await req.text();
        calls.push({
          method: req.method,
          path: u.pathname + u.search,
          csrf: req.headers.get("x-csrf-token"),
          user: req.headers.get("x-forwarded-preferred-username"),
          body,
        });

        if (u.pathname === "/auth/me") {
          return new Response(JSON.stringify({ admin: true, csrf: "csrf-123" }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "set-cookie": "muros_session=abc; Path=/; HttpOnly",
            },
          });
        }
        if (u.pathname === "/auth/logout") {
          loggedOut++;
          return new Response("", { status: 200 });
        }
        if (u.pathname === "/health") {
          return Response.json({ status: "ok", version: "0.1.2" });
        }
        if (u.pathname === "/api/v1/repos" && req.method === "GET") {
          return Response.json([
            { id: "r1", owner: "bresilla", name: "eva", url: "https://git.bresilla.com/bresilla/eva", default_branch: "main", enabled: true, poll_interval: 60, created_at: 1795220149983 },
          ]);
        }
        if (u.pathname === "/api/v1/repos" && req.method === "POST") {
          return Response.json({ id: "r2" });
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/runs") {
          return Response.json([
            { id: "run-1", repo_id: "r1", branch: "main", commit: "abcdef1234", status: "succeeded", created_at: 1796205421971, started_at: 1796205422217, finished_at: 1796205468564, config: {} },
          ]);
        }
        if (u.pathname === "/api/v1/runs/run-1") {
          return Response.json({ id: "run-1", repo_id: "r1", branch: "main", commit: "abcdef1234", status: "succeeded", created_at: 1796205421971, config: {} });
        }
        if (u.pathname === "/api/v1/runs/run-1/jobs") {
          return Response.json([
            { id: "job-1", run_id: "run-1", attr: "release::x86_64-linux.eva", system: "x86_64-linux", status: "succeeded", builder: "tron", outputs: [], publications: [], warnings: [] },
          ]);
        }
        if (u.pathname === "/api/v1/jobs/job-1/log") {
          return new Response("line 1\nline 2\n", { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (u.pathname === "/api/v1/runs/run-1/log") {
          return new Response("eval ok\n", { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/settings" && req.method === "GET") {
          return Response.json({ default_branch: "main", source: "defaults", config: {} });
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/settings" && req.method === "PUT") {
          return Response.json({ ok: true });
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/caches" && req.method === "GET") {
          return Response.json(["bresilla"]);
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/caches" && (req.method === "PUT" || req.method === "DELETE")) {
          return Response.json({ ok: true });
        }
        if (u.pathname === "/api/v1/repos/bresilla/eva/trigger") {
          return Response.json({ run_id: "run-2", action: "started" });
        }
        if (u.pathname === "/api/v1/builders" && req.method === "GET") {
          return Response.json([
            { id: "b1", name: "tron", address: "10.20.3.8", user: "muros-worker", jobs: 24, speed: 4, features: ["kvm"], systems: ["x86_64-linux"], enabled: true, host_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTKEYDATA1234567890" },
          ]);
        }
        if (u.pathname === "/api/v1/systems") {
          return Response.json([{ id: "s1", system: "x86_64-linux", builder_name: "tron" }]);
        }
        if (u.pathname === "/api/v1/builders/tron/capabilities") {
          return Response.json([{ system: "x86_64-linux", status: "ready", ready: true, current: true, error: null }]);
        }
        if (u.pathname === "/api/v1/builders" && req.method === "POST") {
          return Response.json({ ok: true });
        }
        if (u.pathname === "/api/v1/builders/tron/inspect") {
          return Response.json({ profile: { package_system: "x86_64-linux" } });
        }
        if (u.pathname === "/api/v1/builders/tron/probe") {
          return Response.json({ ok: true });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const fakeKeyscan = join(dir, "ssh-keyscan");
    writeFileSync(fakeKeyscan, "#!/bin/sh\necho '10.20.3.8 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTKEYDATA1234567890'\n", "utf8");
    chmodSync(fakeKeyscan, 0o755);

    const secretsDir = join(dir, "secrets");
    try {
      const backend = new MurosHttpBackend({
        apiUrl: `http://127.0.0.1:${server.port}`,
        origin: "https://build.bresilla.com",
        secretsDir,
        sshKeyscanBin: fakeKeyscan,
      }).withActor!("bresilla");

      expect((await backend.health()).version).toBe("0.1.2");
      const repos = await backend.listRepos();
      expect(repos[0].fullName).toBe("bresilla/eva");
      const runs = await backend.listRuns();
      expect(runs[0].id).toBe("run-1");
      const detail = await backend.showRun("run-1");
      expect(detail.jobs[0].attr).toBe("release::x86_64-linux.eva");
      expect(await backend.readJobLog("job-1")).toContain("line 2");
      const evalText = await new Response(backend.streamEvalLog("run-1")).text();
      expect(evalText).toBe("eval ok\n");

      const settings = await backend.getRepoSettings("bresilla/eva");
      expect(settings.defaultBranch).toBe("main");
      await backend.saveRepoSettings("bresilla/eva", settings.config);
      expect(await backend.getRepoCaches("bresilla/eva")).toEqual(["bresilla"]);
      await backend.setRepoCaches("bresilla/eva", ["bresilla", "packages"]);
      await backend.setRepoCaches("bresilla/eva", []);
      expect((await backend.triggerRepo("bresilla/eva")).runId).toBe("run-2");

      const builders = await backend.loadBuilders();
      expect(builders.capabilities.tron["x86_64-linux"].ready).toBe(true);
      expect(await backend.fetchHostKey("tron")).toContain("ssh-ed25519");
      expect((await backend.inspectBuilder("tron")).packageSystem).toBe("x86_64-linux");
      await backend.probeBuilder("tron", "riscv64-linux", "x86_64-linux");

      expect(backend.saveSecrets({ "attic-token": "tok-1" })).toBe(1);
      expect(readFileSync(join(secretsDir, "attic-token"), "utf8")).toBe("tok-1");
      expect(backend.listSecrets().find((s) => s.name === "attic-token")?.saved).toBe(true);

      const adminCalls = calls.filter((c) => c.path.includes("/settings") || c.path.includes("/trigger"));
      expect(adminCalls.every((c) => c.csrf === "csrf-123" && c.user === "bresilla")).toBe(true);
      expect(loggedOut).toBeGreaterThan(0);

      expect(() => backend.saveSecrets({ "../evil": "nope" })).toThrow(CliError);

      const noActorBackend = new MurosHttpBackend({
        apiUrl: `http://127.0.0.1:${server.port}`,
        origin: "https://build.bresilla.com",
      });
      try {
        await noActorBackend.triggerRepo("bresilla/eva");
        throw new Error("expected 403 without actor");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(403);
      }
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("caps log stream bytes and aborts upstream fetch on cancel", async () => {
    let upstreamCancelled = false;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/api/v1/jobs/big-job/log") {
          return new Response("x".repeat(500), { status: 200, headers: { "content-type": "text/plain" } });
        }
        if (u.pathname === "/api/v1/jobs/hang-job/log") {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first-chunk\n"));
            },
            cancel() {
              upstreamCancelled = true;
            },
          });
          req.signal.addEventListener("abort", () => {
            upstreamCancelled = true;
          });
          return new Response(stream, { status: 200, headers: { "content-type": "text/plain" } });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const backend = new MurosHttpBackend({
        apiUrl: `http://127.0.0.1:${server.port}`,
        origin: "https://build.bresilla.com",
        streamMaxBytes: 128,
        streamTimeoutMs: 5_000,
      });

      const capped = await new Response(backend.streamJobLog("big-job")).text();
      expect(capped.length).toBe(128);

      const reader = backend.streamJobLog("hang-job").getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain("first-chunk");
      await reader.cancel();
      await new Promise((r) => setTimeout(r, 50));
      expect(upstreamCancelled).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("normalizes building/publishing statuses as active warn state instead of failed", () => {
    expect(normalizeStatus("building")).toBe("building");
    expect(stateOf("building")).toBe("warn");
    expect(normalizeStatus("publishing")).toBe("publishing");
    expect(normalizeStatus("uploading")).toBe("publishing");
    expect(normalizeStatus("pending")).toBe("queued");
    expect(normalizeStatus("canceled")).toBe("cancelled");
    expect(normalizeStatus("future_unknown")).toBe("skipped");
    expect(stateOf("skipped")).toBe("none");

    const detail = parseRunShow({
      run: { id: "run-b", repo_id: "r1", repo: "termworks/term", branch: "main", commit: "4624994", status: "building", created_at: 1796592145280 },
      jobs: [
        {
          id: "job-b",
          run_id: "run-b",
          attr: "packages.x86_64-linux.term",
          system: "x86_64-linux",
          status: "building",
          publications: [{ id: "p1", target_cache: "bresilla", pin_name: null, status: "queued", attempts: 0, last_error: "operation timed out" }],
        },
      ],
    });
    expect(detail.status).toBe("building");
    expect(detail.jobs[0].status).toBe("building");
    if (process.env.SITE_UI) {
      const html = renderBuildPage(loadSiteUi(process.env.SITE_UI), "pull_based", "termworks", "term", detail, {
        user: "bresilla",
        isAdmin: true,
        here: "/-/repo/pull_based/termworks/term/run-b",
      });
      expect(html).toContain(">building<");
      expect(html).not.toContain(">failed<");
      expect(html).toContain("publish queued");
      expect(html).toContain("operation timed out");
    }
  });
});
