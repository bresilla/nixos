import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CliError, createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { BesaCliBackend, FixtureVaultBackend, resolveBackupPath, type VaultBackend } from "../src/backend";
import { createVaultApp } from "../src/server";
import { isValidEntryPath } from "../src/types";
import { renderPasswordDetailPage, renderPasswordsPage, type ViewContext } from "../src/views";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeLiveApp(origin?: string, customBackend?: VaultBackend) {
  const config: BaseConfig = {
    site: "vault",
    listen: "127.0.0.1:4180",
    hostname: "127.0.0.1",
    port: 4180,
    mode: "live",
    siteUiDir,
    fixturesDir,
    devUser: null,
    devRoles: [],
  };
  const assets = loadSiteUi(config.siteUiDir);
  const backend = customBackend ?? new FixtureVaultBackend(fixturesDir);
  const csrf = createCsrfManager("vault-ui", Buffer.alloc(32, 31));
  return {
    config,
    assets,
    backend,
    csrf,
    fetch: createVaultApp({ config, assets, backend, csrf, origin }),
  };
}

async function sessionFor(
  fetch: (req: Request) => Promise<Response>,
  user: string,
  groups: string,
  path = "/",
  baseUrl = "http://127.0.0.1:4180",
) {
  const res = await fetch(
    new Request(`${baseUrl}${path}`, {
      headers: {
        "x-forwarded-preferred-username": user,
        "x-forwarded-groups": groups,
      },
    }),
  );
  const html = await res.text();
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const token = /name="csrf"\s+value="([^"]+)"/.exec(html)?.[1] ?? "";
  return { res, html, cookie, token };
}

