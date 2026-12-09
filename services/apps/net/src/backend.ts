import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyCliError, CliError, runCommand } from "../../../lib";
import {
  EXPIRY_LABELS,
  compareIps,
  groupCidrs,
  ipInCidr,
  isValidName,
  nextFreeIpv4,
  parseCidr,
  type NetAssociation,
  type NetBackupFile,
  type NetCidr,
  type NetPeer,
  type NetSnapshot,
} from "./types";

export interface AddPeerInput {
  name: string;
  group: string;
  ip?: string;
  expires: string;
  admin: boolean;
}

export interface NetBackend {
  networks(): string[];
  snapshot(net: string, signal?: AbortSignal): Promise<NetSnapshot>;
  addPeer(net: string, input: AddPeerInput, signal?: AbortSignal): Promise<string>;
  renamePeer(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void>;
  setPeerEnabled(net: string, name: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  addGroup(net: string, input: { name: string; cidr: string; parent: string }, signal?: AbortSignal): Promise<void>;
  renameGroup(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void>;
  deleteGroup(net: string, name: string, signal?: AbortSignal): Promise<void>;
  allowAccess(net: string, a: number, b: number, signal?: AbortSignal): Promise<void>;
  deleteAccess(net: string, id: number, signal?: AbortSignal): Promise<void>;
}

/* Offline in-memory backend seeded from fixtures/networks.json for dev and tests. */
export class FixtureNetBackend implements NetBackend {
  private readonly state = new Map<string, NetSnapshot>();
  private readonly order: string[] = [];
  private nextCidrId = 100;
  private nextAssocId = 100;

  constructor(fixturesDir: string) {
    const raw = JSON.parse(readFileSync(join(fixturesDir, "networks.json"), "utf8")) as {
      networks: NetSnapshot[];
    };
    const now = Math.floor(Date.now() / 1000);
    for (const net of raw.networks) {
      const cloned: NetSnapshot = structuredClone(net);
      for (const peer of cloned.peers) {
        if (peer.handshake < 0) peer.handshake = now + peer.handshake;
        if (peer.inviteExpires !== null && peer.inviteExpires < 0) {
          peer.inviteExpires = now + peer.inviteExpires;
        } else if (peer.inviteExpires !== null && peer.inviteExpires > 0 && peer.inviteExpires < 1_000_000_000) {
          peer.inviteExpires = now + peer.inviteExpires;
        }
      }
      cloned.peers.sort((a, b) => compareIps(a.ip, b.ip));
      this.state.set(cloned.net, cloned);
      this.order.push(cloned.net);
      for (const c of cloned.cidrs) this.nextCidrId = Math.max(this.nextCidrId, c.id + 1);
      for (const a of cloned.associations) this.nextAssocId = Math.max(this.nextAssocId, a.id + 1);
    }
  }

  networks(): string[] {
    return [...this.order];
  }

  private getNet(net: string): NetSnapshot {
    const snap = this.state.get(net);
    if (!snap) throw new CliError(`unknown network: ${net}`, 404, "not_found");
    return snap;
  }

  async snapshot(net: string): Promise<NetSnapshot> {
    const snap = this.getNet(net);
    const cloned = structuredClone(snap);
    cloned.peers.sort((a, b) => compareIps(a.ip, b.ip));
    return cloned;
  }

  async addPeer(net: string, input: AddPeerInput): Promise<string> {
    const snap = this.getNet(net);
    const group = groupCidrs(snap.cidrs).find((g) => g.name === input.group);
    if (!isValidName(input.name) || !(input.expires in EXPIRY_LABELS) || !group) {
      throw new CliError("names are a-z, 0-9 and -, in a group from the list", 400, "invalid_input");
    }
    if (snap.peers.some((p) => p.name === input.name) || input.name === "innernet-server") {
      throw new CliError(`peer ${input.name} already exists`, 409, "invalid_input");
    }
    const used = new Set(snap.peers.map((p) => p.ip));
    let assignedIp: string | null = input.ip?.trim() || null;
    if (assignedIp) {
      if (!ipInCidr(assignedIp, group)) {
        throw new CliError(`IP ${assignedIp} is outside ${group.name} (${group.ip}/${group.prefix})`, 400, "invalid_input");
      }
      if (used.has(assignedIp) || assignedIp === snap.serverIp) {
        throw new CliError(`IP ${assignedIp} is already in use`, 409, "invalid_input");
      }
    } else {
      assignedIp = nextFreeIpv4(group, used);
      if (!assignedIp) throw new CliError(`no free IP left in ${group.name}`, 409, "invalid_input");
    }
    const expirySeconds: Record<string, number> = { "1h": 3600, "1d": 86400, "7d": 604800, "30d": 2592000 };
    const expiresAt = Math.floor(Date.now() / 1000) + (expirySeconds[input.expires] ?? 604800);
    snap.peers.push({
      name: input.name,
      ip: assignedIp,
      cidrId: group.id,
      publicKey: `fixture-pubkey-${input.name}`,
      disabled: false,
      redeemed: false,
      inviteExpires: expiresAt,
      admin: input.admin,
      endpoint: "",
      candidates: [],
      keepalive: 25,
      handshake: 0,
      rx: 0,
      tx: 0,
    });
    return [
      `[interface]`,
      `network-name = "${net}"`,
      `private-key = "FIXTURE_EPHEMERAL_PRIVATE_KEY_${input.name.toUpperCase()}"`,
      `address = "${assignedIp}/${snap.range.split("/")[1] || "16"}"`,
      ``,
      `[server]`,
      `public-key = "${snap.serverPublicKey || "FIXTURE_SERVER_PUBLIC_KEY"}"`,
      `external-endpoint = "${snap.endpoint}"`,
      `internal-endpoint = "${snap.serverIp || "10.20.0.1"}:${snap.listenPort || 51820}"`,
      ``,
    ].join("\n");
  }

  async renamePeer(net: string, name: string, newName: string): Promise<void> {
    const snap = this.getNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    const peer = snap.peers.find((p) => p.name === name);
    if (!peer) throw new CliError("no such peer", 404, "not_found");
    if (snap.peers.some((p) => p.name === newName)) throw new CliError(`peer ${newName} already exists`, 409, "invalid_input");
    peer.name = newName;
  }

  async setPeerEnabled(net: string, name: string, enabled: boolean): Promise<void> {
    const snap = this.getNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    const peer = snap.peers.find((p) => p.name === name);
    if (!peer) throw new CliError("no such peer", 404, "not_found");
    peer.disabled = !enabled;
  }

  async addGroup(net: string, input: { name: string; cidr: string; parent: string }): Promise<void> {
    const snap = this.getNet(net);
    if (!isValidName(input.name)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    const parsed = parseCidr(input.cidr);
    if (!parsed) throw new CliError(`invalid CIDR: ${input.cidr}`, 400, "invalid_input");
    const parent = snap.cidrs.find((c) => c.name === input.parent && c.name !== "innernet-server");
    if (!parent) throw new CliError("unknown parent group", 400, "invalid_input");
    if (snap.cidrs.some((c) => c.name === input.name)) throw new CliError(`group ${input.name} already exists`, 409, "invalid_input");
    snap.cidrs.push({
      id: this.nextCidrId++,
      name: input.name,
      ip: parsed.ip,
      prefix: parsed.prefix,
      parent: parent.id,
    });
  }

  async renameGroup(net: string, name: string, newName: string): Promise<void> {
    const snap = this.getNet(net);
    const group = groupCidrs(snap.cidrs).find((g) => g.name === name);
    if (!group) throw new CliError("no such group", 404, "not_found");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    if (snap.cidrs.some((c) => c.name === newName)) throw new CliError(`group ${newName} already exists`, 409, "invalid_input");
    group.name = newName;
  }

  async deleteGroup(net: string, name: string): Promise<void> {
    const snap = this.getNet(net);
    const group = groupCidrs(snap.cidrs).find((g) => g.name === name);
    if (!group) throw new CliError("no such group", 404, "not_found");
    if (snap.peers.some((p) => p.cidrId === group.id)) throw new CliError("group still has peers", 409, "invalid_input");
    if (snap.associations.some((a) => a.cidrId1 === group.id || a.cidrId2 === group.id)) {
      throw new CliError(`remove ${name}'s access first`, 409, "invalid_input");
    }
    snap.cidrs = snap.cidrs.filter((c) => c.id !== group.id);
  }

  async allowAccess(net: string, a: number, b: number): Promise<void> {
    const snap = this.getNet(net);
    const [low, high] = a < b ? [a, b] : [b, a];
    const ids = new Set(groupCidrs(snap.cidrs).map((g) => g.id));
    if (!ids.has(low) || !ids.has(high) || low === high) {
      throw new CliError("pick two different groups", 400, "invalid_input");
    }
    if (snap.associations.some((x) => (x.cidrId1 === low && x.cidrId2 === high) || (x.cidrId1 === high && x.cidrId2 === low))) {
      throw new CliError("those two already reach each other", 409, "invalid_input");
    }
    snap.associations.push({ id: this.nextAssocId++, cidrId1: low, cidrId2: high });
  }

  async deleteAccess(net: string, id: number): Promise<void> {
    const snap = this.getNet(net);
    snap.associations = snap.associations.filter((a) => a.id !== id);
  }
}

export interface NetCliOptions {
  innernetBin?: string;
  wgBin?: string;
  nets: string[];
  configDir?: string;
  dataDir?: string;
  backupDir?: string;
}

interface ParsedAssociation extends NetAssociation {
  name1: string;
  name2: string;
}

interface WgLivePeer {
  publicKey: string;
  ip: string;
  endpoint: string;
  handshake: number;
  rx: number;
  tx: number;
  keepalive: number | null;
}

interface WgDump {
  serverPublicKey: string;
  listenPort: number | null;
  byKey: Map<string, WgLivePeer>;
  byIp: Map<string, WgLivePeer>;
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function parseHumanBytes(raw: string): number {
  const m = /^\s*([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)?\s*$/i.exec(raw);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return 0;
  const unit = (m[2] ?? "B").toLowerCase();
  const mult: Record<string, number> = {
    b: 1,
    kib: 1024,
    kb: 1000,
    mib: 1024 ** 2,
    mb: 1000 ** 2,
    gib: 1024 ** 3,
    gb: 1000 ** 3,
    tib: 1024 ** 4,
    tb: 1000 ** 4,
  };
  return Math.round(n * (mult[unit] ?? 1));
}

function parseRelativeHandshake(raw: string, nowSec: number): number {
  const text = raw.trim().toLowerCase();
  if (!text || text === "never") return 0;
  if (text.includes("just now")) return nowSec;
  let delta = 0;
  const re = /(\d+)\s*(day|hour|minute|second|d|h|m|s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1]);
    const u = m[2]!;
    if (u.startsWith("d")) delta += n * 86400;
    else if (u.startsWith("h")) delta += n * 3600;
    else if (u.startsWith("m")) delta += n * 60;
    else delta += n;
  }
  return delta > 0 ? Math.max(1, nowSec - delta) : 0;
}

function extractCidrAndName(line: string): { ip: string; prefix: number; name: string } | null {
  const cidrMatch = /(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}|[0-9a-fA-F:]+::?[0-9a-fA-F:]*\/\d{1,3})/.exec(line);
  if (!cidrMatch) return null;
  const parsed = parseCidr(cidrMatch[1]!);
  if (!parsed) return null;
  const rest = (line.slice(0, cidrMatch.index) + " " + line.slice(cidrMatch.index + cidrMatch[0].length))
    .replace(/[()[\]:,]/g, " ")
    .trim();
  const nameToken = rest.split(/\s+/).find((tok) => /^[a-z0-9][a-z0-9._-]*$/i.test(tok));
  if (!nameToken) return null;
  return { ip: parsed.ip, prefix: parsed.prefix, name: nameToken };
}

/* Parses `innernet list-cidrs --tree <net>` output into CIDR nodes with parent links. */
export function parseInnernetCidrs(stdout: string): NetCidr[] {
  const lines = stripAnsi(stdout).split(/\r?\n/);
  const cidrs: NetCidr[] = [];
  const stack: Array<{ depth: number; id: number }> = [];
  let nextId = 1;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "    ");
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("[")) continue;

    const prefixMatch = /^([\s│├└─|`+-]*)/.exec(line);
    const depth = prefixMatch ? prefixMatch[1]!.length : 0;
    const body = line.slice(depth).trim();
    const extracted = extractCidrAndName(body);
    if (!extracted) continue;

    while (stack.length > 0 && stack[stack.length - 1]!.depth >= depth) {
      stack.pop();
    }
    const parent = stack.length > 0 ? stack[stack.length - 1]!.id : null;
    const id = nextId++;
    cidrs.push({ id, name: extracted.name, ip: extracted.ip, prefix: extracted.prefix, parent });
    stack.push({ depth, id });
  }

  return cidrs;
}

/* Parses `innernet list-associations <net>` output into CIDR association rows. */
export function parseInnernetAssociations(stdout: string, cidrs: readonly NetCidr[]): ParsedAssociation[] {
  const byName = new Map(cidrs.map((c) => [c.name, c.id]));
  const out: ParsedAssociation[] = [];
  let fallbackId = 1;

  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("[")) continue;
    const m = /^(?:(\d+)\s*:\s*)?([a-z0-9][a-z0-9._-]*)\s*(?:<=>|<->|↔|->)\s*([a-z0-9][a-z0-9._-]*)$/i.exec(line);
    if (!m) continue;
    const id = m[1] ? Number(m[1]) : fallbackId++;
    const name1 = m[2]!;
    const name2 = m[3]!;
    const cidrId1 = byName.get(name1);
    const cidrId2 = byName.get(name2);
    if (cidrId1 === undefined || cidrId2 === undefined) continue;
    out.push({ id, cidrId1, cidrId2, name1, name2 });
  }

  return out;
}

/* Parses `wg show <net> dump` output into server and per-peer WireGuard stats. */
export function parseWgDump(stdout: string): WgDump {
  const dump: WgDump = { serverPublicKey: "", listenPort: null, byKey: new Map(), byIp: new Map() };
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return dump;

  const head = lines[0]!.split("\t");
  dump.serverPublicKey = head[1] || "";
  const port = Number(head[2] || 0);
  dump.listenPort = Number.isFinite(port) && port > 0 ? port : null;

  for (const line of lines.slice(1)) {
    const parts = line.split("\t");
    const publicKey = parts[0] || "";
    if (!publicKey) continue;
    const ep = parts[2] || "";
    const allowedIps = (parts[3] || "").split(",").map((s) => s.trim());
    const ip = (allowedIps.find((x) => x.includes("/32") || x.includes("/128")) ?? allowedIps[0] ?? "").split("/")[0] || "";
    const ka = parts[7] && parts[7] !== "off" ? Number(parts[7]) : null;
    const entry: WgLivePeer = {
      publicKey,
      ip,
      endpoint: ep === "(none)" ? "" : ep,
      handshake: Number(parts[4] || 0) || 0,
      rx: Number(parts[5] || 0) || 0,
      tx: Number(parts[6] || 0) || 0,
      keepalive: ka && Number.isFinite(ka) ? ka : null,
    };
    dump.byKey.set(publicKey, entry);
    if (ip) dump.byIp.set(ip, entry);
  }

  return dump;
}

function findCidrForIp(ip: string, cidrs: readonly NetCidr[]): number {
  let best: NetCidr | null = null;
  for (const c of cidrs) {
    if (c.parent === null) continue;
    if (ipInCidr(ip, c) && (!best || c.prefix > best.prefix)) {
      best = c;
    }
  }
  return best?.id ?? cidrs.find((c) => c.parent === null)?.id ?? 1;
}

/* Parses `innernet show --tree <net>` output into peers and coordinator metadata. */
export function parseInnernetShow(
  stdout: string,
  cidrs: readonly NetCidr[],
  nowSec = Math.floor(Date.now() / 1000),
): { peers: NetPeer[]; serverIp: string; endpoint: string; serverPublicKey: string } {
  const cidrByName = new Map(cidrs.map((c) => [c.name, c.id]));
  const peers: NetPeer[] = [];
  let currentCidrId: number | null = null;
  let currentPeer: NetPeer | null = null;
  let serverIp = "";
  let endpoint = "";
  let serverPublicKey = "";
  let inServer = false;

  const commitPeer = () => {
    if (currentPeer) {
      peers.push(currentPeer);
      currentPeer = null;
    }
    inServer = false;
  };

  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("[")) continue;

    const clean = trimmed.replace(/^[│├└─\s]+/, "").trim();
    if (!clean) continue;

    const cidrHeader = extractCidrAndName(clean);
    if (cidrHeader && !clean.startsWith("peer ")) {
      commitPeer();
      currentCidrId = cidrByName.get(cidrHeader.name) ?? currentCidrId;
      continue;
    }

    const peerHeader =
      /^(?:peer\s+)?(?:[◉◯●○*]\s*)?([a-z0-9][a-z0-9._-]*)\s*(?::\s*|\(\s*)([0-9a-fA-F:.]+)\s*\)?(.*)$/i.exec(clean);
    if (peerHeader && !/^(ip|public key|endpoint|last handshake|transfer|candidates|persistent keepalive|listening port|network)$/i.test(peerHeader[1]!)) {
      commitPeer();
      const name = peerHeader[1]!;
      const ip = peerHeader[2]!;
      const flagsText = (peerHeader[3] || "").toLowerCase();
      if (name === "innernet-server") {
        serverIp = ip;
        inServer = true;
        continue;
      }
      const cidrId = currentCidrId ?? findCidrForIp(ip, cidrs);
      currentPeer = {
        name,
        ip,
        cidrId,
        publicKey: "",
        disabled: flagsText.includes("disabled"),
        redeemed: !flagsText.includes("invited") && !flagsText.includes("unredeemed"),
        inviteExpires: null,
        admin: flagsText.includes("admin"),
        endpoint: "",
        candidates: [],
        keepalive: null,
        handshake: 0,
        rx: 0,
        tx: 0,
      };
      continue;
    }

    const kv = /^([a-z][a-z0-9 _-]*?)\s*:\s*(.+)$/i.exec(clean);
    if (!kv) continue;
    const key = kv[1]!.trim().toLowerCase();
    const val = kv[2]!.trim();

    if (inServer) {
      if (key === "ip") serverIp = val.split("/")[0] || serverIp;
      else if (key === "endpoint") endpoint = val;
      else if (key === "public key") serverPublicKey = val;
      continue;
    }

    if (!currentPeer) continue;
    if (key === "ip") currentPeer.ip = val.split("/")[0] || currentPeer.ip;
    else if (key === "public key") currentPeer.publicKey = val;
    else if (key === "endpoint") currentPeer.endpoint = val === "(none)" ? "" : val;
    else if (key === "last handshake") currentPeer.handshake = parseRelativeHandshake(val, nowSec);
    else if (key === "transfer") {
      const rxMatch = /([\d.]+\s*[A-Za-z]+)\s+received/i.exec(val);
      const txMatch = /([\d.]+\s*[A-Za-z]+)\s+sent/i.exec(val);
      if (rxMatch) currentPeer.rx = parseHumanBytes(rxMatch[1]!);
      if (txMatch) currentPeer.tx = parseHumanBytes(txMatch[1]!);
    } else if (key === "candidates") {
      currentPeer.candidates = val.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (key === "persistent keepalive") {
      const n = parseInt(val, 10);
      currentPeer.keepalive = Number.isFinite(n) && n > 0 ? n : null;
    } else if (key === "admin") {
      currentPeer.admin = val.toLowerCase() === "true" || val.toLowerCase() === "yes";
    } else if (key === "disabled") {
      currentPeer.disabled = val.toLowerCase() === "true" || val.toLowerCase() === "yes";
    }
  }

  commitPeer();
  return { peers, serverIp, endpoint, serverPublicKey };
}

function readBackups(backupDir: string | undefined, net: string): NetBackupFile[] {
  if (!backupDir) return [];
  const dir = join(backupDir, net);
  if (!existsSync(dir)) return [];
  const files: NetBackupFile[] = [];
  for (const name of ["db.age", "server.age", "oidc.age"]) {
    const full = join(dir, name);
    if (!existsSync(full)) continue;
    try {
      const st = statSync(full);
      files.push({ name, sizeBytes: st.size, updatedAt: st.mtime.toISOString() });
    } catch {
      // Skip unreadable entries.
    }
  }
  return files;
}

/* Executes real `innernet` and `wg` CLI commands directly without SQLite access. */
export class NetCliBackend implements NetBackend {
  private readonly innernetBin: string;
  private readonly wgBin: string;

  constructor(private readonly opts: NetCliOptions) {
    this.innernetBin = opts.innernetBin || Bun.which("innernet") || "/run/current-system/sw/bin/innernet";
    this.wgBin = opts.wgBin || Bun.which("wg") || "/run/current-system/sw/bin/wg";
  }

  networks(): string[] {
    return [...this.opts.nets];
  }

  private assertNet(net: string): void {
    if (!isValidName(net)) throw new CliError(`invalid network name: ${net}`, 400, "invalid_input");
  }

  private globalArgs(): string[] {
    const args: string[] = [];
    if (this.opts.configDir) args.push("--config-dir", this.opts.configDir);
    if (this.opts.dataDir) args.push("--data-dir", this.opts.dataDir);
    return args;
  }

  private async runInnernet(args: string[], label: string, signal?: AbortSignal): Promise<string> {
    const res = await runCommand({
      bin: this.innernetBin,
      args: [...this.globalArgs(), ...args],
      timeoutMs: 15_000,
      signal,
    });
    if (res.timedOut) throw new CliError(`innernet ${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr || res.stdout, `innernet ${label} failed`);
    return res.stdout;
  }

  private async readWg(net: string, signal?: AbortSignal): Promise<WgDump> {
    try {
      const res = await runCommand({
        bin: this.wgBin,
        args: ["show", net, "dump"],
        timeoutMs: 5_000,
        signal,
      });
      if (res.exitCode !== 0) return { serverPublicKey: "", listenPort: null, byKey: new Map(), byIp: new Map() };
      return parseWgDump(res.stdout);
    } catch {
      return { serverPublicKey: "", listenPort: null, byKey: new Map(), byIp: new Map() };
    }
  }

  async snapshot(net: string, signal?: AbortSignal): Promise<NetSnapshot> {
    this.assertNet(net);
    const [cidrsOut, showOut, assocOut, wg] = await Promise.all([
      this.runInnernet(["list-cidrs", "--tree", net], "list-cidrs", signal),
      this.runInnernet(["show", "--tree", net], "show", signal),
      this.runInnernet(["list-associations", net], "list-associations", signal),
      this.readWg(net, signal),
    ]);

    const cidrs = parseInnernetCidrs(cidrsOut);
    const root = cidrs.find((c) => c.parent === null);
    const shown = parseInnernetShow(showOut, cidrs);
    const associations: NetAssociation[] = parseInnernetAssociations(assocOut, cidrs).map(({ id, cidrId1, cidrId2 }) => ({
      id,
      cidrId1,
      cidrId2,
    }));

    const peers = shown.peers
      .map((peer) => {
        const live = (peer.publicKey ? wg.byKey.get(peer.publicKey) : undefined) ?? wg.byIp.get(peer.ip);
        return {
          ...peer,
          publicKey: peer.publicKey || live?.publicKey || "",
          endpoint: live?.endpoint || peer.endpoint,
          handshake: live?.handshake || peer.handshake,
          rx: live ? live.rx : peer.rx,
          tx: live ? live.tx : peer.tx,
          keepalive: live?.keepalive ?? peer.keepalive,
        };
      })
      .sort((a, b) => compareIps(a.ip, b.ip));

    return {
      net,
      range: root ? `${root.ip}/${root.prefix}` : "",
      serverIp: shown.serverIp,
      endpoint: shown.endpoint,
      serverPublicKey: wg.serverPublicKey || shown.serverPublicKey,
      listenPort: wg.listenPort,
      cidrs,
      peers,
      associations,
      backups: readBackups(this.opts.backupDir, net),
    };
  }

  async addPeer(net: string, input: AddPeerInput, signal?: AbortSignal): Promise<string> {
    this.assertNet(net);
    if (!isValidName(input.name) || !isValidName(input.group) || !(input.expires in EXPIRY_LABELS)) {
      throw new CliError("names are a-z, 0-9 and -, in a group from the list", 400, "invalid_input");
    }
    const cleanIp = input.ip?.trim() || "";
    if (cleanIp && isIP(cleanIp) === 0) {
      throw new CliError(`invalid IP address: ${cleanIp}`, 400, "invalid_input");
    }
    const dir = mkdtempSync(join(tmpdir(), "net-invite-"));
    const out = join(dir, "invite.toml");
    try {
      const ipArgs = cleanIp ? ["--ip", cleanIp] : ["--auto-ip"];
      await this.runInnernet(
        [
          "add-peer",
          net,
          "--name",
          input.name,
          "--cidr",
          input.group,
          ...ipArgs,
          "--admin",
          input.admin ? "true" : "false",
          "--invite-expires",
          input.expires,
          "--save-config",
          out,
          "--yes",
        ],
        "add-peer",
        signal,
      );
      return readFileSync(out, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async renamePeer(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    await this.runInnernet(["rename-peer", net, "--name", name, "--new-name", newName, "--yes"], "rename-peer", signal);
  }

  async setPeerEnabled(net: string, name: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    const sub = enabled ? "enable-peer" : "disable-peer";
    await this.runInnernet([sub, net, "--name", name, "--yes"], sub, signal);
  }

  async addGroup(net: string, input: { name: string; cidr: string; parent: string }, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(input.name)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    if (!parseCidr(input.cidr)) throw new CliError(`invalid CIDR: ${input.cidr}`, 400, "invalid_input");
    if (!isValidName(input.parent)) throw new CliError("invalid parent group", 400, "invalid_input");
    await this.runInnernet(
      ["add-cidr", net, "--name", input.name, "--cidr", input.cidr, "--parent", input.parent, "--yes"],
      "add-cidr",
      signal,
    );
  }

  async renameGroup(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name)) throw new CliError("no such group", 400, "invalid_input");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    await this.runInnernet(["rename-cidr", net, "--name", name, "--new-name", newName, "--yes"], "rename-cidr", signal);
  }

  async deleteGroup(net: string, name: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name)) throw new CliError("no such group", 400, "invalid_input");
    await this.runInnernet(["delete-cidr", net, "--name", name, "--yes"], "delete-cidr", signal);
  }

  async allowAccess(net: string, a: number, b: number, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    const cidrsOut = await this.runInnernet(["list-cidrs", "--tree", net], "list-cidrs", signal);
    const groups = groupCidrs(parseInnernetCidrs(cidrsOut));
    const cidrA = groups.find((g) => g.id === a);
    const cidrB = groups.find((g) => g.id === b);
    if (!cidrA || !cidrB || cidrA.id === cidrB.id) {
      throw new CliError("pick two different groups", 400, "invalid_input");
    }
    await this.runInnernet(["add-association", net, cidrA.name, cidrB.name, "--yes"], "add-association", signal);
  }

  async deleteAccess(net: string, id: number, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    const [cidrsOut, assocOut] = await Promise.all([
      this.runInnernet(["list-cidrs", "--tree", net], "list-cidrs", signal),
      this.runInnernet(["list-associations", net], "list-associations", signal),
    ]);
    const cidrs = parseInnernetCidrs(cidrsOut);
    const assoc = parseInnernetAssociations(assocOut, cidrs).find((row) => row.id === id);
    if (!assoc) throw new CliError("association not found", 404, "not_found");
    await this.runInnernet(["delete-association", net, assoc.name1, assoc.name2, "--yes"], "delete-association", signal);
  }
}

export interface InnernetServerOptions {
  serverBin: string;
  wgBin?: string;
  nets: string[];
  configDir?: string;
  dataDir?: string;
  backupDir?: string;
}

/* Coordinator-side backend reading innernet-server SQLite + wg dump and mutating via innernet-server CLI. */
export class InnernetServerBackend implements NetBackend {
  private readonly serverBin: string;
  private readonly wgBin: string;
  private readonly dataDir: string;

