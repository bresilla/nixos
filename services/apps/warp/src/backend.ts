import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { classifyCliError, CliError, runCommand, runJson, safeHttpUrl } from "../../../lib";
import {
  buildEdgeRegisterCommand,
  buildEnrollCommand,
  buildP2pJoinCommand,
  buildRelayRunCommand,
  buildUpgradeCommand,
  DOMAIN_RE,
  EDGE_NAME_RE,
  isValidIpv4Cidr,
  NET_NAME_RE,
  ORG_SLUG_RE,
  TAG_RE,
  type AuditLogEntry,
  type AuditVerifyResult,
  type ConsentMode,
  type DirectFirewallRule,
  type DirectMesh,
  type FileTransfer,
  type HostnameRoute,
  type InternalCa,
  type IssuedSecretResult,
  type MigrationResult,
  type NodeGroup,
  type PostureDefinition,
  type PostureEnforcement,
  type PostureEvaluation,
  type SshPolicy,
  type SshSession,
  type SubnetRoute,
  type TagDefinition,
  type TunnelRoutingRule,
  type WarpApiKey,
  type WarpDevice,
  type WarpDomain,
  type WarpEdge,
  type WarpEnrollmentToken,
  type WarpNetwork,
  type WarpOpsStatus,
  type WarpOrg,
  type WarpPolicyRule,
  type WarpRelay,
  type WarpRole,
  type WarpServe,
  type WarpSnapshot,
  type WarpStats,
  type WarpTunnel,
  type WarpUser,
} from "./types";

export interface GateBackend {
  snapshot(signal?: AbortSignal): Promise<WarpSnapshot>;

