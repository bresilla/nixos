export const ADMINS_ONLY = "This service is restricted to warp administrators.";

export const ORG_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const NET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const EDGE_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;
export const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const CIDR_V4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;
export const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type EdgeStatus = "pending" | "healthy" | "degraded" | "offline" | "disabled";
export type RelayStatus = "pending" | "healthy" | "degraded" | "offline" | "suspended";
export type TunnelStatus = "connecting" | "active" | "error" | "stopped" | "expired";
export type MembershipStatus = "active" | "pending" | "suspended" | "expired";
export type PeerPath = "direct" | "relay" | "unknown";
export type DeviceFilter = "all" | "online" | "offline" | "pending" | "suspended";
export type ConsentMode = "auto_accept" | "prompt" | "deny";
export type PostureEnforcement = "monitor" | "warn" | "enforce";

export interface WarpStats {
  organizations: number;
  networks: number;
  devices_total: number;
  devices_online: number;
  edges_total: number;
  edges_healthy: number;
  relays_total: number;
  relays_healthy: number;
  tunnels_total: number;
  tunnels_active: number;
  enrollment_tokens_active: number;
  policies: number;
}

export interface WarpOrg {
  id: string;
  name: string;
  slug: string;
  quick_enroll_enabled: boolean;
  snapshot_version: number;
  created_at: string;
}

export interface WarpNetwork {
  id: string;
  organization_id: string;
  name: string;
  cidr: string;
  mtu: number;
  default_action: "allow" | "deny";
  icmp_policy?: "allow" | "acl" | "deny";
  version: number;
  created_at: string;
}

export interface WarpEdge {
  id: string;
  organization_id: string;
  name: string;
  kind: "hosted" | "self_hosted";
  region: string;
  domain: string;
  public_ip: string | null;
  capacity_limit: number;
  active_tunnels: number;
  status: EdgeStatus;
  last_heartbeat_at: string | null;
  created_at: string;
}

export interface WarpRelay {
  id: string;
  organization_id: string | null;
  name: string;
  url: string;
  region: string;
  status: RelayStatus;
  qad_enabled: boolean;
  access_mode: string;
  last_heartbeat_at: string | null;
  created_at: string;
}

export interface WarpDevice {
  endpoint_id: string;
  organization_id: string;
  name: string;
  device_type: string;
  tenant_ipv6: string;
  public_ip: string | null;
  agent_connected: boolean;
  last_seen: string;
  network_id: string | null;
  assigned_ip: string | null;
  membership_status: MembershipStatus | null;
  tags?: string[];
  labels?: Record<string, string>;
  os?: string;
  latency_ms?: number | null;
  path?: PeerPath;
  exit_node?: boolean;
  inactivity_ttl?: string | null;
  send_consent?: ConsentMode;
}

