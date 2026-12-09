import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../../../lib";
import { MurosCliBackend } from "../src/backend";

function makeMockMuros() {
  const dir = mkdtempSync(join(tmpdir(), "build-muros-mock-"));
  const bin = join(dir, "muros");
  const logFile = join(dir, "calls.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(logFile)}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --config|--server) shift 2 ;;
    *) break ;;
  esac
done
case "$1 $2" in
  "repo list")
    printf '[{"id":"r1","owner":"termworks","name":"work","url":"https://git.bresilla.com/termworks/work","default_branch":"main","enabled":true,"poll_interval":60,"created_at":1796200943973}]'
    ;;
  "repo add"|"repo remove"|"repo enable"|"repo disable")
    printf '{"ok":true}'
    ;;
  "repo run")
    printf '{"run_id":"run-new","action":"started"}'
    ;;
  "repo caches")
    printf '{"caches":["bresilla","packages"]}'
    ;;
  "repo settings")
    for a in "$@"; do
      if [ "$a" = "--set" ]; then
        cat >/dev/null
      fi
    done
    printf '{"default_branch":"main","source":"ui","decision":"Saved","error":null,"config":{"flake_dir":".","attribute":"checks","lock_file":"flake.lock","trigger":{"mode":"push","manual":true,"branches":["main"]},"cache":{"default":"packages","pin":true,"pin_name":"{name}-{system}"}},"effective":{}}'
    ;;
  "run list")
    printf '[{"id":"run-1","repo_id":"r1","branch":"main","commit":"02acf2e4","status":"succeeded","created_at":1796592145280,"started_at":1796592145381,"finished_at":1796592399700,"trigger":{"kind":"tag","manual":false,"tag":"v0.12.1","source":".muros.lua"}}]'
    ;;
  "run show")
    shift 2
    [ "$1" = "--" ] && shift
    if [ "$1" = "missing" ]; then
      echo 'error: server returned 404 Not Found' >&2
      exit 1
    fi
    if [ "$1" = "run-active" ]; then
      printf '{"run":{"id":"run-active","repo_id":"r1","branch":"main","commit":"02acf2e4","status":"running","created_at":1796592145280},"jobs":[]}'
      exit 0
    fi
    printf '{"run":{"id":"%s","repo_id":"r1","branch":"main","commit":"02acf2e4","status":"succeeded","created_at":1796592145280},"jobs":[{"id":"job-1","run_id":"%s","attr":"release::x86_64-linux.work","system":"x86_64-linux","builder":"tron","status":"succeeded","publications":[{"id":"p1","target_cache":"bresilla","pin_name":"work-x86_64-linux","status":"succeeded","attempts":1,"last_error":null}]}]}' "$1" "$1"
    ;;
  "run restart")
    printf '{"id":"run-2","status":"queued"}'
    ;;
  "run cancel")
    shift 2
    [ "$1" = "--" ] && shift
    printf '{"id":"%s","status":"cancelled"}' "$1"
    ;;
  "job restart")
    shift 2
    [ "$1" = "--" ] && shift
    printf '{"id":"%s","status":"queued"}' "$1"
    ;;
  "builder list")
    printf '[{"id":"b1","name":"tron","address":"10.20.3.8","user":"muros-worker","jobs":8,"speed":1,"features":["kvm"],"systems":["x86_64-linux"],"enabled":true,"host_key":"ssh-ed25519 AAAA"}]'
    ;;
  "builder capabilities")
    printf '[{"system":"x86_64-linux","status":"succeeded","ready":true,"current":true,"error":null}]'
    ;;
  "builder add"|"builder remove"|"builder probe"|"system set")
    printf '{"ok":true}'
    ;;
  "builder check")
    printf '{"status":"reachable"}'
    ;;
  "builder hostkey")
    printf '{"host_key":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey0000000000000000000000000000000000"}'
    ;;
  "builder inspect")
    printf '{"profile":{"package_system":"x86_64-linux"}}'
    ;;
  "system list")
    printf '[{"id":"s1","system":"x86_64-linux","builder_name":"tron"}]'
    ;;
  health*)
    printf '{"status":"ok","version":"0.1.2"}'
    ;;
  log*)
    echo "line 1"
    sleep 5
    echo "line 2"
    ;;
  *)
    echo "unexpected: $*" >&2
    exit 2
    ;;
esac
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { dir, bin, logFile };
}

describe("apps/build MurosCliBackend", () => {
  test("invokes pinned muros v0.1.2 subcommands with exact argv and parses JSON", async () => {
    const mock = makeMockMuros();
    try {
      const backend = new MurosCliBackend({ bin: mock.bin, configPath: "/tmp/muros.toml", server: "build" });

      const runs = await backend.listRuns({ repo: "termworks/work" });
      expect(runs[0].repo).toBe("termworks/work");
      expect(runs[0].branch).toBe("main · tag v0.12.1");

      const detail = await backend.showRun("run-1");
      expect(detail.jobs[0].pin).toBe("work-x86_64-linux");

      const restarted = await backend.restartRun("run-1");
      expect(restarted.alreadyInFlight).toBe(false);

      const inFlight = await backend.restartRun("run-active");
      expect(inFlight.alreadyInFlight).toBe(true);

      const builders = await backend.loadBuilders();
      expect(builders.builders[0].name).toBe("tron");
      expect(builders.capabilities.tron["x86_64-linux"].ready).toBe(true);

      await backend.probeBuilder("tron", "riscv64-linux", "x86_64-linux");
      await backend.setSystem("x86_64-linux", "tron");
      const settings = await backend.getRepoSettings("termworks/work");
      expect(settings.source).toBe("ui");
      await backend.saveRepoSettings("termworks/work", settings.config);
      const h = await backend.health();
      expect(h).toEqual({ status: "ok", version: "0.1.2" });

      const calls = readFileSync(mock.logFile, "utf8");
      expect(calls).toContain("--config /tmp/muros.toml --server build run list -- termworks/work");
      expect(calls).toContain("--config /tmp/muros.toml --server build repo settings --set - -- termworks/work");
      expect(calls).toContain("--config /tmp/muros.toml --server build builder probe --system riscv64-linux --no-wait --emulated-on x86_64-linux -- tron");
      expect(calls).toContain("--config /tmp/muros.toml --server build system set -- x86_64-linux tron");
      expect(calls).not.toContain("run restart -- run-active");
    } finally {
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });

  test("enforces secret allowlist in saveSecrets", () => {
    const dir = mkdtempSync(join(tmpdir(), "build-cli-sec-"));
    try {
      const backend = new MurosCliBackend({ bin: "/bin/true", secretsDir: dir });
      expect(() => backend.saveSecrets({ "../escape": "bad" })).toThrow(CliError);
      expect(backend.saveSecrets({ "attic-token": "ok-tok" })).toBe(1);
      expect(readFileSync(join(dir, "attic-token"), "utf8")).toBe("ok-tok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("classifies CLI errors and reaps log stream on abort", async () => {
    const mock = makeMockMuros();
    try {
      const backend = new MurosCliBackend({ bin: mock.bin });
      try {
        await backend.showRun("missing");
        throw new Error("expected CliError");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(404);
      }

      const ac = new AbortController();
      const reader = backend.streamJobLog("job-1", ac.signal).getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain("line 1");
      ac.abort();
      await reader.cancel();
    } finally {
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });
});
