import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  CliError,
  DEFAULT_PORT,
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  sanitizeDispositionFilename,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import { BesaCliBackend, FixtureVaultBackend, type VaultBackend } from "./backend";
import {
  clampLevel,
  encodePathSegments,
  normalizePath,
  VAULT_ADMINS_ONLY,
  VAULT_USERS_ONLY,
  type RecipientRole,
  type VaultKind,
} from "./types";
import {
  renderMessagePage,
  renderOpsPage,
  renderPasskeysPage,
  renderPasswordDetailPage,
  renderPasswordsPage,
  renderRecipientsPage,
  type ViewContext,
} from "./views";

export interface VaultAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: VaultBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function htmlReply(body: string, status = 200, setCookie: string | null = null): Response {
  return secureHtmlResponse(body, status, setCookie);
}

function redirectTo(to: string, flash = ""): Response {
  const safeTo = safeRedirectPath(to, "/");
  const sep = safeTo.includes("?") ? "&" : "?";
  const loc = flash ? `${safeTo}${sep}msg=${encodeURIComponent(flash)}` : safeTo;
  return new Response(null, {
    status: 303,
    headers: {
      location: loc,
      "x-frame-options": "DENY",
      "cache-control": "no-store",
    },
  });
}

function safeErrorFlash(err: unknown): string {
  if (err instanceof CliError) {
    if (err.kind === "invalid_input" || err.kind === "not_found" || err.kind === "unauthorized") {
      return `Error: ${err.message.replace(/[\r\n]+/g, " ").slice(0, 140)}`;
    }
    if (err.kind === "unavailable") return "Error: Vault backend unavailable";
    return "Error: Vault operation failed";
  }
  return "Error: Vault operation failed";
}

