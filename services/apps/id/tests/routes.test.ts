import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureIdBackend } from "../src/backend";
import { createIdApp } from "../src/server";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeApp(mode: "fixture" | "live" = "fixture") {
  const config: BaseConfig = {
    site: "id",
    listen: "127.0.0.1:4180",
    hostname: "127.0.0.1",
    port: 4180,
    mode,
    siteUiDir,
    fixturesDir,
    devUser: mode === "fixture" ? "bresilla" : null,
    devRoles: mode === "fixture" ? ["admin"] : [],
  };
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureIdBackend(fixturesDir);
  const csrf = createCsrfManager("id-ui", Buffer.alloc(32, 11));
  return { config, backend, csrf, fetch: createIdApp({ config, assets, backend, csrf }) };
}

async function getSession(fetch: (req: Request) => Promise<Response>, path = "/") {
  const res = await fetch(new Request(`http://127.0.0.1:4180${path}`));
  const html = await res.text();
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const match = /name="csrf"\s+value="([^"]+)"/.exec(html);
  return { res, html, cookie, token: match?.[1] ?? "" };
}

async function postForm(
  fetch: (req: Request) => Promise<Response>,
  path: string,
  cookie: string,
  fields: Record<string, string>,
) {
  return fetch(
    new Request(`http://127.0.0.1:4180${path}`, {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:4180",
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

describe("apps/id routes", () => {
  test("renders apps portal, people, groups, oauth2 clients, service accounts, and domain system views", async () => {
    const { fetch } = makeApp();

    const portal = await getSession(fetch, "/");
    expect(portal.res.status).toBe(200);
    expect(portal.html).toContain("id-app-grid");
    expect(portal.html).toContain("git.bresilla.com");
    expect(portal.html).toContain("search.bresilla.com");
    expect(portal.html).toContain("Trim Bresilla");

    const people = await getSession(fetch, "/people");
    expect(people.res.status).toBe(200);
    expect(people.html).toContain("bresilla");
    expect(people.html).toContain("Passkey");

    const detail = await getSession(fetch, "/people/bresilla");
    expect(detail.res.status).toBe(200);
    expect(detail.html).toContain("yubikey-5c-primary");
    expect(detail.html).toContain("Create 24h enroll link");

    const groups = await getSession(fetch, "/groups");
    expect(groups.res.status).toBe(200);
    expect(groups.html).toContain("idm_all_persons");
    expect(groups.html).toContain("min: passkey");

    const oa = await getSession(fetch, "/clients/gitea");
    expect(oa.res.status).toBe(200);
    expect(oa.html).toContain("git_role");
    expect(oa.html).toContain("No PKCE");

    const sa = await getSession(fetch, "/service-accounts");
    expect(sa.res.status).toBe(200);
    expect(sa.html).toContain("idm_provisioner");

    const sys = await getSession(fetch, "/system");
    expect(sys.res.status).toBe(200);
    expect(sys.html).toContain("id.bresilla.com");
    expect(sys.html).toContain("Recycle Bin");
  });

  test("handles CSRF-protected person, enroll link, group, policy, oauth2, service account, and recycle bin mutations", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/people");
    expect(token.length).toBeGreaterThan(10);

    expect((await postForm(fetch, "/people/create", cookie, { csrf: "bad", name: "x", display_name: "X" })).status).toBe(403);

    expect((await postForm(fetch, "/people/create", cookie, { csrf: token, name: "alice", display_name: "Alice", mail: "alice@bresilla.com" })).status).toBe(303);

    const resetRes = await postForm(fetch, "/people/alice/reset-token", cookie, { csrf: token, ttl: "86400" });
    expect(resetRes.status).toBe(200);
    expect(await resetRes.text()).toContain("https://id.bresilla.com/ui/reset?token=");

    expect((await postForm(fetch, "/people/alice/ssh/add", cookie, { csrf: token, tag: "laptop", pubkey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest" })).status).toBe(303);
    expect((await postForm(fetch, "/people/alice/expiry", cookie, { csrf: token, expiry: "now" })).status).toBe(303);
    expect((await postForm(fetch, "/people/alice/expiry", cookie, { csrf: token, expiry: "never" })).status).toBe(303);

    expect((await postForm(fetch, "/groups/create", cookie, { csrf: token, name: "labs_users", description: "Labs" })).status).toBe(303);
    expect((await postForm(fetch, "/groups/labs_users/members/add", cookie, { csrf: token, member: "alice" })).status).toBe(303);
    expect((await postForm(fetch, "/groups/labs_users/policy", cookie, { csrf: token, credential_type_minimum: "attested_passkey" })).status).toBe(303);

    expect((await postForm(fetch, "/clients/create", cookie, { csrf: token, name: "labs", display_name: "labs", origin: "https://labs.bresilla.com" })).status).toBe(303);
    expect((await postForm(fetch, "/clients/labs/scope-map", cookie, { csrf: token, group: "labs_users", scopes: "openid profile" })).status).toBe(303);
    expect((await postForm(fetch, "/clients/labs/claim-map", cookie, { csrf: token, claim: "labs_role", group: "labs_users", values: "member" })).status).toBe(303);

    const secRes = await postForm(fetch, "/clients/labs/reset-secret", cookie, { csrf: token });
    expect(secRes.status).toBe(200);
    expect(await secRes.text()).toContain("New OAuth2 basic client secret");

    expect((await postForm(fetch, "/service-accounts/create", cookie, { csrf: token, name: "bot_ci", display_name: "Bot CI", managed_by: "idm_admins" })).status).toBe(303);
    const tokRes = await postForm(fetch, "/service-accounts/bot_ci/tokens/generate", cookie, { csrf: token, label: "deploy", read_write: "1" });
    expect(tokRes.status).toBe(200);
    expect(await tokRes.text()).toContain("kid_");

    expect((await postForm(fetch, "/people/alice/delete", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/system/recycle-bin/revive", cookie, { csrf: token, name: "alice" })).status).toBe(303);
    expect((await postForm(fetch, "/system/domain/displayname", cookie, { csrf: token, display_name: "Bresilla ID" })).status).toBe(303);

    const snap = (await (await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).json()) as {
      domain: { display_name: string };
      persons: Array<{ name: string }>;
      groups: Array<{ name: string; credential_type_minimum: string | null }>;
      oauth2_clients: Array<{ name: string }>;
    };
    expect(snap.domain.display_name).toBe("Bresilla ID");
    expect(snap.persons.some((p) => p.name === "alice")).toBe(true);
    expect(snap.groups.find((g) => g.name === "labs_users")?.credential_type_minimum).toBe("attested_passkey");
    expect(snap.oauth2_clients.some((c) => c.name === "labs")).toBe(true);
  });

  test("allows regular signed-in users on / while gating admin pages in live mode", async () => {
    const { fetch } = makeApp("live");
    expect((await fetch(new Request("http://127.0.0.1:4180/"))).status).toBe(403);

    const memberPortal = await fetch(
      new Request("http://127.0.0.1:4180/", {
        headers: { "x-forwarded-preferred-username": "collaborator", "x-forwarded-groups": "git_users" },
      }),
    );
    expect(memberPortal.status).toBe(200);
    const memberHtml = await memberPortal.text();
    const memberMain = memberHtml.split("<main>")[1] ?? memberHtml;
    expect(memberMain).toContain("git.bresilla.com");
    expect(memberMain).toContain("search.bresilla.com");
    expect(memberMain).not.toContain("status.bresilla.com");

    const memberAdmin = await fetch(
      new Request("http://127.0.0.1:4180/people", {
        headers: { "x-forwarded-preferred-username": "collaborator", "x-forwarded-groups": "git_users" },
      }),
    );
    expect(memberAdmin.status).toBe(403);
  });
});
