import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureIdBackend, KanidmCliBackend, type IdBackend } from "../src/backend";
import { createIdApp } from "../src/server";
import { renderAppsPortalPage, renderOAuth2DetailPage, type ViewContext } from "../src/views";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeLiveApp(origin?: string, customBackend?: IdBackend) {
  const config: BaseConfig = {
    site: "id",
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
  const backend = customBackend ?? new FixtureIdBackend(fixturesDir);
  const csrf = createCsrfManager("id-ui", Buffer.alloc(32, 23));
  return {
    config,
    assets,
    backend,
    csrf,
    fetch: createIdApp({ config, assets, backend, csrf, origin }),
  };
}

describe("apps/id security hardening", () => {
  test("I-1: KanidmCliBackend validates all CLI inputs, fails closed without sysadmin creds, and reads CREDENTIALS_DIRECTORY", async () => {
    const cli = new KanidmCliBackend({ kanidmBin: "/nonexistent/kanidm" });
    try {
      await expect(cli.createPerson("--help", "Admin")).rejects.toThrow(/Invalid account/i);
      await expect(cli.createPerson("alice", "-flag")).rejects.toThrow(/Invalid display name/i);
      await expect(cli.createPerson("alice", "Alice", "--bad")).rejects.toThrow(/Invalid email/i);
      await expect(cli.updatePerson("alice", { legalName: "--inject" })).rejects.toThrow(/Invalid legal name/i);
      await expect(cli.setPersonExpiry("alice", "--never")).rejects.toThrow(/Invalid expiry/i);
      await expect(cli.addPersonSshKey("alice", "laptop", "--flag")).rejects.toThrow(/Invalid SSH public key/i);
      await expect(cli.addPersonSshKey("alice", "laptop", "ssh-ed25519 short")).rejects.toThrow(/Invalid SSH public key/i);
      await expect(cli.destroyPersonSession("alice", "--all")).rejects.toThrow(/Invalid session ID/i);
      await expect(cli.setGroupDescription("git_users", "--help")).rejects.toThrow(/Invalid description/i);
      await expect(cli.updateOAuth2ScopeMap("gitea", "git_users", ["--admin"])).rejects.toThrow(/Invalid scope/i);
      await expect(cli.updateOAuth2ClaimMap("gitea", "git_role", "git_users", ["--admin"])).rejects.toThrow(
        /Invalid claim value/i,
      );
      await expect(cli.generateApiToken("bot", "--label", false)).rejects.toThrow(/Invalid token label/i);
      await expect(cli.destroyApiToken("bot", "not-a-uuid")).rejects.toThrow(/Invalid token ID/i);
      await expect(cli.setDomainDisplayName("--flag")).rejects.toThrow(/Invalid display name/i);
      await expect(cli.reviveRecycled("--all")).rejects.toThrow(/Invalid recycled object/i);

      // Missing sysadmin creds must fail closed rather than falling back to idm_admin.
      const idmOnly = new KanidmCliBackend({ kanidmBin: "/nonexistent/kanidm", password: "idm-password" });
      try {
        await expect(idmOnly.setDomainDisplayName("Valid Name")).rejects.toThrow(/sysadmin credentials/i);
      } finally {
        idmOnly.dispose();
      }

      // CREDENTIALS_DIRECTORY lookup for admin & idm_admin password files.
      const credDir = mkdtempSync(join(tmpdir(), "kanidm-cred-"));
      const prevCred = process.env.CREDENTIALS_DIRECTORY;
      try {
        writeFileSync(join(credDir, "admin"), "sys-secret\n", "utf8");
        writeFileSync(join(credDir, "idm_admin"), "idm-secret\n", "utf8");
        process.env.CREDENTIALS_DIRECTORY = credDir;
        const fromCreds = new KanidmCliBackend({ kanidmBin: "/nonexistent/kanidm" });
        try {
          const resolveCreds = (fromCreds as unknown as {
            resolveCreds(role: "idm" | "sys"): { name: string; password: string };
          }).resolveCreds.bind(fromCreds);
          expect(resolveCreds("sys")).toEqual({ name: "admin", password: "sys-secret" });
          expect(resolveCreds("idm")).toEqual({ name: "idm_admin", password: "idm-secret" });
        } finally {
          fromCreds.dispose();
        }
      } finally {
        if (prevCred === undefined) delete process.env.CREDENTIALS_DIRECTORY;
        else process.env.CREDENTIALS_DIRECTORY = prevCred;
        rmSync(credDir, { recursive: true, force: true });
      }
    } finally {
      cli.dispose();
    }
  });

  test("I-2: rejects javascript: origin_landing on write and guards rendering in views", async () => {
    const { assets, backend } = makeLiveApp();
    await expect(backend.createOAuth2Client("evil", "Evil", "javascript:alert(1)")).rejects.toThrow(
      /http:\/\/ or https:\/\//i,
    );
    const cli = new KanidmCliBackend({ kanidmBin: "/nonexistent/kanidm" });
    try {
      await expect(cli.createOAuth2Client("evil", "Evil", "javascript:alert(1)")).rejects.toThrow(
        /http:\/\/ or https:\/\//i,
      );
    } finally {
      cli.dispose();
    }

    const snap = await backend.snapshot();
    const evilClient = { ...snap.oauth2_clients[0]!, origin_landing: "javascript:alert(1)" };
    const snapWithEvil = { ...snap, oauth2_clients: [evilClient] };
    const ctx: ViewContext = {
      assets,
      identity: { user: "bresilla", roles: new Set(["admin"]) },
      csrfToken: "tok",
      isAdmin: true,
      here: "/",
    };
    const portalHtml = renderAppsPortalPage(ctx, snapWithEvil);
    expect(portalHtml).not.toContain('href="javascript:');
    const detailHtml = renderOAuth2DetailPage(ctx, snapWithEvil, evilClient);
    expect(detailHtml).not.toContain('href="javascript:');
  });

  test("I-3/I-4: sets CSP header, blocks open redirect and cross-scheme POST, and caches non-admin portalSnapshot", async () => {
    const fixture = new FixtureIdBackend(fixturesDir);
    let fullCalls = 0;
    let portalCalls = 0;
    const wrapped: IdBackend = {
      ...fixture,
      async snapshot() {
        fullCalls++;
        return fixture.snapshot();
      },
      async portalSnapshot() {
        portalCalls++;
        return fixture.snapshot();
      },
      createPerson: fixture.createPerson.bind(fixture),
      updatePerson: fixture.updatePerson.bind(fixture),
      deletePerson: fixture.deletePerson.bind(fixture),
      createResetToken: fixture.createResetToken.bind(fixture),
      setPersonExpiry: fixture.setPersonExpiry.bind(fixture),
      resetSoftlock: fixture.resetSoftlock.bind(fixture),
      addPersonSshKey: fixture.addPersonSshKey.bind(fixture),
      deletePersonSshKey: fixture.deletePersonSshKey.bind(fixture),
      destroyPersonSession: fixture.destroyPersonSession.bind(fixture),
      createGroup: fixture.createGroup.bind(fixture),
      deleteGroup: fixture.deleteGroup.bind(fixture),
      setGroupDescription: fixture.setGroupDescription.bind(fixture),
      addGroupMembers: fixture.addGroupMembers.bind(fixture),
      removeGroupMembers: fixture.removeGroupMembers.bind(fixture),
      setGroupCredentialPolicy: fixture.setGroupCredentialPolicy.bind(fixture),
      createOAuth2Client: fixture.createOAuth2Client.bind(fixture),
      deleteOAuth2Client: fixture.deleteOAuth2Client.bind(fixture),
      updateOAuth2ScopeMap: fixture.updateOAuth2ScopeMap.bind(fixture),
      deleteOAuth2ScopeMap: fixture.deleteOAuth2ScopeMap.bind(fixture),
      updateOAuth2ClaimMap: fixture.updateOAuth2ClaimMap.bind(fixture),
      deleteOAuth2ClaimMap: fixture.deleteOAuth2ClaimMap.bind(fixture),
      setOAuth2Pkce: fixture.setOAuth2Pkce.bind(fixture),
      setOAuth2ShortUsername: fixture.setOAuth2ShortUsername.bind(fixture),
      resetOAuth2Secret: fixture.resetOAuth2Secret.bind(fixture),
      rotateOAuth2Keys: fixture.rotateOAuth2Keys.bind(fixture),
      createServiceAccount: fixture.createServiceAccount.bind(fixture),
      deleteServiceAccount: fixture.deleteServiceAccount.bind(fixture),
      generateApiToken: fixture.generateApiToken.bind(fixture),
      destroyApiToken: fixture.destroyApiToken.bind(fixture),
      setDomainDisplayName: fixture.setDomainDisplayName.bind(fixture),
      reviveRecycled: fixture.reviveRecycled.bind(fixture),
    };

    const { fetch } = makeLiveApp("https://id.bresilla.com", wrapped);

    const r1 = await fetch(
      new Request("https://id.bresilla.com/", {
        headers: { "x-forwarded-preferred-username": "collaborator", "x-forwarded-groups": "git_users" },
      }),
    );
    expect(r1.status).toBe(200);
    expect(r1.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
    const r2 = await fetch(
      new Request("https://id.bresilla.com/", {
        headers: { "x-forwarded-preferred-username": "collaborator", "x-forwarded-groups": "git_users" },
      }),
    );
    expect(r2.status).toBe(200);
    expect(fullCalls).toBe(0);
    expect(portalCalls).toBe(1);

    // Admin session for testing open redirect & cross-scheme rejection.
    const adminPage = await fetch(
      new Request("https://id.bresilla.com/groups/git_users", {
        headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "id_admin" },
      }),
    );
    const adminHtml = await adminPage.text();
    const cookie = adminPage.headers.get("set-cookie")?.split(";")[0] ?? "";
    const token = /name="csrf"\s+value="([^"]+)"/.exec(adminHtml)?.[1] ?? "";

    const badScheme = await fetch(
      new Request("http://id.bresilla.com/groups/git_users/description", {
        method: "POST",
        headers: {
          origin: "http://id.bresilla.com",
          cookie,
          "x-forwarded-preferred-username": "bresilla",
          "x-forwarded-groups": "id_admin",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ csrf: token, description: "test" }).toString(),
      }),
    );
    expect(badScheme.status).toBe(403);

    const openRedirect = await fetch(
      new Request("https://id.bresilla.com/groups/git_users/description", {
        method: "POST",
        headers: {
          origin: "https://id.bresilla.com",
          cookie,
          "x-forwarded-preferred-username": "bresilla",
          "x-forwarded-groups": "id_admin",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ csrf: token, description: "Updated", back: "//evil.com/pwn" }).toString(),
      }),
    );
    expect(openRedirect.status).toBe(303);
    expect(openRedirect.headers.get("location")?.startsWith("/groups/git_users")).toBe(true);
  });
});