  // Central Control Plane (Managed Mesh)
  createOrg(name: string, slug: string, quickEnroll: boolean, signal?: AbortSignal): Promise<WarpOrg>;
  deleteOrg(org: string, signal?: AbortSignal): Promise<void>;
  createManagedNetwork(
    org: string,
    name: string,
    cidr: string,
    mtu: number,
    defaultAction: "allow" | "deny",
    signal?: AbortSignal,
  ): Promise<WarpNetwork>;
  deleteManagedNetwork(id: string, signal?: AbortSignal): Promise<void>;
  createEnrollmentToken(
    networkId: string,
    ttlMinutes: number,
    tags: string[],
    signal?: AbortSignal,
  ): Promise<IssuedSecretResult>;
  revokeEnrollmentToken(tokenHash: string, signal?: AbortSignal): Promise<void>;
  approveDevice(endpointId: string, signal?: AbortSignal): Promise<void>;
  suspendDevice(endpointId: string, signal?: AbortSignal): Promise<void>;
  deleteDevice(endpointId: string, signal?: AbortSignal): Promise<void>;
  addDeviceTag(endpointId: string, tag: string, signal?: AbortSignal): Promise<void>;
  removeDeviceTag(endpointId: string, tag: string, signal?: AbortSignal): Promise<void>;
  setDeviceLabel(endpointId: string, key: string, value: string, signal?: AbortSignal): Promise<void>;
  deleteDeviceLabel(endpointId: string, key: string, signal?: AbortSignal): Promise<void>;
  setExitNode(endpointId: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  setSendConsent(endpointId: string, mode: ConsentMode, signal?: AbortSignal): Promise<void>;

  // Routes (Subnet, Hostname/DNS)
  addSubnetRoute(networkId: string, endpointId: string, cidr: string, description: string, signal?: AbortSignal): Promise<SubnetRoute>;
  deleteSubnetRoute(id: string, signal?: AbortSignal): Promise<void>;
  addHostnameRoute(networkId: string, endpointId: string, hostname: string, targetIp: string, signal?: AbortSignal): Promise<HostnameRoute>;
  deleteHostnameRoute(id: string, signal?: AbortSignal): Promise<void>;

  // Expose: Public Tunnels, Proxy Routing Rules, Private Serves, SSH, Transfers
  createTunnel(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    subdomain: string,
    edgeId: string | null,
    basicAuthUser?: string,
    signal?: AbortSignal,
  ): Promise<WarpTunnel>;
  deleteTunnel(id: string, signal?: AbortSignal): Promise<void>;
  addTunnelRule(
    tunnelId: string,
    kind: "path" | "port",
    matchPattern: string,
    targetPort: number,
    stripPrefix: boolean,
    signal?: AbortSignal,
  ): Promise<TunnelRoutingRule>;
  deleteTunnelRule(id: string, signal?: AbortSignal): Promise<void>;
  createServe(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    hostname: string,
    accessMode: "all_peers" | "tags" | "machines",
    allowedTags: string[],
    signal?: AbortSignal,
  ): Promise<WarpServe>;
  deleteServe(id: string, signal?: AbortSignal): Promise<void>;
  killSshSession(id: string, signal?: AbortSignal): Promise<void>;
  addSshPolicy(
    org: string,
    name: string,
    src: string,
    dst: string,
    allowedUsers: string[],
    recordSession: boolean,
    action: "allow" | "deny",
    signal?: AbortSignal,
  ): Promise<SshPolicy>;
  deleteSshPolicy(id: string, signal?: AbortSignal): Promise<void>;
  decideTransfer(id: string, decision: "accept" | "reject", signal?: AbortSignal): Promise<void>;

  // Edges, Domains, Internal CA, Connectivity Relays
  createEdge(
    org: string,
    name: string,
    domain: string,
    region: string,
    capacityLimit: number,
    ttlMinutes: number,
    signal?: AbortSignal,
  ): Promise<IssuedSecretResult>;
  mintEdgeToken(edgeId: string, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult>;
  deleteEdge(id: string, signal?: AbortSignal): Promise<void>;
  addDomain(org: string, domain: string, edgeId: string | null, tlsMode: WarpDomain["tls_mode"], signal?: AbortSignal): Promise<WarpDomain>;
  deleteDomain(id: string, signal?: AbortSignal): Promise<void>;
  rotateInternalCa(org: string, signal?: AbortSignal): Promise<InternalCa>;
  createRelay(
    org: string | null,
    name: string,
    url: string,
    region: string,
    ttlMinutes: number,
    signal?: AbortSignal,
  ): Promise<IssuedSecretResult>;
  mintRelayToken(relayId: string, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult>;
  deleteRelay(id: string, signal?: AbortSignal): Promise<void>;

  // Security: Policies, Posture, Tags, Node Groups
  addPolicyRule(
    org: string,
    networkId: string | null,
    name: string,
    action: "allow" | "deny",
    src: string,
    dst: string,
    protocol: string,
    ports: string,
    priority: number,
    signal?: AbortSignal,
  ): Promise<WarpPolicyRule>;
  deletePolicyRule(id: string, signal?: AbortSignal): Promise<void>;
  addPostureDefinition(
    org: string,
    networkId: string | null,
    name: string,
    expression: string,
    enforcement: PostureEnforcement,
    remediation: string,
    signal?: AbortSignal,
  ): Promise<PostureDefinition>;
  deletePostureDefinition(id: string, signal?: AbortSignal): Promise<void>;
  setPostureEnforcement(mode: PostureEnforcement, signal?: AbortSignal): Promise<void>;
  addTagDefinition(org: string, name: string, description: string, autoApprove: boolean, signal?: AbortSignal): Promise<TagDefinition>;
  deleteTagDefinition(id: string, signal?: AbortSignal): Promise<void>;
  addNodeGroup(org: string, name: string, description: string, endpointIds: string[], signal?: AbortSignal): Promise<NodeGroup>;
  deleteNodeGroup(id: string, signal?: AbortSignal): Promise<void>;

  // Admin: Users, Roles, API Keys, Ops
  inviteUser(name: string, email: string, role: string, signal?: AbortSignal): Promise<WarpUser>;
  setUserRole(userId: string, role: string, signal?: AbortSignal): Promise<void>;
  deleteUser(userId: string, signal?: AbortSignal): Promise<void>;
  addRole(org: string, name: string, position: number, permissions: string[], signal?: AbortSignal): Promise<WarpRole>;
  deleteRole(id: string, signal?: AbortSignal): Promise<void>;
  createApiKey(org: string, name: string, scopes: string[], ttlDays: number, signal?: AbortSignal): Promise<IssuedSecretResult>;
  revokeApiKey(id: string, signal?: AbortSignal): Promise<void>;
  runMigrations(signal?: AbortSignal): Promise<MigrationResult>;
  generateKeys(signal?: AbortSignal): Promise<IssuedSecretResult>;
  verifyAudit(org: string, signal?: AbortSignal): Promise<AuditVerifyResult>;

  // Direct P2P Mesh
  createP2pMesh(name: string, cidr: string, open: boolean, hostname?: string, signal?: AbortSignal): Promise<DirectMesh>;
  mintP2pInvite(network: string, expires: string, reusable: boolean, requireApproval: boolean, signal?: AbortSignal): Promise<IssuedSecretResult>;
  joinP2pMesh(inviteCode: string, hostname?: string, signal?: AbortSignal): Promise<DirectMesh>;
  acceptP2pRequest(network: string, peerId: string, signal?: AbortSignal): Promise<void>;
  denyP2pRequest(network: string, peerId: string, signal?: AbortSignal): Promise<void>;
  kickP2pPeer(network: string, peerId: string, signal?: AbortSignal): Promise<void>;
  addP2pFirewallRule(
    network: string,
    direction: "inbound" | "outbound",
    action: "allow" | "deny",
    protocol: "tcp" | "udp" | "icmp" | "any",
    ports: string,
    peer: string,
    signal?: AbortSignal,
  ): Promise<void>;
  removeP2pFirewallRule(network: string, index: number, signal?: AbortSignal): Promise<void>;
  upgradeP2pToManaged(network: string, targetNetworkId: string, signal?: AbortSignal): Promise<IssuedSecretResult>;
  leaveP2pMesh(network: string, signal?: AbortSignal): Promise<void>;
}

interface RawFixture extends Partial<WarpSnapshot> {}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function futureIso(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function parseDurationMinutes(raw: string): number {
  const m = /^(\d+)([mhd])$/.exec(raw.trim().toLowerCase());
  if (!m) return 1440;
  const n = Number(m[1]);
  if (m[2] === "m") return Math.max(1, n);
  if (m[2] === "h") return Math.max(1, n * 60);
  return Math.max(1, n * 1440);
}

function firstHostIp(cidr: string, offset = 1): string {
  const base = cidr.split("/")[0] ?? "10.88.0.0";
  const parts = base.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return "10.88.0.1";
  return `${parts[0]}.${parts[1]}.${parts[2]}.${Math.min(254, (parts[3] ?? 0) + offset)}`;
}

function computeStats(state: {
  organizations: WarpOrg[];
  networks: WarpNetwork[];
  devices: WarpDevice[];
  edges: WarpEdge[];
  relays: WarpRelay[];
  tunnels: WarpTunnel[];
  enrollment_tokens: WarpEnrollmentToken[];
  policies: WarpPolicyRule[];
}): WarpStats {
  const now = Date.now();
  return {
    organizations: state.organizations.length,
    networks: state.networks.length,
    devices_total: state.devices.length,
    devices_online: state.devices.filter((d) => d.agent_connected).length,
    edges_total: state.edges.length,
    edges_healthy: state.edges.filter((e) => e.status === "healthy").length,
    relays_total: state.relays.length,
    relays_healthy: state.relays.filter((r) => r.status === "healthy").length,
    tunnels_total: state.tunnels.length,
    tunnels_active: state.tunnels.filter((t) => t.status === "active").length,
    enrollment_tokens_active: state.enrollment_tokens.filter((t) => !t.used_at && Date.parse(t.expires_at) > now).length,
    policies: state.policies.length,
  };
}

export class FixtureGateBackend implements GateBackend {
  private organizations: WarpOrg[];
  private networks: WarpNetwork[];
  private edges: WarpEdge[];
  private relays: WarpRelay[];
  private devices: WarpDevice[];
  private tunnels: WarpTunnel[];
  private tunnelRules: TunnelRoutingRule[];
  private serves: WarpServe[];
  private subnetRoutes: SubnetRoute[];
  private hostnameRoutes: HostnameRoute[];
  private domains: WarpDomain[];
  private internalCas: InternalCa[];
  private sshSessions: SshSession[];
  private sshPolicies: SshPolicy[];
  private transfers: FileTransfer[];
  private tags: TagDefinition[];
  private nodeGroups: NodeGroup[];
  private postureDefs: PostureDefinition[];
  private postureEvals: PostureEvaluation[];
  private users: WarpUser[];
  private roles: WarpRole[];
  private apiKeys: WarpApiKey[];
  private auditLogs: AuditLogEntry[];
  private enrollmentTokens: WarpEnrollmentToken[];
  private policies: WarpPolicyRule[];
  private directMeshes: DirectMesh[];
  private ops: WarpOpsStatus;

  constructor(dir: string) {
    const file = join(dir, "snapshot.json");
    const raw: RawFixture = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as RawFixture) : {};
    this.organizations = structuredClone(raw.organizations ?? []);
    this.networks = structuredClone(raw.networks ?? []);
    this.edges = structuredClone(raw.edges ?? []);
    this.relays = structuredClone(raw.relays ?? []);
    this.devices = structuredClone(raw.devices ?? []);
    this.tunnels = structuredClone(raw.tunnels ?? []);
    this.tunnelRules = structuredClone(raw.tunnel_rules ?? []);
    this.serves = structuredClone(raw.serves ?? []);
    this.subnetRoutes = structuredClone(raw.subnet_routes ?? []);
    this.hostnameRoutes = structuredClone(raw.hostname_routes ?? []);
    this.domains = structuredClone(raw.domains ?? []);
    this.internalCas = structuredClone(raw.internal_cas ?? []);
    this.sshSessions = structuredClone(raw.ssh_sessions ?? []);
    this.sshPolicies = structuredClone(raw.ssh_policies ?? []);
    this.transfers = structuredClone(raw.transfers ?? []);
    this.tags = structuredClone(raw.tags ?? []);
    this.nodeGroups = structuredClone(raw.node_groups ?? []);
    this.postureDefs = structuredClone(raw.posture_definitions ?? []);
    this.postureEvals = structuredClone(raw.posture_evaluations ?? []);
    this.users = structuredClone(raw.users ?? []);
    this.roles = structuredClone(raw.roles ?? []);
    this.apiKeys = structuredClone(raw.api_keys ?? []);
    this.auditLogs = structuredClone(raw.audit_logs ?? []);
    this.enrollmentTokens = structuredClone(raw.enrollment_tokens ?? []);
    this.policies = structuredClone(raw.policies ?? []);
    this.directMeshes = structuredClone(raw.direct_meshes ?? []);
    this.ops = {
      control_url: raw.ops?.control_url ?? "https://warp.bresilla.com",
      edge_domain: raw.ops?.edge_domain ?? "bresilla.app",
      posture_enforcement: raw.ops?.posture_enforcement ?? "warn",
      migrations_applied: raw.ops?.migrations_applied ?? 19,
      migrations_total: raw.ops?.migrations_total ?? 19,
      last_audit_verified_at: raw.ops?.last_audit_verified_at ?? nowIso(),
      last_audit_events: raw.ops?.last_audit_events ?? 1482,
      last_audit_ok: raw.ops?.last_audit_ok ?? true,
    };
  }

  private recordAudit(action: string, resource: string, detail = ""): void {
    const seq = (this.auditLogs[0]?.sequence ?? this.ops.last_audit_events) + 1;
    this.ops.last_audit_events = seq;
    this.auditLogs.unshift({
      sequence: seq,
      time: nowIso(),
      actor: "admin",
      action,
      resource,
      outcome: "ok",
      detail,
    });
    if (this.auditLogs.length > 100) this.auditLogs.length = 100;
  }

  private findOrg(orgRef: string): WarpOrg {
    const found = this.organizations.find((o) => o.id === orgRef || o.slug === orgRef);
    if (!found) throw new Error(`organization not found: ${orgRef}`);
    return found;
  }

  async snapshot(): Promise<WarpSnapshot> {
    const core = {
      organizations: structuredClone(this.organizations),
      networks: structuredClone(this.networks),
      edges: structuredClone(this.edges),
      relays: structuredClone(this.relays),
      devices: structuredClone(this.devices),
      tunnels: structuredClone(this.tunnels),
      enrollment_tokens: structuredClone(this.enrollmentTokens),
      policies: structuredClone(this.policies),
    };
    return {
      stats: computeStats(core),
      ...core,
      tunnel_rules: structuredClone(this.tunnelRules),
      serves: structuredClone(this.serves),
      subnet_routes: structuredClone(this.subnetRoutes),
      hostname_routes: structuredClone(this.hostnameRoutes),
      domains: structuredClone(this.domains),
      internal_cas: structuredClone(this.internalCas),
      ssh_sessions: structuredClone(this.sshSessions),
      ssh_policies: structuredClone(this.sshPolicies),
      transfers: structuredClone(this.transfers),
      tags: structuredClone(this.tags),
      node_groups: structuredClone(this.nodeGroups),
      posture_definitions: structuredClone(this.postureDefs),
      posture_evaluations: structuredClone(this.postureEvals),
      users: structuredClone(this.users),
      roles: structuredClone(this.roles),
      api_keys: structuredClone(this.apiKeys),
      audit_logs: structuredClone(this.auditLogs),
      direct_meshes: structuredClone(this.directMeshes),
      ops: structuredClone(this.ops),
    };
  }

  async createOrg(name: string, slug: string, quickEnroll: boolean): Promise<WarpOrg> {
    const cleanSlug = slug.trim().toLowerCase();
    if (!name.trim()) throw new Error("organization name is required");
    if (!ORG_SLUG_RE.test(cleanSlug)) throw new Error("invalid organization slug");
    if (this.organizations.some((o) => o.slug === cleanSlug)) throw new Error(`slug already exists: ${cleanSlug}`);
    const org: WarpOrg = {
      id: `org-${cleanSlug}`,
      name: name.trim(),
      slug: cleanSlug,
      quick_enroll_enabled: quickEnroll,
      snapshot_version: 0,
      created_at: nowIso(),
    };
    this.organizations.push(org);
    this.recordAudit("org.create", cleanSlug);
    return structuredClone(org);
  }

  async deleteOrg(orgRef: string): Promise<void> {
    const org = this.findOrg(orgRef);
    this.organizations = this.organizations.filter((o) => o.id !== org.id);
    this.networks = this.networks.filter((n) => n.organization_id !== org.id);
    this.edges = this.edges.filter((e) => e.organization_id !== org.id);
    this.relays = this.relays.filter((r) => r.organization_id !== org.id);
    this.devices = this.devices.filter((d) => d.organization_id !== org.id);
    this.tunnels = this.tunnels.filter((t) => t.organization_id !== org.id);
    this.enrollmentTokens = this.enrollmentTokens.filter((t) => t.organization_id !== org.id);
    this.policies = this.policies.filter((p) => p.organization_id !== org.id);
    this.recordAudit("org.delete", org.slug);
  }

  async createManagedNetwork(
    orgRef: string,
    name: string,
    cidr: string,
    mtu: number,
    defaultAction: "allow" | "deny",
  ): Promise<WarpNetwork> {
    const org = this.findOrg(orgRef);
    const cleanName = name.trim().toLowerCase();
    if (!NET_NAME_RE.test(cleanName)) throw new Error("invalid network name");
    if (!isValidIpv4Cidr(cidr)) throw new Error("invalid IPv4 CIDR (expected e.g. 10.70.0.0/24)");
    if (this.networks.some((n) => n.organization_id === org.id && n.name === cleanName)) {
      throw new Error(`network already exists: ${cleanName}`);
    }
    const net: WarpNetwork = {
      id: randomUUID(),
      organization_id: org.id,
      name: cleanName,
      cidr: cidr.trim(),
      mtu: Number.isFinite(mtu) && mtu >= 576 && mtu <= 9000 ? mtu : 1280,
      default_action: defaultAction === "deny" ? "deny" : "allow",
      icmp_policy: "allow",
      version: 1,
      created_at: nowIso(),
    };
    this.networks.push(net);
    this.recordAudit("network.create", `${cleanName} (${net.cidr})`);
    return structuredClone(net);
  }

  async deleteManagedNetwork(id: string): Promise<void> {
    const net = this.networks.find((n) => n.id === id);
    if (!net) throw new Error("network not found");
    this.networks = this.networks.filter((n) => n.id !== id);
    this.enrollmentTokens = this.enrollmentTokens.filter((t) => t.network_id !== id);
    this.tunnels = this.tunnels.filter((t) => t.network_id !== id);
    this.serves = this.serves.filter((s) => s.network_id !== id);
    this.subnetRoutes = this.subnetRoutes.filter((r) => r.network_id !== id);
    this.hostnameRoutes = this.hostnameRoutes.filter((r) => r.network_id !== id);
    this.recordAudit("network.delete", net.name);
  }

  async createEnrollmentToken(networkId: string, ttlMinutes: number, tags: string[]): Promise<IssuedSecretResult> {
    const net = this.networks.find((n) => n.id === networkId);
    if (!net) throw new Error("network not found");
    const cleanTags = tags
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t && TAG_RE.test(t));
    const ttl = Math.max(5, Math.min(10080, ttlMinutes || 60));
    const raw = `wt_${randomBytes(18).toString("base64url")}`;
    const expiresAt = futureIso(ttl);
    this.enrollmentTokens.unshift({
      token_hash: sha256Hex(raw),
      organization_id: net.organization_id,
      network_id: net.id,
      tags: cleanTags,
      expires_at: expiresAt,
      used_at: null,
      created_at: nowIso(),
    });
    this.recordAudit("token.create", net.name, `ttl=${ttl}m`);
    return {
      kind: "enrollment_token",
      label: `Enrollment token for ${net.name}`,
      token: raw,
      command: buildEnrollCommand(this.ops.control_url, raw),
      expires_at: expiresAt,
    };
  }

  async revokeEnrollmentToken(tokenHash: string): Promise<void> {
    const before = this.enrollmentTokens.length;
    this.enrollmentTokens = this.enrollmentTokens.filter((t) => !t.token_hash.startsWith(tokenHash));
    if (this.enrollmentTokens.length === before) throw new Error("token not found");
    this.recordAudit("token.revoke", tokenHash.slice(0, 12));
  }

  async approveDevice(endpointId: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    dev.membership_status = "active";
    this.recordAudit("device.approve", dev.name || endpointId.slice(0, 12));
  }

  async suspendDevice(endpointId: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    dev.membership_status = "suspended";
    dev.agent_connected = false;
    this.recordAudit("device.suspend", dev.name || endpointId.slice(0, 12));
  }

  async deleteDevice(endpointId: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    this.devices = this.devices.filter((d) => d.endpoint_id !== endpointId);
    this.tunnels = this.tunnels.filter((t) => t.endpoint_id !== endpointId);
    this.serves = this.serves.filter((s) => s.endpoint_id !== endpointId);
    this.recordAudit("device.delete", dev?.name || endpointId.slice(0, 12));
  }

  async addDeviceTag(endpointId: string, tag: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    const clean = tag.trim().toLowerCase().replace(/^tag:/, "");
    if (!TAG_RE.test(clean)) throw new Error("invalid tag name");
    dev.tags = Array.from(new Set([...(dev.tags ?? []), clean]));
    this.recordAudit("device.tag.add", `${dev.name} +${clean}`);
  }

  async removeDeviceTag(endpointId: string, tag: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    dev.tags = (dev.tags ?? []).filter((t) => t !== tag);
    this.recordAudit("device.tag.remove", `${dev.name} -${tag}`);
  }

  async setDeviceLabel(endpointId: string, key: string, value: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    if (!key.trim()) throw new Error("label key is required");
    dev.labels = { ...(dev.labels ?? {}), [key.trim()]: value.trim() };
    this.recordAudit("device.label.set", `${dev.name} ${key.trim()}=${value.trim()}`);
  }

  async deleteDeviceLabel(endpointId: string, key: string): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    if (dev.labels) delete dev.labels[key];
    this.recordAudit("device.label.delete", `${dev.name} -${key}`);
  }

  async setExitNode(endpointId: string, enabled: boolean): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    dev.exit_node = enabled;
    this.recordAudit("device.exit_node", `${dev.name} ${enabled ? "enabled" : "disabled"}`);
  }

