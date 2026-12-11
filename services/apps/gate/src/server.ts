import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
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
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import { FixtureIdBackend, KanidmCliBackend, type IdBackend } from "./backend";
import { ID_ADMINS_ONLY, ID_SIGN_IN_REQUIRED, type CredentialMinimum, type IdSnapshot } from "./types";
import {
  renderAppsPortalPage,
  renderGroupDetailPage,
  renderGroupsPage,
  renderMessagePage,
  renderOAuth2DetailPage,
  renderOAuth2ListPage,
  renderPeoplePage,
  renderPersonDetailPage,
  renderServiceAccountsPage,
  renderSystemPage,
  type ViewContext,
} from "./views";

export interface IdAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: IdBackend;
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

async function readForm(req: Request): Promise<Record<string, string>> {
  const text = await readBoundedText(req, 65_536);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v.trim();
  return out;
}

function splitList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const PORTAL_CACHE_TTL_MS = 5_000;

export function createIdApp(deps: IdAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("id-ui");
  let portalCache: { snap: IdSnapshot; expiresAt: number } | null = null;

  async function getNonAdminPortalSnapshot(signal?: AbortSignal): Promise<IdSnapshot> {
    const now = Date.now();
    if (portalCache && portalCache.expiresAt > now) {
      return portalCache.snap;
    }
    const snap = deps.backend.portalSnapshot
      ? await deps.backend.portalSnapshot(signal)
      : await deps.backend.snapshot(signal);
    portalCache = { snap, expiresAt: now + PORTAL_CACHE_TTL_MS };
    return snap;
  }

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "gate_admin") || isAdmin(identity, "id_admin") || identity.roles.has("idm_admins");
      const signedIn = Boolean(identity.user);
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("msg") ?? "";
      const csrfState = signedIn ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };

      const ctx: ViewContext = {
        assets: deps.assets,
        identity,
        csrfToken: csrfState.token,
        isAdmin: admin,
        here: url.pathname + url.search,
        flash,
      };

      const logAudit = (action: string, extra: Record<string, unknown> = {}) => {
        audit({ site: "gate", service: "gate", user: identity.user ?? "anon", action, ...extra });
      };

      if (!signedIn) {
        return htmlReply(renderMessagePage(ctx, "sign in", ID_SIGN_IN_REQUIRED), 403);
      }

      const path = url.pathname;

      if (req.method === "GET") {
        if (path === "/") {
          const snap = admin
            ? await deps.backend.snapshot(req.signal)
            : await getNonAdminPortalSnapshot(req.signal);
          return htmlReply(renderAppsPortalPage(ctx, snap), 200, csrfState.setCookie);
        }

        if (!admin) {
          return htmlReply(renderMessagePage(ctx, "forbidden", ID_ADMINS_ONLY), 403, csrfState.setCookie);
        }

        if (path === "/api/snapshot") {
          return jsonResponse(await deps.backend.snapshot(req.signal));
        }

        if (path === "/people") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderPeoplePage(ctx, snap, url.searchParams.get("q") ?? ""), 200, csrfState.setCookie);
        }

        const personMatch = /^\/people\/([^/]+)$/.exec(path);
        if (personMatch) {
          const name = safeDecodeSegment(personMatch[1]!);
          const snap = await deps.backend.snapshot(req.signal);
          const person = snap.persons.find((p) => p.name.toLowerCase() === name.toLowerCase());
          if (!person) return htmlReply(renderMessagePage(ctx, "not found", `Person "${name}" not found.`), 404);
          return htmlReply(renderPersonDetailPage(ctx, snap, person), 200, csrfState.setCookie);
        }

        if (path === "/groups") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(
            renderGroupsPage(ctx, snap, url.searchParams.get("cat") || "all", url.searchParams.get("q") ?? ""),
            200,
            csrfState.setCookie,
          );
        }

        const groupMatch = /^\/groups\/([^/]+)$/.exec(path);
        if (groupMatch) {
          const name = safeDecodeSegment(groupMatch[1]!);
          const snap = await deps.backend.snapshot(req.signal);
          const group = snap.groups.find((g) => g.name.toLowerCase() === name.toLowerCase());
          if (!group) return htmlReply(renderMessagePage(ctx, "not found", `Group "${name}" not found.`), 404);
          return htmlReply(renderGroupDetailPage(ctx, snap, group), 200, csrfState.setCookie);
        }

        if (path === "/clients") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderOAuth2ListPage(ctx, snap), 200, csrfState.setCookie);
        }

        const oaMatch = /^\/clients\/([^/]+)$/.exec(path);
        if (oaMatch) {
          const name = safeDecodeSegment(oaMatch[1]!);
          const snap = await deps.backend.snapshot(req.signal);
          const client = snap.oauth2_clients.find((c) => c.name.toLowerCase() === name.toLowerCase());
          if (!client) return htmlReply(renderMessagePage(ctx, "not found", `OAuth2 client "${name}" not found.`), 404);
          return htmlReply(renderOAuth2DetailPage(ctx, snap, client), 200, csrfState.setCookie);
        }

        if (path === "/service-accounts") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderServiceAccountsPage(ctx, snap), 200, csrfState.setCookie);
        }

        if (path === "/system") {
          const snap = await deps.backend.snapshot(req.signal);
          return htmlReply(renderSystemPage(ctx, snap), 200, csrfState.setCookie);
        }

        return htmlReply(renderMessagePage(ctx, "not found", "Page not found."), 404, csrfState.setCookie);
      }

      if (req.method === "POST") {
        if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", ID_ADMINS_ONLY), 403);
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Cross-origin POST rejected."), 403);
        }
        const form = await readForm(req);
        if (!csrf.verify(req, identity.user, form.csrf ?? "", secure)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Invalid or missing CSRF token."), 403);
        }
        portalCache = null;

        try {
          if (path === "/people/create") {
            await deps.backend.createPerson(form.name ?? "", form.display_name ?? "", form.mail, req.signal);
            logAudit("person.create", { name: form.name });
            return redirectTo(`/people/${encodeURIComponent((form.name ?? "").toLowerCase())}`, `Created person ${form.name}`);
          }

          const pAct = /^\/people\/([^/]+)\/(.+)$/.exec(path);
          if (pAct) {
            const name = safeDecodeSegment(pAct[1]!);
            const act = pAct[2]!;
            const enc = encodeURIComponent(name);

            if (act === "update") {
              const mail = (form.mail ?? "").split(",").map((s) => s.trim()).filter(Boolean);
              await deps.backend.updatePerson(
                name,
                { displayName: form.display_name, legalName: form.legal_name, mail },
                req.signal,
              );
              logAudit("person.update", { name });
              return redirectTo(`/people/${enc}`, "Updated profile attributes");
            }
            if (act === "reset-token") {
              const link = await deps.backend.createResetToken(name, Number(form.ttl || 86_400), req.signal);
              logAudit("person.reset_token", { name, ttl: link.ttl_seconds });
              const snap = await deps.backend.snapshot(req.signal);
              const person = snap.persons.find((p) => p.name.toLowerCase() === name.toLowerCase());
              if (!person) return redirectTo("/people", "Reset link generated");
              return htmlReply(renderPersonDetailPage(ctx, snap, person, link), 200, csrfState.setCookie);
            }
            if (act === "expiry") {
              await deps.backend.setPersonExpiry(name, form.expiry || "now", req.signal);
              logAudit("person.expiry", { name, expiry: form.expiry });
              return redirectTo(`/people/${enc}`, form.expiry === "never" ? "Unlocked account" : "Locked account");
            }
            if (act === "softlock-reset") {
              await deps.backend.resetSoftlock(name, req.signal);
              logAudit("person.softlock_reset", { name });
              return redirectTo(`/people/${enc}`, "Reset credential softlock");
            }
            if (act === "group-add") {
              await deps.backend.addGroupMembers(form.group ?? "", [name], req.signal);
              logAudit("group.member.add", { group: form.group, member: name });
              return redirectTo(`/people/${enc}`, `Added to ${form.group}`);
            }
            if (act === "ssh/add") {
              await deps.backend.addPersonSshKey(name, form.tag ?? "", form.pubkey ?? "", req.signal);
              logAudit("person.ssh.add", { name, tag: form.tag });
              return redirectTo(`/people/${enc}`, `Added SSH key ${form.tag}`);
            }
            if (act === "ssh/delete") {
              await deps.backend.deletePersonSshKey(name, form.tag ?? "", req.signal);
              logAudit("person.ssh.delete", { name, tag: form.tag });
              return redirectTo(`/people/${enc}`, `Removed SSH key ${form.tag}`);
            }
            if (act === "sessions/destroy") {
              await deps.backend.destroyPersonSession(name, form.session_id ?? "", req.signal);
              logAudit("person.session.destroy", { name, session_id: form.session_id });
              return redirectTo(`/people/${enc}`, "Revoked session");
            }
            if (act === "delete") {
              await deps.backend.deletePerson(name, req.signal);
              logAudit("person.delete", { name });
              return redirectTo("/people", `Deleted person ${name}`);
            }
          }

          if (path === "/groups/create") {
            await deps.backend.createGroup(form.name ?? "", form.description ?? "", req.signal);
            logAudit("group.create", { name: form.name });
            return redirectTo(`/groups/${encodeURIComponent((form.name ?? "").toLowerCase())}`, `Created group ${form.name}`);
          }

          const gAct = /^\/groups\/([^/]+)\/(.+)$/.exec(path);
          if (gAct) {
            const group = safeDecodeSegment(gAct[1]!);
            const act = gAct[2]!;
            const back = safeRedirectPath(form.back, `/groups/${encodeURIComponent(group)}`);
            if (act === "members/add") {
              await deps.backend.addGroupMembers(group, [form.member ?? ""], req.signal);
              logAudit("group.member.add", { group, member: form.member });
              return redirectTo(back, `Added ${form.member}`);
            }
            if (act === "members/remove") {
              await deps.backend.removeGroupMembers(group, [form.member ?? ""], req.signal);
              logAudit("group.member.remove", { group, member: form.member });
              return redirectTo(back, `Removed ${form.member}`);
            }
            if (act === "policy") {
              const raw = form.credential_type_minimum ?? "passkey";
              const min: CredentialMinimum =
                raw === "any" || raw === "mfa" || raw === "attested_passkey" ? raw : "passkey";
              await deps.backend.setGroupCredentialPolicy(group, min, req.signal);
              logAudit("group.policy", { group, min });
              return redirectTo(back, `Set minimum credential to ${min}`);
            }
            if (act === "description") {
              await deps.backend.setGroupDescription(group, form.description ?? "", req.signal);
              logAudit("group.description", { group });
              return redirectTo(back, "Updated group description");
            }
            if (act === "delete") {
              await deps.backend.deleteGroup(group, req.signal);
              logAudit("group.delete", { group });
              return redirectTo("/groups", `Deleted group ${group}`);
            }
          }

          if (path === "/clients/create") {
            await deps.backend.createOAuth2Client(form.name ?? "", form.display_name ?? "", form.origin ?? "", req.signal);
            logAudit("oauth2.create", { name: form.name });
            return redirectTo(`/clients/${encodeURIComponent((form.name ?? "").toLowerCase())}`, `Created OAuth2 client ${form.name}`);
          }

          const oaAct = /^\/clients\/([^/]+)\/(.+)$/.exec(path);
          if (oaAct) {
            const clientName = safeDecodeSegment(oaAct[1]!);
            const act = oaAct[2]!;
            const enc = encodeURIComponent(clientName);

            if (act === "scope-map") {
              await deps.backend.updateOAuth2ScopeMap(clientName, form.group ?? "", splitList(form.scopes), req.signal);
              logAudit("oauth2.scope_map.set", { client: clientName, group: form.group });
              return redirectTo(`/clients/${enc}`, `Updated scope map for ${form.group}`);
            }
            if (act === "scope-map/delete") {
              await deps.backend.deleteOAuth2ScopeMap(clientName, form.group ?? "", req.signal);
              logAudit("oauth2.scope_map.delete", { client: clientName, group: form.group });
              return redirectTo(`/clients/${enc}`, `Removed scope map for ${form.group}`);
            }
            if (act === "claim-map") {
              await deps.backend.updateOAuth2ClaimMap(
                clientName,
                form.claim ?? "",
                form.group ?? "",
                splitList(form.values),
                req.signal,
              );
              logAudit("oauth2.claim_map.set", { client: clientName, claim: form.claim, group: form.group });
              return redirectTo(`/clients/${enc}`, `Updated claim map ${form.claim}`);
            }
            if (act === "claim-map/delete") {
              await deps.backend.deleteOAuth2ClaimMap(clientName, form.claim ?? "", form.group ?? "", req.signal);
              logAudit("oauth2.claim_map.delete", { client: clientName, claim: form.claim, group: form.group });
              return redirectTo(`/clients/${enc}`, `Removed claim map ${form.claim}`);
            }
            if (act === "pkce") {
              await deps.backend.setOAuth2Pkce(clientName, form.enabled === "1", req.signal);
              logAudit("oauth2.pkce", { client: clientName, enabled: form.enabled === "1" });
              return redirectTo(`/clients/${enc}`, form.enabled === "1" ? "Enabled PKCE" : "Disabled PKCE");
            }
            if (act === "short-username") {
              await deps.backend.setOAuth2ShortUsername(clientName, form.prefer === "1", req.signal);
              logAudit("oauth2.short_username", { client: clientName, prefer: form.prefer === "1" });
              return redirectTo(`/clients/${enc}`, "Updated username format");
            }
            if (act === "reset-secret") {
              const issued = await deps.backend.resetOAuth2Secret(clientName, req.signal);
              logAudit("oauth2.secret.reset", { client: clientName });
              const snap = await deps.backend.snapshot(req.signal);
              const client = snap.oauth2_clients.find((c) => c.name.toLowerCase() === clientName.toLowerCase());
              if (!client) return redirectTo("/clients", "Reset client secret");
              return htmlReply(renderOAuth2DetailPage(ctx, snap, client, issued), 200, csrfState.setCookie);
            }
            if (act === "rotate-keys") {
              await deps.backend.rotateOAuth2Keys(clientName, req.signal);
              logAudit("oauth2.keys.rotate", { client: clientName });
              return redirectTo(`/clients/${enc}`, "Rotated OAuth2 signing keys");
            }
            if (act === "delete") {
              await deps.backend.deleteOAuth2Client(clientName, req.signal);
              logAudit("oauth2.delete", { client: clientName });
              return redirectTo("/clients", `Deleted OAuth2 client ${clientName}`);
            }
          }

          if (path === "/service-accounts/create") {
            await deps.backend.createServiceAccount(
              form.name ?? "",
              form.display_name ?? "",
              form.managed_by || "idm_admins",
              req.signal,
            );
            logAudit("service_account.create", { name: form.name });
            return redirectTo("/service-accounts", `Created service account ${form.name}`);
          }

          const saAct = /^\/service-accounts\/([^/]+)\/(.+)$/.exec(path);
          if (saAct) {
            const saName = safeDecodeSegment(saAct[1]!);
            const act = saAct[2]!;
            if (act === "tokens/generate") {
              const issued = await deps.backend.generateApiToken(
                saName,
                form.label ?? "",
                form.read_write === "1",
                form.expiry,
                req.signal,
              );
              logAudit("service_account.token.generate", { account: saName, label: issued.label, read_write: issued.read_write });
              const snap = await deps.backend.snapshot(req.signal);
              return htmlReply(renderServiceAccountsPage(ctx, snap, issued), 200, csrfState.setCookie);
            }
            if (act === "tokens/destroy") {
              await deps.backend.destroyApiToken(saName, form.token_id ?? "", req.signal);
              logAudit("service_account.token.destroy", { account: saName, token_id: form.token_id });
              return redirectTo("/service-accounts", "Revoked API token");
            }
            if (act === "delete") {
              await deps.backend.deleteServiceAccount(saName, req.signal);
              logAudit("service_account.delete", { account: saName });
              return redirectTo("/service-accounts", `Deleted service account ${saName}`);
            }
          }

          if (path === "/system/domain/displayname") {
            await deps.backend.setDomainDisplayName(form.display_name ?? "", req.signal);
            logAudit("domain.displayname", { display_name: form.display_name });
            return redirectTo("/system", "Updated domain display name");
          }

          if (path === "/system/recycle-bin/revive") {
            await deps.backend.reviveRecycled(form.name ?? "", req.signal);
            logAudit("recycle_bin.revive", { name: form.name });
            return redirectTo("/system", `Revived ${form.name}`);
          }

          return htmlReply(renderMessagePage(ctx, "not found", "Unknown action."), 404);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const back = path.startsWith("/people")
            ? "/people"
            : path.startsWith("/groups")
              ? "/groups"
              : path.startsWith("/clients")
                ? "/clients"
                : path.startsWith("/service-accounts")
                  ? "/service-accounts"
                  : path.startsWith("/system")
                    ? "/system"
                    : "/";
          return redirectTo(back, `Error: ${msg}`);
        }
      }

      return htmlReply(renderMessagePage(ctx, "method not allowed", "Method not allowed."), 405);
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
  const config = loadBaseConfig("id", DEFAULT_PORT, fixturesDir);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: IdBackend =
    config.mode === "live" ? new KanidmCliBackend() : new FixtureIdBackend(config.fixturesDir);
  const origin = process.env.KANIDM_PUBLIC_ORIGIN || undefined;
  const handler = createIdApp({ config, assets, backend, origin });
  serveWebApp(config, handler);
}
