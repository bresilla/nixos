import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { classifyCliError, CliError, runCommand, safeHttpUrl } from "../../../lib";
import {
  clampLevel,
  isValidEntryPath,
  normalizePath,
  parsePasswordDocument,
  passkeyPath,
  type PasskeyEntry,
  type PasswordEntry,
  type RecipientEntry,
  type RecipientRole,
  type RevealedPassword,
  type SecurityLevel,
  type SyncStatus,
  type TpmHealth,
  type VaultKind,
  type VaultSnapshot,
} from "./types";

export interface VaultBackend {
  snapshot(signal?: AbortSignal): Promise<VaultSnapshot>;

  // Passwords
  revealPassword(
    name: string,
    opts?: { recover?: boolean },
    signal?: AbortSignal,
  ): Promise<RevealedPassword>;
  savePassword(
    input: {
      name: string;
      document: string;
      username?: string;
      url?: string;
      level: SecurityLevel;
      replace?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<void>;
  generatePassword(
    input: {
      name: string;
      length: number;
      noSymbols?: boolean;
      username?: string;
      url?: string;
      level: SecurityLevel;
      replace?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<string>;
  movePassword(src: string, dst: string, replace?: boolean, signal?: AbortSignal): Promise<void>;
  copyPassword(src: string, dst: string, replace?: boolean, signal?: AbortSignal): Promise<void>;
  setPasswordLevel(selector: string, level: SecurityLevel, signal?: AbortSignal): Promise<void>;
  deletePassword(selector: string, all?: boolean, signal?: AbortSignal): Promise<void>;

  // Passkeys
  movePasskey(selector: string, group: string, signal?: AbortSignal): Promise<void>;
  setPasskeyLevel(selector: string, level: SecurityLevel, signal?: AbortSignal): Promise<void>;
  deletePasskey(selector: string, signal?: AbortSignal): Promise<void>;
  exportPasskey(id: string, signal?: AbortSignal): Promise<string>;
  importPasskey(jsonPayload: string, level: SecurityLevel, signal?: AbortSignal): Promise<void>;

  // Recipients
  addRecipient(
    kind: VaultKind,
    input: { label: string; role: RecipientRole; recipient: string },
    signal?: AbortSignal,
  ): Promise<void>;
  removeRecipient(kind: VaultKind, selector: string, signal?: AbortSignal): Promise<void>;

  // Sync, TPM & Backup
  syncVaults(opts: { dryRun?: boolean; pullOnly?: boolean }, signal?: AbortSignal): Promise<SyncStatus>;
  tpmSelftest(signal?: AbortSignal): Promise<TpmHealth>;
  backupVault(kind: VaultKind, outputPath: string, signal?: AbortSignal): Promise<string>;
}

interface FixtureFile extends VaultSnapshot {
  secrets?: Record<string, string>;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function randomPassword(length: number, noSymbols: boolean): string {
  const safeLen = Math.max(8, Math.min(256, Math.floor(length) || 24));
  const alpha = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const syms = "!@#$%^&*()-_=+[]{}";
  const pool = noSymbols ? alpha : alpha + syms;
  const bytes = randomBytes(safeLen);
  let out = "";
  for (let i = 0; i < safeLen; i++) {
    out += pool[bytes[i]! % pool.length]!;
  }
  return out;
}

const PASSKEY_SELECTOR_RE = /^(?!-)[A-Za-z0-9._/@:-]{1,128}$/;
const RECIPIENT_KEY_RE = /^(age1|ssh-)[A-Za-z0-9+/=._:@ -]{8,1024}$/;
const SAFE_BACKUP_NAME_RE = /^(?!-)[A-Za-z0-9._-]{1,120}$/;

function assertPath(raw: string, label = "path"): string {
  const clean = normalizePath(raw);
  if (!isValidEntryPath(clean)) {
    throw new CliError(`Invalid ${label}: ${raw}`, 400, "invalid_input");
  }
  return clean;
}

function assertPasskeySelector(raw: string, label = "passkey selector"): string {
  const clean = raw.trim();
  if (!clean || clean.includes("..") || !PASSKEY_SELECTOR_RE.test(clean)) {
    throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  }
  return clean;
}

function assertOptionalUrl(raw: string | undefined): string {
  const clean = (raw ?? "").trim();
  if (clean && !safeHttpUrl(clean)) {
    throw new CliError("URL must be a valid http:// or https:// URL", 400, "invalid_input");
  }
  return clean;
}

function assertRecipientKey(raw: string): string {
  const clean = raw.trim();
  if (!clean || /[\r\n\0]/.test(clean) || !RECIPIENT_KEY_RE.test(clean)) {
    throw new CliError("Recipient must be a valid age1... or ssh-... public key", 400, "invalid_input");
  }
  return clean;
}

function assertNonFlagText(raw: string, label: string, required = false): string {
  const clean = raw.trim();
  if (required && !clean) throw new CliError(`${label} is required`, 400, "invalid_input");
  if (clean.startsWith("-") || /[\r\n\0]/.test(clean)) {
    throw new CliError(`Invalid ${label}`, 400, "invalid_input");
  }
  return clean;
}

export function resolveBackupPath(outputName: string, baseDir?: string): string {
  const backupDir = resolve(baseDir || process.env.BESA_BACKUP_DIR || "/var/backup/besa");
  const clean = outputName.trim();
  if (
    !clean ||
    !SAFE_BACKUP_NAME_RE.test(clean) ||
    clean === "." ||
    clean === ".." ||
    clean.includes("..") ||
    clean.includes("/") ||
    clean.includes("\\")
  ) {
    throw new CliError("Backup filename must be a safe basename without path separators", 400, "invalid_input");
  }
  const target = resolve(backupDir, clean);
  if (!target.startsWith(`${backupDir}/`)) {
    throw new CliError("Backup path must stay inside the backup directory", 400, "invalid_input");
  }
  return target;
}

/* In-memory fixture backend used for local preview and automated tests. */
export class FixtureVaultBackend implements VaultBackend {
  private readonly state: VaultSnapshot;
  private readonly secrets: Map<string, string>;

  constructor(fixturesDir: string) {
    const raw = JSON.parse(readFileSync(join(fixturesDir, "snapshot.json"), "utf8")) as FixtureFile;
    this.secrets = new Map(Object.entries(raw.secrets ?? {}));
    this.state = {
      meta: structuredClone(raw.meta),
      passwords: structuredClone(raw.passwords ?? []),
      passkeys: structuredClone(raw.passkeys ?? []),
      password_recipients: structuredClone(raw.password_recipients ?? []),
      passkey_recipients: structuredClone(raw.passkey_recipients ?? []),
    };
  }

  async snapshot(): Promise<VaultSnapshot> {
    const copy = structuredClone(this.state);
    copy.passwords.sort((a, b) => a.name.localeCompare(b.name));
    copy.passkeys.sort((a, b) => passkeyPath(a).localeCompare(passkeyPath(b)));
    return copy;
  }

  async revealPassword(name: string): Promise<RevealedPassword> {
    const clean = assertPath(name);
    const entry = this.state.passwords.find((p) => p.name === clean);
    if (!entry) throw new CliError(`Password not found: ${clean}`, 404, "not_found");
    const rawDoc = this.secrets.get(clean) ?? "(stored secret)\n";
    const parsed = parsePasswordDocument(rawDoc);
    return {
      name: entry.name,
      secret_line: parsed.secretLine,
      raw_document: rawDoc,
      fields: parsed.fields,
      notes: parsed.notes,
      username: entry.username ?? "",
      url: entry.url ?? "",
      level: entry.level,
    };
  }

  async savePassword(input: {
    name: string;
    document: string;
    username?: string;
    url?: string;
    level: SecurityLevel;
    replace?: boolean;
  }): Promise<void> {
    const clean = assertPath(input.name);
    const cleanUrl = assertOptionalUrl(input.url);
    const doc = input.document.replace(/\r\n/g, "\n");
    if (!doc.trim()) throw new CliError("Secret content is required", 400, "invalid_input");
    const existingIdx = this.state.passwords.findIndex((p) => p.name === clean);
    if (existingIdx >= 0 && !input.replace) {
      throw new CliError(`Password "${clean}" already exists`, 409, "invalid_input");
    }
    const parsed = parsePasswordDocument(doc);
    const attrs: Record<string, string> = {};
    let derivedUser = input.username?.trim() || "";
    let derivedUrl = cleanUrl;
    for (const f of parsed.fields) {
      const low = f.key.toLowerCase();
      if ((low === "username" || low === "user" || low === "login") && !derivedUser) derivedUser = f.value;
      else if ((low === "url" || low === "site" || low === "website") && !derivedUrl) derivedUrl = safeHttpUrl(f.value);
      else attrs[f.key] = f.value;
    }
    const now = nowIso();
    const record: PasswordEntry = {
      name: clean,
      username: derivedUser || undefined,
      url: derivedUrl || undefined,
      attributes: Object.keys(attrs).length ? attrs : undefined,
      level: clampLevel(input.level),
      created_at: existingIdx >= 0 ? this.state.passwords[existingIdx]!.created_at : now,
      updated_at: now,
    };
    if (existingIdx >= 0) this.state.passwords[existingIdx] = record;
    else this.state.passwords.push(record);
    this.secrets.set(clean, doc);
  }

  async generatePassword(input: {
    name: string;
    length: number;
    noSymbols?: boolean;
    username?: string;
    url?: string;
    level: SecurityLevel;
    replace?: boolean;
  }): Promise<string> {
    const secret = randomPassword(input.length, Boolean(input.noSymbols));
    const lines = [secret];
    if (input.username?.trim()) lines.push(`username: ${input.username.trim()}`);
    if (input.url?.trim()) lines.push(`url: ${input.url.trim()}`);
    await this.savePassword({
      name: input.name,
      document: lines.join("\n"),
      username: input.username,
      url: input.url,
      level: input.level,
      replace: input.replace,
    });
    return secret;
  }

  async movePassword(src: string, dst: string, replace = false): Promise<void> {
    const cleanSrc = assertPath(src, "source path");
    const cleanDst = assertPath(dst, "destination path");
    const exact = this.state.passwords.find((p) => p.name === cleanSrc);
    if (exact) {
      const clash = this.state.passwords.find((p) => p.name === cleanDst);
      if (clash && !replace) throw new CliError(`Destination "${cleanDst}" already exists`, 409, "invalid_input");
      if (clash) this.state.passwords = this.state.passwords.filter((p) => p.name !== cleanDst);
      const sec = this.secrets.get(cleanSrc);
      if (sec !== undefined) {
        this.secrets.delete(cleanSrc);
        this.secrets.set(cleanDst, sec);
      }
      exact.name = cleanDst;
      exact.updated_at = nowIso();
      return;
    }
    const prefix = `${cleanSrc}/`;
    const matched = this.state.passwords.filter((p) => p.name.startsWith(prefix));
    if (!matched.length) throw new CliError(`No password or folder matching "${cleanSrc}"`, 404, "not_found");
    const now = nowIso();
    for (const entry of matched) {
      const nextName = `${cleanDst}/${entry.name.slice(prefix.length)}`;
      const sec = this.secrets.get(entry.name);
      if (sec !== undefined) {
        this.secrets.delete(entry.name);
        this.secrets.set(nextName, sec);
      }
      entry.name = nextName;
      entry.updated_at = now;
    }
  }

  async copyPassword(src: string, dst: string, replace = false): Promise<void> {
    const cleanSrc = assertPath(src, "source path");
    const cleanDst = assertPath(dst, "destination path");
    const entry = this.state.passwords.find((p) => p.name === cleanSrc);
    if (!entry) throw new CliError(`Password not found: ${cleanSrc}`, 404, "not_found");
    const clashIdx = this.state.passwords.findIndex((p) => p.name === cleanDst);
    if (clashIdx >= 0 && !replace) throw new CliError(`Destination "${cleanDst}" already exists`, 409, "invalid_input");
    const now = nowIso();
    const copy: PasswordEntry = { ...structuredClone(entry), name: cleanDst, created_at: now, updated_at: now };
    if (clashIdx >= 0) this.state.passwords[clashIdx] = copy;
    else this.state.passwords.push(copy);
    const sec = this.secrets.get(cleanSrc);
    if (sec !== undefined) this.secrets.set(cleanDst, sec);
  }

  async setPasswordLevel(selector: string, level: SecurityLevel): Promise<void> {
    const clean = assertPath(selector, "selector");
    const prefix = `${clean}/`;
    const matched = this.state.passwords.filter((p) => p.name === clean || p.name.startsWith(prefix));
    if (!matched.length) throw new CliError(`No password matching "${clean}"`, 404, "not_found");
    const now = nowIso();
    for (const p of matched) {
      p.level = clampLevel(level);
      p.updated_at = now;
    }
  }

  async deletePassword(selector: string, all = false): Promise<void> {
    const clean = assertPath(selector, "selector");
    const prefix = `${clean}/`;
    const matched = this.state.passwords.filter((p) => p.name === clean || (all && p.name.startsWith(prefix)));
    if (!matched.length) throw new CliError(`No password matching "${clean}"`, 404, "not_found");
    const removeSet = new Set(matched.map((p) => p.name));
    this.state.passwords = this.state.passwords.filter((p) => !removeSet.has(p.name));
    for (const k of removeSet) this.secrets.delete(k);
  }

  private findPasskeys(selector: string): PasskeyEntry[] {
    const clean = selector.trim();
    if (!clean) return [];
    const low = clean.toLowerCase();
    return this.state.passkeys.filter(
      (pk) =>
        pk.id.toLowerCase().startsWith(low) ||
        passkeyPath(pk).toLowerCase() === low ||
        pk.rp_id.toLowerCase() === low ||
        (pk.group ?? "").toLowerCase() === low,
    );
  }

  async movePasskey(selector: string, group: string): Promise<void> {
    const matched = this.findPasskeys(selector);
    if (!matched.length) throw new CliError(`Passkey not found: ${selector}`, 404, "not_found");
    const cleanGroup = normalizePath(group);
    if (cleanGroup && !isValidEntryPath(cleanGroup)) throw new CliError("Invalid passkey group", 400, "invalid_input");
    for (const pk of matched) pk.group = cleanGroup || undefined;
  }

  async setPasskeyLevel(selector: string, level: SecurityLevel): Promise<void> {
    const matched = this.findPasskeys(selector);
    if (!matched.length) throw new CliError(`Passkey not found: ${selector}`, 404, "not_found");
    for (const pk of matched) pk.level = clampLevel(level);
  }

  async deletePasskey(selector: string): Promise<void> {
    const matched = this.findPasskeys(selector);
    if (!matched.length) throw new CliError(`Passkey not found: ${selector}`, 404, "not_found");
    const ids = new Set(matched.map((p) => p.id));
    this.state.passkeys = this.state.passkeys.filter((p) => !ids.has(p.id));
  }

  async exportPasskey(id: string): Promise<string> {
    const pk = this.findPasskeys(id)[0];
    if (!pk) throw new CliError(`Passkey not found: ${id}`, 404, "not_found");
    return JSON.stringify(
      {
        format: "besa-credential-export",
        version: 1,
        kind: "passkey",
        record: pk,
      },
      null,
      2,
    );
  }

  async importPasskey(jsonPayload: string, level: SecurityLevel): Promise<void> {
    let parsed: { record?: Partial<PasskeyEntry> } & Partial<PasskeyEntry>;
    try {
      parsed = JSON.parse(jsonPayload) as { record?: Partial<PasskeyEntry> } & Partial<PasskeyEntry>;
    } catch {
      throw new CliError("Invalid JSON payload for passkey import", 400, "invalid_input");
    }
    const src = parsed.record ?? parsed;
    const rpId = (src.rp_id ?? "").trim();
    if (!rpId) throw new CliError("Passkey JSON missing rp_id", 400, "invalid_input");
    const id = (src.id ?? randomBytes(16).toString("hex")).trim();
    const entry: PasskeyEntry = {
      id,
      group: src.group ? normalizePath(src.group) : undefined,
      rp_id: rpId,
      rp_name: src.rp_name?.trim() || rpId,
      user_name: src.user_name?.trim() || "user",
      user_display: src.user_display?.trim() || src.user_name?.trim() || "user",
      level: clampLevel(level),
      sign_count: Number(src.sign_count) || 0,
      created_at: src.created_at || nowIso(),
    };
    this.state.passkeys = this.state.passkeys.filter((p) => p.id !== id);
    this.state.passkeys.push(entry);
  }

  async addRecipient(kind: VaultKind, input: { label: string; role: RecipientRole; recipient: string }): Promise<void> {
    const rec = input.recipient.trim();
    if (!rec.startsWith("age1") && !rec.startsWith("ssh-")) {
      throw new CliError("Recipient must be an age1... (or age1pq1... / age1tagpq1...) or ssh-... public key", 400, "invalid_input");
    }
    const list = kind === "passkey" ? this.state.passkey_recipients : this.state.password_recipients;
    if (list.some((r) => r.recipient === rec)) {
      throw new CliError("Recipient already enrolled in this vault", 409, "invalid_input");
    }
    list.push({
      label: input.label.trim() || input.role,
      role: input.role,
      recipient: rec,
      added_at: nowIso(),
    });
  }

  async removeRecipient(kind: VaultKind, selector: string): Promise<void> {
    const clean = selector.trim();
    if (!clean) throw new CliError("Recipient label or prefix required", 400, "invalid_input");
    const list = kind === "passkey" ? this.state.passkey_recipients : this.state.password_recipients;
    const next = list.filter((r) => r.label !== clean && !r.recipient.startsWith(clean));
    if (next.length === list.length) throw new CliError(`Recipient not found: ${clean}`, 404, "not_found");
    if (next.length === 0) throw new CliError("Cannot remove the last remaining recipient", 400, "invalid_input");
    if (kind === "passkey") this.state.passkey_recipients = next;
    else this.state.password_recipients = next;
  }

  async syncVaults(opts: { dryRun?: boolean; pullOnly?: boolean }): Promise<SyncStatus> {
    const mode = opts.dryRun ? "dry-run" : opts.pullOnly ? "pull-only" : "push+pull";
    const status: SyncStatus = {
      last_at: nowIso(),
      ok: true,
      dry_run: Boolean(opts.dryRun),
      output: `sync (${mode}): password vault up to date (${this.state.passwords.length} entries); passkey vault up to date (${this.state.passkeys.length} credentials).`,
    };
    this.state.meta.sync = status;
    return structuredClone(status);
  }

  async tpmSelftest(): Promise<TpmHealth> {
    const health: TpmHealth = {
      ok: true,
      checked_at: nowIso(),
      output: "TPM 2.0 selftest OK (/dev/tpmrm0): primary SRK, ML-KEM-768 seal/unseal, and PolicySigned L1 verified.",
    };
    this.state.meta.tpm = health;
    return structuredClone(health);
  }

  async backupVault(kind: VaultKind, outputPath: string): Promise<string> {
    const target = resolveBackupPath(outputPath.trim() || `vault.pkv.${kind}.backup`);
    return `Wrote encrypted ${kind} backup bundle to ${target}`;
  }
}

export interface BesaCliOptions {
  besaBin?: string;
  passwordVault?: string;
  passkeyVault?: string;
  identityFile?: string;
  socketPath?: string;
  local?: boolean;
  syncDir?: string;
  noMlock?: boolean;
  domain?: string;
}

/* Live backend delegating every read and mutation to the `besa` CLI binary. */
export class BesaCliBackend implements VaultBackend {
  private readonly besaBin: string;
  private readonly passwordVault: string;
  private readonly passkeyVault: string;
  private readonly identityFile: string;
  private readonly socketPath: string;
  private readonly local: boolean;
  private readonly syncDir: string;
  private readonly noMlock: boolean;
  private readonly domain: string;
  private lastTpm: TpmHealth = { ok: true, checked_at: null, output: "Not tested yet in this session." };
  private lastSync: SyncStatus = { last_at: null, ok: true, dry_run: false, output: "No sync triggered yet." };

  constructor(opts: BesaCliOptions = {}) {
    this.besaBin = opts.besaBin ?? process.env.BESA_BIN ?? Bun.which("besa") ?? "/run/current-system/sw/bin/besa";
    this.passwordVault = opts.passwordVault ?? process.env.BESA_PASSWORD_VAULT ?? "";
    this.passkeyVault = opts.passkeyVault ?? process.env.BESA_PASSKEY_VAULT ?? "";
    this.identityFile = opts.identityFile ?? process.env.BESA_AGE_IDENTITY ?? "";
    this.socketPath = opts.socketPath ?? process.env.BESA_SOCKET ?? "";
    this.local = opts.local ?? process.env.BESA_LOCAL === "1";
    this.syncDir = opts.syncDir ?? process.env.BESA_SYNC_DIR ?? "";
    this.noMlock = opts.noMlock ?? process.env.BESA_NO_MLOCK === "1";
    this.domain = opts.domain ?? process.env.VAULT_DOMAIN ?? "vault.bresilla.com";
  }

  private commonFlags(kind: VaultKind): string[] {
    const flags: string[] = [];
    const vaultPath = kind === "passkey" ? this.passkeyVault : this.passwordVault;
    if (vaultPath) flags.push("--vault", vaultPath);
    if (this.socketPath) flags.push("--socket", this.socketPath);
    if (this.local) flags.push("--local");
    if (this.noMlock) flags.push("--mlock=false");
    return flags;
  }

  private resolveIdentityFile(): string {
    if (this.identityFile) return this.identityFile;
    const credDir = process.env.CREDENTIALS_DIRECTORY;
    if (credDir) {
      const credId = join(credDir, "identity");
      if (existsSync(credId)) return credId;
    }
    return "";
  }

  private besaEnv(): Record<string, string> {
    const allow = [
      "PATH",
      "HOME",
      "BESA_AGE_IDENTITY",
      "BESA_NO_MLOCK",
      "BESA_VAULT",
      "BESA_PASSKEY_VAULT",
      "BESA_DIR",
    ] as const;
    const env: Record<string, string> = {};
    for (const key of allow) {
      const val = process.env[key];
      if (val !== undefined) env[key] = val;
    }
    const idFile = this.resolveIdentityFile();
    if (idFile) env.BESA_AGE_IDENTITY = idFile;
    if (this.noMlock) env.BESA_NO_MLOCK = "1";
    return env;
  }

  private async runBesa(
    args: string[],
    opts: { stdin?: string; signal?: AbortSignal; allowFail?: boolean } = {},
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const res = await runCommand({
      bin: this.besaBin,
      args,
      env: this.besaEnv(),
      stdin: opts.stdin,
      timeoutMs: 25_000,
      signal: opts.signal,
    });
    if (res.timedOut) throw new CliError("besa command timed out", 504, "unavailable");
    if (!opts.allowFail && res.exitCode !== 0) {
      throw classifyCliError(res.stderr || res.stdout, "besa command failed");
    }
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
  }

  private parseJsonList<T>(stdout: string): T[] {
    const clean = stdout.trim();
    if (!clean) return [];
    const parsed = JSON.parse(clean) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }

  async snapshot(signal?: AbortSignal): Promise<VaultSnapshot> {
    const [verRes, pwRes, pkRes, pwRecRes, pkRecRes] = await Promise.all([
      this.runBesa(["version"], { signal, allowFail: true }),
      this.runBesa(["pw", "list", ...this.commonFlags("password"), "--json"], { signal, allowFail: true }),
      this.runBesa(["pk", "list", ...this.commonFlags("passkey"), "--json"], { signal, allowFail: true }),
      this.runBesa(["pw", "recipients", ...this.commonFlags("password"), "--json", "list"], { signal, allowFail: true }),
      this.runBesa(["pk", "recipients", ...this.commonFlags("passkey"), "--json", "list"], { signal, allowFail: true }),
    ]);

    const passwords = (pwRes.exitCode === 0 ? this.parseJsonList<PasswordEntry>(pwRes.stdout) : []).map((p) => ({
      ...p,
      level: clampLevel(p.level),
    }));
    const passkeys = (pkRes.exitCode === 0 ? this.parseJsonList<PasskeyEntry>(pkRes.stdout) : []).map((k) => ({
      ...k,
      level: clampLevel(k.level),
    }));
    const pwRecs = pwRecRes.exitCode === 0 ? this.parseJsonList<RecipientEntry>(pwRecRes.stdout) : [];
    const pkRecs = pkRecRes.exitCode === 0 ? this.parseJsonList<RecipientEntry>(pkRecRes.stdout) : [];

    passwords.sort((a, b) => a.name.localeCompare(b.name));
    passkeys.sort((a, b) => passkeyPath(a).localeCompare(passkeyPath(b)));

    return {
      meta: {
        domain: this.domain,
        version: verRes.exitCode === 0 ? verRes.stdout.trim() : "besa",
        password_vault: this.passwordVault || "~/.local/share/besa/vault.pkv.password",
        passkey_vault: this.passkeyVault || "~/.local/share/besa/vault.pkv.passkey",
        broker_socket: this.socketPath || "/run/besa/besa.sock",
        tpm: structuredClone(this.lastTpm),
        sync: structuredClone(this.lastSync),
      },
      passwords,
      passkeys,
      password_recipients: pwRecs,
      passkey_recipients: pkRecs,
    };
  }

  async revealPassword(name: string, opts: { recover?: boolean } = {}, signal?: AbortSignal): Promise<RevealedPassword> {
    const clean = assertPath(name);
    const flags = [...this.commonFlags("password"), "--json"];
    if (opts.recover) flags.push("--recover");
    const res = await this.runBesa(["pw", "get", ...flags, "--", clean], { signal });
    const env = JSON.parse(res.stdout) as {
      record?: {
        name?: string;
        username?: string;
        url?: string;
        level?: number;
        password?: string;
      };
    };
    const rec = env.record ?? {};
    const rawDoc = rec.password ? Buffer.from(rec.password, "base64").toString("utf8") : "";
    const parsed = parsePasswordDocument(rawDoc);
    return {
      name: rec.name || clean,
      secret_line: parsed.secretLine,
      raw_document: rawDoc,
      fields: parsed.fields,
      notes: parsed.notes,
      username: rec.username || "",
      url: rec.url || "",
      level: clampLevel(rec.level),
    };
  }

  async savePassword(
    input: {
      name: string;
      document: string;
      username?: string;
      url?: string;
      level: SecurityLevel;
      replace?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    const clean = assertPath(input.name);
    const cleanUrl = assertOptionalUrl(input.url);
    const cleanUser = input.username?.trim() ? assertNonFlagText(input.username, "username") : "";
    if (!input.document.trim()) throw new CliError("Secret content is required", 400, "invalid_input");
    const flags = [...this.commonFlags("password"), "--multiline", "--level", String(clampLevel(input.level))];
    if (cleanUser) flags.push("--username", cleanUser);
    if (cleanUrl) flags.push("--url", cleanUrl);
    if (input.replace) flags.push("--replace");
    await this.runBesa(["pw", "add", ...flags, "--", clean], { stdin: input.document, signal });
  }

  async generatePassword(
    input: {
      name: string;
      length: number;
      noSymbols?: boolean;
      username?: string;
      url?: string;
      level: SecurityLevel;
      replace?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<string> {
    const clean = assertPath(input.name);
    const cleanUrl = assertOptionalUrl(input.url);
    const cleanUser = input.username?.trim() ? assertNonFlagText(input.username, "username") : "";
    const len = Math.max(8, Math.min(256, Math.floor(input.length) || 24));
    const flags = [...this.commonFlags("password"), "--level", String(clampLevel(input.level)), "-l", String(len)];
    if (input.noSymbols) flags.push("--no-symbols");
    if (cleanUser) flags.push("--username", cleanUser);
    if (cleanUrl) flags.push("--url", cleanUrl);
    if (input.replace) flags.push("--replace");
    const res = await this.runBesa(["pw", "generate", ...flags, "--", clean], { signal });
    const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
    return lines[lines.length - 1] ?? "";
  }

  async movePassword(src: string, dst: string, replace = false, signal?: AbortSignal): Promise<void> {
    const cleanSrc = assertPath(src, "source path");
    const cleanDst = assertPath(dst, "destination path");
    const flags = [...this.commonFlags("password")];
    if (replace) flags.push("--replace");
    await this.runBesa(["pw", "mv", ...flags, "--", cleanSrc, cleanDst], { signal });
  }

  async copyPassword(src: string, dst: string, replace = false, signal?: AbortSignal): Promise<void> {
    const cleanSrc = assertPath(src, "source path");
    const cleanDst = assertPath(dst, "destination path");
    const flags = [...this.commonFlags("password")];
    if (replace) flags.push("--replace");
    await this.runBesa(["pw", "cp", ...flags, "--", cleanSrc, cleanDst], { signal });
  }

  async setPasswordLevel(selector: string, level: SecurityLevel, signal?: AbortSignal): Promise<void> {
    const clean = assertPath(selector, "selector");
    await this.runBesa(["pw", "level", ...this.commonFlags("password"), "--", clean, String(clampLevel(level))], { signal });
  }

  async deletePassword(selector: string, all = false, signal?: AbortSignal): Promise<void> {
    const clean = assertPath(selector, "selector");
    const flags = [...this.commonFlags("password"), "--yes"];
    if (all) flags.push("--all");
    await this.runBesa(["pw", "delete", ...flags, "--", clean], { signal });
  }

  async movePasskey(selector: string, group: string, signal?: AbortSignal): Promise<void> {
    const cleanSel = assertPasskeySelector(selector);
    const cleanGroup = normalizePath(group);
    if (cleanGroup && !isValidEntryPath(cleanGroup)) throw new CliError("Invalid passkey group", 400, "invalid_input");
    await this.runBesa(["pk", "mv", ...this.commonFlags("passkey"), "--", cleanSel, cleanGroup], { signal });
  }

  async setPasskeyLevel(selector: string, level: SecurityLevel, signal?: AbortSignal): Promise<void> {
    const cleanSel = assertPasskeySelector(selector);
    await this.runBesa(["pk", "level", ...this.commonFlags("passkey"), "--", cleanSel, String(clampLevel(level))], { signal });
  }

  async deletePasskey(selector: string, signal?: AbortSignal): Promise<void> {
    const cleanSel = assertPasskeySelector(selector);
    await this.runBesa(["pk", "delete", ...this.commonFlags("passkey"), "--yes", "--", cleanSel], { signal });
  }

  async exportPasskey(id: string, signal?: AbortSignal): Promise<string> {
    const cleanId = assertPasskeySelector(id, "passkey ID");
    const res = await this.runBesa(["pk", "export", ...this.commonFlags("passkey"), "--", cleanId], { signal });
    return res.stdout;
  }

  async importPasskey(jsonPayload: string, level: SecurityLevel, signal?: AbortSignal): Promise<void> {
    if (!jsonPayload.trim()) throw new CliError("Passkey JSON payload is required", 400, "invalid_input");
    await this.runBesa(
      ["pk", "import", ...this.commonFlags("passkey"), "--level", String(clampLevel(level)), "--input", "-"],
      { stdin: jsonPayload, signal },
    );
  }

  async addRecipient(
    kind: VaultKind,
    input: { label: string; role: RecipientRole; recipient: string },
    signal?: AbortSignal,
  ): Promise<void> {
    const sub = kind === "passkey" ? "pk" : "pw";
    const rec = assertRecipientKey(input.recipient);
    const cleanLabel = input.label.trim() ? assertNonFlagText(input.label, "recipient label") : "";
    const flags = [...this.commonFlags(kind), "--role", input.role];
    if (cleanLabel) flags.push("--label", cleanLabel);
    await this.runBesa([sub, "recipients", ...flags, "add", "--", rec], { signal });
  }

  async removeRecipient(kind: VaultKind, selector: string, signal?: AbortSignal): Promise<void> {
    const sub = kind === "passkey" ? "pk" : "pw";
    const clean = assertNonFlagText(selector, "recipient selector", true);
    await this.runBesa([sub, "recipients", ...this.commonFlags(kind), "remove", "--", clean], { signal });
  }

  async syncVaults(opts: { dryRun?: boolean; pullOnly?: boolean }, signal?: AbortSignal): Promise<SyncStatus> {
    const args = ["sync"];
    if (this.syncDir) args.push("--dir", this.syncDir);
    if (opts.dryRun) args.push("--dry-run");
    if (opts.pullOnly) args.push("--pull-only");
    if (this.noMlock) args.push("--mlock=false");
    const res = await this.runBesa(args, { signal, allowFail: true });
    const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || "Sync completed.";
    this.lastSync = {
      last_at: nowIso(),
      ok: res.exitCode === 0,
      dry_run: Boolean(opts.dryRun),
      output: combined,
    };
    return structuredClone(this.lastSync);
  }

  async tpmSelftest(signal?: AbortSignal): Promise<TpmHealth> {
    const res = await this.runBesa(["tpm-selftest"], { signal, allowFail: true });
    const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || "TPM selftest finished.";
    this.lastTpm = {
      ok: res.exitCode === 0,
      checked_at: nowIso(),
      output: combined,
    };
    return structuredClone(this.lastTpm);
  }

  async backupVault(kind: VaultKind, outputPath: string, signal?: AbortSignal): Promise<string> {
    const sub = kind === "passkey" ? "pk" : "pw";
    const target = resolveBackupPath(outputPath);
    const res = await this.runBesa([sub, "backup", ...this.commonFlags(kind), "--output", target], { signal });
    return [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || `Backup written to ${target}`;
  }
}
