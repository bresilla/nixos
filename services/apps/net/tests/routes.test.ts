import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureNetBackend } from "../src/backend";
import { createNetApp } from "../src/server";
import { buildHostsExport, buildSshExport } from "../src/views";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeConfig(mode: "fixture" | "live" = "fixture"): BaseConfig {
  return {
    service: "net",
    listenHost: "127.0.0.1",
    listenPort: 4180,
    mode,
    siteUiDir,
    fixturesDir,
    devUser: mode === "fixture" ? "bresilla" : null,
    devRoles: mode === "fixture" ? ["admin"] : [],
  };
}

function makeApp(mode: "fixture" | "live" = "fixture") {
  const config = makeConfig(mode);
  const assets = loadSiteUi(config.siteUiDir);
  const backend = new FixtureNetBackend(fixturesDir);
  const csrf = createCsrfManager("net-ui", Buffer.alloc(32, 7));
  return { config, backend, csrf, fetch: createNetApp({ config, assets, backend, csrf }) };
}

describe("apps/net routes", () => {
  test("renders overhauled Peers, Peer Detail, Groups IPAM, Access tester, Topology SVG, Ops, and Exports", async () => {
    const { fetch } = makeApp();

    const root = await fetch(new Request("http://127.0.0.1:4180/"));
    expect(root.status).toBe(303);
    expect(root.headers.get("location")).toBe("/skynet0/");

    const peers = await fetch(new Request("http://127.0.0.1:4180/skynet0/"));
    expect(peers.status).toBe(200);
    expect(peers.headers.get("x-frame-options")).toBe("DENY");
    expect(peers.headers.get("cache-control")).toBe("no-store");
    const peersHtml = await peers.text();
    expect(peersHtml).toContain("class=kpis");
    expect(peersHtml).toContain("1 expired invitation");
    expect(peersHtml).toContain("skynet0");
    expect(peersHtml).toContain("skynet1");
    expect(peersHtml).toContain("gate.bresilla.com:42793");
    expect(peersHtml).toContain("hive");
    expect(peersHtml).toContain("tron");
    expect(peersHtml).toContain("stale-invite");
    expect(peersHtml).toContain("old-laptop");

    const filtered = await fetch(new Request("http://127.0.0.1:4180/skynet0/?q=tron&state=online&group=builders&sort=traffic"));
    expect(filtered.status).toBe(200);
    const filteredHtml = await filtered.text();
    expect(filteredHtml).toContain("tron");
    expect(filteredHtml).not.toContain("old-laptop");

    const detail = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/peer/hive"));
    expect(detail.status).toBe(200);
    const detailHtml = await detail.text();
    expect(detailHtml).toContain("Identity &amp; WireGuard");
    expect(detailHtml).toContain("10.20.1.1");
    expect(detailHtml).toContain("192.168.1.10:42795");
    expect(detailHtml).toContain("Reachability");
    expect(detailHtml).toContain("innernet admin");
    expect(detailHtml).toContain("ssh 10.20.1.1");

    const groups = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/groups"));
    expect(groups.status).toBe(200);
    const groupsHtml = await groups.text();
    expect(groupsHtml).toContain("group-grid");
    expect(groupsHtml).toContain("ipam-bar");
    expect(groupsHtml).toContain("New group");
    expect(groupsHtml).toContain("builders");
    expect(groupsHtml).toContain("next 10.20.3.1");

    const accessAllowed = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/access?from=hive&to=tron"));
    expect(accessAllowed.status).toBe(200);
    const accessAllowedHtml = await accessAllowed.text();
    expect(accessAllowedHtml).toContain("table class=matrix");
    expect(accessAllowedHtml).toContain("Allowed");
    expect(accessAllowedHtml).toContain("infra ↔ builders");

    const accessBlocked = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/access?from=tron&to=fair"));
    expect(accessBlocked.status).toBe(200);
    const accessBlockedHtml = await accessBlocked.text();
    expect(accessBlockedHtml).toContain("Blocked");
    expect(accessBlockedHtml).toContain("Allow builders ↔ workstations");

    const topo = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/topology"));
    expect(topo.status).toBe(200);
    const topoHtml = await topo.text();
    expect(topoHtml).toContain("topo-svg");
    expect(topoHtml).toContain("topo-edge");
    expect(topoHtml).toContain("topo-node hub");

    const ops = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/ops"));
    expect(ops.status).toBe(200);
    const opsHtml = await ops.text();
    expect(opsHtml).toContain("42793/udp");
    expect(opsHtml).toContain("db.age");
    expect(opsHtml).toContain("to-gopass.sh skynet0");

    const hosts = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/export/hosts"));
    expect(hosts.status).toBe(200);
    const hostsText = await hosts.text();
    expect(hostsText).toContain("10.20.1.1\thive.skynet0 hive");
    expect(hostsText).not.toContain("old-laptop");

    const ssh = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/export/ssh"));
    expect(ssh.status).toBe(200);
    expect(await ssh.text()).toContain("Host hive hive.skynet0\n  HostName 10.20.1.1");

    const api = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/api/snapshot"));
    expect(api.status).toBe(200);
    const json = (await api.json()) as { net: string; peers: unknown[] };
    expect(json.net).toBe("skynet0");
    expect(json.peers.length).toBe(9);
  });

  test("gates all routes to net admins and supports static IP invite, peer mutations, group CRUD, and access mutations", async () => {
    const { fetch } = makeApp("live");

    const anon = await fetch(new Request("http://127.0.0.1:4180/skynet0/"));
    expect(anon.status).toBe(403);
    const anonApi = await fetch(new Request("http://127.0.0.1:4180/skynet0/-/api/snapshot"));
    expect(anonApi.status).toBe(403);

    const seedRes = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/", {
        headers: { "x-forwarded-preferred-username": "bresilla", "x-forwarded-groups": "admin" },
      }),
    );
    expect(seedRes.status).toBe(200);
    const cookie = (seedRes.headers.get("set-cookie") || "").split(";")[0];
    const seedHtml = await seedRes.text();
    const csrf = seedHtml.match(/name=csrf value="([a-f0-9]+)"/)![1];

    const adminHeaders = {
      "x-forwarded-preferred-username": "bresilla",
      "x-forwarded-groups": "admin",
      cookie,
      origin: "http://127.0.0.1:4180",
      "content-type": "application/x-www-form-urlencoded",
    };

    const invited = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/new", {
        method: "POST",
        headers: adminHeaders,
        body: new URLSearchParams({ csrf, name: "nova", group: "builders", ip: "10.20.3.20", expires: "7d", admin: "1" }).toString(),
      }),
    );
    expect(invited.status).toBe(200);
    const inviteHtml = await invited.text();
    expect(inviteHtml).toContain("Invitation for nova");
    expect(inviteHtml).toContain("10.20.3.20/16");

    const renamed = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/peer/nova/rename", {
        method: "POST",
        headers: adminHeaders,
        body: new URLSearchParams({ csrf, new: "nova2" }).toString(),
      }),
    );
    expect(renamed.status).toBe(303);
    expect(renamed.headers.get("location")).toBe("/skynet0/?msg=renamed%20nova%20to%20nova2");

    const disabled = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/peer/nova2/disable", {
        method: "POST",
        headers: adminHeaders,
        body: new URLSearchParams({ csrf }).toString(),
      }),
    );
    expect(disabled.status).toBe(303);
    expect(disabled.headers.get("location")).toBe("/skynet0/?msg=disabled%20nova2");

    const addedGroup = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/groups", {
        method: "POST",
        headers: adminHeaders,
        body: new URLSearchParams({ csrf, name: "lab", cidr: "10.20.9.0/24", parent: "skynet0" }).toString(),
      }),
    );
    expect(addedGroup.status).toBe(303);
    expect(addedGroup.headers.get("location")).toBe("/skynet0/-/groups?msg=added%20group%20lab");

    const allow = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/access", {
        method: "POST",
        headers: adminHeaders,
        body: new URLSearchParams({ csrf, a: "5", b: "6" }).toString(),
      }),
    );
    expect(allow.status).toBe(303);
    expect(allow.headers.get("location")).toBe("/skynet0/-/access?msg=allowed");
  });

  test("sanitizes SSH/hosts exports, sets CSP nonces, and bounds POST body size", async () => {
    const { fetch, backend } = makeApp("fixture");
    const res = await fetch(new Request("http://127.0.0.1:4180/skynet0/"));
    expect(res.headers.get("content-security-policy")).toContain("'nonce-");

    const snap = await backend.snapshot("skynet0");
    snap.peers.push({
      ...snap.peers[0],
      name: "evil\nProxyCommand id",
      ip: "10.20.1.99",
      disabled: false,
    });
    snap.peers.push({
      ...snap.peers[0],
      name: "badip",
      ip: "10.20.1.99\nProxyCommand sh",
      disabled: false,
    });
    const ssh = buildSshExport(snap);
    const hosts = buildHostsExport(snap);
    expect(ssh).not.toContain("ProxyCommand");
    expect(hosts).not.toContain("ProxyCommand");
    expect(ssh).toContain("Host hive hive.skynet0");

    const seed = await fetch(new Request("http://127.0.0.1:4180/skynet0/"));
    const cookie = (seed.headers.get("set-cookie") || "").split(";")[0];
    const html = await seed.text();
    const csrf = html.match(/name=csrf value="([a-f0-9]+)"/)![1];
    const huge = await fetch(
      new Request("http://127.0.0.1:4180/skynet0/-/new", {
        method: "POST",
        headers: {
          cookie,
          origin: "http://127.0.0.1:4180",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `csrf=${csrf}&name=${"a".repeat(20_000)}`,
      }),
    );
    expect(huge.status).toBe(413);
  });
});
