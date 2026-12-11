export type CredentialMinimum = "any" | "mfa" | "passkey" | "attested_passkey";

export interface SshKeyEntry {
  tag: string;
  key: string;
}

export interface PersonSession {
  id: string;
  label: string;
  issued_at: string;
  expiry: string | null;
  scope: string;
}

export interface IdPerson {
  uuid: string;
  name: string;
  spn: string;
  display_name: string;
  legal_name?: string;
  mail: string[];
  groups: string[];
  ssh_keys: SshKeyEntry[];
  credential_type: "passkey" | "attested_passkey" | "mfa" | "password" | "none";
  passkey_count: number;
  expired_at: string | null;
  locked: boolean;
  sessions: PersonSession[];
}

export interface IdGroup {
  uuid: string;
  name: string;
  spn: string;
  description: string;
  members: string[];
  account_policy_enabled: boolean;
  credential_type_minimum: CredentialMinimum | null;
}

export interface OAuth2Client {
  uuid: string;
  name: string;
  display_name: string;
  origin_landing: string;
  origin_url: string;
  redirect_urls: string[];
  pkce_enabled: boolean;
  legacy_crypto: boolean;
  prefer_short_username: boolean;
  scope_maps: Record<string, string[]>;
  claim_maps: Record<string, Record<string, string[]>>;
}

export interface ServiceAccountToken {
  id: string;
  label: string;
  read_write: boolean;
  issued_at: string;
  expiry: string | null;
}

export interface IdServiceAccount {
  uuid: string;
  name: string;
  spn: string;
  display_name: string;
  managed_by: string;
  groups: string[];
  valid_until: string | null;
  tokens: ServiceAccountToken[];
}

export interface RecycledObject {
  uuid: string;
  name: string;
  classes: string[];
}

export interface IdDomainInfo {
  domain: string;
  display_name: string;
  uuid: string;
  level: number;
  kanidm_url: string;
  public_origin: string;
  backup_schedule: string;
}

export interface IdSnapshot {
  domain: IdDomainInfo;
  persons: IdPerson[];
  groups: IdGroup[];
  oauth2_clients: OAuth2Client[];
  service_accounts: IdServiceAccount[];
  recycle_bin: RecycledObject[];
}

export interface IssuedResetLink {
  account: string;
  url: string;
  ttl_seconds: number;
}

export interface IssuedApiToken {
  account: string;
  label: string;
  token: string;
  read_write: boolean;
}

export interface IssuedClientSecret {
  client: string;
  secret: string;
}

export const ID_SIGN_IN_REQUIRED = "Sign in through gate.bresilla.com to view your applications.";
export const ID_ADMINS_ONLY = "This section requires gate_admin (or admin) access.";

export const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function isValidSlug(raw: string): boolean {
  return SLUG_RE.test(raw.trim());
}

export function groupCategory(name: string): "site" | "system" | "custom" {
  if (name.startsWith("idm_") || name.startsWith("system_")) return "system";
  if (name.endsWith("_users") || name.endsWith("_admins")) return "site";
  return "custom";
}

export function userRoleForApp(person: IdPerson | null, client: OAuth2Client): "admin" | "member" | null {
  if (!person) return null;
  const userGroups = new Set(person.groups.map((g) => g.toLowerCase()));
  for (const [claimName, map] of Object.entries(client.claim_maps)) {
    for (const [group, values] of Object.entries(map)) {
      if (!userGroups.has(group.toLowerCase())) continue;
      if (claimName.endsWith("_role") && values.some((v) => v.toLowerCase() === "admin")) return "admin";
      if (values.some((v) => v.toLowerCase().includes("admin"))) return "admin";
    }
  }
  for (const group of Object.keys(client.scope_maps)) {
    if (userGroups.has(group.toLowerCase())) return "member";
  }
  return null;
}
