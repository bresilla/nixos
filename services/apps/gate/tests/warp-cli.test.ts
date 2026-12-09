import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveGateBackend } from "../src/backend";

describe("apps/gate LiveGateBackend", () => {
  test("invokes warp admin and p2p subcommands across every operation with exact argv and parses JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warp-cli-test-"));
    const logFile = join(dir, "argv.log");
    const fakeBin = join(dir, "warp");

    const script = `#!/bin/sh
echo "$*" >> "${logFile}"
case "$*" in
  *"admin "*"snapshot"*)
    cat <<'EOF'
{"stats":{"organizations":1,"networks":1,"devices_total":1,"devices_online":1,"edges_total":1,"edges_healthy":1,"relays_total":1,"relays_healthy":1,"tunnels_total":1,"tunnels_active":1,"enrollment_tokens_active":1,"policies":1},"organizations":[{"id":"org-1","name":"Home","slug":"home","quick_enroll_enabled":true,"snapshot_version":1,"created_at":"2026-12-07T00:00:00Z"}],"networks":[{"id":"11111111-1111-7111-8111-000000000001","organization_id":"org-1","name":"core","cidr":"10.70.0.0/24","mtu":1280,"default_action":"allow","version":1,"created_at":"2026-12-07T00:00:00Z"}],"edges":[],"relays":[],"devices":[{"endpoint_id":"ep-1","organization_id":"org-1","name":"hive","device_type":"agent","tenant_ipv6":"fd7a::1","public_ip":"1.2.3.4","agent_connected":true,"last_seen":"2026-12-07T00:00:00Z","network_id":"11111111-1111-7111-8111-000000000001","assigned_ip":"10.70.0.2","membership_status":"active","tags":["infra"],"labels":{"env":"prod"},"exit_node":true,"send_consent":"auto_accept"}],"tunnels":[],"tunnel_rules":[],"serves":[],"subnet_routes":[],"hostname_routes":[],"domains":[],"internal_cas":[],"ssh_sessions":[],"ssh_policies":[],"transfers":[],"tags":[],"node_groups":[],"posture_definitions":[],"posture_evaluations":[],"users":[],"roles":[],"api_keys":[],"audit_logs":[],"enrollment_tokens":[],"policies":[],"ops":{"posture_enforcement":"enforce","migrations_applied":20,"migrations_total":20,"last_audit_verified_at":null,"last_audit_events":4,"last_audit_ok":true}}
EOF
    ;;
  *"status --peers --json"*)
    echo '{"mode":"direct","endpoint_id":"aaaa","hostname":"hive","data_plane_up":true,"networks":[{"network_id":"p2p-1","network_name":"lab","ip":"10.88.0.1","cidr":"10.88.0.0/24","mode":"direct","role":"coordinator","peers":[{"endpoint_id":"bbbb","hostname":"thinkpad","ip":"10.88.0.2","online":true,"path":"direct","latency_ms":2.5,"keep_alive":false}]}]}'
    ;;
  *"firewall show"*)
    printf 'enabled=true\nconntrack=1 allowed=5 denied=0 rejected=0 suggested=0\n0: inbound allow tcp ports=Some("22") peer=None\n'
    ;;
  *"requests "*"lab"*)
    printf '0: cccc laptop-guest\n'
    ;;
  *"admin --json gen-key"*)
    echo '{"policy_key_base64":"AAAA","policy_pubkey_hex":"BBBB","service_secret_hex":"CCCC","audit_hmac_key_hex":"DDDD"}'
    ;;
  *"route subnet-add"*)
    echo '{"id":"sub-1","network_id":"11111111-1111-7111-8111-000000000001","endpoint_id":"ep-1","cidr":"192.168.10.0/24","description":"lan","enabled":true}'
    ;;
  *"route hostname-add"*)
    echo '{"id":"host-1","network_id":"11111111-1111-7111-8111-000000000001","endpoint_id":"ep-1","hostname":"nas.internal","target_ip":"10.70.0.10","enabled":true}'
    ;;
  *"tunnel create"*)
    echo '{"id":"tun-1","organization_id":"org-1","network_id":"11111111-1111-7111-8111-000000000001","endpoint_id":"ep-1","edge_id":"edge-1","local_port":8080,"protocol":"https","subdomain":"app","public_hostname":"app.bresilla.app","status":"active","basic_auth_user":"admin","error_message":null,"expires_at":null,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"tunnel rule-add"*)
    echo '{"id":"rule-1","tunnel_id":"tun-1","kind":"path","match_pattern":"/api/*","target_port":9090,"strip_prefix":true,"priority":100,"enabled":true}'
    ;;
  *"serve create"*)
    echo '{"id":"srv-1","organization_id":"org-1","network_id":"11111111-1111-7111-8111-000000000001","endpoint_id":"ep-1","local_port":3000,"protocol":"https","internal_hostname":"metrics.internal","access_mode":"tags","allowed_tags":["infra"],"status":"active","active_sessions":0,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"ssh policy-add"*)
    echo '{"id":"sshp-1","organization_id":"org-1","network_id":"11111111-1111-7111-8111-000000000001","name":"ops-ssh","src":"tag:ops","dst":"tag:infra","allowed_users":["root","admin"],"record_session":true,"action":"allow","priority":100}'
    ;;
  *"domain add"*)
    echo '{"id":"dom-1","organization_id":"org-1","domain":"apps.example.com","edge_id":"edge-1","tls_mode":"acme_http01","verified":false,"cert_valid_until":null,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"ca rotate"*)
    echo '{"id":"ca-1","organization_id":"org-1","common_name":"home Internal CA","fingerprint":"sha256:abcd","status":"active","not_after":"2031-12-08T00:00:00Z","issued_certs":0,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"policy add"*)
    echo '{"id":"pol-1","organization_id":"org-1","network_id":"11111111-1111-7111-8111-000000000001","name":"allow-https","action":"allow","src":"tag:infra","dst":"*","protocol":"tcp","ports":"443","priority":50,"enabled":true}'
    ;;
  *"posture add"*)
    echo '{"id":"pos-1","organization_id":"org-1","network_id":null,"name":"disk-enc","expression":"disk.encrypted == true","enforcement":"enforce","remediation":"enable LUKS","enabled":true}'
    ;;
  *"tag add"*)
    echo '{"id":"tag-1","organization_id":"org-1","name":"infra","description":"core hosts","auto_approve":true,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"group add"*)
    echo '{"id":"grp-1","organization_id":"org-1","name":"edge-pool","description":"ha group","endpoint_ids":["ep-1","ep-2"]}'
    ;;
  *"user invite"*)
    echo '{"id":"usr-1","name":"Alice","email":"alice@example.com","role":"admin","status":"invited","last_active_at":null,"created_at":"2026-12-08T00:00:00Z"}'
    ;;
  *"role add"*)
    echo '{"id":"role-1","organization_id":"org-1","name":"operator","position":20,"permissions":["devices:read","tunnels:write"]}'
    ;;
  *"api-key create"*)
    echo '{"api_key":{"id":"key-1","organization_id":"org-1","name":"ci","prefix":"wk_123456789","scopes":["devices:read"],"expires_at":"2027-03-08T00:00:00Z","revoked_at":null,"created_at":"2026-12-08T00:00:00Z"},"secret":"wk_1234567890abcdef","expires_at":"2027-03-08T00:00:00Z"}'
    ;;
  *"invite "*"lab"*)
    echo "warp-inv1-lab-abcdef"
    ;;
  *)
    echo '{"ok":true}'
    ;;
esac
`;
    writeFileSync(fakeBin, script, "utf8");
    chmodSync(fakeBin, 0o755);

    try {
      const backend = new LiveGateBackend({
        warpBin: fakeBin,
        databaseUrl: "postgresql:///warp?host=/run/postgresql",
        controlUrl: "https://gate.bresilla.com",
        edgeDomain: "bresilla.app",
      });

      const snap = await backend.snapshot();
      expect(snap.networks.length).toBe(1);
      expect(snap.networks[0]!.name).toBe("core");
      expect(snap.devices[0]!.tags).toEqual(["infra"]);
      expect(snap.devices[0]!.exit_node).toBe(true);
      expect(snap.ops.posture_enforcement).toBe("enforce");
      expect(snap.ops.migrations_applied).toBe(20);
      expect(snap.direct_meshes.length).toBe(1);
      expect(snap.direct_meshes[0]!.name).toBe("lab");
      expect(snap.direct_meshes[0]!.peers[0]!.hostname).toBe("thinkpad");
      expect(snap.direct_meshes[0]!.pending_requests[0]!.peer_id).toBe("cccc");
      expect(snap.direct_meshes[0]!.firewall_rules[0]!.ports).toBe("22");

      await backend.addDeviceTag("ep-1", "gpu");
      await backend.removeDeviceTag("ep-1", "gpu");
      await backend.setDeviceLabel("ep-1", "tier", "core");
      await backend.deleteDeviceLabel("ep-1", "tier");
      await backend.setExitNode("ep-1", true);
      await backend.setSendConsent("ep-1", "auto_accept");

      const sub = await backend.addSubnetRoute("11111111-1111-7111-8111-000000000001", "ep-1", "192.168.10.0/24", "lan");
      expect(sub.cidr).toBe("192.168.10.0/24");
      await backend.deleteSubnetRoute("sub-1");

      const hroute = await backend.addHostnameRoute("11111111-1111-7111-8111-000000000001", "ep-1", "nas.internal", "10.70.0.10");
      expect(hroute.hostname).toBe("nas.internal");
      await backend.deleteHostnameRoute("host-1");

      const tun = await backend.createTunnel("ep-1", 8080, "https", "app", "edge-1", "admin");
      expect(tun.public_hostname).toBe("app.bresilla.app");
      const trule = await backend.addTunnelRule("tun-1", "path", "/api/*", 9090, true);
      expect(trule.match_pattern).toBe("/api/*");
      await backend.deleteTunnelRule("rule-1");

      const srv = await backend.createServe("ep-1", 3000, "https", "metrics.internal", "tags", ["infra"]);
      expect(srv.internal_hostname).toBe("metrics.internal");
      await backend.deleteServe("srv-1");

      await backend.killSshSession("sess-1");
      const sshPol = await backend.addSshPolicy("org-1", "ops-ssh", "tag:ops", "tag:infra", ["root", "admin"], true, "allow");
      expect(sshPol.name).toBe("ops-ssh");
      await backend.deleteSshPolicy("sshp-1");

      await backend.decideTransfer("xfer-1", "accept");

      const dom = await backend.addDomain("org-1", "apps.example.com", "edge-1", "acme_http01");
      expect(dom.domain).toBe("apps.example.com");
      await backend.deleteDomain("dom-1");

      const ca = await backend.rotateInternalCa("org-1");
      expect(ca.fingerprint).toBe("sha256:abcd");

      const pol = await backend.addPolicyRule("org-1", "11111111-1111-7111-8111-000000000001", "allow-https", "allow", "tag:infra", "*", "tcp", "443", 50);
      expect(pol.name).toBe("allow-https");
      await backend.deletePolicyRule("pol-1");

      const pos = await backend.addPostureDefinition("org-1", null, "disk-enc", "disk.encrypted == true", "enforce", "enable LUKS");
      expect(pos.name).toBe("disk-enc");
      await backend.deletePostureDefinition("pos-1");
      await backend.setPostureEnforcement("enforce");

      const tag = await backend.addTagDefinition("org-1", "infra", "core hosts", true);
      expect(tag.name).toBe("infra");
      await backend.deleteTagDefinition("tag-1");

      const grp = await backend.addNodeGroup("org-1", "edge-pool", "ha group", ["ep-1", "ep-2"]);
      expect(grp.endpoint_ids).toEqual(["ep-1", "ep-2"]);
      await backend.deleteNodeGroup("grp-1");

      const usr = await backend.inviteUser("Alice", "alice@example.com", "admin");
      expect(usr.email).toBe("alice@example.com");
      await backend.setUserRole("usr-1", "owner");
      await backend.deleteUser("usr-1");

      const role = await backend.addRole("org-1", "operator", 20, ["devices:read", "tunnels:write"]);
      expect(role.name).toBe("operator");
      await backend.deleteRole("role-1");

      const key = await backend.createApiKey("org-1", "ci", ["devices:read"], 90);
      expect(key.token).toBe("wk_1234567890abcdef");
      await backend.revokeApiKey("key-1");

      const keys = await backend.generateKeys();
      expect(keys.token).toBe("AAAA");

      const inv = await backend.mintP2pInvite("lab", "24h", true, true);
      expect(inv.token).toBe("warp-inv1-lab-abcdef");

      const calls = readFileSync(logFile, "utf8");
      expect(calls).toContain("admin --database-url postgresql:///warp?host=/run/postgresql --json snapshot");
      expect(calls).toContain("device tag-add -- ep-1 gpu");
      expect(calls).toContain("device tag-remove -- ep-1 gpu");
      expect(calls).toContain("device label-set -- ep-1 tier core");
      expect(calls).toContain("device label-delete -- ep-1 tier");
      expect(calls).toContain("device exit-node --enabled=true -- ep-1");
      expect(calls).toContain("device send-consent --mode auto_accept -- ep-1");
      expect(calls).toContain("route subnet-add --network 11111111-1111-7111-8111-000000000001 --endpoint ep-1 --cidr 192.168.10.0/24 --description lan");
      expect(calls).toContain("route subnet-delete -- sub-1");
      expect(calls).toContain("route hostname-add --network 11111111-1111-7111-8111-000000000001 --endpoint ep-1 --hostname nas.internal --target-ip 10.70.0.10");
      expect(calls).toContain("route hostname-delete -- host-1");
      expect(calls).toContain("tunnel create --endpoint ep-1 --local-port 8080 --protocol https --subdomain app --domain bresilla.app --edge edge-1 --basic-auth-user admin");
      expect(calls).toContain("tunnel rule-add --tunnel tun-1 --kind path --match /api/* --target-port 9090 --strip-prefix");
      expect(calls).toContain("tunnel rule-delete -- rule-1");
      expect(calls).toContain("serve create --endpoint ep-1 --local-port 3000 --protocol https --hostname metrics.internal --access-mode tags --allowed-tag infra");
      expect(calls).toContain("serve delete -- srv-1");
      expect(calls).toContain("ssh kill -- sess-1");
      expect(calls).toContain("ssh policy-add --org org-1 --name ops-ssh --src tag:ops --dst tag:infra --action allow --user root --user admin --record");
      expect(calls).toContain("ssh policy-delete -- sshp-1");
      expect(calls).toContain("transfer decide --decision accept -- xfer-1");
      expect(calls).toContain("domain add --org org-1 --domain apps.example.com --tls-mode acme_http01 --edge edge-1");
      expect(calls).toContain("domain delete -- dom-1");
      expect(calls).toContain("ca rotate --org org-1");
      expect(calls).toContain("policy add --org org-1 --name allow-https --action allow --src tag:infra --dst * --protocol tcp --ports 443 --priority 50 --network 11111111-1111-7111-8111-000000000001");
      expect(calls).toContain("policy delete -- pol-1");
      expect(calls).toContain("posture add --org org-1 --name disk-enc --expression disk.encrypted == true --enforcement enforce --remediation enable LUKS");
      expect(calls).toContain("posture delete -- pos-1");
      expect(calls).toContain("posture enforcement --mode enforce");
      expect(calls).toContain("tag add --org org-1 --name infra --description core hosts --auto-approve");
      expect(calls).toContain("tag delete -- tag-1");
      expect(calls).toContain("group add --org org-1 --name edge-pool --description ha group --endpoint ep-1 --endpoint ep-2");
      expect(calls).toContain("group delete -- grp-1");
      expect(calls).toContain("user invite --name Alice --email alice@example.com --role admin");
      expect(calls).toContain("user set-role --role owner -- usr-1");
      expect(calls).toContain("user delete -- usr-1");
      expect(calls).toContain("role add --org org-1 --name operator --position 20 --permission devices:read --permission tunnels:write");
      expect(calls).toContain("role delete -- role-1");
      expect(calls).toContain("api-key create --org org-1 --name ci --ttl-days 90 --scope devices:read");
      expect(calls).toContain("api-key revoke -- key-1");
      expect(calls).toContain("status --peers --json");
      expect(calls).toContain("firewall show");
      expect(calls).toContain("requests -- lab");
      expect(calls).toContain("invite --expires 24h --reusable --require-approval -- lab");

      await expect(backend.deleteOrg("--database-url=evil")).rejects.toThrow();
      await expect(backend.addDeviceTag("ep-1", "--admin")).rejects.toThrow();
      await expect(backend.setDeviceLabel("ep-1", "-bad", "val")).rejects.toThrow();
      await expect(backend.addSubnetRoute("net-1", "ep-1", "not-a-cidr", "lan")).rejects.toThrow();
      await expect(backend.addHostnameRoute("net-1", "ep-1", "ok.internal", "not-an-ip")).rejects.toThrow();
      await expect(backend.createRelay("org-1", "relay-1", "http://insecure.example", "eu", 60)).rejects.toThrow();
      await expect(backend.addDomain("org-1", "-evil.example", null, "acme_http01")).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
