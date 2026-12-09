export const NET_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const ONLINE_SECONDS = 180;
export const ADMINS_ONLY = "only net admins on id.bresilla.com may use this page";

export const EXPIRY_LABELS: Readonly<Record<string, string>> = {
  "1h": "1 hour",
  "1d": "1 day",
  "7d": "7 days",
  "30d": "30 days",
};

export type PeerStatusKind = "online" | "offline" | "invited" | "expired" | "disabled";

export interface NetCidr {
  id: number;
  name: string;
  ip: string;
  prefix: number;
  parent: number | null;
}

export interface NetPeer {
  name: string;
  ip: string;
  cidrId: number;
  publicKey: string;
  disabled: boolean;
  redeemed: boolean;
  inviteExpires: number | null;
  admin: boolean;
  endpoint: string;
  candidates: string[];
  keepalive: number | null;
  handshake: number;
  rx: number;
  tx: number;
}

export interface NetAssociation {
  id: number;
  cidrId1: number;
  cidrId2: number;
}

export interface NetBackupFile {
  name: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface NetSnapshot {
  net: string;
  range: string;
  serverIp: string;
  endpoint: string;
  serverPublicKey: string;
  listenPort: number | null;
  cidrs: NetCidr[];
  peers: NetPeer[];
  associations: NetAssociation[];
  backups: NetBackupFile[];
}

export interface PeerFilter {
  q?: string;
  state?: "all" | "online" | "offline" | "invited" | "disabled" | "admin";
  group?: string;
  sort?: "ip" | "status" | "traffic" | "handshake" | "name";
}

export function isValidName(value: string): boolean {
  return NET_NAME_RE.test(value);
}

/* Validates IPv4 or IPv6 CIDR notation and rejects host bits outside the prefix. */
export function parseCidr(cidr: string): { ip: string; prefix: number; family: 4 | 6 } | null {
  const slash = cidr.indexOf("/");
  if (slash <= 0 || slash !== cidr.lastIndexOf("/")) return null;
  const ip = cidr.slice(0, slash);
  const prefixRaw = cidr.slice(slash + 1);
  if (!/^\d+$/.test(prefixRaw)) return null;
  const prefix = Number(prefixRaw);
  const v4 = parseIpv4(ip);
  if (v4 !== null) {
    if (prefix < 0 || prefix > 32) return null;
    const hostBits = 32 - prefix;
    const hostMask = hostBits === 32 ? 0xffffffffn : (1n << BigInt(hostBits)) - 1n;
    if ((v4 & hostMask) !== 0n) return null;
    return { ip, prefix, family: 4 };
  }
  const v6 = parseIpv6(ip);
  if (v6 !== null) {
    if (prefix < 0 || prefix > 128) return null;
    const hostBits = 128 - prefix;
    const hostMask = hostBits === 128 ? (1n << 128n) - 1n : (1n << BigInt(hostBits)) - 1n;
    if ((v6 & hostMask) !== 0n) return null;
    return { ip, prefix, family: 6 };
  }
  return null;
}

export function parseIpv4(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

export function parseIpv6(ip: string): bigint | null {
  if (!ip.includes(":")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

export function ipInCidr(ip: string, cidr: NetCidr): boolean {
  const ip4 = parseIpv4(ip);
  const net4 = parseIpv4(cidr.ip);
  if (ip4 !== null && net4 !== null) {
    if (cidr.prefix < 0 || cidr.prefix > 32) return false;
    const shift = BigInt(32 - cidr.prefix);
    return (ip4 >> shift) === (net4 >> shift);
  }
  const ip6 = parseIpv6(ip);
  const net6 = parseIpv6(cidr.ip);
  if (ip6 !== null && net6 !== null) {
    if (cidr.prefix < 0 || cidr.prefix > 128) return false;
    const shift = BigInt(128 - cidr.prefix);
    return (ip6 >> shift) === (net6 >> shift);
  }
  return false;
}

export function cidrCapacity(cidr: NetCidr): number {
  const isV4 = parseIpv4(cidr.ip) !== null;
  if (isV4) {
    const hostBits = 32 - cidr.prefix;
    if (hostBits <= 0) return 1;
    if (hostBits === 1) return 2;
    return Math.max(1, 2 ** Math.min(hostBits, 24) - 2);
  }
  const hostBits = 128 - cidr.prefix;
  return hostBits > 20 ? 1_048_576 : Math.max(1, 2 ** hostBits);
}

export function nextFreeIpv4(cidr: NetCidr, usedIps: ReadonlySet<string>): string | null {
  const base = parseIpv4(cidr.ip);
  if (base === null) return null;
  const hostBits = 32 - cidr.prefix;
  if (hostBits <= 1) return null;
  const limit = BigInt(Math.min(2 ** Math.min(hostBits, 16) - 1, 4094));
  for (let offset = 1n; offset < limit; offset++) {
    const candidate = formatIpv4(base + offset);
    if (!usedIps.has(candidate)) return candidate;
  }
  return null;
}

export function ipSortKey(ip: string): bigint {
  const v4 = parseIpv4(ip);
  if (v4 !== null) return v4;
  const v6 = parseIpv6(ip);
  if (v6 !== null) return (1n << 128n) | v6;
  return 1n << 129n;
}

export function compareIps(a: string, b: string): number {
  const ka = ipSortKey(a);
  const kb = ipSortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : a.localeCompare(b);
}

export function formatIpv4(value: bigint): string {
  return [
    Number((value >> 24n) & 255n),
    Number((value >> 16n) & 255n),
    Number((value >> 8n) & 255n),
    Number(value & 255n),
  ].join(".");
}

export function groupCidrs(cidrs: readonly NetCidr[]): NetCidr[] {
  return cidrs.filter((c) => c.parent !== null && c.name !== "innernet-server");
}

export function classifyPeer(peer: NetPeer, nowSec: number): PeerStatusKind {
  if (peer.disabled) return "disabled";
  if (!peer.redeemed) {
    if (peer.inviteExpires && peer.inviteExpires < nowSec) return "expired";
    return "invited";
  }
  if (peer.handshake && nowSec - peer.handshake < ONLINE_SECONDS) return "online";
  return "offline";
}

export interface ReachabilityResult {
  allowed: boolean;
  reason: string;
  associationId?: number;
  groupA: NetCidr | null;
  groupB: NetCidr | null;
}

/* Determines whether two peers may communicate based on group membership and associations. */
export function checkPeerReachability(snap: NetSnapshot, peerA: NetPeer, peerB: NetPeer): ReachabilityResult {
  const byId = new Map(snap.cidrs.map((c) => [c.id, c]));
  const groupA = byId.get(peerA.cidrId) ?? null;
  const groupB = byId.get(peerB.cidrId) ?? null;

  if (peerA.disabled || peerB.disabled) {
    const who = peerA.disabled ? peerA.name : peerB.name;
    return { allowed: false, reason: `${who} is disabled`, groupA, groupB };
  }
  if (peerA.name === peerB.name) {
    return { allowed: true, reason: "same peer", groupA, groupB };
  }
  if (peerA.cidrId === peerB.cidrId) {
    return { allowed: true, reason: `same group (${groupA?.name ?? "?"})`, groupA, groupB };
  }
  const assoc = snap.associations.find(
    (a) =>
      (a.cidrId1 === peerA.cidrId && a.cidrId2 === peerB.cidrId) ||
      (a.cidrId1 === peerB.cidrId && a.cidrId2 === peerA.cidrId),
  );
  if (assoc) {
    return {
      allowed: true,
      reason: `allowed by group rule ${groupA?.name ?? "?"} ↔ ${groupB?.name ?? "?"}`,
      associationId: assoc.id,
      groupA,
      groupB,
    };
  }
  return {
    allowed: false,
    reason: `no access rule between ${groupA?.name ?? "?"} and ${groupB?.name ?? "?"}`,
    groupA,
    groupB,
  };
}