  async setSendConsent(endpointId: string, mode: ConsentMode): Promise<void> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev) throw new Error("device not found");
    dev.send_consent = mode;
    this.recordAudit("device.send_consent", `${dev.name} -> ${mode}`);
  }

  async addSubnetRoute(networkId: string, endpointId: string, cidr: string, description: string): Promise<SubnetRoute> {
    if (!isValidIpv4Cidr(cidr)) throw new Error("invalid subnet CIDR");
    const route: SubnetRoute = {
      id: `sr-${randomBytes(4).toString("hex")}`,
      network_id: networkId,
      endpoint_id: endpointId,
      cidr: cidr.trim(),
      description: description.trim(),
      enabled: true,
    };
    this.subnetRoutes.push(route);
    this.recordAudit("route.subnet.add", route.cidr);
    return structuredClone(route);
  }

  async deleteSubnetRoute(id: string): Promise<void> {
    this.subnetRoutes = this.subnetRoutes.filter((r) => r.id !== id);
    this.recordAudit("route.subnet.delete", id);
  }

  async addHostnameRoute(networkId: string, endpointId: string, hostname: string, targetIp: string): Promise<HostnameRoute> {
    if (!hostname.trim() || !targetIp.trim()) throw new Error("hostname and target IP are required");
    const route: HostnameRoute = {
      id: `hr-${randomBytes(4).toString("hex")}`,
      network_id: networkId,
      endpoint_id: endpointId,
      hostname: hostname.trim().toLowerCase(),
      target_ip: targetIp.trim(),
      enabled: true,
    };
    this.hostnameRoutes.push(route);
    this.recordAudit("route.hostname.add", `${route.hostname} -> ${route.target_ip}`);
    return structuredClone(route);
  }

  async deleteHostnameRoute(id: string): Promise<void> {
    this.hostnameRoutes = this.hostnameRoutes.filter((r) => r.id !== id);
    this.recordAudit("route.hostname.delete", id);
  }

  async createTunnel(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    subdomain: string,
    edgeId: string | null,
    basicAuthUser?: string,
  ): Promise<WarpTunnel> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev || !dev.network_id) throw new Error("enrolled device not found");
    const cleanSub = subdomain.trim().toLowerCase();
    if (!EDGE_NAME_RE.test(cleanSub)) throw new Error("invalid subdomain");
    if (!Number.isFinite(localPort) || localPort < 1 || localPort > 65535) throw new Error("invalid port");
    const edge = (edgeId ? this.edges.find((e) => e.id === edgeId) : this.edges.find((e) => e.status === "healthy")) ?? this.edges[0];
    const domain = edge?.domain ?? this.ops.edge_domain;
    const tunnel: WarpTunnel = {
      id: randomUUID(),
      organization_id: dev.organization_id,
      network_id: dev.network_id,
      endpoint_id: dev.endpoint_id,
      edge_id: edge?.id ?? null,
      local_port: localPort,
      protocol,
      subdomain: cleanSub,
      public_hostname: `${cleanSub}.${domain}`,
      status: "active",
      basic_auth_user: basicAuthUser?.trim() || null,
      error_message: null,
      expires_at: null,
      created_at: nowIso(),
    };
    this.tunnels.unshift(tunnel);
    if (edge) edge.active_tunnels += 1;
    this.recordAudit("tunnel.open", `${tunnel.public_hostname} -> ${dev.name}:${localPort}`);
    return structuredClone(tunnel);
  }

  async deleteTunnel(id: string): Promise<void> {
    const tunnel = this.tunnels.find((t) => t.id === id);
    if (!tunnel) throw new Error("tunnel not found");
    this.tunnels = this.tunnels.filter((t) => t.id !== id);
    this.tunnelRules = this.tunnelRules.filter((r) => r.tunnel_id !== id);
    if (tunnel.edge_id) {
      const edge = this.edges.find((e) => e.id === tunnel.edge_id);
      if (edge && edge.active_tunnels > 0) edge.active_tunnels -= 1;
    }
    this.recordAudit("tunnel.stop", tunnel.public_hostname);
  }

  async addTunnelRule(
    tunnelId: string,
    kind: "path" | "port",
    matchPattern: string,
    targetPort: number,
    stripPrefix: boolean,
  ): Promise<TunnelRoutingRule> {
    if (!this.tunnels.some((t) => t.id === tunnelId)) throw new Error("tunnel not found");
    if (!matchPattern.trim()) throw new Error("match pattern is required");
    const rule: TunnelRoutingRule = {
      id: `tr-${randomBytes(4).toString("hex")}`,
      tunnel_id: tunnelId,
      kind,
      match_pattern: matchPattern.trim(),
      target_port: targetPort,
      strip_prefix: stripPrefix,
      priority: 100 + this.tunnelRules.length * 10,
      enabled: true,
    };
    this.tunnelRules.push(rule);
    this.recordAudit("tunnel.rule.add", `${matchPattern} -> :${targetPort}`);
    return structuredClone(rule);
  }

  async deleteTunnelRule(id: string): Promise<void> {
    this.tunnelRules = this.tunnelRules.filter((r) => r.id !== id);
    this.recordAudit("tunnel.rule.delete", id);
  }

  async createServe(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    hostname: string,
    accessMode: "all_peers" | "tags" | "machines",
    allowedTags: string[],
  ): Promise<WarpServe> {
    const dev = this.devices.find((d) => d.endpoint_id === endpointId);
    if (!dev || !dev.network_id) throw new Error("device not found");
    const net = this.networks.find((n) => n.id === dev.network_id);
    const host = hostname.trim().toLowerCase() || `${dev.name}-${localPort}.${net?.name ?? "core"}.warp`;
    const serve: WarpServe = {
      id: `srv-${randomBytes(4).toString("hex")}`,
      organization_id: dev.organization_id,
      network_id: dev.network_id,
      endpoint_id: dev.endpoint_id,
      local_port: localPort,
      protocol,
      internal_hostname: host,
      access_mode: accessMode,
      allowed_tags: allowedTags.map((t) => t.trim().toLowerCase()).filter(Boolean),
      status: "active",
      active_sessions: 0,
      created_at: nowIso(),
    };
    this.serves.unshift(serve);
    this.recordAudit("serve.start", `${host} -> ${dev.name}:${localPort}`);
    return structuredClone(serve);
  }

  async deleteServe(id: string): Promise<void> {
    const srv = this.serves.find((s) => s.id === id);
    this.serves = this.serves.filter((s) => s.id !== id);
    this.recordAudit("serve.stop", srv?.internal_hostname ?? id);
  }

  async killSshSession(id: string): Promise<void> {
    const s = this.sshSessions.find((x) => x.id === id);
    if (!s) throw new Error("SSH session not found");
    s.status = "terminated";
    s.ended_at = nowIso();
    this.recordAudit("ssh.session.kill", `${s.target_user}@${s.target_endpoint_id.slice(0, 12)}`);
  }

  async addSshPolicy(
    orgRef: string,
    name: string,
    src: string,
    dst: string,
    allowedUsers: string[],
    recordSession: boolean,
    action: "allow" | "deny",
  ): Promise<SshPolicy> {
    const org = this.findOrg(orgRef);
    const pol: SshPolicy = {
      id: `sshp-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      network_id: null,
      name: name.trim(),
      src: src.trim() || "*",
      dst: dst.trim() || "*",
      allowed_users: allowedUsers.length ? allowedUsers : ["root"],
      record_session: recordSession,
      action,
      priority: 100 + this.sshPolicies.length * 10,
    };
    this.sshPolicies.push(pol);
    this.recordAudit("ssh.policy.add", pol.name);
    return structuredClone(pol);
  }

  async deleteSshPolicy(id: string): Promise<void> {
    this.sshPolicies = this.sshPolicies.filter((p) => p.id !== id);
    this.recordAudit("ssh.policy.delete", id);
  }

  async decideTransfer(id: string, decision: "accept" | "reject"): Promise<void> {
    const xfer = this.transfers.find((t) => t.id === id);
    if (!xfer) throw new Error("transfer not found");
    xfer.status = decision === "accept" ? "completed" : "rejected";
    this.recordAudit(`transfer.${decision}`, xfer.filename);
  }

  async createEdge(
    orgRef: string,
    name: string,
    domain: string,
    region: string,
    capacityLimit: number,
    ttlMinutes: number,
  ): Promise<IssuedSecretResult> {
    const org = this.findOrg(orgRef);
    const cleanName = name.trim().toLowerCase();
    const cleanDomain = domain.trim().toLowerCase();
    if (!EDGE_NAME_RE.test(cleanName)) throw new Error("invalid edge name");
    if (!DOMAIN_RE.test(cleanDomain)) throw new Error("invalid edge domain");
    const edge: WarpEdge = {
      id: randomUUID(),
      organization_id: org.id,
      name: cleanName,
      kind: "self_hosted",
      region: region.trim() || "unknown",
      domain: cleanDomain,
      public_ip: null,
      capacity_limit: Math.max(1, Math.min(100_000, capacityLimit || 100)),
      active_tunnels: 0,
      status: "pending",
      last_heartbeat_at: null,
      created_at: nowIso(),
    };
    this.edges.push(edge);
    const raw = `we_${randomBytes(18).toString("base64url")}`;
    this.recordAudit("edge.create", `${edge.name} (*.${edge.domain})`);
    return {
      kind: "edge_token",
      label: `Edge registration token for ${edge.name} (*.${edge.domain})`,
      token: raw,
      command: buildEdgeRegisterCommand(this.ops.control_url, raw, edge.domain),
      expires_at: futureIso(Math.max(5, ttlMinutes || 60)),
    };
  }

  async mintEdgeToken(edgeId: string, ttlMinutes: number): Promise<IssuedSecretResult> {
    const edge = this.edges.find((e) => e.id === edgeId);
    if (!edge) throw new Error("edge not found");
    const raw = `we_${randomBytes(18).toString("base64url")}`;
    this.recordAudit("edge.token", edge.name);
    return {
      kind: "edge_token",
      label: `Edge registration token for ${edge.name} (*.${edge.domain})`,
      token: raw,
      command: buildEdgeRegisterCommand(this.ops.control_url, raw, edge.domain),
      expires_at: futureIso(Math.max(5, ttlMinutes || 60)),
    };
  }

  async deleteEdge(id: string): Promise<void> {
    const edge = this.edges.find((e) => e.id === id);
    this.edges = this.edges.filter((e) => e.id !== id);
    this.recordAudit("edge.delete", edge?.name ?? id);
  }

  async addDomain(orgRef: string, domain: string, edgeId: string | null, tlsMode: WarpDomain["tls_mode"]): Promise<WarpDomain> {
    const org = this.findOrg(orgRef);
    const clean = domain.trim().toLowerCase();
    if (!DOMAIN_RE.test(clean)) throw new Error("invalid domain");
    const dom: WarpDomain = {
      id: `dom-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      domain: clean,
      edge_id: edgeId || null,
      tls_mode: tlsMode,
      verified: tlsMode === "internal_ca",
      cert_valid_until: tlsMode === "internal_ca" ? futureIso(5 * 365 * 1440) : null,
      created_at: nowIso(),
    };
    this.domains.push(dom);
    this.recordAudit("domain.add", clean, tlsMode);
    return structuredClone(dom);
  }

  async deleteDomain(id: string): Promise<void> {
    const dom = this.domains.find((d) => d.id === id);
    this.domains = this.domains.filter((d) => d.id !== id);
    this.recordAudit("domain.delete", dom?.domain ?? id);
  }

  async rotateInternalCa(orgRef: string): Promise<InternalCa> {
    const org = this.findOrg(orgRef);
    for (const c of this.internalCas) {
      if (c.organization_id === org.id && c.status === "active") c.status = "rotated";
    }
    const ca: InternalCa = {
      id: `ca-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      common_name: `${org.name} Warp Mesh CA`,
      fingerprint: `sha256:${randomBytes(16).toString("hex")}`,
      status: "active",
      not_after: futureIso(5 * 365 * 1440),
      issued_certs: 0,
      created_at: nowIso(),
    };
    this.internalCas.unshift(ca);
    this.recordAudit("ca.rotate", ca.common_name);
    return structuredClone(ca);
  }

  async createRelay(
    orgRef: string | null,
    name: string,
    url: string,
    region: string,
    ttlMinutes: number,
  ): Promise<IssuedSecretResult> {
    const orgId = orgRef ? this.findOrg(orgRef).id : null;
    const cleanName = name.trim().toLowerCase();
    if (!EDGE_NAME_RE.test(cleanName)) throw new Error("invalid relay name");
    if (!/^https?:\/\/.+/.test(url.trim())) throw new Error("relay URL must start with http:// or https://");
    const relay: WarpRelay = {
      id: randomUUID(),
      organization_id: orgId,
      name: cleanName,
      url: url.trim(),
      region: region.trim() || "unknown",
      status: "pending",
      qad_enabled: true,
      access_mode: "shared_token",
      last_heartbeat_at: null,
      created_at: nowIso(),
    };
    this.relays.push(relay);
    const raw = `wr_${randomBytes(18).toString("base64url")}`;
    this.recordAudit("relay.create", relay.name);
    return {
      kind: "relay_token",
      label: `Relay registration token for ${relay.name}`,
      token: raw,
      command: buildRelayRunCommand(this.ops.control_url, raw, relay.url, relay.region),
      expires_at: futureIso(Math.max(5, ttlMinutes || 60)),
    };
  }

  async mintRelayToken(relayId: string, ttlMinutes: number): Promise<IssuedSecretResult> {
    const relay = this.relays.find((r) => r.id === relayId);
    if (!relay) throw new Error("relay not found");
    const raw = `wr_${randomBytes(18).toString("base64url")}`;
    this.recordAudit("relay.token", relay.name);
    return {
      kind: "relay_token",
      label: `Relay registration token for ${relay.name}`,
      token: raw,
      command: buildRelayRunCommand(this.ops.control_url, raw, relay.url, relay.region),
      expires_at: futureIso(Math.max(5, ttlMinutes || 60)),
    };
  }

  async deleteRelay(id: string): Promise<void> {
    const relay = this.relays.find((r) => r.id === id);
    this.relays = this.relays.filter((r) => r.id !== id);
    this.recordAudit("relay.delete", relay?.name ?? id);
  }

  async addPolicyRule(
    orgRef: string,
    networkId: string | null,
    name: string,
    action: "allow" | "deny",
    src: string,
    dst: string,
    protocol: string,
    ports: string,
    priority: number,
  ): Promise<WarpPolicyRule> {
    const org = this.findOrg(orgRef);
    if (!name.trim()) throw new Error("policy name is required");
    const rule: WarpPolicyRule = {
      id: `pol-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      network_id: networkId || null,
      name: name.trim(),
      action: action === "deny" ? "deny" : "allow",
      src: src.trim() || "*",
      dst: dst.trim() || "*",
      protocol: protocol.trim() || "any",
      ports: ports.trim() || "*",
      priority: Number.isFinite(priority) ? priority : 500,
      enabled: true,
    };
    this.policies.push(rule);
    this.policies.sort((a, b) => a.priority - b.priority);
    this.recordAudit("policy.add", rule.name, `${rule.action} ${rule.src} -> ${rule.dst}`);
    return structuredClone(rule);
  }

  async deletePolicyRule(id: string): Promise<void> {
    const pol = this.policies.find((p) => p.id === id);
    this.policies = this.policies.filter((p) => p.id !== id);
    this.recordAudit("policy.delete", pol?.name ?? id);
  }

  async addPostureDefinition(
    orgRef: string,
    networkId: string | null,
    name: string,
    expression: string,
    enforcement: PostureEnforcement,
    remediation: string,
  ): Promise<PostureDefinition> {
    const org = this.findOrg(orgRef);
    if (!name.trim() || !expression.trim()) throw new Error("name and expression are required");
    const def: PostureDefinition = {
      id: `pos-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      network_id: networkId || null,
      name: name.trim(),
      expression: expression.trim(),
      enforcement,
      remediation: remediation.trim(),
      enabled: true,
    };
    this.postureDefs.push(def);
    this.recordAudit("posture.add", def.name, def.expression);
    return structuredClone(def);
  }

  async deletePostureDefinition(id: string): Promise<void> {
    this.postureDefs = this.postureDefs.filter((p) => p.id !== id);
    this.recordAudit("posture.delete", id);
  }

  async setPostureEnforcement(mode: PostureEnforcement): Promise<void> {
    this.ops.posture_enforcement = mode;
    this.recordAudit("posture.enforcement", mode);
  }

  async addTagDefinition(orgRef: string, name: string, description: string, autoApprove: boolean): Promise<TagDefinition> {
    const org = this.findOrg(orgRef);
    const clean = name.trim().toLowerCase().replace(/^tag:/, "");
    if (!TAG_RE.test(clean)) throw new Error("invalid tag name");
    if (this.tags.some((t) => t.name === clean)) throw new Error(`tag already exists: ${clean}`);
    const def: TagDefinition = {
      id: `tag-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      name: clean,
      description: description.trim(),
      auto_approve: autoApprove,
      created_at: nowIso(),
    };
    this.tags.push(def);
    this.recordAudit("tag.create", clean);
    return structuredClone(def);
  }

  async deleteTagDefinition(id: string): Promise<void> {
    this.tags = this.tags.filter((t) => t.id !== id);
    this.recordAudit("tag.delete", id);
  }

  async addNodeGroup(orgRef: string, name: string, description: string, endpointIds: string[]): Promise<NodeGroup> {
    const org = this.findOrg(orgRef);
    const clean = name.trim().toLowerCase();
    if (!TAG_RE.test(clean)) throw new Error("invalid node group name");
    const grp: NodeGroup = {
      id: `ng-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      name: clean,
      description: description.trim(),
      endpoint_ids: endpointIds.filter(Boolean),
    };
    this.nodeGroups.push(grp);
    this.recordAudit("node_group.create", clean);
    return structuredClone(grp);
  }

  async deleteNodeGroup(id: string): Promise<void> {
    this.nodeGroups = this.nodeGroups.filter((g) => g.id !== id);
    this.recordAudit("node_group.delete", id);
  }

  async inviteUser(name: string, email: string, role: string): Promise<WarpUser> {
    if (!email.includes("@")) throw new Error("valid email is required");
    const usr: WarpUser = {
      id: `usr-${randomBytes(4).toString("hex")}`,
      name: name.trim() || email.split("@")[0]!,
      email: email.trim().toLowerCase(),
      role: role.trim() || "viewer",
      status: "invited",
      last_active_at: null,
      created_at: nowIso(),
    };
    this.users.push(usr);
    this.recordAudit("user.invite", usr.email, `role=${usr.role}`);
    return structuredClone(usr);
  }

  async setUserRole(userId: string, role: string): Promise<void> {
    const usr = this.users.find((u) => u.id === userId);
    if (!usr) throw new Error("user not found");
    usr.role = role.trim();
    this.recordAudit("user.role", `${usr.email} -> ${usr.role}`);
  }

  async deleteUser(userId: string): Promise<void> {
    const usr = this.users.find((u) => u.id === userId);
    this.users = this.users.filter((u) => u.id !== userId);
    this.recordAudit("user.delete", usr?.email ?? userId);
  }

  async addRole(orgRef: string, name: string, position: number, permissions: string[]): Promise<WarpRole> {
    const org = this.findOrg(orgRef);
    const role: WarpRole = {
      id: `role-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      name: name.trim().toLowerCase(),
      position: Number.isFinite(position) ? position : 200,
      permissions: permissions.map((p) => p.trim()).filter(Boolean),
    };
    this.roles.push(role);
    this.roles.sort((a, b) => b.position - a.position);
    this.recordAudit("role.create", role.name);
    return structuredClone(role);
  }

  async deleteRole(id: string): Promise<void> {
    this.roles = this.roles.filter((r) => r.id !== id);
    this.recordAudit("role.delete", id);
  }

  async createApiKey(orgRef: string, name: string, scopes: string[], ttlDays: number): Promise<IssuedSecretResult> {
    const org = this.findOrg(orgRef);
    const raw = `wk_${randomBytes(20).toString("base64url")}`;
    const expiresAt = futureIso(Math.max(1, ttlDays || 90) * 1440);
    this.apiKeys.unshift({
      id: `key-${randomBytes(4).toString("hex")}`,
      organization_id: org.id,
      name: name.trim() || "api-key",
      prefix: raw.slice(0, 9),
      scopes: scopes.length ? scopes : ["network:read"],
      expires_at: expiresAt,
      revoked_at: null,
      created_at: nowIso(),
    });
    this.recordAudit("api_key.create", name.trim());
    return {
      kind: "api_key",
      label: `API Key: ${name.trim()}`,
      token: raw,
      command: `export WARP_API_KEY="${raw}"\nexport WARP_CONTROL_URL="${this.ops.control_url}"`,
      expires_at: expiresAt,
    };
  }

  async revokeApiKey(id: string): Promise<void> {
    const key = this.apiKeys.find((k) => k.id === id);
    if (!key) throw new Error("API key not found");
    key.revoked_at = nowIso();
    this.recordAudit("api_key.revoke", key.name);
  }

  async runMigrations(): Promise<MigrationResult> {
    this.ops.migrations_applied = this.ops.migrations_total;
    this.recordAudit("db.migrate", `${this.ops.migrations_total} migrations`);
    return { applied: [], skipped: Array.from({ length: this.ops.migrations_total }, (_, i) => `00${i}`), total: this.ops.migrations_total };
  }

  async generateKeys(): Promise<IssuedSecretResult> {
    const policyKey = randomBytes(32).toString("base64");
    const pubKey = randomBytes(32).toString("hex");
    const serviceSecret = randomBytes(32).toString("hex");
    const auditHmac = randomBytes(32).toString("hex");
    this.recordAudit("ops.gen_key", "control-plane");
    return {
      kind: "gen_key",
      label: "Generated deployment secrets",
      token: policyKey,
      command: `WARP_POLICY_KEY="${policyKey}"\nWARP_SERVICE_SECRET="${serviceSecret}"\nWARP_AUDIT_HMAC_KEY="${auditHmac}"`,
      details: {
        WARP_POLICY_KEY: policyKey,
        WARP_POLICY_PUBKEY: pubKey,
        WARP_SERVICE_SECRET: serviceSecret,
        WARP_AUDIT_HMAC_KEY: auditHmac,
      },
    };
  }

  async verifyAudit(orgRef: string): Promise<AuditVerifyResult> {
    const org = this.findOrg(orgRef);
    this.ops.last_audit_verified_at = nowIso();
    this.ops.last_audit_ok = true;
    return {
      org: org.slug,
      ok: true,
      events_verified: this.ops.last_audit_events,
      first_sequence: 1,
      last_sequence: this.ops.last_audit_events,
      error: null,
    };
  }

  async createP2pMesh(name: string, cidr: string, open: boolean, hostname?: string): Promise<DirectMesh> {
    const cleanName = name.trim().toLowerCase();
    if (!NET_NAME_RE.test(cleanName)) throw new Error("invalid P2P mesh name");
    if (!isValidIpv4Cidr(cidr)) throw new Error("invalid IPv4 CIDR (expected e.g. 10.88.0.0/24)");
    if (this.directMeshes.some((m) => m.name === cleanName)) throw new Error(`P2P mesh already exists: ${cleanName}`);
    const localIp = firstHostIp(cidr, 1);
    const localEndpointId = randomBytes(32).toString("hex");
    const host = (hostname?.trim() || "gate-host").slice(0, 48);
    const inviteCode = `warp-inv1-${cleanName}-${randomBytes(6).toString("hex")}`;
    const createdAt = nowIso();
    const mesh: DirectMesh = {
      id: `p2p-${cleanName}`,
      name: cleanName,
      cidr: cidr.trim(),
      role: "coordinator",
      open_join: open,
      local_ip: localIp,
      local_endpoint_id: localEndpointId,
      data_plane_up: true,
      peers: [
        {
          endpoint_id: localEndpointId,
          hostname: host,
          ip: localIp,
          role: "coordinator",
          online: true,
          path: "direct",
          latency_ms: 0.3,
          last_seen: createdAt,
          keep_alive: true,
        },
      ],
      pending_requests: [],
      invites: [
        {
          id: `inv-${randomBytes(3).toString("hex")}`,
          code: inviteCode,
          network: cleanName,
          reusable: true,
          require_approval: !open,
          expires_at: futureIso(1440),
          created_at: createdAt,
        },
      ],
      firewall_rules: [{ index: 0, direction: "inbound", action: "allow", protocol: "icmp", ports: "*", peer: "*" }],
      created_at: createdAt,
    };
    this.directMeshes.unshift(mesh);
    this.recordAudit("p2p.create", `${cleanName} (${cidr})`);
    return structuredClone(mesh);
  }

  async mintP2pInvite(network: string, expires: string, reusable: boolean, requireApproval: boolean): Promise<IssuedSecretResult> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error(`P2P mesh not found: ${network}`);
    const mins = parseDurationMinutes(expires || "24h");
    const code = `warp-inv1-${mesh.name}-${randomBytes(8).toString("hex")}`;
    const expiresAt = futureIso(mins);
    mesh.invites.unshift({
      id: `inv-${randomBytes(3).toString("hex")}`,
      code,
      network: mesh.name,
      reusable,
      require_approval: requireApproval,
      expires_at: expiresAt,
      created_at: nowIso(),
    });
    this.recordAudit("p2p.invite", mesh.name);
    return {
      kind: "p2p_invite",
      label: `P2P invite for ${mesh.name}`,
      token: code,
      command: buildP2pJoinCommand(code),
      expires_at: expiresAt,
    };
  }

  async joinP2pMesh(inviteCode: string, hostname?: string): Promise<DirectMesh> {
    const clean = inviteCode.trim();
    if (!clean || clean.length < 8) throw new Error("valid invite code is required");
    const inferred = clean.replace(/^warp-inv1-/, "").split("-")[0] || `mesh-${randomBytes(2).toString("hex")}`;
    const name = this.directMeshes.some((m) => m.name === inferred) ? `${inferred}-${randomBytes(2).toString("hex")}` : inferred;
    const localEndpointId = randomBytes(32).toString("hex");
    const coordId = randomBytes(32).toString("hex");
    const createdAt = nowIso();
    const mesh: DirectMesh = {
      id: `p2p-${name}`,
      name,
      cidr: "10.89.0.0/24",
      role: "member",
      open_join: false,
      local_ip: "10.89.0.2",
      local_endpoint_id: localEndpointId,
      data_plane_up: true,
      peers: [
        { endpoint_id: coordId, hostname: `${name}-coord`, ip: "10.89.0.1", role: "coordinator", online: true, path: "direct", latency_ms: 8.4, last_seen: createdAt, keep_alive: true },
        { endpoint_id: localEndpointId, hostname: hostname?.trim() || "gate-host", ip: "10.89.0.2", role: "member", online: true, path: "direct", latency_ms: 0.4, last_seen: createdAt, keep_alive: false },
      ],
      pending_requests: [],
      invites: [],
      firewall_rules: [],
      created_at: createdAt,
    };
    this.directMeshes.unshift(mesh);
    this.recordAudit("p2p.join", name);
    return structuredClone(mesh);
  }

  async acceptP2pRequest(network: string, peerId: string): Promise<void> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    const req = mesh.pending_requests.find((r) => r.peer_id === peerId);
    if (!req) throw new Error("join request not found");
    mesh.pending_requests = mesh.pending_requests.filter((r) => r.peer_id !== peerId);
    mesh.peers.push({
      endpoint_id: req.peer_id,
      hostname: req.hostname,
      ip: firstHostIp(mesh.cidr, mesh.peers.length + 1),
      role: "member",
      online: true,
      path: "direct",
      latency_ms: 14.2,
      last_seen: nowIso(),
      keep_alive: false,
    });
    this.recordAudit("p2p.accept", `${mesh.name} ${req.hostname}`);
  }

  async denyP2pRequest(network: string, peerId: string): Promise<void> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    mesh.pending_requests = mesh.pending_requests.filter((r) => r.peer_id !== peerId);
    this.recordAudit("p2p.deny", `${mesh.name} ${peerId.slice(0, 12)}`);
  }

  async kickP2pPeer(network: string, peerId: string): Promise<void> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    mesh.peers = mesh.peers.filter((p) => p.endpoint_id !== peerId);
    this.recordAudit("p2p.kick", `${mesh.name} ${peerId.slice(0, 12)}`);
  }

  async addP2pFirewallRule(
    network: string,
    direction: "inbound" | "outbound",
    action: "allow" | "deny",
    protocol: "tcp" | "udp" | "icmp" | "any",
    ports: string,
    peer: string,
  ): Promise<void> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    const rule: DirectFirewallRule = {
      index: mesh.firewall_rules.length,
      direction,
      action,
      protocol,
      ports: ports.trim() || "*",
      peer: peer.trim() || "*",
    };
    mesh.firewall_rules.push(rule);
    this.recordAudit("p2p.firewall.add", `${mesh.name} ${action} ${protocol}:${rule.ports}`);
  }

  async removeP2pFirewallRule(network: string, index: number): Promise<void> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    mesh.firewall_rules = mesh.firewall_rules.filter((r) => r.index !== index).map((r, i) => ({ ...r, index: i }));
  }

  async upgradeP2pToManaged(network: string, targetNetworkId: string): Promise<IssuedSecretResult> {
    const mesh = this.directMeshes.find((m) => m.name === network || m.id === network);
    if (!mesh) throw new Error("P2P mesh not found");
    let targetNet = this.networks.find((n) => n.id === targetNetworkId);
    if (!targetNet) {
      const org = this.organizations[0] ?? (await this.createOrg("Default", "default", true));
      targetNet = await this.createManagedNetwork(org.id, mesh.name, mesh.cidr, 1280, "allow");
    }
    const token = await this.createEnrollmentToken(targetNet.id, 60, ["migrated-p2p"]);
    for (const peer of mesh.peers) {
      if (!this.devices.some((d) => d.endpoint_id === peer.endpoint_id)) {
        this.devices.push({
          endpoint_id: peer.endpoint_id,
          organization_id: targetNet.organization_id,
          name: peer.hostname,
          device_type: "agent",
          tenant_ipv6: `fd7a:115c:a1e0::${(this.devices.length + 10).toString(16)}`,
          public_ip: null,
          agent_connected: peer.online,
          last_seen: peer.last_seen,
          network_id: targetNet.id,
          assigned_ip: peer.ip,
          membership_status: "active",
          tags: ["migrated-p2p"],
          labels: {},
          os: "linux",
          latency_ms: peer.latency_ms,
          path: peer.path,
          exit_node: false,
          send_consent: "prompt",
        });
      }
    }
    this.directMeshes = this.directMeshes.filter((m) => m.id !== mesh.id);
    this.recordAudit("p2p.upgrade", `${mesh.name} -> ${targetNet.name}`);
    return {
      kind: "enrollment_token",
      label: `Graduated P2P mesh ${mesh.name} -> managed network ${targetNet.name}`,
      token: token.token,
      command: buildUpgradeCommand(this.ops.control_url, token.token),
      expires_at: token.expires_at,
    };
  }

  async leaveP2pMesh(network: string): Promise<void> {
    this.directMeshes = this.directMeshes.filter((m) => m.name !== network && m.id !== network);
    this.recordAudit("p2p.leave", network);
  }
}