async function readForm(req: Request): Promise<Record<string, string>> {
  const text = await readBoundedText(req, 131_072);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function decodeSegments(raw: string): string {
  return normalizePath(
    raw
      .split("/")
      .filter(Boolean)
      .map((s) => safeDecodeSegment(s))
      .join("/"),
  );
}

export function createVaultApp(deps: VaultAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("vault-ui");

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "vault_admin") || identity.roles.has("vault_admins");
      const authorized = Boolean(identity.user && (admin || identity.roles.has("vault_users")));
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("msg") ?? "";
      const csrfState = authorized ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };

      const ctx: ViewContext = {
        assets: deps.assets,
        identity,
        csrfToken: csrfState.token,
        isAdmin: admin,
        here: url.pathname + url.search,
        flash,
      };

      const logAudit = (action: string, extra: Record<string, unknown> = {}) => {
        audit({ site: "vault", service: "besa", user: identity.user ?? "anon", action, ...extra });
      };

      if (!authorized) {
        return htmlReply(renderMessagePage(ctx, "sign in", VAULT_USERS_ONLY), 403);
      }

      const path = url.pathname;

      if (req.method === "GET") {
        if (path === "/api/snapshot") {
          const snap = await deps.backend.snapshot(req.signal);
          return jsonResponse(snap);
        }

        if (path === "/") {
          const snap = await deps.backend.snapshot(req.signal);
          const folder = url.searchParams.get("folder") ?? "";
          const q = url.searchParams.get("q") ?? "";
          const level = url.searchParams.get("level") ?? "";
          const depth = url.searchParams.get("depth") === "direct" ? "direct" : "all";
          return htmlReply(renderPasswordsPage(ctx, snap, { folder, q, level, depth }), 200, csrfState.setCookie);
        }

        const pwDetail = /^\/passwords\/(.+)$/.exec(path);
        if (pwDetail) {
          const name = decodeSegments(pwDetail[1]!);
          const snap = await deps.backend.snapshot(req.signal);
          const entry = snap.passwords.find((p) => p.name === name);
          if (!entry) return htmlReply(renderMessagePage(ctx, "not found", `Secret "${name}" not found.`), 404, csrfState.setCookie);
          return htmlReply(renderPasswordDetailPage(ctx, entry, null), 200, csrfState.setCookie);
        }

        if (path === "/passkeys") {
          const snap = await deps.backend.snapshot(req.signal);
          const group = url.searchParams.get("group") ?? "";
          const q = url.searchParams.get("q") ?? "";
          const level = url.searchParams.get("level") ?? "";
          return htmlReply(renderPasskeysPage(ctx, snap, { group, q, level }), 200, csrfState.setCookie);
        }

        if (path === "/recipients") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderRecipientsPage(ctx, snap), 200, csrfState.setCookie);
        }

        if (path === "/ops") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderOpsPage(ctx, snap), 200, csrfState.setCookie);
        }

        return htmlReply(renderMessagePage(ctx, "not found", "Page not found."), 404, csrfState.setCookie);
      }

      if (req.method === "POST") {
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Cross-origin POST rejected."), 403);
        }
        const form = await readForm(req);
        if (!csrf.verify(req, identity.user, form.csrf ?? "", secure)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Invalid or missing CSRF token."), 403);
        }

        try {
          const pwReveal = /^\/passwords\/(.+)\/reveal$/.exec(path);
          if (pwReveal) {
            const name = decodeSegments(pwReveal[1]!);
            const snap = await deps.backend.snapshot(req.signal);
            const entry = snap.passwords.find((p) => p.name === name);
            if (!entry) return htmlReply(renderMessagePage(ctx, "not found", `Secret "${name}" not found.`), 404);
            const revealed = await deps.backend.revealPassword(name, { recover: form.recover === "1" }, req.signal);
            logAudit("password.reveal", { path: name, level: entry.level });
            return htmlReply(renderPasswordDetailPage(ctx, entry, revealed), 200, csrfState.setCookie);
          }

          if (path === "/passwords/add") {
            const replace = form.replace === "1";
            if (replace && !admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const name = normalizePath(form.name ?? "");
            const level = clampLevel(form.level);
            await deps.backend.savePassword(
              {
                name,
                document: form.document ?? "",
                username: form.username?.trim(),
                url: form.url?.trim(),
                level,
                replace,
              },
              req.signal,
            );
            logAudit("password.save", { path: name, level, replace });
            return redirectTo(`/passwords/${encodePathSegments(name)}`, `Saved ${name}`);
          }

          if (path === "/passwords/generate") {
            const replace = form.replace === "1";
            if (replace && !admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const name = normalizePath(form.name ?? "");
            const level = clampLevel(form.level);
            const length = Number(form.length || 28);
            await deps.backend.generatePassword(
              {
                name,
                length,
                noSymbols: form.no_symbols === "1",
                username: form.username?.trim(),
                url: form.url?.trim(),
                level,
                replace,
              },
              req.signal,
            );
            logAudit("password.generate", { path: name, level, length });
            return redirectTo(`/passwords/${encodePathSegments(name)}`, `Generated secret ${name}`);
          }

          if (path === "/passwords/move") {
            const replace = form.replace === "1";
            if (replace && !admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const src = normalizePath(form.src ?? "");
            const dst = normalizePath(form.dst ?? "");
            await deps.backend.movePassword(src, dst, replace, req.signal);
            logAudit("password.move", { src, dst });
            return redirectTo(`/passwords/${encodePathSegments(dst)}`, `Moved ${src} → ${dst}`);
          }

          if (path === "/passwords/copy") {
            const replace = form.replace === "1";
            if (replace && !admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const src = normalizePath(form.src ?? "");
            const dst = normalizePath(form.dst ?? "");
            await deps.backend.copyPassword(src, dst, replace, req.signal);
            logAudit("password.copy", { src, dst });
            return redirectTo(`/passwords/${encodePathSegments(dst)}`, `Copied ${src} → ${dst}`);
          }

          if (path === "/passwords/level") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const selector = normalizePath(form.selector ?? "");
            const level = clampLevel(form.level);
            await deps.backend.setPasswordLevel(selector, level, req.signal);
            logAudit("password.level", { selector, level });
            return redirectTo(`/passwords/${encodePathSegments(selector)}`, `Updated security level to L${level}`);
          }

          if (path === "/passwords/delete") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const selector = normalizePath(form.selector ?? "");
            await deps.backend.deletePassword(selector, form.all === "1", req.signal);
            logAudit("password.delete", { selector });
            return redirectTo("/", `Deleted ${selector}`);
          }

          const pkExport = /^\/passkeys\/([^/]+)\/export$/.exec(path);
          if (pkExport) {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const id = safeDecodeSegment(pkExport[1]!);
            const payload = await deps.backend.exportPasskey(id, req.signal);
            logAudit("passkey.export", { id });
            const filename = sanitizeDispositionFilename(`passkey-${id.slice(0, 12)}.json`, "passkey.json");
            return new Response(payload, {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
                "content-disposition": `attachment; filename="${filename}"`,
                "x-frame-options": "DENY",
                "x-content-type-options": "nosniff",
                "cache-control": "no-store",
              },
            });
          }

          if (path === "/passkeys/move") {
            const selector = (form.selector ?? "").trim();
            const group = normalizePath(form.group ?? "");
            await deps.backend.movePasskey(selector, group, req.signal);
            logAudit("passkey.move", { selector, group });
            return redirectTo("/passkeys", group ? `Moved passkey to ${group}` : "Cleared passkey group");
          }

          if (path === "/passkeys/level") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const selector = (form.selector ?? "").trim();
            const level = clampLevel(form.level);
            await deps.backend.setPasskeyLevel(selector, level, req.signal);
            logAudit("passkey.level", { selector, level });
            return redirectTo("/passkeys", `Updated passkey level to L${level}`);
          }

          if (path === "/passkeys/import") {
            const level = clampLevel(form.level);
            await deps.backend.importPasskey(form.payload ?? "", level, req.signal);
            logAudit("passkey.import", { level });
            return redirectTo("/passkeys", "Imported passkey");
          }

          if (path === "/passkeys/delete") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const selector = (form.selector ?? "").trim();
            await deps.backend.deletePasskey(selector, req.signal);
            logAudit("passkey.delete", { selector });
            return redirectTo("/passkeys", "Deleted passkey");
          }

          if (path === "/recipients/add") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const kind: VaultKind = form.kind === "passkey" ? "passkey" : "password";
            const rawRole = form.role?.trim() ?? "yubikey";
            const role: RecipientRole =
              rawRole === "recovery" || rawRole === "tpm-l0" || rawRole === "tpm-l1" ? rawRole : "yubikey";
            await deps.backend.addRecipient(
              kind,
              { label: form.label?.trim() ?? "", role, recipient: form.recipient?.trim() ?? "" },
              req.signal,
            );
            logAudit("recipient.add", { kind, role, label: form.label?.trim() });
            return redirectTo("/recipients", `Added ${role} recipient to ${kind} vault`);
          }

          if (path === "/recipients/remove") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const kind: VaultKind = form.kind === "passkey" ? "passkey" : "password";
            const selector = (form.selector ?? "").trim();
            await deps.backend.removeRecipient(kind, selector, req.signal);
            logAudit("recipient.remove", { kind, selector });
            return redirectTo("/recipients", `Removed recipient ${selector}`);
          }

          if (path === "/ops/sync") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const mode = form.mode ?? "full";
            const st = await deps.backend.syncVaults(
              { dryRun: mode === "dry-run", pullOnly: mode === "pull-only" },
              req.signal,
            );
            logAudit("vault.sync", { mode, ok: st.ok });
            return redirectTo("/ops", st.ok ? `Sync (${mode}) finished` : "Sync failed (check sync status)");
          }

          if (path === "/ops/tpm-selftest") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const tpm = await deps.backend.tpmSelftest(req.signal);
            logAudit("vault.tpm_selftest", { ok: tpm.ok });
            return redirectTo("/ops", tpm.ok ? "TPM 2.0 selftest passed" : "TPM 2.0 selftest failed");
          }

          if (path === "/ops/backup") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", VAULT_ADMINS_ONLY), 403);
            const kind: VaultKind = form.kind === "passkey" ? "passkey" : "password";
            const msg = await deps.backend.backupVault(kind, form.output ?? "", req.signal);
            logAudit("vault.backup", { kind });
            return redirectTo("/ops", msg);
          }

          return htmlReply(renderMessagePage(ctx, "not found", "Unknown action."), 404);
        } catch (err) {
          const back = path.startsWith("/passkeys")
            ? "/passkeys"
            : path.startsWith("/recipients")
              ? "/recipients"
              : path.startsWith("/ops")
                ? "/ops"
                : "/";
          return redirectTo(back, safeErrorFlash(err));
        }
      }

      return htmlReply(renderMessagePage(ctx, "method not allowed", "Method not allowed."), 405);
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
  const config = loadBaseConfig("vault", DEFAULT_PORT, fixturesDir);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: VaultBackend =
    config.mode === "live" ? new BesaCliBackend() : new FixtureVaultBackend(config.fixturesDir);
  const origin = process.env.VAULT_ORIGIN || (process.env.VAULT_DOMAIN ? `https://${process.env.VAULT_DOMAIN}` : undefined);
  const handler = createVaultApp({ config, assets, backend, origin });
  serveWebApp(config, handler);
}
