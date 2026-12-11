import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyCliError, CliError, runCommand, safeHttpUrl } from "../../../lib";
import {
  isValidSlug,
  type CredentialMinimum,
  type IdDomainInfo,
  type IdGroup,
  type IdPerson,
  type IdServiceAccount,
  type IdSnapshot,
  type IssuedApiToken,
  type IssuedClientSecret,
  type IssuedResetLink,
  type OAuth2Client,
  type PersonSession,
  type RecycledObject,
  type SshKeyEntry,
} from "./types";

export interface IdBackend {
  snapshot(signal?: AbortSignal): Promise<IdSnapshot>;
  portalSnapshot?(signal?: AbortSignal): Promise<IdSnapshot>;

  // People
  createPerson(name: string, displayName: string, mail?: string, signal?: AbortSignal): Promise<void>;
  updatePerson(
    name: string,
    patch: { displayName?: string; legalName?: string; mail?: string[] },
    signal?: AbortSignal,
  ): Promise<void>;
  deletePerson(name: string, signal?: AbortSignal): Promise<void>;
  createResetToken(name: string, ttlSeconds: number, signal?: AbortSignal): Promise<IssuedResetLink>;
  setPersonExpiry(name: string, expiry: "now" | "never" | string, signal?: AbortSignal): Promise<void>;
  resetSoftlock(name: string, signal?: AbortSignal): Promise<void>;
  addPersonSshKey(name: string, tag: string, pubkey: string, signal?: AbortSignal): Promise<void>;
  deletePersonSshKey(name: string, tag: string, signal?: AbortSignal): Promise<void>;
  destroyPersonSession(name: string, sessionId: string, signal?: AbortSignal): Promise<void>;

  // Groups & Policies
  createGroup(name: string, description?: string, signal?: AbortSignal): Promise<void>;
  deleteGroup(name: string, signal?: AbortSignal): Promise<void>;
  setGroupDescription(name: string, description: string, signal?: AbortSignal): Promise<void>;
  addGroupMembers(group: string, members: string[], signal?: AbortSignal): Promise<void>;
  removeGroupMembers(group: string, members: string[], signal?: AbortSignal): Promise<void>;
  setGroupCredentialPolicy(group: string, min: CredentialMinimum, signal?: AbortSignal): Promise<void>;

  // OAuth2 / OIDC Clients
  createOAuth2Client(name: string, displayName: string, origin: string, signal?: AbortSignal): Promise<void>;
  deleteOAuth2Client(name: string, signal?: AbortSignal): Promise<void>;
  updateOAuth2ScopeMap(name: string, group: string, scopes: string[], signal?: AbortSignal): Promise<void>;
  deleteOAuth2ScopeMap(name: string, group: string, signal?: AbortSignal): Promise<void>;
  updateOAuth2ClaimMap(name: string, claimName: string, group: string, values: string[], signal?: AbortSignal): Promise<void>;
  deleteOAuth2ClaimMap(name: string, claimName: string, group: string, signal?: AbortSignal): Promise<void>;
  setOAuth2Pkce(name: string, enabled: boolean, signal?: AbortSignal): Promise<void>;
  setOAuth2ShortUsername(name: string, preferShort: boolean, signal?: AbortSignal): Promise<void>;
  resetOAuth2Secret(name: string, signal?: AbortSignal): Promise<IssuedClientSecret>;
  rotateOAuth2Keys(name: string, signal?: AbortSignal): Promise<void>;

  // Service Accounts
  createServiceAccount(name: string, displayName: string, managedBy: string, signal?: AbortSignal): Promise<void>;
  deleteServiceAccount(name: string, signal?: AbortSignal): Promise<void>;
  generateApiToken(
    account: string,
    label: string,
    readWrite: boolean,
    expiry?: string,
    signal?: AbortSignal,
  ): Promise<IssuedApiToken>;
  destroyApiToken(account: string, tokenId: string, signal?: AbortSignal): Promise<void>;

  // Domain & Recycle Bin
  setDomainDisplayName(displayName: string, signal?: AbortSignal): Promise<void>;
  reviveRecycled(name: string, signal?: AbortSignal): Promise<void>;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPENSSH_PUBKEY_RE =
  /^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)\s+[A-Za-z0-9+/=]{16,}(?:\s+[^\r\n]*)?$/;
const EXPIRY_RE = /^(?:now|never|clear|any|epoch|\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?)$/i;
const CREDENTIAL_MIN_SET = new Set<CredentialMinimum>(["any", "mfa", "passkey", "attested_passkey"]);

function assertSlug(raw: string, label = "name"): string {
  const clean = raw.trim().toLowerCase();
  if (!isValidSlug(clean)) {
    throw new CliError(`Invalid ${label}: ${raw}`, 400, "invalid_input");
  }
  return clean;
}

function assertUuid(raw: string, label = "ID"): string {
  const clean = raw.trim();
  if (!UUID_RE.test(clean)) {
    throw new CliError(`Invalid ${label}: ${raw}`, 400, "invalid_input");
  }
  return clean;
}

function assertPubkey(raw: string): string {
  const clean = raw.trim();
  if (/[\r\n\0]/.test(clean) || !OPENSSH_PUBKEY_RE.test(clean)) {
    throw new CliError("Invalid SSH public key", 400, "invalid_input");
  }
  return clean;
}

function assertExpiry(raw: string): string {
  const clean = raw.trim();
  if (!EXPIRY_RE.test(clean)) {
    throw new CliError(`Invalid expiry value: ${raw}`, 400, "invalid_input");
  }
  return clean;
}

function assertNonFlag(raw: string, label: string, required = false): string {
  const clean = raw.trim();
  if (required && !clean) throw new CliError(`${label} is required`, 400, "invalid_input");
  if (clean.startsWith("-") || /[\r\n\0]/.test(clean)) {
    throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  }
  return clean;
}

function assertOriginUrl(raw: string): string {
  const safe = safeHttpUrl(raw);
  if (!safe) throw new CliError("Origin must be a valid http:// or https:// URL", 400, "invalid_input");
  return safe;
}

/* In-memory fixture backend modeling bresilla.com's Kanidm directory and OAuth2 clients. */
export class FixtureIdBackend implements IdBackend {
  private readonly state: IdSnapshot;

  constructor(fixturesDir: string) {
    this.state = JSON.parse(readFileSync(join(fixturesDir, "snapshot.json"), "utf8")) as IdSnapshot;
  }

