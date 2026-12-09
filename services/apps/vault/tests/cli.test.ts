import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BesaCliBackend } from "../src/backend";

function makeStubBesa(dir: string) {
  const logFile = join(dir, "calls.log");
  const stdinFile = join(dir, "last-stdin.txt");
  const binPath = join(dir, "besa");
  writeFileSync(logFile, "");
  const sh = Bun.which("bash") ?? "/bin/sh";
  writeFileSync(
    binPath,
    `#!${sh}
set -euo pipefail
printf '%s\\n' "$*" >> "${logFile}"
case "\${1:-}:\${2:-}" in
  version:*)
    echo "besa v0.4.2-test"
    ;;
  pw:list)
    echo '[{"name":"infra/dns","username":"admin","url":"https://dns.local","level":1,"created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-08T00:00:00Z"}]'
    ;;
  pk:list)
    echo '[{"id":"deadbeef12345678","group":"infra","rp_id":"id.bresilla.com","user_name":"bresilla","level":1,"sign_count":9,"created_at":"2026-12-01T00:00:00Z"}]'
    ;;
  pw:recipients|pk:recipients)
    if [[ "$*" == *" list"* ]]; then
      echo '[{"label":"tron-l0","role":"tpm-l0","recipient":"age1pq1test000000000000000000000000000000000000000000000000001","pcrs":[7],"added_at":"2026-12-01T00:00:00Z"}]'
    else
      echo "ok"
    fi
    ;;
  pw:get)
    b64=$(printf 'top-secret-pw\\nrole: ops\\nline note' | base64 -w0)
    echo "{\\"format\\":\\"besa-credential-export\\",\\"version\\":1,\\"kind\\":\\"password\\",\\"record\\":{\\"name\\":\\"infra/dns\\",\\"username\\":\\"admin\\",\\"url\\":\\"https://dns.local\\",\\"level\\":1,\\"password\\":\\"$b64\\"}}"
    ;;
  pw:add)
    cat > "${stdinFile}"
    ;;
  pw:generate)
    echo "generated-secret-value"
    ;;
  pk:export)
    echo '{"format":"besa-credential-export","version":1,"kind":"passkey","record":{"id":"deadbeef12345678","rp_id":"id.bresilla.com"}}'
    ;;
  pk:import)
    cat > "${stdinFile}"
    ;;
  sync:*)
    echo "sync ok"
    ;;
  tpm-selftest:*)
    echo "TPM 2.0 selftest OK"
    ;;
  *)
    echo "ok"
    ;;
esac
`,
  );
  chmodSync(binPath, 0o755);
  return { binPath, logFile, stdinFile };
}

describe("apps/vault BesaCliBackend", () => {
  test("invokes besa CLI with exact flags, passes secrets via stdin, and parses JSON cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "besa-cli-test-"));
    try {
      const { binPath, logFile, stdinFile } = makeStubBesa(dir);
      const backend = new BesaCliBackend({
        besaBin: binPath,
        passwordVault: "/tmp/test.pkv.password",
        passkeyVault: "/tmp/test.pkv.passkey",
        noMlock: true,
      });

      const snap = await backend.snapshot();
      expect(snap.meta.version).toBe("besa v0.4.2-test");
      expect(snap.passwords).toHaveLength(1);
      expect(snap.passwords[0]?.name).toBe("infra/dns");
      expect(snap.passkeys[0]?.rp_id).toBe("id.bresilla.com");
      expect(snap.password_recipients[0]?.label).toBe("tron-l0");

      const rev = await backend.revealPassword("infra/dns");
      expect(rev.secret_line).toBe("top-secret-pw");
      expect(rev.fields).toEqual([{ key: "role", value: "ops" }]);
      expect(rev.notes).toBe("line note");

      await backend.savePassword({
        name: "api/new",
        document: "my-secret-value\nenv: prod",
        username: "svc",
        level: 1,
        replace: true,
      });
      expect(readFileSync(stdinFile, "utf8")).toBe("my-secret-value\nenv: prod");

      await backend.generatePassword({ name: "api/gen", length: 24, noSymbols: true, level: 0 });
      await backend.movePassword("api/new", "api/moved");
      await backend.setPasswordLevel("api/moved", 2);
      await backend.deletePassword("api/moved");
      await backend.movePasskey("deadbeef", "work");
      await backend.addRecipient("password", { label: "yk", role: "yubikey", recipient: "age1tagpq1abc" });
      await backend.syncVaults({ dryRun: true });
      const tpm = await backend.tpmSelftest();
      expect(tpm.ok).toBe(true);

      const calls = readFileSync(logFile, "utf8");
      expect(calls).toContain("pw list --vault /tmp/test.pkv.password --mlock=false --json");
      expect(calls).toContain("pk list --vault /tmp/test.pkv.passkey --mlock=false --json");
      expect(calls).toContain("pw add --vault /tmp/test.pkv.password --mlock=false --multiline --level 1 --username svc --replace -- api/new");
      expect(calls).not.toContain("my-secret-value");
      expect(calls).toContain("pw generate --vault /tmp/test.pkv.password --mlock=false --level 0 -l 24 --no-symbols -- api/gen");
      expect(calls).toContain("pw delete --vault /tmp/test.pkv.password --mlock=false --yes -- api/moved");
      expect(calls).toContain("sync --dry-run --mlock=false");
      expect(calls).toContain("tpm-selftest");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