export interface LiveGateOptions {
  warpBin?: string;
  databaseUrl?: string;
  controlUrl?: string;
  edgeDomain?: string;
  stateDir?: string;
}

interface RawControlSnapshot {
  stats: WarpStats;
  organizations: WarpOrg[];
  networks: WarpNetwork[];
  edges: WarpEdge[];
  relays: WarpRelay[];
  devices: WarpDevice[];
  tunnels: WarpTunnel[];
  tunnel_rules?: TunnelRoutingRule[];
  serves?: WarpServe[];
  subnet_routes?: SubnetRoute[];
  hostname_routes?: HostnameRoute[];
  domains?: WarpDomain[];
  internal_cas?: InternalCa[];
  ssh_sessions?: SshSession[];
  ssh_policies?: SshPolicy[];
  transfers?: FileTransfer[];
  tags?: TagDefinition[];
  node_groups?: NodeGroup[];
  posture_definitions?: PostureDefinition[];
  posture_evaluations?: PostureEvaluation[];
  users?: WarpUser[];
  roles?: WarpRole[];
  api_keys?: WarpApiKey[];
  audit_logs?: AuditLogEntry[];
  enrollment_tokens: WarpEnrollmentToken[];
  policies?: WarpPolicyRule[];
  ops?: Partial<WarpOpsStatus>;
}

