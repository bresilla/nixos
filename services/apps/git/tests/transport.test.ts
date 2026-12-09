import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSiteUi, type BaseConfig } from "../../../lib";
import { LiveGitBackend } from "../src/live-backend";
import { createGitApp } from "../src/server";
import { repoRows as mirrorRepoRows, linksOf as mirrorLinksOf } from "../../../gitea/mirror/common";
import { listForgeRepos, orgOwnersOf } from "../../../gitea/radicle/forge-store";

describe("Gitea-free transport, auth, and nested forge store", () => {
  test("serves smart HTTP git on nested repos, verifies PATs, syncs authorized_keys, and feeds mirror/radicle stores", async () => {
    const dir = mkdtempSync(join(tmpdir(), "git-transport-test-"));
    const siteUiDir = process.env.SITE_UI || "";
    try {
      const reposDir = join(dir, "repos");
      const stateDir = join(reposDir, ".forge");
      const authKeys = join(dir, "authorized_keys");
      const backend = new LiveGitBackend({
        reposDir,
        stateDir,
        authorizedKeysPath: authKeys,
        sshServeBin: "/bin/true",
        domain: "git.bresilla.com",
      });

      await backend.createOrg("robolibs", "RoboLibs", "Robotics libs", "bresilla");
      await backend.createFolder("robolibs", "core/net", "bresilla");
      await backend.createRepo("robolibs/core/net", "bus", "Message bus", false, "bresilla");
      await backend.createRepo("bresilla", "secret", "Private repo", true, "bresilla");

      const issued = await backend.createAccessToken("bresilla", "ci-pat", ["write:repository"]);
      expect(backend.verifyAccessToken(issued.token)?.username).toBe("bresilla");
      expect(backend.verifyAccessToken("git_invalid")).toBeNull();

      const pubKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test@lab";
      await backend.addSshKey("bresilla", "laptop", pubKey);
      await backend.addDeployKey("robolibs/core/net", "bus", "ci-ro", pubKey, true, "bresilla");
      expect(existsSync(authKeys)).toBe(true);
      const ak = readFileSync(authKeys, "utf8");
      expect(ak).toContain('command="/bin/true user bresilla"');
      expect(ak).toContain('command="/bin/true deploy robolibs/core/net/bus ro"');

      // Mirror & Radicle stores discover nested repos without SQLite/Gitea.
      const mRows = mirrorRepoRows(reposDir, stateDir);
      expect(mRows.some((r) => r.owner === "robolibs/core/net" && r.name === "bus")).toBe(true);
      expect(mirrorLinksOf(mRows[0]!, join(dir, "mirror-cfg"))).toEqual([]);
      const radRepos = listForgeRepos(reposDir, stateDir);
      expect(radRepos.some((r) => r.owner === "robolibs/core/net" && r.rootOwner === "robolibs" && r.name === "bus")).toBe(true);
      expect(orgOwnersOf("robolibs", stateDir)).toContain("bresilla");

      // Auto-discovers org directories on disk even if orgs.json is absent.
      rmSync(join(stateDir, "orgs.json"), { force: true });
      const snapAuto = await backend.snapshot();
      expect(snapAuto.orgs.some((o) => o.name === "robolibs")).toBe(true);
      expect(snapAuto.orgs.some((o) => o.name === "bresilla")).toBe(false);

      // Smart HTTP git routes + OIDC auto-provisioning + token_hash stripping.
      if (siteUiDir && existsSync(join(siteUiDir, "tokens.css"))) {
        const config: BaseConfig = {
          site: "git",
          listen: "127.0.0.1:0",
          hostname: "127.0.0.1",
          port: 0,
          mode: "live",
          siteUiDir,
          fixturesDir: join(dir, "fixtures"),
          devUser: null,
          devRoles: [],
        };
        const fetchApp = createGitApp({ config, assets: loadSiteUi(siteUiDir), backend });

        const pubInfo = await fetchApp(new Request("http://127.0.0.1/robolibs/core/net/bus.git/info/refs?service=git-upload-pack"));
        expect(pubInfo.status).toBe(200);
        expect(await pubInfo.text()).toContain("service=git-upload-pack");

        const anonPush = await fetchApp(new Request("http://127.0.0.1/robolibs/core/net/bus.git/info/refs?service=git-receive-pack"));
        expect(anonPush.status).toBe(401);

        const basic = Buffer.from(`bresilla:${issued.token}`, "utf8").toString("base64");
        const patPush = await fetchApp(
          new Request("http://127.0.0.1/robolibs/core/net/bus.git/info/refs?service=git-receive-pack", {
            headers: { authorization: `Basic ${basic}` },
          }),
        );
        expect(patPush.status).toBe(200);

        const privAnon = await fetchApp(new Request("http://127.0.0.1/bresilla/secret.git/info/refs?service=git-upload-pack"));
        expect(privAnon.status).toBe(401);
        const privPat = await fetchApp(
          new Request("http://127.0.0.1/bresilla/secret.git/info/refs?service=git-upload-pack", {
            headers: { authorization: `Basic ${basic}` },
          }),
        );
        expect(privPat.status).toBe(200);

        const oidcGet = await fetchApp(
          new Request("http://127.0.0.1/u/newuser", {
            headers: { "x-forwarded-preferred-username": "newuser", "x-forwarded-groups": "" },
          }),
        );
        expect(oidcGet.status).toBe(200);

        const snapRes = await fetchApp(
          new Request("http://127.0.0.1/api/snapshot", {
            headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
          }),
        );
        const snapJson = (await snapRes.json()) as { users: Array<{ tokens: Array<Record<string, unknown>> }> };
        expect(snapJson.users.every((u) => u.tokens.every((t) => !("token_hash" in t)))).toBe(true);

        // Guard against null arrays (e.g. topics: null from legacy gitea.db migration) in refs/forge/meta.
        const busDir = join(reposDir, "robolibs", "core", "net", "bus.git");
        const badMeta = JSON.stringify({ topics: null, issues: null, patches: null, mirror_links: null });
        const oid = Bun.spawnSync(["git", "--git-dir", busDir, "hash-object", "-w", "--stdin"], {
          stdin: Buffer.from(badMeta),
          stdout: "pipe",
        }).stdout
          .toString("utf8")
          .trim();
        Bun.spawnSync(["git", "--git-dir", busDir, "update-ref", "refs/forge/meta", oid]);
        const exploreRes = await fetchApp(new Request("http://127.0.0.1/explore"));
        expect(exploreRes.status).toBe(200);
        const homeRes = await fetchApp(new Request("http://127.0.0.1/"));
        expect(homeRes.status).toBe(200);
      }

      // Suppress unused warning for writeFileSync if needed.
      writeFileSync(join(dir, ".done"), "ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
