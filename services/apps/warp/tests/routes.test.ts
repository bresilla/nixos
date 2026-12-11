import { describe, expect, test } from "bun:test";
import { dirname, resolve } from "node:path";
import { createCsrfManager, loadSiteUi, type BaseConfig } from "../../../lib";
import { FixtureGateBackend } from "../src/backend";
import { createGateApp } from "../src/server";
import { buildHostsExport, buildSshExport } from "../src/views";

const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
const siteUiDir = process.env.SITE_UI || "";

function makeConfig(mode: "fixture" | "live" = "fixture"): BaseConfig {
  return {
    site: "warp",
    listen: "127.0.0.1:4180",
    hostname: "127.0.0.1",
    port: 4180,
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
  const backend = new FixtureGateBackend(fixturesDir);
  const csrf = createCsrfManager("warp-ui", Buffer.alloc(32, 9));
  return { config, backend, csrf, fetch: createGateApp({ config, assets, backend, csrf }) };
}

async function getSession(fetch: (req: Request) => Promise<Response>, path = "/") {
  const res = await fetch(new Request(`http://127.0.0.1:4180${path}`));
  const html = await res.text();
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const match = /name=csrf value="([^"]+)"/.exec(html);
  return { res, html, cookie, token: match?.[1] ?? "" };
}

async function postForm(
  fetch: (req: Request) => Promise<Response>,
  path: string,
  cookie: string,
  fields: Record<string, string>,
) {
  const body = new URLSearchParams(fields);
  return fetch(
    new Request(`http://127.0.0.1:4180${path}`, {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:4180",
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    }),
  );
}