  private findPerson(name: string): IdPerson {
    const clean = assertSlug(name, "account");
    const p = this.state.persons.find((x) => x.name.toLowerCase() === clean);
    if (!p) throw new CliError(`Person not found: ${clean}`, 404, "not_found");
    return p;
  }

  private findGroup(name: string): IdGroup {
    const clean = assertSlug(name, "group");
    const g = this.state.groups.find((x) => x.name.toLowerCase() === clean);
    if (!g) throw new CliError(`Group not found: ${clean}`, 404, "not_found");
    return g;
  }

  private findOAuth2(name: string): OAuth2Client {
    const clean = assertSlug(name, "oauth2 client");
    const c = this.state.oauth2_clients.find((x) => x.name.toLowerCase() === clean);
    if (!c) throw new CliError(`OAuth2 client not found: ${clean}`, 404, "not_found");
    return c;
  }

  private findServiceAccount(name: string): IdServiceAccount {
    const clean = assertSlug(name, "service account");
    const s = this.state.service_accounts.find((x) => x.name.toLowerCase() === clean);
    if (!s) throw new CliError(`Service account not found: ${clean}`, 404, "not_found");
    return s;
  }

  async snapshot(): Promise<IdSnapshot> {
    const copy = structuredClone(this.state);
    copy.persons.sort((a, b) => a.name.localeCompare(b.name));
    copy.groups.sort((a, b) => a.name.localeCompare(b.name));
    copy.oauth2_clients.sort((a, b) => a.name.localeCompare(b.name));
    copy.service_accounts.sort((a, b) => a.name.localeCompare(b.name));
    return copy;
  }

  async createPerson(name: string, displayName: string, mail?: string): Promise<void> {
    const clean = assertSlug(name, "account");
    if (this.state.persons.some((p) => p.name.toLowerCase() === clean)) {
      throw new CliError(`Person already exists: ${clean}`, 409, "invalid_input");
    }
    const person: IdPerson = {
      uuid: randomUUID(),
      name: clean,
      spn: `${clean}@${this.state.domain.domain}`,
      display_name: displayName.trim() || clean,
      mail: mail?.trim() ? [mail.trim()] : [],
      groups: ["idm_all_persons"],
      ssh_keys: [],
      credential_type: "none",
      passkey_count: 0,
      expired_at: null,
      locked: false,
      sessions: [],
    };
    this.state.persons.push(person);
    const allPersons = this.state.groups.find((g) => g.name === "idm_all_persons");
    if (allPersons && !allPersons.members.includes(clean)) allPersons.members.push(clean);
  }

  async updatePerson(name: string, patch: { displayName?: string; legalName?: string; mail?: string[] }): Promise<void> {
    const p = this.findPerson(name);
    if (patch.displayName !== undefined && patch.displayName.trim()) p.display_name = patch.displayName.trim();
    if (patch.legalName !== undefined) p.legal_name = patch.legalName.trim() || undefined;
    if (patch.mail !== undefined) p.mail = patch.mail.map((m) => m.trim()).filter(Boolean);
  }

  async deletePerson(name: string): Promise<void> {
    const p = this.findPerson(name);
    this.state.persons = this.state.persons.filter((x) => x.name !== p.name);
    for (const g of this.state.groups) {
      g.members = g.members.filter((m) => m !== p.name);
    }
    this.state.recycle_bin.unshift({ uuid: p.uuid, name: p.name, classes: ["object", "account", "person"] });
  }

  async createResetToken(name: string, ttlSeconds: number): Promise<IssuedResetLink> {
    const p = this.findPerson(name);
    const ttl = Math.max(60, Math.min(604_800, Math.floor(ttlSeconds) || 86_400));
    const tok = randomBytes(18).toString("base64url");
    return {
      account: p.name,
      url: `${this.state.domain.public_origin}/ui/reset?token=${tok}`,
      ttl_seconds: ttl,
    };
  }

  async setPersonExpiry(name: string, expiry: "now" | "never" | string): Promise<void> {
    const p = this.findPerson(name);
    const clean = expiry.trim().toLowerCase();
    if (clean === "never" || clean === "clear" || clean === "any") {
      p.expired_at = null;
      p.locked = false;
    } else if (clean === "now" || clean === "epoch") {
      p.expired_at = nowIso();
      p.locked = true;
    } else {
      p.expired_at = expiry.trim();
      p.locked = Date.parse(expiry) <= Date.now();
    }
  }

  async resetSoftlock(name: string): Promise<void> {
    const p = this.findPerson(name);
    p.locked = Boolean(p.expired_at && Date.parse(p.expired_at) <= Date.now());
  }

  async addPersonSshKey(name: string, tag: string, pubkey: string): Promise<void> {
    const p = this.findPerson(name);
    const cleanTag = assertSlug(tag, "SSH key tag");
    const cleanKey = pubkey.trim();
    if (!cleanKey.startsWith("ssh-") && !cleanKey.startsWith("sk-ssh-")) {
      throw new CliError("SSH public key must start with ssh- or sk-ssh-", 400, "invalid_input");
    }
    p.ssh_keys = p.ssh_keys.filter((k) => k.tag !== cleanTag);
    p.ssh_keys.push({ tag: cleanTag, key: cleanKey });
  }

  async deletePersonSshKey(name: string, tag: string): Promise<void> {
    const p = this.findPerson(name);
    const before = p.ssh_keys.length;
    p.ssh_keys = p.ssh_keys.filter((k) => k.tag !== tag.trim());
    if (p.ssh_keys.length === before) throw new CliError(`SSH key tag not found: ${tag}`, 404, "not_found");
  }

  async destroyPersonSession(name: string, sessionId: string): Promise<void> {
    const p = this.findPerson(name);
    p.sessions = p.sessions.filter((s) => s.id !== sessionId.trim());
  }

  async createGroup(name: string, description = ""): Promise<void> {
    const clean = assertSlug(name, "group");
    if (this.state.groups.some((g) => g.name.toLowerCase() === clean)) {
      throw new CliError(`Group already exists: ${clean}`, 409, "invalid_input");
    }
    this.state.groups.push({
      uuid: randomUUID(),
      name: clean,
      spn: `${clean}@${this.state.domain.domain}`,
      description: description.trim(),
      members: [],
      account_policy_enabled: false,
      credential_type_minimum: null,
    });
  }

  async deleteGroup(name: string): Promise<void> {
    const g = this.findGroup(name);
    this.state.groups = this.state.groups.filter((x) => x.name !== g.name);
    for (const p of this.state.persons) p.groups = p.groups.filter((x) => x !== g.name);
    this.state.recycle_bin.unshift({ uuid: g.uuid, name: g.name, classes: ["object", "group"] });
  }