interface RawAgentPeer {
  endpoint_id?: string;
  hostname?: string;
  ip?: string;
  online?: boolean;
  path?: string;
  latency_ms?: number | null;
  keep_alive?: boolean;
}

interface RawAgentStatus {
  mode?: string;
  endpoint_id?: string;
  hostname?: string;
  data_plane_up?: boolean;
  networks?: Array<{
    network_id?: string;
    network_name?: string;
    name?: string;
    ip?: string;
    cidr?: string;
    mode?: string;
    role?: string;
    peers?: RawAgentPeer[];
  }>;
  peers?: RawAgentPeer[];
}

function parseDirectRequests(stdout: string): DirectMesh["pending_requests"] {
  const out: DirectMesh["pending_requests"] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const m = /^\d+:\s+(\S+)\s+(.+)$/.exec(raw.trim());
    if (!m) continue;
    out.push({
      peer_id: m[1]!,
      hostname: m[2]!.trim(),
      requested_at: nowIso(),
      invite_id: "",
    });
  }
  return out;
}

function parseDirectFirewall(stdout: string): DirectFirewallRule[] {
  const out: DirectFirewallRule[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const m = /^(\d+):\s+(inbound|outbound)\s+(allow|deny)\s+(tcp|udp|icmp|any)\s+ports=(.+?)\s+peer=(.+)$/i.exec(raw.trim());
    if (!m) continue;
    const unwrapOpt = (v: string): string => {
      const s = v.trim();
      if (s === "None") return "*";
      const inner = /^Some\("?(.*?)"?\)$/.exec(s);
      return inner ? inner[1] || "*" : s;
    };
    out.push({
      index: Number(m[1]),
      direction: m[2]!.toLowerCase() === "outbound" ? "outbound" : "inbound",
      action: m[3]!.toLowerCase() === "deny" ? "deny" : "allow",
      protocol: (["tcp", "udp", "icmp", "any"].includes(m[4]!.toLowerCase()) ? m[4]!.toLowerCase() : "any") as DirectFirewallRule["protocol"],
      ports: unwrapOpt(m[5]!),
      peer: unwrapOpt(m[6]!),
    });
  }
  return out;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const LABEL_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const SELECTOR_RE = /^(?:\*|[A-Za-z0-9][A-Za-z0-9._:/-]{0,127})$/;
const PORTS_RE = /^(?:\*|\d{1,5}(?:-\d{1,5})?(?:,\d{1,5}(?:-\d{1,5})?)*)$/;
const DURATION_RE = /^\d{1,6}[mhd]$/i;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:@*-]{0,127}$/;