describe("apps/gate (warp) routes", () => {
  test("renders every workspace and feature tab with full parity", async () => {
    const { fetch } = makeApp();

    const home = await getSession(fetch, "/");
    expect(home.res.status).toBe(200);
    expect(home.res.headers.get("x-frame-options")).toBe("DENY");
    expect(home.html).toContain("<title>meshes · warp</title>");
    expect(home.html).toContain("10.70.0.0/24");
    expect(home.html).toContain("lab-p2p");
    expect(home.html).toContain("pending approval");

    const p2pOnly = await getSession(fetch, "/?mode=p2p");
    expect(p2pOnly.html).toContain("lab-p2p");
    expect(p2pOnly.html).not.toContain("10.70.0.0/24");

    const managedWs = await getSession(fetch, "/-/mesh/11111111-1111-7111-8111-000000000001");
    expect(managedWs.res.status).toBe(200);
    expect(managedWs.html).toContain("demo.bresilla.app");
    expect(managedWs.html).toContain("metrics.core.warp");

    const managedRoutes = await getSession(fetch, "/-/mesh/11111111-1111-7111-8111-000000000001/routes");
    expect(managedRoutes.res.status).toBe(200);
    expect(managedRoutes.html).toContain("192.168.10.0/24");
    expect(managedRoutes.html).toContain("db.internal.warp");
    expect(managedRoutes.html).toContain("Exit Nodes");

    const managedEnroll = await getSession(fetch, "/-/mesh/11111111-1111-7111-8111-000000000001/connect");
    expect(managedEnroll.res.status).toBe(200);
    expect(managedEnroll.html).toContain("sudo warp enroll");

    const p2pWs = await getSession(fetch, "/-/p2p/lab-p2p");
    expect(p2pWs.res.status).toBe(200);
    expect(p2pWs.html).toContain("mac-mini");
    expect(p2pWs.html).toContain("Pending Join Requests");

    const p2pInv = await getSession(fetch, "/-/p2p/lab-p2p/invites");
    expect(p2pInv.res.status).toBe(200);
    expect(p2pInv.html).toContain("sudo warp join warp-inv1-lab-p2p-9f8e7d6c5b4a");

    const p2pFw = await getSession(fetch, "/-/p2p/lab-p2p/firewall");
    expect(p2pFw.res.status).toBe(200);
    expect(p2pFw.html).toContain("22,443,8080");

    const p2pUp = await getSession(fetch, "/-/p2p/lab-p2p/upgrade");
    expect(p2pUp.res.status).toBe(200);
    expect(p2pUp.html).toContain("Graduate to Central Control Plane");

    const devices = await getSession(fetch, "/devices");
    expect(devices.res.status).toBe(200);
    expect(devices.html).toContain("hive");
    expect(devices.html).toContain("pixel-9");

    const detail = await getSession(
      fetch,
      "/devices/a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef0001",
    );
    expect(detail.res.status).toBe(200);
    expect(detail.html).toContain("Posture Compliance");
    expect(detail.html).toContain("tag:server");
    expect(detail.html).toContain("fsn1");
    expect(detail.html).toContain("data-copy=\"dev-cli\"");

    // Expose tabs: Tunnels & Proxy Rules, Private Serves, SSH, File Transfers
    const exposeTunnels = await getSession(fetch, "/expose");
    expect(exposeTunnels.res.status).toBe(200);
    expect(exposeTunnels.html).toContain("demo.bresilla.app");
    expect(exposeTunnels.html).toContain("/api/*");

    const exposeServes = await getSession(fetch, "/expose/serves");
    expect(exposeServes.res.status).toBe(200);
    expect(exposeServes.html).toContain("metrics.core.warp");

    const exposeSsh = await getSession(fetch, "/expose/ssh");
    expect(exposeSsh.res.status).toBe(200);
    expect(exposeSsh.html).toContain("admins-ssh-servers");
    expect(exposeSsh.html).toContain("root@hive");

    const exposeTransfers = await getSession(fetch, "/expose/transfers");
    expect(exposeTransfers.res.status).toBe(200);
    expect(exposeTransfers.html).toContain("backup-2026-12-07.tar.zst");

    // Edges tabs: Public Edges, Domains & CA, Relays
    const edges = await getSession(fetch, "/edges");
    expect(edges.res.status).toBe(200);
    expect(edges.html).toContain("gate-eu-1");

    const domains = await getSession(fetch, "/edges/domains");
    expect(domains.res.status).toBe(200);
    expect(domains.html).toContain("bresilla.app");
    expect(domains.html).toContain("Bresilla Warp Mesh CA");

    const relays = await getSession(fetch, "/edges/relays");
    expect(relays.res.status).toBe(200);
    expect(relays.html).toContain("relay-fsn");

    // Security tabs: Access + Policy Simulator, Posture, Tags & Groups
    const sec = await getSession(
      fetch,
      "/security?sim_src=a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef0002&sim_dst=a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef0003&sim_proto=tcp&sim_port=443",
    );
    expect(sec.res.status).toBe(200);
    expect(sec.html).toContain("Policy Simulator");
    expect(sec.html).toContain("ALLOW");
    expect(sec.html).toContain("admins-full-mesh");

    const posture = await getSession(fetch, "/security/posture");
    expect(posture.res.status).toBe(200);
    expect(posture.html).toContain("disk-encryption");
    expect(posture.html).toContain("warp-min-version");

    const tags = await getSession(fetch, "/security/tags");
    expect(tags.res.status).toBe(200);
    expect(tags.html).toContain("tag:server");
    expect(tags.html).toContain("group:infra");

    const topo = await getSession(fetch, "/topology");
    expect(topo.res.status).toBe(200);
    expect(topo.html).toContain("<svg");
    expect(topo.html).toContain("Control Plane");
    expect(topo.html).toContain("P2P: lab-p2p");

    // Admin tabs: System, Users & Roles, API Keys, Audit Logs
    const ops = await getSession(fetch, "/ops");
    expect(ops.res.status).toBe(200);
    expect(ops.html).toContain("19/19 applied");

    const users = await getSession(fetch, "/ops/users");
    expect(users.res.status).toBe(200);
    expect(users.html).toContain("trim@bresilla.com");
    expect(users.html).toContain("operator");

    const keys = await getSession(fetch, "/ops/keys");
    expect(keys.res.status).toBe(200);
    expect(keys.html).toContain("deploy-bot");

    const logs = await getSession(fetch, "/ops/logs");
    expect(logs.res.status).toBe(200);
    expect(logs.html).toContain("ssh.session.start");

    const hosts = await fetch(new Request("http://127.0.0.1:4180/export/hosts"));
    expect(hosts.status).toBe(200);
    const hostsTxt = await hosts.text();
    expect(hostsTxt).toContain("10.70.0.2\thive.warp");
    expect(hostsTxt).toContain("10.71.0.2\tdb.internal.warp");
    expect(hostsTxt).toContain("10.88.0.2\tthinkpad.lab-p2p.p2p.warp");
  });

  test("supports full Central Managed lifecycle: orgs, networks, routes, devices, expose, domains/CA, security, admin", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/");
    const hiveId = "a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef0001";
    const coreId = "11111111-1111-7111-8111-000000000001";

    const badCsrf = await postForm(fetch, "/networks/create", cookie, {
      csrf: "invalid",
      org: "bresilla",
      name: "prod",
      cidr: "10.75.0.0/24",
    });
    expect(badCsrf.status).toBe(403);

    expect((await postForm(fetch, "/orgs/create", cookie, { csrf: token, name: "Studio", slug: "studio", quick_enroll: "1" })).status).toBe(303);

    const mkNet = await postForm(fetch, "/networks/create", cookie, {
      csrf: token,
      org: "studio",
      name: "prod",
      cidr: "10.75.0.0/24",
      mtu: "1280",
      default_action: "deny",
    });
    expect(mkNet.status).toBe(303);

    // Device tags, labels, exit node, consent
    expect((await postForm(fetch, `/devices/${hiveId}/tags/add`, cookie, { csrf: token, tag: "edge-gw" })).status).toBe(303);
    expect((await postForm(fetch, `/devices/${hiveId}/labels/set`, cookie, { csrf: token, key: "dc", value: "nbg1" })).status).toBe(303);
    expect((await postForm(fetch, `/devices/${hiveId}/exit-node`, cookie, { csrf: token, enabled: "0" })).status).toBe(303);
    expect((await postForm(fetch, `/devices/${hiveId}/consent`, cookie, { csrf: token, mode: "deny" })).status).toBe(303);

    // Subnet & Hostname routes
    expect((await postForm(fetch, "/routes/subnet/add", cookie, { csrf: token, network_id: coreId, endpoint_id: hiveId, cidr: "192.168.50.0/24", description: "Lab VLAN" })).status).toBe(303);
    expect((await postForm(fetch, "/routes/hostname/add", cookie, { csrf: token, network_id: coreId, endpoint_id: hiveId, hostname: "api.core.warp", target_ip: "10.70.0.2" })).status).toBe(303);

    // Expose: Tunnel + Proxy Rule + Private Serve + SSH Policy/Kill + File Transfer Accept
    expect((await postForm(fetch, "/tunnels/create", cookie, { csrf: token, endpoint_id: hiveId, local_port: "9090", protocol: "https", subdomain: "prom", basic_auth_user: "ops" })).status).toBe(303);
    expect((await postForm(fetch, "/tunnels/rules/add", cookie, { csrf: token, tunnel_id: "44444444-4444-7444-8444-000000000001", kind: "path", match_pattern: "/metrics/*", target_port: "9090", strip_prefix: "1" })).status).toBe(303);
    expect((await postForm(fetch, "/serves/create", cookie, { csrf: token, endpoint_id: hiveId, local_port: "3100", protocol: "https", internal_hostname: "loki.core.warp", access_mode: "tags", allowed_tags: "admin" })).status).toBe(303);
    expect((await postForm(fetch, "/ssh/sessions/ssh-001/kill", cookie, { csrf: token })).status).toBe(303);
    expect((await postForm(fetch, "/ssh/policies/add", cookie, { csrf: token, org: "bresilla", name: "ci-deploy", src: "tag:builder", dst: "tag:server", allowed_users: "deploy", record_session: "1", action: "allow" })).status).toBe(303);
    expect((await postForm(fetch, "/transfers/xfer-002/accept", cookie, { csrf: token })).status).toBe(303);

    // Edges, Custom Domains & Internal CA Rotate, Relays
    const mkEdge = await postForm(fetch, "/edges/create", cookie, { csrf: token, org: "bresilla", name: "gate-de-2", domain: "de.bresilla.app", region: "eu-central", capacity_limit: "150", ttl_minutes: "60" });
    expect(mkEdge.status).toBe(303);
    const edgePage = await (await fetch(new Request(`http://127.0.0.1:4180${mkEdge.headers.get("location")}`))).text();
    expect(edgePage).toContain("warp edge register --control-url https://warp.bresilla.com --token we_");
    expect((await postForm(fetch, "/domains/add", cookie, { csrf: token, org: "bresilla", domain: "custom.bresilla.com", tls_mode: "acme_http01" })).status).toBe(303);
    expect((await postForm(fetch, "/ca/rotate", cookie, { csrf: token, org: "bresilla" })).status).toBe(303);
    expect((await postForm(fetch, "/relays/create", cookie, { csrf: token, org: "bresilla", name: "relay-nbg", url: "https://relay-nbg.bresilla.com", region: "eu-central" })).status).toBe(303);

    // Security: Policy, Posture Definition & Enforcement, Tags & Node Groups
    expect((await postForm(fetch, "/policies/add", cookie, { csrf: token, org: "bresilla", network_id: coreId, name: "web-to-db", action: "allow", src: "tag:web", dst: "tag:db", protocol: "tcp", ports: "5432", priority: "150" })).status).toBe(303);
    expect((await postForm(fetch, "/posture/add", cookie, { csrf: token, org: "bresilla", name: "kernel-6", expression: "os_version >= 6.6", enforcement: "enforce", remediation: "Upgrade kernel" })).status).toBe(303);
    expect((await postForm(fetch, "/posture/enforcement", cookie, { csrf: token, mode: "enforce" })).status).toBe(303);
    expect((await postForm(fetch, "/tags/add", cookie, { csrf: token, org: "bresilla", name: "gpu", description: "GPU workers", auto_approve: "1" })).status).toBe(303);
    expect((await postForm(fetch, "/groups/add", cookie, { csrf: token, org: "bresilla", name: "builders", description: "Build fleet", members: "hive,thinkpad" })).status).toBe(303);

    // Admin: Users, Roles, API Keys, Ops
    expect((await postForm(fetch, "/users/invite", cookie, { csrf: token, name: "Alice", email: "alice@bresilla.com", role: "operator" })).status).toBe(303);
    expect((await postForm(fetch, "/roles/add", cookie, { csrf: token, org: "bresilla", name: "auditor", position: "200", permissions: "audit:read,device:read" })).status).toBe(303);
    const mkKey = await postForm(fetch, "/keys/create", cookie, { csrf: token, org: "bresilla", name: "terraform", scopes: "network:write,policy:write", ttl_days: "30" });
    expect(mkKey.status).toBe(303);
    const keyPage = await (await fetch(new Request(`http://127.0.0.1:4180${mkKey.headers.get("location")}`))).text();
    expect(keyPage).toContain("export WARP_API_KEY=&quot;wk_");

    const verifyAudit = await postForm(fetch, "/ops/audit-verify", cookie, { csrf: token, org: "bresilla" });
    expect(verifyAudit.status).toBe(303);
    const verifyMsg = new URL(verifyAudit.headers.get("location") ?? "", "http://127.0.0.1:4180").searchParams.get("msg");
    expect(verifyMsg).toContain("Audit chain verified");

    const snap = (await (await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).json()) as {
      tunnels: Array<{ subdomain: string }>;
      tunnel_rules: Array<{ match_pattern: string }>;
      serves: Array<{ internal_hostname: string }>;
      domains: Array<{ domain: string }>;
      internal_cas: Array<{ status: string }>;
      ssh_sessions: Array<{ id: string; status: string }>;
      transfers: Array<{ id: string; status: string }>;
      posture_definitions: Array<{ name: string }>;
      tags: Array<{ name: string }>;
      node_groups: Array<{ name: string }>;
      users: Array<{ email: string }>;
      roles: Array<{ name: string }>;
      api_keys: Array<{ name: string }>;
      ops: { posture_enforcement: string };
    };
    expect(snap.tunnels.some((t) => t.subdomain === "prom")).toBe(true);
    expect(snap.tunnel_rules.some((r) => r.match_pattern === "/metrics/*")).toBe(true);
    expect(snap.serves.some((s) => s.internal_hostname === "loki.core.warp")).toBe(true);
    expect(snap.domains.some((d) => d.domain === "custom.bresilla.com")).toBe(true);
    expect(snap.internal_cas.some((c) => c.status === "rotated")).toBe(true);
    expect(snap.ssh_sessions.find((s) => s.id === "ssh-001")?.status).toBe("terminated");
    expect(snap.transfers.find((x) => x.id === "xfer-002")?.status).toBe("completed");
    expect(snap.posture_definitions.some((p) => p.name === "kernel-6")).toBe(true);
    expect(snap.ops.posture_enforcement).toBe("enforce");
    expect(snap.tags.some((t) => t.name === "gpu")).toBe(true);
    expect(snap.node_groups.some((g) => g.name === "builders")).toBe(true);
    expect(snap.users.some((u) => u.email === "alice@bresilla.com")).toBe(true);
    expect(snap.roles.some((r) => r.name === "auditor")).toBe(true);
    expect(snap.api_keys.some((k) => k.name === "terraform")).toBe(true);
  });

  test("supports full Direct P2P Mesh lifecycle: create, invite, join, accept request, firewall, upgrade-to-managed, leave", async () => {
    const { fetch } = makeApp();
    const { cookie, token } = await getSession(fetch, "/");

    const createP2p = await postForm(fetch, "/p2p/create", cookie, {
      csrf: token,
      name: "field-mesh",
      cidr: "10.88.5.0/24",
      hostname: "hive",
      open: "1",
    });
    expect(createP2p.status).toBe(303);
    expect(createP2p.headers.get("location")).toContain("/-/p2p/field-mesh");
    const createPage = await (await fetch(new Request(`http://127.0.0.1:4180${createP2p.headers.get("location")}`))).text();
    expect(createPage).toContain("sudo warp join warp-inv1-field-mesh-");

    expect((await postForm(fetch, "/p2p/field-mesh/invite", cookie, { csrf: token, expires: "7d", reusable: "1", require_approval: "1" })).status).toBe(303);
    expect((await postForm(fetch, "/p2p/join", cookie, { csrf: token, invite_code: "warp-inv1-remote-99aabbccdd", hostname: "hive" })).status).toBe(303);
    expect(
      (await postForm(fetch, "/p2p/lab-p2p/accept", cookie, {
        csrf: token,
        peer_id: "c0c1c2c3c4c50123456789abcdef0123456789abcdef0123456789abcdef2001",
      })).status,
    ).toBe(303);
    expect(
      (await postForm(fetch, "/p2p/field-mesh/firewall/add", cookie, {
        csrf: token,
        direction: "inbound",
        action: "allow",
        protocol: "tcp",
        ports: "22,8080",
        peer: "*",
      })).status,
    ).toBe(303);

    const upgradeRes = await postForm(fetch, "/p2p/field-mesh/upgrade", cookie, { csrf: token, target_network_id: "" });
    expect(upgradeRes.status).toBe(303);
    const upPage = await (await fetch(new Request(`http://127.0.0.1:4180${upgradeRes.headers.get("location")}`))).text();
    expect(upPage).toContain("sudo warp upgrade-to-managed --control-url https://warp.bresilla.com --token wt_");

    expect((await postForm(fetch, "/p2p/remote/leave", cookie, { csrf: token })).status).toBe(303);

    const snap = (await (await fetch(new Request("http://127.0.0.1:4180/api/snapshot"))).json()) as {
      networks: Array<{ name: string }>;
      direct_meshes: Array<{ name: string; peers: Array<{ hostname: string }>; pending_requests: unknown[] }>;
    };
    expect(snap.networks.some((n) => n.name === "field-mesh")).toBe(true);
    const lab = snap.direct_meshes.find((m) => m.name === "lab-p2p");
    expect(lab?.pending_requests.length).toBe(0);
    expect(lab?.peers.some((p) => p.hostname === "mac-mini")).toBe(true);
    expect(snap.direct_meshes.some((m) => m.name === "remote")).toBe(false);
  });

  test("gates all routes to gate admins in live mode", async () => {
    const { fetch } = makeApp("live");
    const anon = await fetch(new Request("http://127.0.0.1:4180/"));
    expect(anon.status).toBe(403);

    const allowed = await fetch(
      new Request("http://127.0.0.1:4180/", {
        headers: {
          "x-forwarded-preferred-username": "bresilla",
          "x-forwarded-groups": "warp_admin",
        },
      }),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("content-security-policy")).toContain("'nonce-");
  });

  test("binds issuedStore secrets to creator, rejects open redirects, sanitizes SSH exports, and bounds POST bodies", async () => {
    const { fetch, backend } = makeApp("live");
    const aliceHeaders = { "x-forwarded-preferred-username": "alice", "x-forwarded-groups": "warp_admin" };
    const bobHeaders = { "x-forwarded-preferred-username": "bob", "x-forwarded-groups": "warp_admin" };

    const seed = await fetch(new Request("http://127.0.0.1:4180/ops/keys", { headers: aliceHeaders }));
    const cookie = (seed.headers.get("set-cookie") || "").split(";")[0];
    const token = (await seed.text()).match(/name=csrf value="([^"]+)"/)![1];

    const mintRes = await fetch(
      new Request("http://127.0.0.1:4180/keys/create", {
        method: "POST",
        headers: {
          ...aliceHeaders,
          origin: "http://127.0.0.1:4180",
          cookie,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ csrf: token, org: "bresilla", name: "alice-key", scopes: "network:read", ttl_days: "30" }).toString(),
      }),
    );
    expect(mintRes.status).toBe(303);
    const issuedLoc = mintRes.headers.get("location")!;

    const bobPeek = await (await fetch(new Request(`http://127.0.0.1:4180${issuedLoc}`, { headers: bobHeaders }))).text();
    expect(bobPeek).not.toContain("WARP_API_KEY");

    const aliceRead = await (await fetch(new Request(`http://127.0.0.1:4180${issuedLoc}`, { headers: aliceHeaders }))).text();
    expect(aliceRead).toContain("WARP_API_KEY");

    const openRedir = await fetch(
      new Request("http://127.0.0.1:4180/ops/audit-verify", {
        method: "POST",
        headers: {
          ...aliceHeaders,
          origin: "http://127.0.0.1:4180",
          cookie,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ csrf: token, org: "bresilla", back: "/\\evil.example" }).toString(),
      }),
    );
    expect(openRedir.status).toBe(303);
    expect(openRedir.headers.get("location")).toMatch(/^\/ops\?msg=/);

    const huge = await fetch(
      new Request("http://127.0.0.1:4180/orgs/create", {
        method: "POST",
        headers: {
          ...aliceHeaders,
          origin: "http://127.0.0.1:4180",
          cookie,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `csrf=${token}&name=${"x".repeat(20_000)}`,
      }),
    );
    expect(huge.status).toBe(413);

    const snap = await backend.snapshot();
    snap.devices.push({
      ...snap.devices[0],
      name: "evil\nProxyCommand id",
      assigned_ip: "10.70.0.99",
    });
    snap.devices.push({
      ...snap.devices[0],
      name: "badip",
      assigned_ip: "10.70.0.99\nProxyCommand sh",
    });
    expect(buildSshExport(snap)).not.toContain("ProxyCommand");
    expect(buildHostsExport(snap)).not.toContain("ProxyCommand");
  });
});
