import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NetCliBackend,
  parseInnernetAssociations,
  parseInnernetCidrs,
  parseInnernetShow,
  parseWgDump,
} from "../src/backend";

function makeMockInnernet(dir: string) {
  const bin = join(dir, "innernet");
  const log = join(dir, "innernet.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(log)}
cmd="$1"
case "$cmd" in
  list-cidrs)
    cat <<'EOF'
[*] Fetching CIDRs
10.20.0.0/16 skynet0
├── 10.20.0.1/32 innernet-server
├── 10.20.1.0/24 infra
├── 10.20.2.0/24 hosts
└── 10.20.3.0/24 empty-group
EOF
    ;;
  show)
    cat <<'EOF'
10.20.0.0/16 skynet0
├── 10.20.0.1/32 innernet-server
│   └── ◉ innernet-server (10.20.0.1)
│       endpoint: gate.bresilla.com:42793
│       public key: pk-srv
├── 10.20.1.0/24 infra
│   ├── ◉ hive (10.20.1.10) [admin]
│   │   public key: pk-hive
│   │   candidates: 198.51.100.10:42795
│   │   persistent keepalive: 25s
│   └── ◯ alpha (10.20.1.2)
│       public key: pk-alpha
└── 10.20.2.0/24 hosts
    └── ◯ old-box (10.20.2.5) [disabled]
        public key: pk-old
EOF
    ;;
  list-associations)
    cat <<'EOF'
[*] Fetching CIDRs
[*] Fetching associations
1: infra <=> hosts
EOF
    ;;
  add-peer)
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--save-config" ]; then
        printf '[interface]\nnetwork-name = "skynet0"\nprivate-key = "MOCKKEY"\n' > "$2"
        shift 2
      else
        shift
      fi
    done
    ;;