function assertMatch(raw: string, re: RegExp, label: string): string {
  const val = raw.trim();
  if (!re.test(val)) throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  return val;
}

function assertId(raw: string, label: string): string {
  return assertMatch(raw, ID_RE, label);
}

function assertSafeText(raw: string, label: string, allowEmpty = false): string {
  const val = raw.trim();
  if (!val) {
    if (allowEmpty) return "";
    throw new CliError(`Missing ${label}`, 400, "invalid_input");
  }
  if (val.startsWith("-") || /[\x00-\x1f\x7f]/.test(val) || val.length > 512) {
    throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  }
  return val;
}

function assertCidr(raw: string): string {
  const val = raw.trim();
  if (!isValidIpv4Cidr(val)) throw new CliError("Invalid IPv4 CIDR", 400, "invalid_input");
  return val;
}

function assertIp(raw: string, label = "IP address"): string {
  const val = raw.trim();
  if (isIP(val) === 0) throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  return val;
}

function assertHttpsUrl(raw: string, label: string): string {
  const val = raw.trim();
  const safe = safeHttpUrl(val);
  if (!safe || !safe.startsWith("https://") || val.startsWith("-")) {
    throw new CliError(`Invalid ${label} (must be https://)`, 400, "invalid_input");
  }
  return val;
}

function assertInt(raw: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(raw) || raw < min || raw > max) {
    throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  }
  return raw;
}

/* Live backend delegating every control-plane and P2P operation to `bin/warp`. */
export class LiveGateBackend implements GateBackend {
  private readonly bin: string;
  private readonly databaseUrl: string;
  private readonly controlUrl: string;
  private readonly edgeDomain: string;
  private readonly stateDir?: string;

  constructor(opts: LiveGateOptions = {}) {
    this.bin = opts.warpBin ?? process.env.WARP_BIN ?? Bun.which("warp") ?? "/run/current-system/sw/bin/warp";
    this.databaseUrl = opts.databaseUrl ?? process.env.DATABASE_URL ?? "sqlite:///var/lib/warp/warp.db?mode=rwc";
    this.controlUrl = opts.controlUrl ?? process.env.CONTROL_PLANE_URL ?? "https://warp.bresilla.com";
    this.edgeDomain = opts.edgeDomain ?? process.env.WARP_EDGE_DOMAIN ?? "bresilla.app";
    this.stateDir = opts.stateDir ?? process.env.WARP_STATE_DIR;
  }

  private adminArgs(rest: string[]): string[] {
    return ["admin", "--database-url", this.databaseUrl, "--json", ...rest];
  }

  private clientArgs(rest: string[]): string[] {
    return this.stateDir ? ["--state-dir", this.stateDir, ...rest] : rest;
  }

  private async execJson<T>(args: string[], label: string, signal?: AbortSignal, timeoutMs = 10_000): Promise<T> {
    return runJson<T>({ bin: this.bin, args, timeoutMs, signal }, label);
  }

  private async execCmd(args: string[], label: string, signal?: AbortSignal, timeoutMs = 15_000): Promise<string> {
    const res = await runCommand({ bin: this.bin, args, timeoutMs, signal });
    if (res.timedOut) throw new CliError(`${label} timed out`, 504, "unavailable");
    if (res.exitCode !== 0) throw classifyCliError(res.stderr, `${label} failed`);
    return res.stdout;
  }

  private async readLocalDirectMeshes(signal?: AbortSignal): Promise<DirectMesh[]> {
    try {
      const status = await this.execJson<RawAgentStatus>(
        this.clientArgs(["status", "--peers", "--json"]),
        "warp status",
        signal,
        4000,
      );
      const directNets = (status.networks ?? []).filter((n) => (n.mode ?? status.mode ?? "").toLowerCase() === "direct");
      if (directNets.length === 0) return [];

      let firewallRules: DirectFirewallRule[] = [];
      try {
        const fwOut = await this.execCmd(this.clientArgs(["firewall", "show"]), "warp firewall show", signal, 3000);
        firewallRules = parseDirectFirewall(fwOut);
      } catch {
        // Firewall state is optional if daemon lacks rules.
      }

      return Promise.all(
        directNets.map(async (n) => {
          const meshName = n.network_name ?? n.name ?? "direct";
          const rawPeers = n.peers ?? status.peers ?? [];
          let pendingRequests: DirectMesh["pending_requests"] = [];
          try {
            const safeMesh = assertId(meshName, "mesh name");
            const reqOut = await this.execCmd(this.clientArgs(["requests", "--", safeMesh]), "warp requests", signal, 3000);
            pendingRequests = parseDirectRequests(reqOut);
          } catch {
            // Non-coordinators may not have pending join requests.
          }
          return {
            id: n.network_id ?? meshName,
            name: meshName,
            cidr: n.cidr ?? "10.88.0.0/24",
            role: n.role === "coordinator" ? "coordinator" : "member",
            open_join: false,
            local_ip: n.ip ?? "",
            local_endpoint_id: status.endpoint_id ?? "",
            data_plane_up: Boolean(status.data_plane_up),
            peers: rawPeers.map((p) => ({
              endpoint_id: p.endpoint_id ?? "",
              hostname: p.hostname ?? "peer",
              ip: p.ip ?? "",
              role: "member",
              online: Boolean(p.online),
              path: p.path === "direct" ? "direct" : p.path === "relay" ? "relay" : "unknown",
              latency_ms: p.latency_ms ?? null,
              last_seen: nowIso(),
              keep_alive: Boolean(p.keep_alive),
            })),
            pending_requests: pendingRequests,
            invites: [],
            firewall_rules: firewallRules,
            created_at: nowIso(),
          };
        }),
      );
    } catch {
      return [];
    }
  }

  async snapshot(signal?: AbortSignal): Promise<WarpSnapshot> {
    const [cp, directMeshes] = await Promise.all([
      this.execJson<RawControlSnapshot>(this.adminArgs(["snapshot"]), "warp admin snapshot", signal, 8000),
      this.readLocalDirectMeshes(signal),
    ]);
    return {
      stats: cp.stats,
      organizations: cp.organizations,
      networks: cp.networks,
      edges: cp.edges,
      relays: cp.relays,
      devices: cp.devices,
      tunnels: cp.tunnels,
      tunnel_rules: cp.tunnel_rules ?? [],
      serves: cp.serves ?? [],
      subnet_routes: cp.subnet_routes ?? [],
      hostname_routes: cp.hostname_routes ?? [],
      domains: cp.domains ?? [],
      internal_cas: cp.internal_cas ?? [],
      ssh_sessions: cp.ssh_sessions ?? [],
      ssh_policies: cp.ssh_policies ?? [],
      transfers: cp.transfers ?? [],
      tags: cp.tags ?? [],
      node_groups: cp.node_groups ?? [],
      posture_definitions: cp.posture_definitions ?? [],
      posture_evaluations: cp.posture_evaluations ?? [],
      users: cp.users ?? [],
      roles: cp.roles ?? [],
      api_keys: cp.api_keys ?? [],
      audit_logs: cp.audit_logs ?? [],
      enrollment_tokens: cp.enrollment_tokens,
      policies: cp.policies ?? [],
      direct_meshes: directMeshes,
      ops: {
        control_url: this.controlUrl,
        edge_domain: this.edgeDomain,
        posture_enforcement: cp.ops?.posture_enforcement ?? "monitor",
        migrations_applied: cp.ops?.migrations_applied ?? 0,
        migrations_total: cp.ops?.migrations_total ?? 20,
        last_audit_verified_at: cp.ops?.last_audit_verified_at ?? null,
        last_audit_events: cp.ops?.last_audit_events ?? 0,
        last_audit_ok: cp.ops?.last_audit_ok ?? true,
      },
    };
  }