  async setGroupDescription(name: string, description: string): Promise<void> {
    const g = this.findGroup(name);
    g.description = description.trim();
  }

  async addGroupMembers(group: string, members: string[]): Promise<void> {
    const g = this.findGroup(group);
    for (const raw of members) {
      const m = assertSlug(raw, "member");
      if (!g.members.includes(m)) g.members.push(m);
      const p = this.state.persons.find((x) => x.name === m);
      if (p && !p.groups.includes(g.name)) p.groups.push(g.name);
    }
  }

  async removeGroupMembers(group: string, members: string[]): Promise<void> {
    const g = this.findGroup(group);
    const rem = new Set(members.map((m) => m.trim().toLowerCase()));
    g.members = g.members.filter((m) => !rem.has(m.toLowerCase()));
    for (const p of this.state.persons) {
      if (rem.has(p.name.toLowerCase())) p.groups = p.groups.filter((x) => x !== g.name);
    }
  }

  async setGroupCredentialPolicy(group: string, min: CredentialMinimum): Promise<void> {
    const g = this.findGroup(group);
    g.account_policy_enabled = true;
    g.credential_type_minimum = min;
  }

  async createOAuth2Client(name: string, displayName: string, origin: string): Promise<void> {
    const clean = assertSlug(name, "oauth2 client");
    if (this.state.oauth2_clients.some((c) => c.name.toLowerCase() === clean)) {
      throw new CliError(`OAuth2 client already exists: ${clean}`, 409, "invalid_input");
    }
    const cleanOrigin = assertOriginUrl(origin);
    this.state.oauth2_clients.push({
      uuid: randomUUID(),
      name: clean,
      display_name: displayName.trim() || clean,
      origin_landing: cleanOrigin,
      origin_url: `${cleanOrigin.replace(/\/$/, "")}/oauth2/callback`,
      redirect_urls: [],
      pkce_enabled: true,
      legacy_crypto: false,
      prefer_short_username: true,
      scope_maps: {},
      claim_maps: {},
    });
  }

  async deleteOAuth2Client(name: string): Promise<void> {
    const c = this.findOAuth2(name);
    this.state.oauth2_clients = this.state.oauth2_clients.filter((x) => x.name !== c.name);
    this.state.recycle_bin.unshift({ uuid: c.uuid, name: c.name, classes: ["object", "oauth2_resource_server"] });
  }

  async updateOAuth2ScopeMap(name: string, group: string, scopes: string[]): Promise<void> {
    const c = this.findOAuth2(name);
    const cleanGroup = assertSlug(group, "group");
    const cleanScopes = scopes.map((s) => s.trim()).filter(Boolean);
    if (!cleanScopes.length) throw new CliError("At least one scope is required", 400, "invalid_input");
    c.scope_maps[cleanGroup] = cleanScopes;
  }

  async deleteOAuth2ScopeMap(name: string, group: string): Promise<void> {
    const c = this.findOAuth2(name);
    delete c.scope_maps[group.trim()];
  }

  async updateOAuth2ClaimMap(name: string, claimName: string, group: string, values: string[]): Promise<void> {
    const c = this.findOAuth2(name);
    const cleanClaim = assertSlug(claimName, "claim name");
    const cleanGroup = assertSlug(group, "group");
    const cleanVals = values.map((v) => v.trim()).filter(Boolean);
    if (!cleanVals.length) throw new CliError("At least one claim value is required", 400, "invalid_input");
    if (!c.claim_maps[cleanClaim]) c.claim_maps[cleanClaim] = {};
    c.claim_maps[cleanClaim]![cleanGroup] = cleanVals;
  }

  async deleteOAuth2ClaimMap(name: string, claimName: string, group: string): Promise<void> {
    const c = this.findOAuth2(name);
    const m = c.claim_maps[claimName.trim()];
    if (m) {
      delete m[group.trim()];
      if (Object.keys(m).length === 0) delete c.claim_maps[claimName.trim()];
    }
  }

  async setOAuth2Pkce(name: string, enabled: boolean): Promise<void> {
    this.findOAuth2(name).pkce_enabled = enabled;
  }

  async setOAuth2ShortUsername(name: string, preferShort: boolean): Promise<void> {
    this.findOAuth2(name).prefer_short_username = preferShort;
  }

  async resetOAuth2Secret(name: string): Promise<IssuedClientSecret> {
    const c = this.findOAuth2(name);
    return { client: c.name, secret: randomBytes(24).toString("base64url") };
  }

  async rotateOAuth2Keys(name: string): Promise<void> {
    this.findOAuth2(name);
  }

  async createServiceAccount(name: string, displayName: string, managedBy: string): Promise<void> {
    const clean = assertSlug(name, "service account");
    if (this.state.service_accounts.some((s) => s.name.toLowerCase() === clean)) {
      throw new CliError(`Service account already exists: ${clean}`, 409, "invalid_input");
    }
    this.state.service_accounts.push({
      uuid: randomUUID(),
      name: clean,
      spn: `${clean}@${this.state.domain.domain}`,
      display_name: displayName.trim() || clean,
      managed_by: managedBy.trim() || "idm_admins",
      groups: [],
      valid_until: null,
      tokens: [],
    });
  }

  async deleteServiceAccount(name: string): Promise<void> {
    const s = this.findServiceAccount(name);
    this.state.service_accounts = this.state.service_accounts.filter((x) => x.name !== s.name);
    this.state.recycle_bin.unshift({ uuid: s.uuid, name: s.name, classes: ["object", "account", "service_account"] });
  }

  async generateApiToken(account: string, label: string, readWrite: boolean, expiry?: string): Promise<IssuedApiToken> {
    const s = this.findServiceAccount(account);
    const cleanLabel = label.trim() || "api-token";
    const id = randomUUID();
    const tok = `kid_${randomBytes(24).toString("base64url")}`;
    s.tokens.unshift({
      id,
      label: cleanLabel,
      read_write: readWrite,
      issued_at: nowIso(),
      expiry: expiry?.trim() || null,
    });
    return { account: s.name, label: cleanLabel, token: tok, read_write: readWrite };
  }

  async destroyApiToken(account: string, tokenId: string): Promise<void> {
    const s = this.findServiceAccount(account);
    s.tokens = s.tokens.filter((t) => t.id !== tokenId.trim());
  }

  async setDomainDisplayName(displayName: string): Promise<void> {
    const clean = displayName.trim();
    if (!clean) throw new CliError("Display name is required", 400, "invalid_input");
    this.state.domain.display_name = clean;
  }