  constructor(private readonly opts: InnernetServerOptions) {
    this.serverBin = opts.serverBin;
    this.wgBin = opts.wgBin || Bun.which("wg") || "/run/current-system/sw/bin/wg";
    this.dataDir = opts.dataDir || "/var/lib/innernet-server";
  }

  networks(): string[] {
    return [...this.opts.nets];
  }

  private assertNet(net: string): void {
    if (!isValidName(net)) throw new CliError(`invalid network name: ${net}`, 400, "invalid_input");
  }

  private dbPath(net: string): string {
    return join(this.dataDir, `${net}.db`);
  }

  private openDb(net: string, readonly = true): Database {
    const file = this.dbPath(net);
    if (!existsSync(file)) throw new CliError(`database not found: ${file}`, 503, "unavailable");
    const db = new Database(file, { readonly, create: false });
    db.exec("PRAGMA busy_timeout = 5000");
    if (!readonly) db.exec("PRAGMA foreign_keys = ON");
    return db;
  }

  private globalArgs(): string[] {
    const args: string[] = [];
    if (this.opts.configDir) args.push("--config-dir", this.opts.configDir);
    if (this.opts.dataDir) args.push("--data-dir", this.opts.dataDir);
    return args;
  }

  private async runServer(subcmd: string, net: string, rest: string[], signal?: AbortSignal): Promise<string> {
    const res = await runCommand({
      bin: this.serverBin,
      args: [...this.globalArgs(), subcmd, net, ...rest, "--yes"],
      timeoutMs: 30_000,
      signal,
    });
    if (res.timedOut) throw new CliError(`innernet-server ${subcmd} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim().split(/\r?\n/).filter(Boolean).pop() || `innernet-server ${subcmd} failed`;
      throw classifyCliError(detail, `innernet-server ${subcmd} failed`);
    }
    return res.stdout;
  }

  private async readWg(net: string, signal?: AbortSignal): Promise<WgDump> {
    try {
      const res = await runCommand({
        bin: this.wgBin,
        args: ["show", net, "dump"],
        timeoutMs: 5_000,
        signal,
      });
      if (res.exitCode !== 0) return { serverPublicKey: "", listenPort: null, byKey: new Map(), byIp: new Map() };
      return parseWgDump(res.stdout);
    } catch {
      return { serverPublicKey: "", listenPort: null, byKey: new Map(), byIp: new Map() };
    }
  }

  async snapshot(net: string, signal?: AbortSignal): Promise<NetSnapshot> {
    this.assertNet(net);
    const wg = await this.readWg(net, signal);
    const db = this.openDb(net, true);
    try {
      const cidrRows = db
        .query("SELECT id, name, ip, prefix, parent FROM cidrs ORDER BY ip, prefix")
        .all() as Array<{ id: number; name: string; ip: string; prefix: number; parent: number | null }>;
      const cidrs: NetCidr[] = cidrRows.map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        ip: String(r.ip),
        prefix: Number(r.prefix),
        parent: r.parent === null || r.parent === undefined ? null : Number(r.parent),
      }));

      const peerRows = db
        .query(
          "SELECT name, ip, cidr_id, public_key, is_disabled, is_redeemed, invite_expires, is_admin, endpoint, candidates FROM peers",
        )
        .all() as Array<{
          name: string;
          ip: string;
          cidr_id: number;
          public_key: string;
          is_disabled: number;
          is_redeemed: number;
          invite_expires: number | null;
          is_admin: number;
          endpoint: string | null;
          candidates: string | null;
        }>;

      const assocRows = db
        .query("SELECT id, cidr_id_1, cidr_id_2 FROM associations ORDER BY id")
        .all() as Array<{ id: number; cidr_id_1: number; cidr_id_2: number }>;
      const associations: NetAssociation[] = assocRows.map((a) => ({
        id: Number(a.id),
        cidrId1: Number(a.cidr_id_1),
        cidrId2: Number(a.cidr_id_2),
      }));

      const root = cidrs.find((c) => c.parent === null);
      const serverRow = peerRows.find((p) => p.name === "innernet-server");
      const peers: NetPeer[] = peerRows
        .filter((p) => p.name !== "innernet-server")
        .map((p) => {
          const live = wg.byKey.get(p.public_key) ?? wg.byIp.get(p.ip);
          let candidates: string[] = [];
          if (p.candidates) {
            try {
              const parsed = JSON.parse(p.candidates);
              if (Array.isArray(parsed)) candidates = parsed.map(String);
            } catch {
              // Ignore malformed candidate JSON.
            }
          }
          return {
            name: String(p.name),
            ip: String(p.ip),
            cidrId: Number(p.cidr_id),
            publicKey: String(p.public_key || live?.publicKey || ""),
            disabled: Boolean(p.is_disabled),
            redeemed: Boolean(p.is_redeemed),
            inviteExpires: p.invite_expires !== null && p.invite_expires !== undefined ? Number(p.invite_expires) : null,
            admin: Boolean(p.is_admin),
            endpoint: live?.endpoint || String(p.endpoint || ""),
            candidates,
            keepalive: live?.keepalive ?? null,
            handshake: live?.handshake ?? 0,
            rx: live?.rx ?? 0,
            tx: live?.tx ?? 0,
          };
        })
        .sort((a, b) => compareIps(a.ip, b.ip));

      return {
        net,
        range: root ? `${root.ip}/${root.prefix}` : "",
        serverIp: serverRow?.ip ?? "",
        endpoint: serverRow?.endpoint ?? "",
        serverPublicKey: wg.serverPublicKey || serverRow?.public_key || "",
        listenPort: wg.listenPort,
        cidrs,
        peers,
        associations,
        backups: readBackups(this.opts.backupDir, net),
      };
    } finally {
      db.close();
    }
  }

  async addPeer(net: string, input: AddPeerInput, signal?: AbortSignal): Promise<string> {
    this.assertNet(net);
    if (!isValidName(input.name) || !isValidName(input.group) || !(input.expires in EXPIRY_LABELS)) {
      throw new CliError("names are a-z, 0-9 and -, in a group from the list", 400, "invalid_input");
    }
    const cleanIp = input.ip?.trim() || "";
    if (cleanIp && isIP(cleanIp) === 0) {
      throw new CliError(`invalid IP address: ${cleanIp}`, 400, "invalid_input");
    }
    const dir = mkdtempSync(join(tmpdir(), "net-invite-"));
    const out = join(dir, "invite.toml");
    try {
      const ipArgs = cleanIp ? ["--ip", cleanIp] : ["--auto-ip"];
      await this.runServer(
        "add-peer",
        net,
        [
          "--name",
          input.name,
          "--cidr",
          input.group,
          ...ipArgs,
          "--admin",
          input.admin ? "true" : "false",
          "--invite-expires",
          input.expires,
          "--save-config",
          out,
        ],
        signal,
      );
      return readFileSync(out, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async renamePeer(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    await this.runServer("rename-peer", net, ["--name", name, "--new-name", newName], signal);
  }

  async setPeerEnabled(net: string, name: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name) || name === "innernet-server") throw new CliError("no such peer", 400, "invalid_input");
    await this.runServer(enabled ? "enable-peer" : "disable-peer", net, ["--name", name], signal);
  }

  async addGroup(net: string, input: { name: string; cidr: string; parent: string }, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(input.name)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    if (!parseCidr(input.cidr)) throw new CliError(`invalid CIDR: ${input.cidr}`, 400, "invalid_input");
    if (!isValidName(input.parent)) throw new CliError("invalid parent group", 400, "invalid_input");
    await this.runServer("add-cidr", net, ["--name", input.name, "--cidr", input.cidr, "--parent", input.parent], signal);
  }

  async renameGroup(net: string, name: string, newName: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name)) throw new CliError("no such group", 400, "invalid_input");
    if (!isValidName(newName)) throw new CliError("names are a-z, 0-9 and -", 400, "invalid_input");
    await this.runServer("rename-cidr", net, ["--name", name, "--new-name", newName], signal);
  }

  async deleteGroup(net: string, name: string, signal?: AbortSignal): Promise<void> {
    this.assertNet(net);
    if (!isValidName(name)) throw new CliError("no such group", 400, "invalid_input");
    const db = this.openDb(net, true);
    try {
      const hasAssoc = db
        .query("SELECT 1 FROM associations a JOIN cidrs c ON c.id IN (a.cidr_id_1, a.cidr_id_2) WHERE c.name = ? LIMIT 1")
        .get(name);
      if (hasAssoc) throw new CliError(`remove ${name}'s access first`, 409, "invalid_input");
    } finally {
      db.close();
    }
    await this.runServer("delete-cidr", net, ["--name", name], signal);
  }