async function postAs(
  fetch: (req: Request) => Promise<Response>,
  user: string,
  groups: string,
  path: string,
  cookie: string,
  fields: Record<string, string>,
  origin = "http://127.0.0.1:4180",
) {
  return fetch(
    new Request(`${origin}${path}`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "x-forwarded-preferred-username": user,
        "x-forwarded-groups": groups,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

describe("apps/vault security hardening", () => {
  test("V-1: blocks javascript: URLs on write and on render", async () => {
    const { assets, backend } = makeLiveApp();
    await expect(
      backend.savePassword({
        name: "dev/bad-url",
        document: "secret-val",
        url: "javascript:alert(1)",
        level: 0,
      }),
    ).rejects.toThrow(/http:\/\/ or https:\/\//i);
    await expect(
      backend.generatePassword({
        name: "dev/bad-gen",
        length: 24,
        url: "javascript:alert(1)",
        level: 0,
      }),
    ).rejects.toThrow(/http:\/\/ or https:\/\//i);

    const cli = new BesaCliBackend({ besaBin: "/nonexistent/besa" });
    await expect(
      cli.savePassword({ name: "dev/bad-url", document: "secret-val", url: "javascript:alert(1)", level: 0 }),
    ).rejects.toThrow(/http:\/\/ or https:\/\//i);

    const snap = await backend.snapshot();
    const evilEntry = { ...snap.passwords[0]!, url: "javascript:alert(1)" };
    const ctx: ViewContext = {
      assets,
      identity: { user: "bresilla", roles: new Set(["vault_admin"]) },
      csrfToken: "tok",
      isAdmin: true,
      here: "/",
    };
    const listHtml = renderPasswordsPage(ctx, { ...snap, passwords: [evilEntry] }, {
      folder: "",
      q: "",
      level: "",
      depth: "all",
    });
    expect(listHtml).not.toContain('href="javascript:');
    const detailHtml = renderPasswordDetailPage(ctx, evilEntry, null);
    expect(detailHtml).not.toContain('href="javascript:');
  });

  test("V-2: enforces POST-only admin passkey export and admin gating on level & replace overwrites", async () => {
    const { fetch } = makeLiveApp();
    const userSess = await sessionFor(fetch, "alice", "vault_users", "/passkeys");
    expect(userSess.res.status).toBe(200);

    // GET passkey export is removed (404).
    const getExport = await fetch(
      new Request("http://127.0.0.1:4180/passkeys/f60718293a4b5c6d7e8f90a1b2c3d4e5/export", {
        headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "vault_admin" },
      }),
    );
    expect(getExport.status).toBe(404);

    // Non-admin POST passkey export, level changes, and replace=1 overwrites are rejected (403).
    for (const [path, fields] of [
      ["/passkeys/f60718293a4b5c6d7e8f90a1b2c3d4e5/export", {}],
      ["/passwords/level", { selector: "api/openai", level: "0" }],
      ["/passkeys/level", { selector: "f60718293a4b5c6d7e8f90a1b2c3d4e5", level: "0" }],
      ["/passwords/add", { name: "api/openai", document: "overwrite", level: "0", replace: "1" }],
      ["/passwords/generate", { name: "api/openai", length: "24", level: "0", replace: "1" }],
      ["/passwords/move", { src: "api/openai", dst: "api/github-mirror-pat", replace: "1" }],
      ["/passwords/copy", { src: "api/openai", dst: "api/github-mirror-pat", replace: "1" }],
    ] as const) {
      const res = await postAs(fetch, "alice", "vault_users", path, userSess.cookie, {
        csrf: userSess.token,
        ...fields,
      });
      expect(res.status).toBe(403);
    }

    // Admin POST passkey export succeeds with strict download headers.
    const adminSess = await sessionFor(fetch, "bresilla", "vault_admin", "/passkeys");
    const adminExport = await postAs(
      fetch,
      "bresilla",
      "vault_admin",
      "/passkeys/f60718293a4b5c6d7e8f90a1b2c3d4e5/export",
      adminSess.cookie,
      { csrf: adminSess.token },
    );
    expect(adminExport.status).toBe(200);
    expect(adminExport.headers.get("x-frame-options")).toBe("DENY");
    expect(adminExport.headers.get("x-content-type-options")).toBe("nosniff");
    expect(adminExport.headers.get("cache-control")).toBe("no-store");
    expect(adminExport.headers.get("content-disposition")).toContain('filename="passkey-f60718293a4b.json"');
  });

  test("V-3: blocks CLI flag injection, backup traversal, and full env leakage", async () => {
    expect(isValidEntryPath("-flag")).toBe(false);
    expect(isValidEntryPath("folder/-flag")).toBe(false);
    expect(isValidEntryPath("folder/ok-name")).toBe(true);

    expect(() => resolveBackupPath("../etc/passwd")).toThrow();
    expect(() => resolveBackupPath("/tmp/evil.backup")).toThrow();
    expect(() => resolveBackupPath("-flag.backup")).toThrow();
    expect(resolveBackupPath("nightly.backup", "/var/backup/besa")).toBe("/var/backup/besa/nightly.backup");

    const cli = new BesaCliBackend({ besaBin: "/nonexistent/besa" });
    await expect(cli.movePasskey("--all", "work")).rejects.toThrow(/Invalid passkey selector/i);
    await expect(cli.deletePasskey("../pwn")).rejects.toThrow(/Invalid passkey selector/i);
    await expect(cli.exportPasskey("-x")).rejects.toThrow(/Invalid passkey ID/i);
    await expect(
      cli.addRecipient("password", { label: "ok", role: "recovery", recipient: "--flag-key" }),
    ).rejects.toThrow(/age1.*ssh-/i);
    await expect(
      cli.addRecipient("password", {
        label: "-flag-label",
        role: "recovery",
        recipient: "age1pq1validkey000000000000000000000000",
      }),
    ).rejects.toThrow(/Invalid recipient label/i);
    await expect(cli.removeRecipient("password", "--all")).rejects.toThrow(/Invalid recipient selector/i);
    await expect(cli.backupVault("password", "../../etc/cron.d/pwn")).rejects.toThrow(/safe basename/i);

    // Minimal env allowlist + CREDENTIALS_DIRECTORY/identity fallback.
    const credDir = mkdtempSync(join(tmpdir(), "besa-cred-"));
    const prevCred = process.env.CREDENTIALS_DIRECTORY;
    const prevLeak = process.env.UNRELATED_SECRET_TOKEN;
    try {
      writeFileSync(join(credDir, "identity"), "AGE-SECRET-KEY-TEST\n", "utf8");
      process.env.CREDENTIALS_DIRECTORY = credDir;
      process.env.UNRELATED_SECRET_TOKEN = "should-not-leak";
      const env = (cli as unknown as { besaEnv(): Record<string, string> }).besaEnv();
      expect(env.UNRELATED_SECRET_TOKEN).toBeUndefined();
      expect(env.BESA_AGE_IDENTITY).toBe(join(credDir, "identity"));
    } finally {
      if (prevCred === undefined) delete process.env.CREDENTIALS_DIRECTORY;
      else process.env.CREDENTIALS_DIRECTORY = prevCred;
      if (prevLeak === undefined) delete process.env.UNRELATED_SECRET_TOKEN;
      else process.env.UNRELATED_SECRET_TOKEN = prevLeak;
      rmSync(credDir, { recursive: true, force: true });
    }
  });

  test("V-4: sets CSP header, uses data-autosubmit without inline onchange, and sanitizes CLI stderr in error redirects", async () => {
    const baseBackend = new FixtureVaultBackend(fixturesDir);
    const failingBackend: VaultBackend = {
      ...baseBackend,
      snapshot: baseBackend.snapshot.bind(baseBackend),
      revealPassword: baseBackend.revealPassword.bind(baseBackend),
      savePassword: baseBackend.savePassword.bind(baseBackend),
      generatePassword: baseBackend.generatePassword.bind(baseBackend),
      movePassword: baseBackend.movePassword.bind(baseBackend),
      copyPassword: baseBackend.copyPassword.bind(baseBackend),
      setPasswordLevel: baseBackend.setPasswordLevel.bind(baseBackend),
      deletePassword: baseBackend.deletePassword.bind(baseBackend),
      movePasskey: baseBackend.movePasskey.bind(baseBackend),
      setPasskeyLevel: baseBackend.setPasskeyLevel.bind(baseBackend),
      deletePasskey: baseBackend.deletePasskey.bind(baseBackend),
      exportPasskey: baseBackend.exportPasskey.bind(baseBackend),
      importPasskey: baseBackend.importPasskey.bind(baseBackend),
      addRecipient: baseBackend.addRecipient.bind(baseBackend),
      removeRecipient: baseBackend.removeRecipient.bind(baseBackend),
      syncVaults: baseBackend.syncVaults.bind(baseBackend),
      tpmSelftest: baseBackend.tpmSelftest.bind(baseBackend),
      async backupVault() {
        throw new CliError("besa stderr: /secret/internal/keyfile permission denied", 502, "cli_error");
      },
    };

    const { fetch } = makeLiveApp("https://vault.bresilla.com", failingBackend);
    const pkSess = await sessionFor(fetch, "bresilla", "vault_admin", "/passkeys", "https://vault.bresilla.com");
    expect(pkSess.res.status).toBe(200);
    expect(pkSess.res.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
    expect(pkSess.html).not.toContain('onchange="');
    expect(pkSess.html).toContain('data-autosubmit="1"');

    const badScheme = await postAs(
      fetch,
      "bresilla",
      "vault_admin",
      "/ops/backup",
      pkSess.cookie,
      { csrf: pkSess.token, kind: "password", output: "vault.backup" },
      "http://vault.bresilla.com",
    );
    expect(badScheme.status).toBe(403);

    const errRes = await postAs(
      fetch,
      "bresilla",
      "vault_admin",
      "/ops/backup",
      pkSess.cookie,
      { csrf: pkSess.token, kind: "password", output: "vault.backup" },
      "https://vault.bresilla.com",
    );
    expect(errRes.status).toBe(303);
    const loc = errRes.headers.get("location") ?? "";
    expect(loc).not.toContain("keyfile");
    expect(decodeURIComponent(loc)).toContain("Vault operation failed");
  });
});
