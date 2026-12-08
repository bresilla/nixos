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
  "server projects")
    printf '[{"name":"nixos","description":"NixOS fleet","tags":["nix"],"gitea":"bresilla/nixos","version":"26.05","build":"succeeded","todo":1,"doing":0}]'
    ;;
  "server status")
    printf '◆ work.bresilla.com  logged in\n  server        https://work.bresilla.com\n  projects      1\n  tasks         1 open · 0 doing\n  templates     19\n  skills        6\n  this machine  tron\n'
    ;;
  "todo list")
    printf '[{"number":1,"project":"nixos","title":"Test","state":"todo","priority":1}]'
    ;;
  "todo add")
    printf '{"number":2,"project":"nixos","title":"Added","state":"todo","priority":2}'
    ;;
  "todo done"|"todo edit"|"todo import"|"plan close"|"plan edit"|"skill install"|"skill update")
    echo "ok"
    ;;
  "plan list")
    printf '[{"number":1,"project":"nixos","title":"Plan A","closed":false,"done":0,"total":1}]'
    ;;
  "doc list")
    printf 'README.md\n'
    ;;
  "doc show")
    if [ "$3" = "missing.md" ]; then
      echo "404 not found" >&2
      exit 1
    fi
    printf '# README\n'
    ;;
  "search --json")
    printf '[{"kind":"project","project":"nixos","title":"nixos","href":"/p/nixos","snippet":"NixOS"}]'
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
  test("passes explicit --project and keeps token in env rather than argv", async () => {
    const mock = makeMockWork();
    try {
      const backend = new WorkCliBackend({
        bin: mock.bin,
        serverUrl: "https://work.bresilla.com",
        token: "secret-work-token-value",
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

      const status = await backend.serverStatus();
      expect(status.templates).toBe(19);
      expect(status.loggedIn).toBe(true);

      try {
        await backend.getBundleFile("doc", "nixos", "missing.md");
        throw new Error("expected CliError");
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).statusCode).toBe(404);
      }

      const calls = readFileSync(mock.logFile, "utf8");
      expect(calls).not.toContain("secret-work-token-value");
      expect(calls).toContain("todo list --json --project nixos");
      expect(calls).toContain("todo done 1 --project nixos");
      expect(calls).toContain("todo edit 1 --project nixos --title Updated");
      expect(calls).toContain("plan close 1 --project nixos");
      expect(calls).toContain("skill install https://git.bresilla.com/bresilla/s --all --no-pull --ref main --path skills/a --name a");
      expect(calls).toContain("doc show README.md --project nixos");
      const envLog = readFileSync(mock.envFile, "utf8");
      expect(envLog).toContain("SERVER=https://work.bresilla.com HAS_TOKEN=yes");
    } finally {
      rmSync(mock.dir, { recursive: true, force: true });
    }
  });
});
