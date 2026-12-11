import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KanidmCliBackend } from "../src/backend";

function makeStubKanidm(dir: string) {
  const logFile = join(dir, "calls.log");
  const binPath = join(dir, "kanidm");
  const sh = Bun.which("bash") ?? "/bin/sh";
  writeFileSync(logFile, "");
  writeFileSync(
    binPath,
    `#!${sh}
set -euo pipefail
printf '%s\\n' "$*" >> "${logFile}"
# Strip leading -o json if present
if [ "\${1:-}" = "-o" ]; then shift 2; fi
case "\${1:-}:\${2:-}:\${3:-}" in
  login:*:*)
    exit 0
    ;;
  system:domain:show)
    printf '%s\n' '---' 'domain_name: id.bresilla.com' 'domain_display_name: bresilla' 'domain_uuid: 0000-dom' 'version: 16'
    ;;
  person:list:*)
    echo '[{"uuid":["u-1"],"name":["bresilla"],"spn":["bresilla@id.bresilla.com"],"displayname":["Trim Bresilla"],"mail":["trim@bresilla.com"],"memberof":["idm_admins@id.bresilla.com"],"passkeys":["pk-1"],"ssh_publickey":["yk:ssh-ed25519 AAAA"]}]'
    ;;
  group:list:*)
    echo '[{"uuid":["g-1"],"name":["idm_all_persons"],"spn":["idm_all_persons@id.bresilla.com"],"class":["group","account_policy","dyngroup"],"dynmember":["bresilla@id.bresilla.com"],"credential_type_minimum":["passkey"]}]'
    ;;
  system:oauth2:list)
    echo '[{"uuid":["o-1"],"name":["git"],"displayname":["git"],"oauth2_rs_origin_landing":["https://git.bresilla.com"],"oauth2_rs_origin":["https://git.bresilla.com/cb"],"oauth2_prefer_short_username":["true"],"oauth2_rs_scope_map":["git_users@id.bresilla.com: {\\"openid\\", \\"email\\"}"],"oauth2_rs_claim_map":["git_role:git_admins@id.bresilla.com:;: \\"admin\\""]}]'
    ;;
  service-account:list:*)
    echo '[{"attrs":{"uuid":["s-1"],"name":["ci_bot"],"spn":["ci_bot@id.bresilla.com"],"displayname":["CI Bot"],"entry_managed_by":["idm_admins@id.bresilla.com"]}}]'
    ;;
  service-account:api-token:status)
    echo '[{"token_id":"tok-1","label":"ci","purpose":"readwrite","issued_at":1796774399,"expiry":null}]'
    ;;
  recycle-bin:list:*)
    printf '%s\n' '---' 'class: person' 'class: recycled' 'name: old_user' 'uuid: r-1'
    ;;
  person:credential:create-reset-token)
    echo 'https://127.0.0.1:8443/ui/reset?token=demoResetTok'
    ;;
  system:oauth2:show-basic-secret)
    echo 'basic_secret_xyz'
    ;;
  service-account:api-token:generate)
    echo 'api_tok_xyz'
    ;;
  *)
    echo '{}'
    ;;
esac
`,
  );
  chmodSync(binPath, 0o755);
  return { binPath, logFile };
}

describe("apps/id KanidmCliBackend", () => {
  test("invokes kanidm CLI with -o json, parses native attrs entries, and passes passwords via env only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanidm-cli-test-"));
    let backend: KanidmCliBackend | null = null;
    try {
      const { binPath, logFile } = makeStubKanidm(dir);
      backend = new KanidmCliBackend({
        kanidmBin: binPath,
        url: "https://127.0.0.1:8443",
        publicOrigin: "https://id.bresilla.com",
        adminName: "idm_admin",
        password: "super-secret-env-only",
        sysAdminName: "admin",
        sysAdminPassword: "sys-secret-env-only",
        acceptInvalidCerts: true,
      });

      const snap = await backend.snapshot();
      expect(snap.domain.domain).toBe("id.bresilla.com");
      expect(snap.domain.level).toBe(16);
      expect(snap.persons[0]?.name).toBe("bresilla");
      expect(snap.persons[0]?.passkey_count).toBe(1);
      expect(snap.persons[0]?.ssh_keys[0]?.tag).toBe("yk");
      expect(snap.groups[0]?.credential_type_minimum).toBe("passkey");
      expect(snap.groups[0]?.members).toEqual(["bresilla"]);
      expect(snap.oauth2_clients[0]?.scope_maps.git_users).toEqual(["openid", "email"]);
      expect(snap.oauth2_clients[0]?.claim_maps.git_role?.git_admins).toEqual(["admin"]);
      expect(snap.service_accounts[0]?.name).toBe("ci_bot");
      expect(snap.service_accounts[0]?.tokens[0]?.label).toBe("ci");
      expect(snap.recycle_bin[0]?.name).toBe("old_user");

      const link = await backend.createResetToken("bresilla", 86_400);
      expect(link.url).toBe("https://id.bresilla.com/ui/reset?token=demoResetTok");

      await backend.createPerson("alice", "Alice", "alice@bresilla.com");
      await backend.setGroupCredentialPolicy("idm_all_persons", "attested_passkey");
      await backend.updateOAuth2ClaimMap("git", "git_role", "git_admins", ["admin"]);
      const sec = await backend.resetOAuth2Secret("git");
      expect(sec.secret).toBe("basic_secret_xyz");
      const tok = await backend.generateApiToken("ci_bot", "deploy", true);
      expect(tok.token).toBe("api_tok_xyz");
      await backend.reviveRecycled("old_user");

      const calls = readFileSync(logFile, "utf8");
      expect(calls).not.toContain("super-secret-env-only");
      expect(calls).not.toContain("sys-secret-env-only");
      expect(calls).toContain("-o json person create -- alice Alice");
      expect(calls).toContain("-o json group account-policy credential-type-minimum -- idm_all_persons attested_passkey");
      expect(calls).toContain("-o json system oauth2 update-claim-map -- git git_role git_admins admin");
      expect(calls).toContain("service-account api-token generate -w -- ci_bot deploy");
      expect(calls).toContain("-o json recycle-bin revive -- old_user");
    } finally {
      backend?.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