  async reviveRecycled(name: string): Promise<void> {
    const clean = name.trim().toLowerCase();
    const item = this.state.recycle_bin.find((r) => r.name.toLowerCase() === clean || r.uuid === name.trim());
    if (!item) throw new CliError(`Recycled object not found: ${name}`, 404, "not_found");
    this.state.recycle_bin = this.state.recycle_bin.filter((r) => r.uuid !== item.uuid);
    if (item.classes.includes("person")) {
      this.state.persons.push({
        uuid: item.uuid,
        name: item.name,
        spn: `${item.name}@${this.state.domain.domain}`,
        display_name: item.name,
        mail: [],
        groups: ["idm_all_persons"],
        ssh_keys: [],
        credential_type: "none",
        passkey_count: 0,
        expired_at: null,
        locked: false,
        sessions: [],
      });
    } else if (item.classes.includes("group")) {
      this.state.groups.push({
        uuid: item.uuid,
        name: item.name,
        spn: `${item.name}@${this.state.domain.domain}`,
        description: "",
        members: [],
        account_policy_enabled: false,
        credential_type_minimum: null,
      });
    }
  }
}

export interface KanidmCliOptions {
  kanidmBin?: string;
  url?: string;
  publicOrigin?: string;
  adminName?: string;
  passwordFile?: string;
  password?: string;
  sysAdminName?: string;
  sysAdminPasswordFile?: string;
  sysAdminPassword?: string;
  acceptInvalidCerts?: boolean;
  caPath?: string;
}

type KanidmRole = "idm" | "sys";

type RawKanidmEntry = {
  attrs?: Record<string, unknown[]>;
} & Record<string, unknown>;

function attrStrs(entry: RawKanidmEntry, key: string): string[] {
  const fromAttrs = entry.attrs?.[key];
  if (Array.isArray(fromAttrs)) return fromAttrs.map((v) => String(v));
  const flat = entry[key];
  if (Array.isArray(flat)) return flat.map((v) => String(v));
  if (typeof flat === "string") return [flat];
  return [];
}

function attrFirst(entry: RawKanidmEntry, key: string, fallback = ""): string {
  return attrStrs(entry, key)[0] ?? fallback;
}

function stripSpn(spnOrName: string): string {
  const at = spnOrName.indexOf("@");
  return at > 0 ? spnOrName.slice(0, at) : spnOrName;
}

function parseYamlRecords(clean: string): RawKanidmEntry[] {
  const blocks = clean.split(/^---\s*$/m).map((b) => b.trim()).filter(Boolean);
  const out: RawKanidmEntry[] = [];
  for (const block of blocks) {
    const attrs: Record<string, string[]> = {};
    let hasKey = false;
    for (const line of block.split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line.trim());
      if (!m) continue;
      const key = m[1]!;
      const val = m[2]!.trim();
      if (!attrs[key]) attrs[key] = [];
      attrs[key]!.push(val);
      hasKey = true;
    }
    if (hasKey) out.push({ attrs });
  }
  return out;
}

function parseJsonRecords(stdout: string): RawKanidmEntry[] {
  const clean = stdout.trim();
  if (!clean) return [];
  try {
    const parsed = JSON.parse(clean) as unknown;
    if (Array.isArray(parsed)) return parsed as RawKanidmEntry[];
    if (parsed && typeof parsed === "object") return [parsed as RawKanidmEntry];
  } catch {
    const out: RawKanidmEntry[] = [];
    for (const line of clean.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      try {
        out.push(JSON.parse(t) as RawKanidmEntry);
      } catch {
        // Ignore non-JSON log lines.
      }
    }
    if (out.length) return out;
    return parseYamlRecords(clean);
  }
  return [];
}

function parseSshKeys(raw: string[]): SshKeyEntry[] {
  const out: SshKeyEntry[] = [];
  for (const line of raw) {
    const idx = line.indexOf(":");
    if (idx > 0) out.push({ tag: line.slice(0, idx).trim(), key: line.slice(idx + 1).trim() });
    else if (line.trim()) out.push({ tag: "key", key: line.trim() });
  }
  return out;
}