export interface WarpTunnel {
  id: string;
  organization_id: string;
  network_id: string;
  endpoint_id: string;
  edge_id: string | null;
  local_port: number;
  protocol: "https" | "tcp";
  subdomain: string;
  public_hostname: string;
  status: TunnelStatus;
  basic_auth_user?: string | null;
  error_message: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface TunnelRoutingRule {
  id: string;
  tunnel_id: string;
  kind: "path" | "port";
  match_pattern: string;
  target_port: number;
  strip_prefix: boolean;
  priority: number;
  enabled: boolean;
}

export interface WarpServe {
  id: string;
  organization_id: string;
  network_id: string;
  endpoint_id: string;
  local_port: number;
  protocol: "https" | "tcp";
  internal_hostname: string;
  access_mode: "all_peers" | "tags" | "machines";
  allowed_tags: string[];
  status: "active" | "stopped";
  active_sessions: number;
  created_at: string;
}

export interface SubnetRoute {
  id: string;
  network_id: string;
  endpoint_id: string;
  cidr: string;
  description: string;
  enabled: boolean;
}

export interface HostnameRoute {
  id: string;
  network_id: string;
  endpoint_id: string;
  hostname: string;
  target_ip: string;
  enabled: boolean;
}

export interface WarpDomain {
  id: string;
  organization_id: string;
  domain: string;
  edge_id: string | null;
  tls_mode: "wildcard_cert" | "acme_http01" | "internal_ca";
  verified: boolean;
  cert_valid_until: string | null;
  created_at: string;
}

export interface InternalCa {
  id: string;
  organization_id: string;
  common_name: string;
  fingerprint: string;
  status: "active" | "rotated" | "revoked";
  not_after: string;
  issued_certs: number;
  created_at: string;
}

export interface SshSession {
  id: string;
  organization_id: string;
  source_endpoint_id: string;
  target_endpoint_id: string;
  target_user: string;
  status: "active" | "closed" | "terminated";
  recorded: boolean;
  started_at: string;
  ended_at: string | null;
}

export interface SshPolicy {
  id: string;
  organization_id: string;
  network_id: string | null;
  name: string;
  src: string;
  dst: string;
  allowed_users: string[];
  record_session: boolean;
  action: "allow" | "deny";
  priority: number;
}

export interface FileTransfer {
  id: string;
  organization_id: string;
  sender_endpoint_id: string;
  receiver_endpoint_id: string;
  filename: string;
  size_bytes: number;
  status: "pending" | "transferring" | "completed" | "rejected" | "failed";
  created_at: string;
}

export interface TagDefinition {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  auto_approve: boolean;
  created_at: string;
}

export interface NodeGroup {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  endpoint_ids: string[];
}

export interface PostureDefinition {
  id: string;
  organization_id: string;
  network_id: string | null;
  name: string;
  expression: string;
  enforcement: PostureEnforcement;
  remediation: string;
  enabled: boolean;
}

export interface PostureEvaluation {
  endpoint_id: string;
  score: number;
  compliant: boolean;
  passed: string[];
  failed: string[];
  evaluated_at: string;
}

export interface WarpUser {
  id: string;
  name: string;
  email: string;
  role: string;
  status: "active" | "invited" | "banned";
  last_active_at: string | null;
  created_at: string;
}

export interface WarpRole {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  permissions: string[];
}

export interface WarpApiKey {
  id: string;
  organization_id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AuditLogEntry {
  sequence: number;
  time: string;
  actor: string;
  action: string;
  resource: string;
  outcome: "ok" | "denied" | "error";
  detail: string;
}

export interface WarpEnrollmentToken {
  token_hash: string;
  organization_id: string;
  network_id: string;
  tags: string[];
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface WarpPolicyRule {
  id: string;
  organization_id: string;
  network_id: string | null;
  name: string;
  action: "allow" | "deny";
  src: string;
  dst: string;
  protocol: string;
  ports: string;
  priority: number;
  enabled: boolean;
}

export interface PolicySimResult {
  allowed: boolean;
  matched_rule: string | null;
  reason: string;
}

export interface DirectPeer {
  endpoint_id: string;
  hostname: string;
  ip: string;
  role: "coordinator" | "member";
  online: boolean;
  path: PeerPath;
  latency_ms: number | null;
  last_seen: string;
  keep_alive: boolean;
}

export interface DirectJoinRequest {
  peer_id: string;
  hostname: string;
  requested_at: string;
  invite_id: string;
}

export interface DirectInvite {
  id: string;
  code: string;
  network: string;
  reusable: boolean;
  require_approval: boolean;
  expires_at: string;
  created_at: string;
}

export interface DirectFirewallRule {
  index: number;
  direction: "inbound" | "outbound";
  action: "allow" | "deny";
  protocol: "tcp" | "udp" | "icmp" | "any";
  ports: string;
  peer: string;
}

export interface DirectMesh {
  id: string;
  name: string;
  cidr: string;
  role: "coordinator" | "member";
  open_join: boolean;
  local_ip: string;
  local_endpoint_id: string;
  data_plane_up: boolean;
  peers: DirectPeer[];
  pending_requests: DirectJoinRequest[];
  invites: DirectInvite[];
  firewall_rules: DirectFirewallRule[];
  created_at: string;
}

export interface WarpOpsStatus {
  control_url: string;
  edge_domain: string;
  posture_enforcement: PostureEnforcement;
  migrations_applied: number;
  migrations_total: number;
  last_audit_verified_at: string | null;
  last_audit_events: number;
  last_audit_ok: boolean;
}

export interface WarpSnapshot {
  stats: WarpStats;
  organizations: WarpOrg[];
  networks: WarpNetwork[];
  edges: WarpEdge[];
  relays: WarpRelay[];
  devices: WarpDevice[];
  tunnels: WarpTunnel[];
  tunnel_rules: TunnelRoutingRule[];
  serves: WarpServe[];
  subnet_routes: SubnetRoute[];
  hostname_routes: HostnameRoute[];
  domains: WarpDomain[];
  internal_cas: InternalCa[];
  ssh_sessions: SshSession[];
  ssh_policies: SshPolicy[];
  transfers: FileTransfer[];
  tags: TagDefinition[];
  node_groups: NodeGroup[];
  posture_definitions: PostureDefinition[];
  posture_evaluations: PostureEvaluation[];
  users: WarpUser[];
  roles: WarpRole[];
  api_keys: WarpApiKey[];
  audit_logs: AuditLogEntry[];
  enrollment_tokens: WarpEnrollmentToken[];
  policies: WarpPolicyRule[];
  direct_meshes: DirectMesh[];
  ops: WarpOpsStatus;
}

export interface IssuedSecretResult {
  kind: "enrollment_token" | "edge_token" | "relay_token" | "p2p_invite" | "gen_key" | "api_key";
  label: string;
  token: string;
  command: string;
  expires_at?: string;
  details?: Record<string, string>;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
  total: number;
}

export interface AuditVerifyResult {
  org: string;
  ok: boolean;
  events_verified: number;
  first_sequence?: number | null;
  last_sequence?: number | null;
  error?: string | null;
}

export function isValidIpv4Cidr(raw: string): boolean {
  const m = CIDR_V4_RE.exec(raw.trim());
  if (!m) return false;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const prefix = Number(m[5]);
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 8 && prefix <= 30;
}

export function cidrUsableHosts(cidr: string): number {
  const m = CIDR_V4_RE.exec(cidr.trim());
  if (!m) return 0;
  const prefix = Number(m[5]);
  if (prefix >= 31) return 0;
  return Math.max(0, 2 ** (32 - prefix) - 2);
}

export function shortId(id: string, len = 12): string {
  return id.length <= len ? id : id.slice(0, len);
}

export function fmtBytes(bytes: number): string {
  let v = Math.max(0, bytes);
  for (const unit of ["B", "KiB", "MiB", "GiB", "TiB"] as const) {
    if (v < 1024 || unit === "TiB") return unit === "B" ? `${v.toFixed(0)} ${unit}` : `${v.toFixed(1)} ${unit}`;
    v /= 1024;
  }
  return "0 B";
}

export function buildEnrollCommand(controlUrl: string, token: string): string {
  return `sudo warp enroll --control-url ${controlUrl} --token ${token}`;
}

export function buildEdgeRegisterCommand(controlUrl: string, token: string, domain: string): string {
  return `warp edge register --control-url ${controlUrl} --token ${token} --cert /etc/warp/${domain}.crt --key /etc/warp/${domain}.key`;
}

export function buildRelayRunCommand(controlUrl: string, token: string, relayUrl: string, region: string): string {
  return `warp relay run --control-url ${controlUrl} --token ${token} --relay-url ${relayUrl} --region ${region}`;
}

export function buildP2pJoinCommand(inviteCode: string): string {
  return `sudo warp join ${inviteCode}`;
}

export function buildUpgradeCommand(controlUrl: string, token: string): string {
  return `sudo warp upgrade-to-managed --control-url ${controlUrl} --token ${token}`;
}

function selectorMatches(selector: string, dev: WarpDevice, groups: readonly NodeGroup[]): boolean {
  const s = selector.trim().toLowerCase();
  if (!s || s === "*") return true;
  if (s.startsWith("tag:")) {
    const tag = s.slice(4);
    return (dev.tags ?? []).some((t) => t.toLowerCase() === tag);
  }
  if (s.startsWith("group:")) {
    const gname = s.slice(6);
    const grp = groups.find((g) => g.name.toLowerCase() === gname);
    return Boolean(grp?.endpoint_ids.includes(dev.endpoint_id));
  }
  return dev.name.toLowerCase() === s || dev.endpoint_id.toLowerCase().startsWith(s);
}

function portMatches(rulePorts: string, port: number): boolean {
  const clean = rulePorts.trim();
  if (!clean || clean === "*") return true;
  for (const part of clean.split(",")) {
    const p = part.trim();
    if (p.includes("-")) {
      const [lo, hi] = p.split("-").map(Number);
      if (Number.isFinite(lo) && Number.isFinite(hi) && port >= lo && port <= hi) return true;
    } else if (Number(p) === port) {
      return true;
    }
  }
  return false;
}

/* Evaluates effective Warp policy precedence: org deny > network rules by priority > default_action. */
export function simulatePolicy(
  snap: WarpSnapshot,
  srcEndpointId: string,
  dstEndpointId: string,
  protocol: string,
  port: number,
): PolicySimResult {
  const src = snap.devices.find((d) => d.endpoint_id === srcEndpointId);
  const dst = snap.devices.find((d) => d.endpoint_id === dstEndpointId);
  if (!src || !dst) return { allowed: false, matched_rule: null, reason: "Select both source and destination devices." };
  if (src.membership_status !== "active" || dst.membership_status !== "active") {
    return { allowed: false, matched_rule: null, reason: "One or both devices are not active." };
  }

  const applicable = snap.policies
    .filter((r) => r.enabled && (r.network_id === null || r.network_id === dst.network_id || r.network_id === src.network_id))
    .sort((a, b) => a.priority - b.priority);

  const matching = applicable.filter(
    (r) =>
      selectorMatches(r.src, src, snap.node_groups) &&
      selectorMatches(r.dst, dst, snap.node_groups) &&
      (r.protocol === "any" || r.protocol.toLowerCase() === protocol.toLowerCase()) &&
      portMatches(r.ports, port),
  );

  const orgDeny = matching.find((r) => r.network_id === null && r.action === "deny");
  if (orgDeny) {
    return { allowed: false, matched_rule: orgDeny.name, reason: `Blocked by org-wide deny rule "${orgDeny.name}" (priority ${orgDeny.priority}).` };
  }
  if (matching.length > 0) {
    const first = matching[0]!;
    return {
      allowed: first.action === "allow",
      matched_rule: first.name,
      reason: `${first.action === "allow" ? "Allowed" : "Denied"} by rule "${first.name}" (${first.src} → ${first.dst}, ${first.protocol}:${first.ports}).`,
    };
  }
  const net = snap.networks.find((n) => n.id === dst.network_id);
  const def = net?.default_action ?? "allow";
  return {
    allowed: def === "allow",
    matched_rule: null,
    reason: `No explicit rule matched; fell back to network "${net?.name ?? "default"}" default policy (${def}).`,
  };
}