  async allowAccess(net: string, a: number, b: number): Promise<void> {
    this.assertNet(net);
    const [low, high] = a < b ? [a, b] : [b, a];
    if (low <= 0 || high <= 0 || low === high) throw new CliError("pick two different groups", 400, "invalid_input");
    const db = this.openDb(net, false);
    try {
      const validIds = new Set(
        (db.query("SELECT id FROM cidrs WHERE parent IS NOT NULL AND name <> 'innernet-server'").all() as Array<{ id: number }>).map((r) =>
          Number(r.id),
        ),
      );
      if (!validIds.has(low) || !validIds.has(high)) throw new CliError("pick two different groups", 400, "invalid_input");
      const exists = db
        .query("SELECT 1 FROM associations WHERE (cidr_id_1 = ? AND cidr_id_2 = ?) OR (cidr_id_1 = ? AND cidr_id_2 = ?) LIMIT 1")
        .get(low, high, high, low);
      if (exists) throw new CliError("those two already reach each other", 409, "invalid_input");
      db.query("INSERT INTO associations (cidr_id_1, cidr_id_2) VALUES (?, ?)").run(low, high);
    } finally {
      db.close();
    }
  }

  async deleteAccess(net: string, id: number): Promise<void> {
    this.assertNet(net);
    const db = this.openDb(net, false);
    try {
      db.query("DELETE FROM associations WHERE id = ?").run(id);
    } finally {
      db.close();
    }
  }
}