esac
exit 0
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function makeMockWg(dir: string): string {
  const bin = join(dir, "wg");
  const now = Math.floor(Date.now() / 1000);
  const script = `#!/bin/sh
printf 'priv\\tSERVER_PUBKEY_123\\t42793\\toff\\n'
printf 'pk-hive\\t(none)\\t198.51.100.10:42795\\t10.20.1.10/32\\t%s\\t2048\\t4096\\t25\\n' ${now - 20}
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

describe("apps/net innernet + wg CLI backend", () => {
  test("parses real innernet CLI outputs and wg dump cleanly", () => {
    const cidrs = parseInnernetCidrs(
      "\x1b[1m10.20.0.0/16 skynet0\x1b[0m\n├── 10.20.0.1/32 (innernet-server)\n├── 10.20.1.0/24 (infra)\n└── 10.20.2.0/24 (hosts)\n",
    );
    expect(cidrs.length).toBe(4);
    expect(cidrs[0]).toEqual({ id: 1, name: "skynet0", ip: "10.20.0.0", prefix: 16, parent: null });
    expect(cidrs[2]).toEqual({ id: 3, name: "infra", ip: "10.20.1.0", prefix: 24, parent: 1 });

    const assoc = parseInnernetAssociations("[*] Fetching associations\n7: infra <=> hosts\n", cidrs);
    expect(assoc).toEqual([{ id: 7, cidrId1: 3, cidrId2: 4, name1: "infra", name2: "hosts" }]);

    const shown = parseInnernetShow(
      "10.20.1.0/24 (infra)\n  peer hive: 10.20.1.10 [admin]\n    public key: pk-hive\n    transfer: 2 KiB received, 4 KiB sent\n",
      cidrs,
    );
    expect(shown.peers.length).toBe(1);
    expect(shown.peers[0]!.admin).toBe(true);
    expect(shown.peers[0]!.rx).toBe(2048);
    expect(shown.peers[0]!.tx).toBe(4096);

    const wg = parseWgDump("priv\tSRV_PK\t51820\toff\npk-hive\t(none)\t1.2.3.4:51820\t10.20.1.10/32\t1700000000\t100\t200\t25\n");
    expect(wg.serverPublicKey).toBe("SRV_PK");
    expect(wg.listenPort).toBe(51820);
    expect(wg.byIp.get("10.20.1.10")?.rx).toBe(100);
  });

  test("executes only real innernet and wg CLI subcommands with exact argv and no SQLite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "innernet-cli-test-"));
    try {
      const backupRoot = join(dir, "backups");
      mkdirSync(join(backupRoot, "skynet0"), { recursive: true });
      writeFileSync(join(backupRoot, "skynet0", "db.age"), "age-encryption.org/v1\ndummy\n", "utf8");
      writeFileSync(join(backupRoot, "skynet0", "server.age"), "age-encryption.org/v1\nkey\n", "utf8");

      const cli = makeMockInnernet(dir);
      const wgBin = makeMockWg(dir);
      const backend = new NetCliBackend({
        innernetBin: cli.bin,
        wgBin,
        nets: ["skynet0"],
        backupDir: backupRoot,
      });

      const snap = await backend.snapshot("skynet0");
      expect(snap.range).toBe("10.20.0.0/16");
      expect(snap.serverIp).toBe("10.20.0.1");
      expect(snap.endpoint).toBe("gate.bresilla.com:42793");
      expect(snap.serverPublicKey).toBe("SERVER_PUBKEY_123");
      expect(snap.listenPort).toBe(42793);
      expect(snap.backups.map((b) => b.name)).toEqual(["db.age", "server.age"]);
      expect(snap.peers.map((p) => p.name)).toEqual(["alpha", "hive", "old-box"]);
      expect(snap.peers[1]!.admin).toBe(true);
      expect(snap.peers[1]!.candidates).toEqual(["198.51.100.10:42795"]);
      expect(snap.peers[1]!.keepalive).toBe(25);
      expect(snap.peers[1]!.rx).toBe(2048);
      expect(snap.peers[2]!.disabled).toBe(true);
      expect(snap.associations).toEqual([{ id: 1, cidrId1: 3, cidrId2: 4 }]);

      const invite = await backend.addPeer("skynet0", { name: "nova", group: "hosts", ip: "10.20.2.50", expires: "7d", admin: true });
      expect(invite).toContain('network-name = "skynet0"');

      await backend.renamePeer("skynet0", "hive", "hive2");
      await backend.setPeerEnabled("skynet0", "hive2", false);
      await backend.setPeerEnabled("skynet0", "hive2", true);
      await backend.addGroup("skynet0", { name: "lab", cidr: "10.20.9.0/24", parent: "skynet0" });
      await backend.renameGroup("skynet0", "empty-group", "spare");
      await backend.deleteGroup("skynet0", "empty-group");
      await backend.allowAccess("skynet0", 3, 5);
      await backend.deleteAccess("skynet0", 1);

      const calls = readFileSync(cli.log, "utf8");
      expect(calls).toContain("list-cidrs --tree skynet0");
      expect(calls).toContain("show --tree skynet0");
      expect(calls).toContain("list-associations skynet0");
      expect(calls).toContain("add-peer skynet0 --name nova --cidr hosts --ip 10.20.2.50 --admin true --invite-expires 7d");
      expect(calls).toContain("rename-peer skynet0 --name hive --new-name hive2 --yes");
      expect(calls).toContain("disable-peer skynet0 --name hive2 --yes");
      expect(calls).toContain("enable-peer skynet0 --name hive2 --yes");
      expect(calls).toContain("add-cidr skynet0 --name lab --cidr 10.20.9.0/24 --parent skynet0 --yes");
      expect(calls).toContain("rename-cidr skynet0 --name empty-group --new-name spare --yes");
      expect(calls).toContain("delete-cidr skynet0 --name empty-group --yes");
      expect(calls).toContain("add-association skynet0 infra empty-group --yes");
      expect(calls).toContain("delete-association skynet0 infra hosts --yes");

      await expect(backend.addPeer("skynet0", { name: "ok", group: "--bad", expires: "7d", admin: false })).rejects.toThrow();
      await expect(backend.addPeer("skynet0", { name: "ok", group: "hosts", ip: "--admin", expires: "7d", admin: false })).rejects.toThrow();
      await expect(backend.addGroup("skynet0", { name: "lab2", cidr: "10.20.10.0/24", parent: "--bad" })).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
