import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureVaultBackend } from "../src/backend";
import { createVaultApp } from "../src/server";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeApp(mode: "fixture" | "live" = "fixture") {
  const config: BaseConfig = {
    site: "vault",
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
  const backend = new FixtureVaultBackend(fixturesDir);
  const csrf = createCsrfManager("vault-ui", Buffer.alloc(32, 9));
  return { config, backend, csrf, fetch: createVaultApp({ config, assets, backend, csrf }) };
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

describe("apps/vault routes", () => {
  test("renders password folder tree, masked detail, passkeys, PQ recipients, and sync/health ops", async () => {
    const { fetch } = makeApp();

    const home = await getSession(fetch, "/");
    expect(home.res.status).toBe(200);
    expect(home.html).toContain("v-tree-panel");
    expect(home.html).toContain("v-subcard");
    expect(home.html).toContain("infra");
    expect(home.html).toContain("tunnel-token");
    expect(home.html).not.toContain("demo-cf-tunnel-token-9f8a7b6c");

    const folder = await getSession(fetch, "/?folder=infra/nix");
    expect(folder.res.status).toBe(200);
    expect(folder.html).toContain("attic-signing-key");
    expect(folder.html).not.toContain("openai");

    const detail = await getSession(fetch, "/passwords/infra/cloudflare/tunnel-token");
    expect(detail.res.status).toBe(200);
    expect(detail.html).toContain("Secret payload (masked)");
    expect(detail.html).not.toContain("demo-cf-tunnel-token-9f8a7b6c");

    const reveal = await postForm(fetch, "/passwords/infra/cloudflare/tunnel-token/reveal", detail.cookie, {
      csrf: detail.token,
    });
    expect(reveal.status).toBe(200);
    const revealedHtml = await reveal.text();
    expect(revealedHtml).toContain("demo-cf-tunnel-token-9f8a7b6c");
    expect(revealedHtml).toContain("tunnel:edit");

    const snapRes = await fetch(new Request("http://127.0.0.1:4180/api/snapshot"));
    expect(snapRes.status).toBe(200);
    const snapText = await snapRes.text();
    expect(snapText).toContain("infra/cloudflare/tunnel-token");
    expect(snapText).not.toContain("demo-cf-tunnel-token-9f8a7b6c");

    const pk = await getSession(fetch, "/passkeys");
    expect(pk.res.status).toBe(200);
    expect(pk.html).toContain("id.bresilla.com");
    expect(pk.html).toContain("github.com");

    const recs = await getSession(fetch, "/recipients");
    expect(recs.res.status).toBe(200);
    expect(recs.html).toContain("100% Post-Quantum Encrypted");
    expect(recs.html).toContain("yubikey-5c-primary");

    const ops = await getSession(fetch, "/ops");
    expect(ops.res.status).toBe(200);
    expect(ops.html).toContain("TPM 2.0");
    expect(ops.html).toContain("Security Level Distribution");
  });

  test("enforces CSRF and executes add, generate, move, level, delete, passkey, recipient, sync, and selftest mutations", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/");
    expect(token.length).toBeGreaterThan(10);

    expect((await postForm(fetch, "/passwords/add", cookie, { csrf: "bad", name: "x/y", document: "sec" })).status).toBe(403);

    const addRes = await postForm(fetch, "/passwords/add", cookie, {
      csrf: token,
      name: "dev/demo-api",
      level: "1",
      username: "bot",
      url: "https://api.example.com",
      document: "s3cr3t-line\nscope: write\nDemo note",
    });
    expect(addRes.status).toBe(303);

    const genRes = await postForm(fetch, "/passwords/generate", cookie, {
      csrf: token,
      name: "dev/gen-key",
      level: "0",
      length: "32",
    });
    expect(genRes.status).toBe(303);

    const mvRes = await postForm(fetch, "/passwords/move", cookie, {
      csrf: token,
      src: "dev/demo-api",
      dst: "dev/renamed-api",
    });
    expect(mvRes.status).toBe(303);

    const lvlRes = await postForm(fetch, "/passwords/level", cookie, {
      csrf: token,
      selector: "dev/renamed-api",
      level: "2",
    });
    expect(lvlRes.status).toBe(303);

    const delRes = await postForm(fetch, "/passwords/delete", cookie, {
      csrf: token,
      selector: "dev/gen-key",
    });
    expect(delRes.status).toBe(303);

    const pkMv = await postForm(fetch, "/passkeys/move", cookie, {
      csrf: token,
      selector: "f60718293a4b5c6d7e8f90a1b2c3d4e5",
      group: "dev",
    });
    expect(pkMv.status).toBe(303);

    const pkExp = await postForm(fetch, "/passkeys/f60718293a4b5c6d7e8f90a1b2c3d4e5/export", cookie, {
      csrf: token,
    });
    expect(pkExp.status).toBe(200);
    expect(pkExp.headers.get("x-frame-options")).toBe("DENY");
    expect(pkExp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await pkExp.text()).toContain("codeberg.org");

    const recAdd = await postForm(fetch, "/recipients/add", cookie, {
      csrf: token,
      kind: "password",
      role: "recovery",
      label: "paper-backup",
      recipient: "age1pq1paperbackuppqkey00000000000000000000000000000000000000099",
    });
    expect(recAdd.status).toBe(303);

    const syncRes = await postForm(fetch, "/ops/sync", cookie, { csrf: token, mode: "dry-run" });
    expect(syncRes.status).toBe(303);

    const tpmRes = await postForm(fetch, "/ops/tpm-selftest", cookie, { csrf: token });
    expect(tpmRes.status).toBe(303);

    const snap = (await (await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).json()) as {
      passwords: Array<{ name: string; level: number }>;
      password_recipients: Array<{ label: string }>;
    };
    expect(snap.passwords.find((p) => p.name === "dev/renamed-api")?.level).toBe(2);
    expect(snap.passwords.some((p) => p.name === "dev/gen-key")).toBe(false);
    expect(snap.password_recipients.some((r) => r.label === "paper-backup")).toBe(true);
  });

  test("gates all vault routes in live mode to authorized vault users and admins", async () => {
    const { fetch } = makeApp("live");
    expect((await fetch(new Request("http://127.0.0.1:4180/"))).status).toBe(403);
    expect((await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).status).toBe(403);

    const userRes = await fetch(
      new Request("http://127.0.0.1:4180/", {
        headers: {
          "x-forwarded-preferred-username": "bresilla",
          "x-forwarded-groups": "vault_users",
        },
      }),
    );
    expect(userRes.status).toBe(200);
  });
});
