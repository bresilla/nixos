export type SecurityLevel = 0 | 1 | 2 | 3;
export type VaultKind = "password" | "passkey";
export type RecipientRole = "tpm-l0" | "tpm-l1" | "yubikey" | "recovery";

export interface PasswordEntry {
  name: string;
  username?: string;
  url?: string;
  attributes?: Record<string, string>;
  content_type?: string;
  level: SecurityLevel;
  created_at: string;
  updated_at: string;
}

export interface RevealedPassword {
  name: string;
  secret_line: string;
  raw_document: string;
  fields: Array<{ key: string; value: string }>;
  notes: string;
  username: string;
  url: string;
  level: SecurityLevel;
}

export interface PasskeyEntry {
  id: string;
  group?: string;
  rp_id: string;
  rp_name?: string;
  user_id?: string;
  user_name?: string;
  user_display?: string;
  level: SecurityLevel;
  sign_count: number;
  created_at: string;
}

export interface RecipientEntry {
  label: string;
  role: RecipientRole | string;
  recipient: string;
  pcrs?: number[];
  added_at: string;
}

export interface TpmHealth {
  ok: boolean;
  checked_at: string | null;
  output: string;
}

export interface SyncStatus {
  last_at: string | null;
  ok: boolean;
  dry_run: boolean;
  output: string;
}

export interface VaultMeta {
  domain: string;
  version: string;
  password_vault: string;
  passkey_vault: string;
  broker_socket: string;
  tpm: TpmHealth;
  sync: SyncStatus;
}

export interface VaultSnapshot {
  meta: VaultMeta;
  passwords: PasswordEntry[];
  passkeys: PasskeyEntry[];
  password_recipients: RecipientEntry[];
  passkey_recipients: RecipientEntry[];
}

export const VAULT_USERS_ONLY = "Sign in with an authorized vault account on id.bresilla.com.";
export const VAULT_ADMINS_ONLY = "This action requires vault_admin access.";

export const LEVEL_INFO: Record<
  SecurityLevel,
  { short: string; label: string; gate: string; state: "none" | "ok" | "warn" | "fail" }
> = {
  0: { short: "L0", label: "L0 · TPM", gate: "TPM L0 (instant unlock) + YubiKey PQ age", state: "none" },
  1: { short: "L1", label: "L1 · TPM+PAM", gate: "PolicySigned TPM + PAM/Polkit (gaze / fingerprint)", state: "ok" },
  2: { short: "L2", label: "L2 · Phrase", gate: "Per-entry passphrase + PAM (+ YubiKey PQ recovery)", state: "warn" },
  3: { short: "L3", label: "L3 · YubiKey", gate: "YubiKey-only PQ age (physical tap required)", state: "fail" },
};

export function clampLevel(raw: unknown): SecurityLevel {
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3) return n;
  return 0;
}

export function isPostQuantumRecipient(rec: string): boolean {
  const clean = rec.trim().toLowerCase();
  return clean.startsWith("age1pq1") || clean.startsWith("age1tagpq1");
}

export function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/");
}

export function isValidEntryPath(raw: string): boolean {
  const clean = normalizePath(raw);
  if (!clean || clean.length > 240 || clean.startsWith("-")) return false;
  const segs = clean.split("/");
  return segs.every((s) => s.length > 0 && s !== "." && s !== ".." && !s.startsWith("-") && !/[\x00-\x1f\x7f]/.test(s));
}

export function folderOf(path: string): string {
  const clean = normalizePath(path);
  const idx = clean.lastIndexOf("/");
  return idx < 0 ? "" : clean.slice(0, idx);
}

export function leafOf(path: string): string {
  const clean = normalizePath(path);
  const idx = clean.lastIndexOf("/");
  return idx < 0 ? clean : clean.slice(idx + 1);
}

export function passkeyPath(pk: PasskeyEntry): string {
  const acct = pk.user_name || pk.user_display || pk.id.slice(0, 8);
  return pk.group ? `${pk.group}/${pk.rp_id}/${acct}` : `${pk.rp_id}/${acct}`;
}

export function encodePathSegments(path: string): string {
  return normalizePath(path)
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

export function parsePasswordDocument(raw: string): {
  secretLine: string;
  fields: Array<{ key: string; value: string }>;
  notes: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const secretLine = lines[0] ?? "";
  const fields: Array<{ key: string; value: string }> = [];
  const noteLines: string[] = [];
  for (const line of lines.slice(1)) {
    const m = /^([A-Za-z][A-Za-z0-9._-]{0,40}):\s*(.*)$/.exec(line);
    if (m) {
      fields.push({ key: m[1]!, value: m[2]! });
    } else if (line.trim() || noteLines.length) {
      noteLines.push(line);
    }
  }
  while (noteLines.length && !noteLines[noteLines.length - 1]!.trim()) noteLines.pop();
  return { secretLine, fields, notes: noteLines.join("\n") };
}