  async createOrg(name: string, slug: string, quickEnroll: boolean, signal?: AbortSignal) {
    const cleanName = assertSafeText(name, "organization name");
    const cleanSlug = assertMatch(slug.toLowerCase(), ORG_SLUG_RE, "organization slug");
    return this.execJson<WarpOrg>(this.adminArgs(["org", "create", "--name", cleanName, "--slug", cleanSlug, `--quick-enroll=${Boolean(quickEnroll)}`]), "warp admin org create", signal);
  }
  async deleteOrg(org: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["org", "delete", "--", assertId(org, "organization")]), "warp admin org delete", signal);
  }
  async createManagedNetwork(org: string, name: string, cidr: string, mtu: number, defaultAction: "allow" | "deny", signal?: AbortSignal) {
    const cleanOrg = assertId(org, "organization");
    const cleanName = assertMatch(name.toLowerCase(), NET_NAME_RE, "network name");
    const cleanCidr = assertCidr(cidr);
    const cleanMtu = assertInt(mtu, 576, 9000, "MTU");
    const action = defaultAction === "deny" ? "deny" : "allow";
    return this.execJson<WarpNetwork>(
      this.adminArgs(["network", "create", "--org", cleanOrg, "--name", cleanName, "--cidr", cleanCidr, "--mtu", String(cleanMtu), "--default-action", action]),
      "warp admin network create",
      signal,
    );
  }
  async deleteManagedNetwork(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["network", "delete", "--", assertId(id, "network ID")]), "warp admin network delete", signal);
  }
  async createEnrollmentToken(networkId: string, ttlMinutes: number, tags: string[], signal?: AbortSignal): Promise<IssuedSecretResult> {
    const cleanNet = assertId(networkId, "network ID");
    const cleanTtl = assertInt(ttlMinutes, 1, 525_600, "TTL minutes");
    const args = ["token", "create", "--network", cleanNet, "--ttl-minutes", String(cleanTtl)];
    for (const tag of tags) args.push("--tag", assertMatch(tag.toLowerCase(), TAG_RE, "tag"));
    const res = await this.execJson<{ token: string; expires_at: string }>(this.adminArgs(args), "warp admin token create", signal);
    return { kind: "enrollment_token", label: "Enrollment token", token: res.token, command: buildEnrollCommand(this.controlUrl, res.token), expires_at: res.expires_at };
  }
  async revokeEnrollmentToken(tokenHash: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["token", "revoke", "--", assertId(tokenHash, "token hash")]), "warp admin token revoke", signal);
  }
  async approveDevice(endpointId: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["device", "approve", "--", assertId(endpointId, "endpoint ID")]), "warp admin device approve", signal);
  }
  async suspendDevice(endpointId: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["device", "suspend", "--", assertId(endpointId, "endpoint ID")]), "warp admin device suspend", signal);
  }
  async deleteDevice(endpointId: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["device", "delete", "--", assertId(endpointId, "endpoint ID")]), "warp admin device delete", signal);
  }
  async addDeviceTag(endpointId: string, tag: string, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["device", "tag-add", "--", assertId(endpointId, "endpoint ID"), assertMatch(tag.toLowerCase(), TAG_RE, "tag")]),
      "warp admin device tag-add",
      signal,
    );
  }
  async removeDeviceTag(endpointId: string, tag: string, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["device", "tag-remove", "--", assertId(endpointId, "endpoint ID"), assertMatch(tag.toLowerCase(), TAG_RE, "tag")]),
      "warp admin device tag-remove",
      signal,
    );
  }
  async setDeviceLabel(endpointId: string, key: string, value: string, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["device", "label-set", "--", assertId(endpointId, "endpoint ID"), assertMatch(key, LABEL_KEY_RE, "label key"), assertSafeText(value, "label value")]),
      "warp admin device label-set",
      signal,
    );
  }
  async deleteDeviceLabel(endpointId: string, key: string, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["device", "label-delete", "--", assertId(endpointId, "endpoint ID"), assertMatch(key, LABEL_KEY_RE, "label key")]),
      "warp admin device label-delete",
      signal,
    );
  }
  async setExitNode(endpointId: string, enabled: boolean, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["device", "exit-node", `--enabled=${Boolean(enabled)}`, "--", assertId(endpointId, "endpoint ID")]),
      "warp admin device exit-node",
      signal,
    );
  }
  async setSendConsent(endpointId: string, mode: ConsentMode, signal?: AbortSignal) {
    const cleanMode = mode === "auto_accept" || mode === "deny" ? mode : "prompt";
    await this.execCmd(
      this.adminArgs(["device", "send-consent", "--mode", cleanMode, "--", assertId(endpointId, "endpoint ID")]),
      "warp admin device send-consent",
      signal,
    );
  }

  async addSubnetRoute(networkId: string, endpointId: string, cidr: string, description: string, signal?: AbortSignal) {
    return this.execJson<SubnetRoute>(
      this.adminArgs([
        "route",
        "subnet-add",
        "--network",
        assertId(networkId, "network ID"),
        "--endpoint",
        assertId(endpointId, "endpoint ID"),
        "--cidr",
        assertCidr(cidr),
        "--description",
        assertSafeText(description, "description", true),
      ]),
      "warp admin route subnet-add",
      signal,
    );
  }
  async deleteSubnetRoute(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["route", "subnet-delete", "--", assertId(id, "route ID")]), "warp admin route subnet-delete", signal);
  }
  async addHostnameRoute(networkId: string, endpointId: string, hostname: string, targetIp: string, signal?: AbortSignal) {
    return this.execJson<HostnameRoute>(
      this.adminArgs([
        "route",
        "hostname-add",
        "--network",
        assertId(networkId, "network ID"),
        "--endpoint",
        assertId(endpointId, "endpoint ID"),
        "--hostname",
        assertMatch(hostname.toLowerCase(), HOST_RE, "hostname"),
        "--target-ip",
        assertIp(targetIp, "target IP"),
      ]),
      "warp admin route hostname-add",
      signal,
    );
  }
  async deleteHostnameRoute(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["route", "hostname-delete", "--", assertId(id, "route ID")]), "warp admin route hostname-delete", signal);
  }

  async createTunnel(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    subdomain: string,
    edgeId: string | null,
    basicAuthUser?: string,
    signal?: AbortSignal,
  ) {
    const proto = protocol === "tcp" ? "tcp" : "https";
    const args = [
      "tunnel",
      "create",
      "--endpoint",
      assertId(endpointId, "endpoint ID"),
      "--local-port",
      String(assertInt(localPort, 1, 65535, "local port")),
      "--protocol",
      proto,
      "--subdomain",
      assertMatch(subdomain.toLowerCase(), EDGE_NAME_RE, "subdomain"),
      "--domain",
      assertMatch(this.edgeDomain.toLowerCase(), DOMAIN_RE, "edge domain"),
    ];
    if (edgeId) args.push("--edge", assertId(edgeId, "edge ID"));
    if (basicAuthUser) args.push("--basic-auth-user", assertMatch(basicAuthUser, TOKEN_RE, "basic auth user"));
    return this.execJson<WarpTunnel>(this.adminArgs(args), "warp admin tunnel create", signal);
  }
  async deleteTunnel(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["tunnel", "delete", "--", assertId(id, "tunnel ID")]), "warp admin tunnel delete", signal);
  }
  async addTunnelRule(
    tunnelId: string,
    kind: "path" | "port",
    matchPattern: string,
    targetPort: number,
    stripPrefix: boolean,
    signal?: AbortSignal,
  ) {
    const cleanKind = kind === "port" ? "port" : "path";
    const args = [
      "tunnel",
      "rule-add",
      "--tunnel",
      assertId(tunnelId, "tunnel ID"),
      "--kind",
      cleanKind,
      "--match",
      assertSafeText(matchPattern, "match pattern"),
      "--target-port",
      String(assertInt(targetPort, 1, 65535, "target port")),
    ];
    if (stripPrefix) args.push("--strip-prefix");
    return this.execJson<TunnelRoutingRule>(this.adminArgs(args), "warp admin tunnel rule-add", signal);
  }
  async deleteTunnelRule(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["tunnel", "rule-delete", "--", assertId(id, "tunnel rule ID")]), "warp admin tunnel rule-delete", signal);
  }
  async createServe(
    endpointId: string,
    localPort: number,
    protocol: "https" | "tcp",
    hostname: string,
    accessMode: "all_peers" | "tags" | "machines",
    allowedTags: string[],
    signal?: AbortSignal,
  ) {
    const proto = protocol === "tcp" ? "tcp" : "https";
    const access = accessMode === "all_peers" || accessMode === "machines" ? accessMode : "tags";
    const args = [
      "serve",
      "create",
      "--endpoint",
      assertId(endpointId, "endpoint ID"),
      "--local-port",
      String(assertInt(localPort, 1, 65535, "local port")),
      "--protocol",
      proto,
      "--hostname",
      assertMatch(hostname.toLowerCase(), HOST_RE, "hostname"),
      "--access-mode",
      access,
    ];
    for (const tag of allowedTags) args.push("--allowed-tag", assertMatch(tag.toLowerCase(), TAG_RE, "allowed tag"));
    return this.execJson<WarpServe>(this.adminArgs(args), "warp admin serve create", signal);
  }
  async deleteServe(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["serve", "delete", "--", assertId(id, "serve ID")]), "warp admin serve delete", signal);
  }
  async killSshSession(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["ssh", "kill", "--", assertId(id, "session ID")]), "warp admin ssh kill", signal);
  }
  async addSshPolicy(
    org: string,
    name: string,
    src: string,
    dst: string,
    allowedUsers: string[],
    recordSession: boolean,
    action: "allow" | "deny",
    signal?: AbortSignal,
  ) {
    const act = action === "deny" ? "deny" : "allow";
    const args = [
      "ssh",
      "policy-add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertSafeText(name, "policy name"),
      "--src",
      assertMatch(src, SELECTOR_RE, "source selector"),
      "--dst",
      assertMatch(dst, SELECTOR_RE, "destination selector"),
      "--action",
      act,
    ];
    for (const user of allowedUsers) args.push("--user", assertMatch(user, TOKEN_RE, "allowed user"));
    if (recordSession) args.push("--record");
    return this.execJson<SshPolicy>(this.adminArgs(args), "warp admin ssh policy-add", signal);
  }
  async deleteSshPolicy(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["ssh", "policy-delete", "--", assertId(id, "SSH policy ID")]), "warp admin ssh policy-delete", signal);
  }
  async decideTransfer(id: string, decision: "accept" | "reject", signal?: AbortSignal) {
    const cleanDecision = decision === "accept" ? "accept" : "reject";
    await this.execCmd(
      this.adminArgs(["transfer", "decide", "--decision", cleanDecision, "--", assertId(id, "transfer ID")]),
      "warp admin transfer decide",
      signal,
    );
  }

  async createEdge(org: string, name: string, domain: string, region: string, capacityLimit: number, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const res = await this.execJson<{ edge: WarpEdge; registration_token: string; expires_at: string }>(
      this.adminArgs([
        "edge",
        "create",
        "--org",
        assertId(org, "organization"),
        "--name",
        assertMatch(name.toLowerCase(), EDGE_NAME_RE, "edge name"),
        "--domain",
        assertMatch(domain.toLowerCase(), DOMAIN_RE, "edge domain"),
        "--region",
        assertMatch(region, TOKEN_RE, "region"),
        "--capacity-limit",
        String(assertInt(capacityLimit, 1, 100_000, "capacity limit")),
        "--token-ttl-minutes",
        String(assertInt(ttlMinutes, 1, 525_600, "TTL minutes")),
      ]),
      "warp admin edge create",
      signal,
    );
    return { kind: "edge_token", label: `Edge registration token for ${res.edge.name}`, token: res.registration_token, command: buildEdgeRegisterCommand(this.controlUrl, res.registration_token, res.edge.domain), expires_at: res.expires_at };
  }
  async mintEdgeToken(edgeId: string, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const res = await this.execJson<{ token: string; expires_at: string }>(
      this.adminArgs(["edge", "token", "--ttl-minutes", String(assertInt(ttlMinutes, 1, 525_600, "TTL minutes")), "--", assertId(edgeId, "edge ID")]),
      "warp admin edge token",
      signal,
    );
    return { kind: "edge_token", label: "Edge registration token", token: res.token, command: buildEdgeRegisterCommand(this.controlUrl, res.token, this.edgeDomain), expires_at: res.expires_at };
  }
  async deleteEdge(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["edge", "delete", "--", assertId(id, "edge ID")]), "warp admin edge delete", signal);
  }
  async addDomain(org: string, domain: string, edgeId: string | null, tlsMode: WarpDomain["tls_mode"], signal?: AbortSignal) {
    const mode = tlsMode === "acme_http01" || tlsMode === "internal_ca" ? tlsMode : "wildcard_cert";
    const args = [
      "domain",
      "add",
      "--org",
      assertId(org, "organization"),
      "--domain",
      assertMatch(domain.toLowerCase(), DOMAIN_RE, "domain"),
      "--tls-mode",
      mode,
    ];
    if (edgeId) args.push("--edge", assertId(edgeId, "edge ID"));
    return this.execJson<WarpDomain>(this.adminArgs(args), "warp admin domain add", signal);
  }
  async deleteDomain(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["domain", "delete", "--", assertId(id, "domain ID")]), "warp admin domain delete", signal);
  }
  async rotateInternalCa(org: string, signal?: AbortSignal) {
    return this.execJson<InternalCa>(this.adminArgs(["ca", "rotate", "--org", assertId(org, "organization")]), "warp admin ca rotate", signal);
  }
  async createRelay(org: string | null, name: string, url: string, region: string, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const args = [
      "relay",
      "create",
      "--name",
      assertMatch(name.toLowerCase(), EDGE_NAME_RE, "relay name"),
      "--url",
      assertHttpsUrl(url, "relay URL"),
      "--region",
      assertMatch(region, TOKEN_RE, "region"),
      "--token-ttl-minutes",
      String(assertInt(ttlMinutes, 1, 525_600, "TTL minutes")),
    ];
    if (org) args.push("--org", assertId(org, "organization"));
    const res = await this.execJson<{ relay: WarpRelay; registration_token: string; expires_at: string }>(this.adminArgs(args), "warp admin relay create", signal);
    return { kind: "relay_token", label: `Relay registration token for ${res.relay.name}`, token: res.registration_token, command: buildRelayRunCommand(this.controlUrl, res.registration_token, res.relay.url, res.relay.region), expires_at: res.expires_at };
  }
  async mintRelayToken(relayId: string, ttlMinutes: number, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const res = await this.execJson<{ token: string; expires_at: string }>(
      this.adminArgs(["relay", "token", "--ttl-minutes", String(assertInt(ttlMinutes, 1, 525_600, "TTL minutes")), "--", assertId(relayId, "relay ID")]),
      "warp admin relay token",
      signal,
    );
    return { kind: "relay_token", label: "Relay registration token", token: res.token, command: buildRelayRunCommand(this.controlUrl, res.token, "https://relay.example", "eu-central"), expires_at: res.expires_at };
  }
  async deleteRelay(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["relay", "delete", "--", assertId(id, "relay ID")]), "warp admin relay delete", signal);
  }
  async addPolicyRule(
    org: string,
    networkId: string | null,
    name: string,
    action: "allow" | "deny",
    src: string,
    dst: string,
    protocol: string,
    ports: string,
    priority: number,
    signal?: AbortSignal,
  ) {
    const act = action === "deny" ? "deny" : "allow";
    const args = [
      "policy",
      "add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertSafeText(name, "policy name"),
      "--action",
      act,
      "--src",
      assertMatch(src, SELECTOR_RE, "source selector"),
      "--dst",
      assertMatch(dst, SELECTOR_RE, "destination selector"),
      "--protocol",
      assertMatch(protocol.toLowerCase(), TOKEN_RE, "protocol"),
      "--ports",
      assertMatch(ports, PORTS_RE, "ports"),
      "--priority",
      String(assertInt(priority, 0, 100_000, "priority")),
    ];
    if (networkId) args.push("--network", assertId(networkId, "network ID"));
    return this.execJson<WarpPolicyRule>(this.adminArgs(args), "warp admin policy add", signal);
  }
  async deletePolicyRule(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["policy", "delete", "--", assertId(id, "policy ID")]), "warp admin policy delete", signal);
  }
  async addPostureDefinition(
    org: string,
    networkId: string | null,
    name: string,
    expression: string,
    enforcement: PostureEnforcement,
    remediation: string,
    signal?: AbortSignal,
  ) {
    const enf = enforcement === "monitor" || enforcement === "enforce" ? enforcement : "warn";
    const args = [
      "posture",
      "add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertSafeText(name, "posture name"),
      "--expression",
      assertSafeText(expression, "posture expression"),
      "--enforcement",
      enf,
      "--remediation",
      assertSafeText(remediation, "remediation", true),
    ];
    if (networkId) args.push("--network", assertId(networkId, "network ID"));
    return this.execJson<PostureDefinition>(this.adminArgs(args), "warp admin posture add", signal);
  }
  async deletePostureDefinition(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["posture", "delete", "--", assertId(id, "posture ID")]), "warp admin posture delete", signal);
  }
  async setPostureEnforcement(mode: PostureEnforcement, signal?: AbortSignal) {
    const enf = mode === "monitor" || mode === "enforce" ? mode : "warn";
    await this.execCmd(this.adminArgs(["posture", "enforcement", "--mode", enf]), "warp admin posture enforcement", signal);
  }
  async addTagDefinition(org: string, name: string, description: string, autoApprove: boolean, signal?: AbortSignal) {
    const args = [
      "tag",
      "add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertMatch(name.toLowerCase(), TAG_RE, "tag name"),
      "--description",
      assertSafeText(description, "description", true),
    ];
    if (autoApprove) args.push("--auto-approve");
    return this.execJson<TagDefinition>(this.adminArgs(args), "warp admin tag add", signal);
  }
  async deleteTagDefinition(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["tag", "delete", "--", assertId(id, "tag ID")]), "warp admin tag delete", signal);
  }
  async addNodeGroup(org: string, name: string, description: string, endpointIds: string[], signal?: AbortSignal) {
    const args = [
      "group",
      "add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertMatch(name.toLowerCase(), TAG_RE, "group name"),
      "--description",
      assertSafeText(description, "description", true),
    ];
    for (const ep of endpointIds) args.push("--endpoint", assertId(ep, "endpoint ID"));
    return this.execJson<NodeGroup>(this.adminArgs(args), "warp admin group add", signal);
  }
  async deleteNodeGroup(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["group", "delete", "--", assertId(id, "group ID")]), "warp admin group delete", signal);
  }
  async inviteUser(name: string, email: string, role: string, signal?: AbortSignal) {
    return this.execJson<WarpUser>(
      this.adminArgs([
        "user",
        "invite",
        "--name",
        assertSafeText(name, "user name"),
        "--email",
        assertMatch(email, TOKEN_RE, "email"),
        "--role",
        assertMatch(role, TOKEN_RE, "role"),
      ]),
      "warp admin user invite",
      signal,
    );
  }
  async setUserRole(userId: string, role: string, signal?: AbortSignal) {
    await this.execCmd(
      this.adminArgs(["user", "set-role", "--role", assertMatch(role, TOKEN_RE, "role"), "--", assertId(userId, "user ID")]),
      "warp admin user set-role",
      signal,
    );
  }
  async deleteUser(userId: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["user", "delete", "--", assertId(userId, "user ID")]), "warp admin user delete", signal);
  }
  async addRole(org: string, name: string, position: number, permissions: string[], signal?: AbortSignal) {
    const args = [
      "role",
      "add",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertMatch(name, TOKEN_RE, "role name"),
      "--position",
      String(assertInt(position, 0, 100_000, "position")),
    ];
    for (const perm of permissions) args.push("--permission", assertMatch(perm, TOKEN_RE, "permission"));
    return this.execJson<WarpRole>(this.adminArgs(args), "warp admin role add", signal);
  }
  async deleteRole(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["role", "delete", "--", assertId(id, "role ID")]), "warp admin role delete", signal);
  }
  async createApiKey(org: string, name: string, scopes: string[], ttlDays: number, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const args = [
      "api-key",
      "create",
      "--org",
      assertId(org, "organization"),
      "--name",
      assertSafeText(name, "API key name"),
      "--ttl-days",
      String(assertInt(ttlDays, 1, 3650, "TTL days")),
    ];
    for (const scope of scopes) args.push("--scope", assertMatch(scope, TOKEN_RE, "scope"));
    const res = await this.execJson<{ api_key: WarpApiKey; secret: string; expires_at?: string }>(
      this.adminArgs(args),
      "warp admin api-key create",
      signal,
    );
    return {
      kind: "api_key",
      label: `API key ${res.api_key.name}`,
      token: res.secret,
      command: `export WARP_API_KEY="${res.secret}"`,
      expires_at: res.expires_at ?? res.api_key.expires_at ?? undefined,
    };
  }
  async revokeApiKey(id: string, signal?: AbortSignal) {
    await this.execCmd(this.adminArgs(["api-key", "revoke", "--", assertId(id, "API key ID")]), "warp admin api-key revoke", signal);
  }
  runMigrations(signal?: AbortSignal) {
    return this.execJson<MigrationResult>(this.adminArgs(["db", "migrate"]), "warp admin db migrate", signal);
  }
  async generateKeys(signal?: AbortSignal): Promise<IssuedSecretResult> {
    const res = await this.execJson<{ policy_key_base64: string; policy_pubkey_hex: string; service_secret_hex: string; audit_hmac_key_hex: string }>(
      ["admin", "--json", "gen-key"],
      "warp admin gen-key",
      signal,
    );
    return {
      kind: "gen_key",
      label: "Generated deployment secrets",
      token: res.policy_key_base64,
      command: `WARP_POLICY_KEY="${res.policy_key_base64}"\nWARP_SERVICE_SECRET="${res.service_secret_hex}"\nWARP_AUDIT_HMAC_KEY="${res.audit_hmac_key_hex}"`,
      details: { WARP_POLICY_KEY: res.policy_key_base64, WARP_POLICY_PUBKEY: res.policy_pubkey_hex, WARP_SERVICE_SECRET: res.service_secret_hex, WARP_AUDIT_HMAC_KEY: res.audit_hmac_key_hex },
    };
  }
  async verifyAudit(org: string, signal?: AbortSignal) {
    return this.execJson<AuditVerifyResult>(this.adminArgs(["audit", "verify", "--org", assertId(org, "organization")]), "warp admin audit verify", signal);
  }
  async createP2pMesh(name: string, cidr: string, open: boolean, hostname?: string, signal?: AbortSignal): Promise<DirectMesh> {
    const cleanName = assertMatch(name.toLowerCase(), NET_NAME_RE, "P2P mesh name");
    const cleanCidr = assertCidr(cidr);
    const args = ["create", "--name", cleanName, "--cidr", cleanCidr];
    if (open) args.push("--open");
    if (hostname) args.push("--hostname", assertMatch(hostname, HOST_RE, "hostname"));
    await this.execCmd(this.clientArgs(args), "warp create", signal);
    const meshes = await this.readLocalDirectMeshes(signal);
    return meshes.find((m) => m.name === cleanName) ?? { id: `p2p-${cleanName}`, name: cleanName, cidr: cleanCidr, role: "coordinator", open_join: open, local_ip: firstHostIp(cleanCidr, 1), local_endpoint_id: "", data_plane_up: true, peers: [], pending_requests: [], invites: [], firewall_rules: [], created_at: nowIso() };
  }
  async mintP2pInvite(network: string, expires: string, reusable: boolean, requireApproval: boolean, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const cleanNet = assertId(network, "network");
    const cleanExp = assertMatch(expires, DURATION_RE, "expiry duration");
    const args = ["invite", "--expires", cleanExp];
    if (reusable) args.push("--reusable");
    if (requireApproval) args.push("--require-approval");
    args.push("--", cleanNet);
    const stdout = await this.execCmd(this.clientArgs(args), "warp invite", signal);
    const code = stdout.trim().split(/\s+/).pop() ?? stdout.trim();
    return { kind: "p2p_invite", label: `P2P invite for ${cleanNet}`, token: code, command: buildP2pJoinCommand(code) };
  }
  async joinP2pMesh(inviteCode: string, hostname?: string, signal?: AbortSignal): Promise<DirectMesh> {
    const cleanCode = assertId(inviteCode, "invite code");
    const args = ["join"];
    if (hostname) args.push("--hostname", assertMatch(hostname, HOST_RE, "hostname"));
    args.push("--", cleanCode);
    await this.execCmd(this.clientArgs(args), "warp join", signal);
    const meshes = await this.readLocalDirectMeshes(signal);
    return meshes[0] ?? { id: "p2p-joined", name: "direct", cidr: "10.88.0.0/24", role: "member", open_join: false, local_ip: "", local_endpoint_id: "", data_plane_up: true, peers: [], pending_requests: [], invites: [], firewall_rules: [], created_at: nowIso() };
  }
  async acceptP2pRequest(network: string, peerId: string, signal?: AbortSignal) {
    await this.execCmd(this.clientArgs(["accept", "--network", assertId(network, "network"), "--", assertId(peerId, "peer ID")]), "warp accept", signal);
  }
  async denyP2pRequest(network: string, peerId: string, signal?: AbortSignal) {
    await this.execCmd(this.clientArgs(["deny", "--network", assertId(network, "network"), "--", assertId(peerId, "peer ID")]), "warp deny", signal);
  }
  async kickP2pPeer(network: string, peerId: string, signal?: AbortSignal) {
    await this.execCmd(this.clientArgs(["kick", "--network", assertId(network, "network"), "--", assertId(peerId, "peer ID")]), "warp kick", signal);
  }
  async addP2pFirewallRule(network: string, direction: "inbound" | "outbound", action: "allow" | "deny", protocol: "tcp" | "udp" | "icmp" | "any", ports: string, peer: string, signal?: AbortSignal) {
    const dir = direction === "outbound" ? "outbound" : "inbound";
    const act = action === "deny" ? "deny" : "allow";
    const proto = protocol === "udp" || protocol === "icmp" || protocol === "any" ? protocol : "tcp";
    const args = ["firewall", "add", "--network", assertId(network, "network"), dir, act, "--protocol", proto];
    if (ports && ports !== "*") args.push("--port", assertMatch(ports, PORTS_RE, "ports"));
    if (peer && peer !== "*") args.push("--peer", assertMatch(peer, SELECTOR_RE, "peer"));
    await this.execCmd(this.clientArgs(args), "warp firewall add", signal);
  }
  async removeP2pFirewallRule(_network: string, index: number, signal?: AbortSignal) {
    await this.execCmd(this.clientArgs(["firewall", "remove", "--", String(assertInt(index, 0, 100_000, "rule index"))]), "warp firewall remove", signal);
  }
  async upgradeP2pToManaged(_network: string, targetNetworkId: string, signal?: AbortSignal): Promise<IssuedSecretResult> {
    const tok = await this.createEnrollmentToken(assertId(targetNetworkId, "target network ID"), 60, ["migrated-p2p"], signal);
    await this.execCmd(this.clientArgs(["upgrade-to-managed", "--control-url", this.controlUrl, "--token", tok.token]), "warp upgrade-to-managed", signal);
    return { kind: "enrollment_token", label: "Upgraded P2P mesh to managed control plane", token: tok.token, command: buildUpgradeCommand(this.controlUrl, tok.token), expires_at: tok.expires_at };
  }
  async leaveP2pMesh(network: string, signal?: AbortSignal) {
    await this.execCmd(this.clientArgs(["leave", "--network", assertId(network, "network")]), "warp leave", signal);
  }
}