function parseScopeMaps(raw: string[]): Record<string, string[]> {
  const maps: Record<string, string[]> = {};
  for (const item of raw) {
    const m = /^([^:]+):\s*\{([^}]*)\}/.exec(item) ?? /^([^:]+):\s*(.+)$/.exec(item);
    if (!m) continue;
    const grp = stripSpn(m[1]!.trim());
    const scopes = m[2]!
      .split(/[,\s]+/)
      .map((s) => s.replace(/^["']|["']$/g, "").trim())
      .filter(Boolean);
    if (grp) maps[grp] = scopes;
  }
  return maps;
}

function parseClaimMaps(raw: string[]): Record<string, Record<string, string[]>> {
  const maps: Record<string, Record<string, string[]>> = {};
  for (const item of raw) {
    const m =
      /^([^:]+):([^:]+):[^:]*:\s*(.+)$/.exec(item) ??
      /^([^:]+):([^:]+):\s*\{([^}]*)\}/.exec(item) ??
      /^([^:]+):([^:]+):\s*(.+)$/.exec(item);
    if (!m) continue;
    const claim = m[1]!.trim();
    const grp = stripSpn(m[2]!.trim());
    const rawBody = m[3]!.replace(/^\{|\}$/g, "");
    const vals = rawBody
      .split(/[,\s]+/)
      .map((s) => s.replace(/^["']|["']$/g, "").trim())
      .filter(Boolean);
    if (!maps[claim]) maps[claim] = {};
    maps[claim]![grp] = vals;
  }
  return maps;
}

function parseSessions(raw: string[]): PersonSession[] {
  const out: PersonSession[] = [];
  for (const line of raw) {
    const idMatch = /^([0-9a-f-]{8,}):\s*(.*)$/i.exec(line.trim());
    if (!idMatch) continue;
    const id = idMatch[1]!;
    const rest = idMatch[2]!;
    const issued = /issued at:\s*([^,]+)/i.exec(rest)?.[1]?.trim() ?? "";
    const expiry = /state:\s*([^,]+)/i.exec(rest)?.[1]?.trim() ?? null;
    const scope = /scope:\s*([^,]+)/i.exec(rest)?.[1]?.trim() ?? "ReadOnly";
    const label = /label:\s*([^,]+)/i.exec(rest)?.[1]?.trim() ?? scope;
    out.push({ id, label, issued_at: issued, expiry, scope });
  }
  return out;
}

/* Live backend driving Kanidm via the `kanidm` CLI with dual idm_admin and admin roles. */
export class KanidmCliBackend implements IdBackend {
  private readonly kanidmBin: string;
  private readonly url: string;
  private readonly publicOrigin: string;
  private readonly adminName: string;
  private readonly passwordFile: string;
  private readonly password: string;
  private readonly sysAdminName: string;
  private readonly sysAdminPasswordFile: string;
  private readonly sysAdminPassword: string;
  private readonly acceptInvalidCerts: boolean;
  private readonly caPath: string;
  private sessionHome: string | null = null;
  private loggedInAt: Record<KanidmRole, number> = { idm: 0, sys: 0 };
  private loginInFlight: Partial<Record<KanidmRole, Promise<string>>> = {};
  private readonly onSignal = () => {
    this.dispose();
  };

  constructor(opts: KanidmCliOptions = {}) {
    this.kanidmBin = opts.kanidmBin ?? process.env.KANIDM_BIN ?? Bun.which("kanidm") ?? "/run/current-system/sw/bin/kanidm";
    this.url = opts.url ?? process.env.KANIDM_URL ?? "https://127.0.0.1:8443";
    this.publicOrigin = (opts.publicOrigin ?? process.env.KANIDM_PUBLIC_ORIGIN ?? "https://gate.bresilla.com").replace(/\/$/, "");
    this.adminName = opts.adminName ?? process.env.KANIDM_NAME ?? "idm_admin";
    this.passwordFile = opts.passwordFile ?? process.env.KANIDM_PASSWORD_FILE ?? "";
    this.password = opts.password ?? process.env.KANIDM_PASSWORD ?? "";
    this.sysAdminName = opts.sysAdminName ?? process.env.KANIDM_SYSADMIN_NAME ?? "admin";
    this.sysAdminPasswordFile = opts.sysAdminPasswordFile ?? process.env.KANIDM_SYSADMIN_PASSWORD_FILE ?? "";
    this.sysAdminPassword = opts.sysAdminPassword ?? process.env.KANIDM_SYSADMIN_PASSWORD ?? "";
    this.acceptInvalidCerts = opts.acceptInvalidCerts ?? process.env.KANIDM_ACCEPT_INVALID_CERTS === "true";
    this.caPath = opts.caPath ?? process.env.KANIDM_CA_PATH ?? "";
    process.once("SIGTERM", this.onSignal);
    process.once("SIGINT", this.onSignal);
  }

  private resolveCreds(role: KanidmRole): { name: string; password: string } {
    const credDir = process.env.CREDENTIALS_DIRECTORY ?? "";
    if (role === "sys") {
      if (this.sysAdminPassword) return { name: this.sysAdminName, password: this.sysAdminPassword };
      if (this.sysAdminPasswordFile && existsSync(this.sysAdminPasswordFile)) {
        return { name: this.sysAdminName, password: readFileSync(this.sysAdminPasswordFile, "utf8").trim() };
      }
      if (credDir) {
        for (const candidate of [this.sysAdminName, "admin"]) {
          const file = join(credDir, candidate);
          if (existsSync(file)) return { name: this.sysAdminName, password: readFileSync(file, "utf8").trim() };
        }
      }
      throw new CliError("Kanidm sysadmin credentials not configured", 503, "unavailable");
    }
    if (this.password) return { name: this.adminName, password: this.password };
    if (this.passwordFile && existsSync(this.passwordFile)) {
      return { name: this.adminName, password: readFileSync(this.passwordFile, "utf8").trim() };
    }
    if (credDir) {
      for (const candidate of [this.adminName, "idm_admin"]) {
        const file = join(credDir, candidate);
        if (existsSync(file)) return { name: this.adminName, password: readFileSync(file, "utf8").trim() };
      }
    }
    return { name: this.adminName, password: "" };
  }

  private baseEnv(name: string, extra: Record<string, string> = {}): Record<string, string> {
    if (!this.sessionHome) {
      this.sessionHome = mkdtempSync(join(tmpdir(), "kanidm-cli-"));
    }
    const env: Record<string, string> = {
      HOME: this.sessionHome,
      KANIDM_URL: this.url,
      KANIDM_NAME: name,
      KANIDM_OUTPUT: "json",
      ...extra,
    };
    if (this.acceptInvalidCerts) env.KANIDM_ACCEPT_INVALID_CERTS = "true";
    if (this.caPath) env.KANIDM_CA_PATH = this.caPath;
    return env;
  }

  private async ensureSession(role: KanidmRole, signal?: AbortSignal): Promise<string> {
    const creds = this.resolveCreds(role);
    if (!creds.password) return creds.name;
    if (Date.now() - this.loggedInAt[role] < 10 * 60_000) return creds.name;
    const inflight = this.loginInFlight[role];
    if (inflight) return inflight;
    const job = (async () => {
      try {
        const res = await runCommand({
          bin: this.kanidmBin,
          args: ["login"],
          env: this.baseEnv(creds.name, { KANIDM_PASSWORD: creds.password }),
          timeoutMs: 15_000,
          signal,
        });
        if (res.exitCode === 0) this.loggedInAt[role] = Date.now();
        return creds.name;
      } finally {
        delete this.loginInFlight[role];
      }
    })();
    this.loginInFlight[role] = job;
    return job;
  }

  private async runKanidm(
    args: string[],
    opts: { json?: boolean; signal?: AbortSignal; allowFail?: boolean; role?: KanidmRole } = {},
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const role = opts.role ?? "idm";
    const fullArgs = opts.json === false ? args : ["-o", "json", ...args];

    for (let attempt = 0; attempt < 2; attempt++) {
      let name: string;
      try {
        name = await this.ensureSession(role, opts.signal);
      } catch (err) {
        if (opts.allowFail) {
          return { exitCode: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
        }
        throw err;
      }
      const res = await runCommand({
        bin: this.kanidmBin,
        args: fullArgs,
        env: this.baseEnv(name),
        timeoutMs: 20_000,
        signal: opts.signal,
      });
      if (res.timedOut) throw new CliError("kanidm command timed out", 504, "unavailable");
      const authExpired =
        res.exitCode !== 0 &&
        attempt === 0 &&
        /no valid authentication tokens|sessionexpired|401 unauthorized/i.test(res.stderr + res.stdout);
      if (authExpired) {
        this.loggedInAt[role] = 0;
        continue;
      }
      if (!opts.allowFail && res.exitCode !== 0) {
        throw classifyCliError(res.stderr || res.stdout, `kanidm ${args[0] ?? ""} failed`);
      }
      return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
    }
    throw new CliError(`kanidm ${args[0] ?? ""} failed`, 502, "cli_error");
  }

  dispose(): void {
    process.off("SIGTERM", this.onSignal);
    process.off("SIGINT", this.onSignal);
    if (this.sessionHome) {
      rmSync(this.sessionHome, { recursive: true, force: true });
      this.sessionHome = null;
    }
  }

  private mapPersons(stdout: string, domainName: string): IdPerson[] {
    return parseJsonRecords(stdout).map((e) => {
      const name = attrFirst(e, "name");
      const expired = attrFirst(e, "account_expire") || null;
      const attestedCount =
        attrStrs(e, "attested_passkeys").length + attrStrs(e, "attested_passkey_credential").length;
      const pkCount =
        attrStrs(e, "passkeys").length + attrStrs(e, "passkey_credential").length + attestedCount;
      const credType: IdPerson["credential_type"] = attestedCount
        ? "attested_passkey"
        : pkCount > 0
          ? "passkey"
          : attrStrs(e, "primary_credential").length
            ? "password"
            : "none";
      const rawSessions = Array.isArray(e.sessions)
        ? (e.sessions as PersonSession[])
        : parseSessions(attrStrs(e, "user_auth_token_session"));
      return {
        uuid: attrFirst(e, "uuid"),
        name,
        spn: attrFirst(e, "spn", `${name}@${domainName}`),
        display_name: attrFirst(e, "displayname", name),
        legal_name: attrFirst(e, "legalname") || undefined,
        mail: attrStrs(e, "mail"),
        groups: attrStrs(e, "memberof").map(stripSpn),
        ssh_keys: parseSshKeys(attrStrs(e, "ssh_publickey")),
        credential_type: credType,
        passkey_count: pkCount,
        expired_at: expired,
        locked: Boolean(expired && Date.parse(expired) <= Date.now()),
        sessions: rawSessions,
      };
    });
  }

  private mapOAuth2Clients(stdout: string): OAuth2Client[] {
    return parseJsonRecords(stdout).map((e) => {
      const name = attrFirst(e, "name");
      return {
        uuid: attrFirst(e, "uuid"),
        name,
        display_name: attrFirst(e, "displayname", name),
        origin_landing: attrFirst(e, "oauth2_rs_origin_landing", attrFirst(e, "oauth2_rs_origin")),
        origin_url: attrFirst(e, "oauth2_rs_origin"),
        redirect_urls: attrStrs(e, "oauth2_rs_sup_redirect_url"),
        pkce_enabled: attrFirst(e, "oauth2_allow_insecure_client_disable_pkce") !== "true",
        legacy_crypto: attrFirst(e, "oauth2_jwt_legacy_crypto_enable") === "true",
        prefer_short_username: attrFirst(e, "oauth2_prefer_short_username") === "true",
        scope_maps: parseScopeMaps(attrStrs(e, "oauth2_rs_scope_map")),
        claim_maps: parseClaimMaps(attrStrs(e, "oauth2_rs_claim_map")),
      };
    });
  }

  /* Lightweight snapshot for non-admin portal cards (persons + OAuth2 clients only). */
  async portalSnapshot(signal?: AbortSignal): Promise<IdSnapshot> {
    const [persRes, oaRes] = await Promise.all([
      this.runKanidm(["person", "list"], { signal, allowFail: true, role: "idm" }),
      this.runKanidm(["system", "oauth2", "list"], { signal, allowFail: true, role: "idm" }),
    ]);
    const host = new URL(this.publicOrigin).host;
    const domain: IdDomainInfo = {
      domain: host,
      display_name: "bresilla",
      uuid: "",
      level: 0,
      kanidm_url: this.url,
      public_origin: this.publicOrigin,
      backup_schedule: "00:03 UTC (3 versions)",
    };
    return {
      domain,
      persons: this.mapPersons(persRes.stdout, domain.domain),
      groups: [],
      oauth2_clients: this.mapOAuth2Clients(oaRes.stdout),
      service_accounts: [],
      recycle_bin: [],
    };
  }

  async snapshot(signal?: AbortSignal): Promise<IdSnapshot> {
    const [domRes, persRes, grpRes, oaRes, saRes, recRes] = await Promise.all([
      this.runKanidm(["system", "domain", "show"], { signal, allowFail: true, role: "sys" }),
      this.runKanidm(["person", "list"], { signal, allowFail: true, role: "idm" }),
      this.runKanidm(["group", "list"], { signal, allowFail: true, role: "idm" }),
      this.runKanidm(["system", "oauth2", "list"], { signal, allowFail: true, role: "idm" }),
      this.runKanidm(["service-account", "list"], { signal, allowFail: true, role: "idm" }),
      this.runKanidm(["recycle-bin", "list"], { signal, allowFail: true, role: "sys" }),
    ]);

    const domEntry = parseJsonRecords(domRes.stdout)[0] ?? {};
    const domain: IdDomainInfo = {
      domain: attrFirst(domEntry, "domain_name", new URL(this.publicOrigin).host),
      display_name: attrFirst(domEntry, "domain_display_name", "bresilla"),
      uuid: attrFirst(domEntry, "domain_uuid", attrFirst(domEntry, "uuid", "")),
      level: Number(attrFirst(domEntry, "version", "0")) || 0,
      kanidm_url: this.url,
      public_origin: this.publicOrigin,
      backup_schedule: "00:03 UTC (3 versions)",
    };

    const persons: IdPerson[] = this.mapPersons(persRes.stdout, domain.domain);

    const groups: IdGroup[] = parseJsonRecords(grpRes.stdout).map((e) => {
      const name = attrFirst(e, "name");
      const classes = attrStrs(e, "class");
      const minRaw = attrFirst(e, "credential_type_minimum").toLowerCase();
      const min: CredentialMinimum | null =
        minRaw === "any" || minRaw === "mfa" || minRaw === "passkey" || minRaw === "attested_passkey" ? minRaw : null;
      const members = [...new Set([...attrStrs(e, "member"), ...attrStrs(e, "dynmember")].map(stripSpn))];
      return {
        uuid: attrFirst(e, "uuid"),
        name,
        spn: attrFirst(e, "spn", `${name}@${domain.domain}`),
        description: attrFirst(e, "description"),
        members,
        account_policy_enabled: classes.includes("account_policy") || min !== null,
        credential_type_minimum: min,
      };
    });

    const oauth2_clients: OAuth2Client[] = this.mapOAuth2Clients(oaRes.stdout);

    const service_accounts: IdServiceAccount[] = parseJsonRecords(saRes.stdout).map((e) => {
      const name = attrFirst(e, "name");
      return {
        uuid: attrFirst(e, "uuid"),
        name,
        spn: attrFirst(e, "spn", `${name}@${domain.domain}`),
        display_name: attrFirst(e, "displayname", name),
        managed_by: stripSpn(attrFirst(e, "entry_managed_by", "idm_admins")),
        groups: attrStrs(e, "memberof").map(stripSpn),
        valid_until: attrFirst(e, "account_expire") || null,
        tokens: [],
      };
    });

    const customSas = service_accounts.filter((s) => !["admin", "idm_admin", "anonymous"].includes(s.name)).slice(0, 12);
    if (customSas.length > 0) {
      await Promise.all(
        customSas.map(async (sa) => {
          const tokRes = await this.runKanidm(["service-account", "api-token", "status", sa.name], {
            signal,
            allowFail: true,
            role: "idm",
          });
          if (tokRes.exitCode !== 0) return;
          try {
            const parsed = JSON.parse(tokRes.stdout.trim() || "[]") as Array<{
              token_id?: string;
              label?: string;
              purpose?: string;
              issued_at?: number | string;
              expiry?: number | string | null;
            }>;
            if (!Array.isArray(parsed)) return;
            sa.tokens = parsed.map((t) => ({
              id: String(t.token_id ?? ""),
              label: String(t.label ?? "token"),
              read_write: String(t.purpose ?? "").toLowerCase().includes("write"),
              issued_at:
                typeof t.issued_at === "number" ? new Date(t.issued_at * 1000).toISOString() : String(t.issued_at ?? ""),
              expiry:
                typeof t.expiry === "number"
                  ? new Date(t.expiry * 1000).toISOString()
                  : t.expiry
                    ? String(t.expiry)
                    : null,
            }));
          } catch {
            // Ignore non-JSON token status output.
          }
        }),
      );
    }

    const recycle_bin: RecycledObject[] = parseJsonRecords(recRes.stdout).map((e) => ({
      uuid: attrFirst(e, "uuid"),
      name: attrFirst(e, "name"),
      classes: attrStrs(e, "class"),
    }));

    return { domain, persons, groups, oauth2_clients, service_accounts, recycle_bin };
  }

  async createPerson(name: string, displayName: string, mail?: string, signal?: AbortSignal): Promise<void> {
    const clean = assertSlug(name, "account");
    const cleanDisplay = displayName.trim() ? assertNonFlag(displayName, "display name") : clean;
    const cleanMail = mail?.trim() ? assertNonFlag(mail, "email") : "";
    await this.runKanidm(["person", "create", "--", clean, cleanDisplay], { signal });
    if (cleanMail) {
      await this.runKanidm(["person", "update", "-m", cleanMail, "--", clean], { signal });
    }
  }

  async updatePerson(
    name: string,
    patch: { displayName?: string; legalName?: string; mail?: string[] },
    signal?: AbortSignal,
  ): Promise<void> {
    const clean = assertSlug(name, "account");
    const flags: string[] = [];
    if (patch.displayName?.trim()) flags.push("-i", assertNonFlag(patch.displayName, "display name"));
    if (patch.legalName !== undefined) flags.push("-l", assertNonFlag(patch.legalName, "legal name"));
    if (patch.mail) {
      for (const m of patch.mail.map((x) => x.trim()).filter(Boolean)) {
        flags.push("-m", assertNonFlag(m, "email"));
      }
    }
    if (flags.length > 0) await this.runKanidm(["person", "update", ...flags, "--", clean], { signal });
  }

  async deletePerson(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["person", "delete", "--", assertSlug(name, "account")], { signal });
  }

  async createResetToken(name: string, ttlSeconds: number, signal?: AbortSignal): Promise<IssuedResetLink> {
    const clean = assertSlug(name, "account");
    const ttl = Math.max(60, Math.min(604_800, Math.floor(ttlSeconds) || 86_400));
    const res = await this.runKanidm(["person", "credential", "create-reset-token", "--ttl", String(ttl), "--", clean], {
      json: false,
      signal,
    });
    const combined = `${res.stdout}\n${res.stderr}`;
    const urlMatch = /https?:\/\/\S+/.exec(combined);
    const rawUrl = urlMatch?.[0] ?? `${this.publicOrigin}/ui/reset`;
    const publicUrl = rawUrl.replace(/^https?:\/\/[^/]+/, this.publicOrigin);
    return { account: clean, url: publicUrl, ttl_seconds: ttl };
  }

  async setPersonExpiry(name: string, expiry: "now" | "never" | string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["person", "validity", "expire-at", "--", assertSlug(name, "account"), assertExpiry(expiry)], { signal });
  }

  async resetSoftlock(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["person", "credential", "softlock-reset", "--", assertSlug(name, "account")], { signal });
  }

  async addPersonSshKey(name: string, tag: string, pubkey: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      ["person", "ssh", "add-publickey", "--", assertSlug(name, "account"), assertSlug(tag, "tag"), assertPubkey(pubkey)],
      { signal },
    );
  }

  async deletePersonSshKey(name: string, tag: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["person", "ssh", "delete-publickey", "--", assertSlug(name, "account"), assertSlug(tag, "tag")], { signal });
  }

  async destroyPersonSession(name: string, sessionId: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      ["person", "session", "destroy", "--", assertSlug(name, "account"), assertUuid(sessionId, "session ID")],
      { signal },
    );
  }

  async createGroup(name: string, description?: string, signal?: AbortSignal): Promise<void> {
    const clean = assertSlug(name, "group");
    const cleanDesc = description?.trim() ? assertNonFlag(description, "description") : "";
    await this.runKanidm(["group", "create", "--", clean], { signal });
    if (cleanDesc) {
      await this.runKanidm(["group", "set-description", "--", clean, cleanDesc], { signal });
    }
  }

  async deleteGroup(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["group", "delete", "--", assertSlug(name, "group")], { signal });
  }

  async setGroupDescription(name: string, description: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["group", "set-description", "--", assertSlug(name, "group"), assertNonFlag(description, "description")], { signal });
  }

  async addGroupMembers(group: string, members: string[], signal?: AbortSignal): Promise<void> {
    const cleanMembers = members.map((m) => assertSlug(m, "member"));
    if (!cleanMembers.length) return;
    await this.runKanidm(["group", "add-members", "--", assertSlug(group, "group"), ...cleanMembers], { signal });
  }

  async removeGroupMembers(group: string, members: string[], signal?: AbortSignal): Promise<void> {
    const cleanMembers = members.map((m) => assertSlug(m, "member"));
    if (!cleanMembers.length) return;
    await this.runKanidm(["group", "remove-members", "--", assertSlug(group, "group"), ...cleanMembers], { signal });
  }

  async setGroupCredentialPolicy(group: string, min: CredentialMinimum, signal?: AbortSignal): Promise<void> {
    const clean = assertSlug(group, "group");
    if (!CREDENTIAL_MIN_SET.has(min)) throw new CliError("Invalid credential policy", 400, "invalid_input");
    await this.runKanidm(["group", "account-policy", "enable", "--", clean], { signal, allowFail: true });
    await this.runKanidm(["group", "account-policy", "credential-type-minimum", "--", clean, min], { signal });
  }

  async createOAuth2Client(name: string, displayName: string, origin: string, signal?: AbortSignal): Promise<void> {
    const clean = assertSlug(name, "oauth2 client");
    const cleanDisplay = displayName.trim() ? assertNonFlag(displayName, "display name") : clean;
    const cleanOrigin = assertOriginUrl(origin);
    await this.runKanidm(["system", "oauth2", "create", "--", clean, cleanDisplay, cleanOrigin], {
      signal,
    });
  }

  async deleteOAuth2Client(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["system", "oauth2", "delete", "--", assertSlug(name, "oauth2 client")], { signal });
  }

  async updateOAuth2ScopeMap(name: string, group: string, scopes: string[], signal?: AbortSignal): Promise<void> {
    const cleanScopes = scopes.map((s) => assertSlug(s, "scope"));
    if (!cleanScopes.length) throw new CliError("At least one scope is required", 400, "invalid_input");
    await this.runKanidm(
      ["system", "oauth2", "update-scope-map", "--", assertSlug(name, "oauth2 client"), assertSlug(group, "group"), ...cleanScopes],
      { signal },
    );
  }

  async deleteOAuth2ScopeMap(name: string, group: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      ["system", "oauth2", "delete-scope-map", "--", assertSlug(name, "oauth2 client"), assertSlug(group, "group")],
      { signal },
    );
  }

  async updateOAuth2ClaimMap(
    name: string,
    claimName: string,
    group: string,
    values: string[],
    signal?: AbortSignal,
  ): Promise<void> {
    const cleanVals = values.map((v) => assertSlug(v, "claim value"));
    if (!cleanVals.length) throw new CliError("At least one claim value is required", 400, "invalid_input");
    await this.runKanidm(
      [
        "system",
        "oauth2",
        "update-claim-map",
        "--",
        assertSlug(name, "oauth2 client"),
        assertSlug(claimName, "claim"),
        assertSlug(group, "group"),
        ...cleanVals,
      ],
      { signal },
    );
  }

  async deleteOAuth2ClaimMap(name: string, claimName: string, group: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      [
        "system",
        "oauth2",
        "delete-claim-map",
        "--",
        assertSlug(name, "oauth2 client"),
        assertSlug(claimName, "claim"),
        assertSlug(group, "group"),
      ],
      { signal },
    );
  }

  async setOAuth2Pkce(name: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const sub = enabled ? "enable-pkce" : "warning-insecure-client-disable-pkce";
    await this.runKanidm(["system", "oauth2", sub, "--", assertSlug(name, "oauth2 client")], { signal });
  }

  async setOAuth2ShortUsername(name: string, preferShort: boolean, signal?: AbortSignal): Promise<void> {
    const sub = preferShort ? "prefer-short-username" : "prefer-spn-username";
    await this.runKanidm(["system", "oauth2", sub, "--", assertSlug(name, "oauth2 client")], { signal });
  }

  async resetOAuth2Secret(name: string, signal?: AbortSignal): Promise<IssuedClientSecret> {
    const clean = assertSlug(name, "oauth2 client");
    await this.runKanidm(["system", "oauth2", "reset-basic-secret", "--", clean], { signal });
    const show = await this.runKanidm(["system", "oauth2", "show-basic-secret", "--", clean], { json: false, signal });
    const lines = show.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/\bWARN\b/.test(l));
    const secret = (lines[lines.length - 1] ?? "").split(/\s+/).pop() ?? "";
    return { client: clean, secret };
  }

  async rotateOAuth2Keys(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["system", "oauth2", "rotate-cryptographic-keys", "--", assertSlug(name, "oauth2 client"), "now"], {
      signal,
    });
  }

  async createServiceAccount(name: string, displayName: string, managedBy: string, signal?: AbortSignal): Promise<void> {
    const clean = assertSlug(name, "service account");
    const cleanDisplay = displayName.trim() ? assertNonFlag(displayName, "display name") : clean;
    await this.runKanidm(
      [
        "service-account",
        "create",
        "--",
        clean,
        cleanDisplay,
        assertSlug(managedBy || "idm_admins", "manager group"),
      ],
      { signal },
    );
  }

  async deleteServiceAccount(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["service-account", "delete", "--", assertSlug(name, "service account")], { signal });
  }

  async generateApiToken(
    account: string,
    label: string,
    readWrite: boolean,
    expiry?: string,
    signal?: AbortSignal,
  ): Promise<IssuedApiToken> {
    const clean = assertSlug(account, "service account");
    const cleanLabel = label.trim() ? assertNonFlag(label, "token label") : "api-token";
    const cleanExpiry = expiry?.trim() ? assertExpiry(expiry) : "";
    const args = ["service-account", "api-token", "generate"];
    if (readWrite) args.push("-w");
    args.push("--", clean, cleanLabel);
    if (cleanExpiry) args.push(cleanExpiry);
    const res = await this.runKanidm(args, { json: false, signal });
    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/\bWARN\b/.test(l));
    const token = (lines[lines.length - 1] ?? "").split(/\s+/).pop() ?? "";
    return { account: clean, label: cleanLabel, token, read_write: readWrite };
  }

  async destroyApiToken(account: string, tokenId: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      ["service-account", "api-token", "destroy", "--", assertSlug(account, "service account"), assertUuid(tokenId, "token ID")],
      { signal },
    );
  }

  async setDomainDisplayName(displayName: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(
      ["system", "domain", "set-displayname", "--", assertNonFlag(displayName, "display name", true)],
      { signal, role: "sys" },
    );
  }

  async reviveRecycled(name: string, signal?: AbortSignal): Promise<void> {
    await this.runKanidm(["recycle-bin", "revive", "--", assertNonFlag(name, "recycled object", true)], {
      signal,
      role: "sys",
    });
  }
}
