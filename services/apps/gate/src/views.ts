import ID_CSS from "./id.css" with { type: "text" };
import { dot, escapeHtml, pill, renderPage, safeHttpUrl, type Identity, type NavLink, type SiteUiAssets } from "../../../lib";
import {
  groupCategory,
  userRoleForApp,
  type CredentialMinimum,
  type IdGroup,
  type IdPerson,
  type IdSnapshot,
  type IssuedApiToken,
  type IssuedClientSecret,
  type IssuedResetLink,
  type OAuth2Client,
} from "./types";


export interface ViewContext {
  assets: SiteUiAssets;
  identity: Identity;
  csrfToken: string;
  isAdmin: boolean;
  here: string;
  flash?: string;
}

type IconName =
  | "apps"
  | "user"
  | "users"
  | "shield"
  | "key"
  | "bot"
  | "globe"
  | "plus"
  | "copy"
  | "trash"
  | "lock"
  | "unlock"
  | "refresh"
  | "search"
  | "external"
  | "x";

const ICONS: Record<IconName, string> = {
  apps: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  bot: '<rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/>',
  globe: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
};

function ico(name: IconName): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
}

const CLIENT_SCRIPT = `
document.addEventListener("click", (ev) => {
  const openBtn = ev.target.closest("[data-open-drawer]");
  if (openBtn) {
    const id = openBtn.getAttribute("data-open-drawer");
    document.querySelectorAll(".id-drawer").forEach((el) => {
      if (el.id === id) el.hidden = !el.hidden;
      else el.hidden = true;
    });
    const target = document.getElementById(id);
    if (target && !target.hidden) {
      const inp = target.querySelector("input:not([type=hidden]), select");
      if (inp) inp.focus();
    }
    return;
  }
  const closeBtn = ev.target.closest("[data-close-drawer]");
  if (closeBtn) {
    const target = document.getElementById(closeBtn.getAttribute("data-close-drawer"));
    if (target) target.hidden = true;
    return;
  }
  const copyBtn = ev.target.closest("[data-copy-text]");
  if (copyBtn) {
    const txt = copyBtn.getAttribute("data-copy-text") || "";
    navigator.clipboard?.writeText(txt).then(() => {
      const span = copyBtn.querySelector("span");
      const orig = span ? span.textContent : "";
      if (span) span.textContent = "Copied";
      setTimeout(() => { if (span) span.textContent = orig; }, 1400);
    });
  }
});
`;

function csrfInput(token: string): string {
  return `<input type="hidden" name="csrf" value="${escapeHtml(token)}">`;
}

function navLinks(isAdmin: boolean): readonly NavLink[] {
  if (!isAdmin) return [["apps", "/", "Apps"]];
  return [
    ["apps", "/", "Apps"],
    ["people", "/people", "People"],
    ["groups", "/groups", "Groups"],
    ["clients", "/clients", "OAuth2"],
    ["service-accounts", "/service-accounts", "Service Accounts"],
    ["system", "/system", "System"],
  ];
}

function layout(ctx: ViewContext, title: string, active: string, body: string): string {
  return renderPage(ctx.assets, {
    site: "gate",
    title,
    body,
    links: navLinks(ctx.isAdmin),
    active,
    user: ctx.identity.user,
    here: ctx.here,
    flash: ctx.flash,
    extraCss: ID_CSS,
    extraScript: CLIENT_SCRIPT,
    authPrefix: "/_/auth",
  });
}

function credPill(cred: IdPerson["credential_type"]): string {
  switch (cred) {
    case "attested_passkey":
      return pill("ok", "Attested Passkey");
    case "passkey":
      return pill("ok", "Passkey");
    case "mfa":
      return pill("warn", "MFA");
    case "password":
      return pill("warn", "Password");
    default:
      return pill("fail", "Unenrolled");
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/* Signed-in SSO Applications Launcher (/) with personal identity strip. */
export function renderAppsPortalPage(ctx: ViewContext, snap: IdSnapshot): string {
  const e = escapeHtml;
  const me = snap.persons.find((p) => p.name.toLowerCase() === (ctx.identity.user ?? "").toLowerCase()) ?? null;

  const myCard = me
    ? `<div class="id-self-card">` +
      `<div class="id-self-main">` +
      `<span class="id-avatar">${e((me.display_name || me.name).slice(0, 1).toUpperCase())}</span>` +
      `<div class="id-self-meta">` +
      `<div class="id-self-name"><span>${e(me.display_name)}</span>${credPill(me.credential_type)}${ctx.isAdmin ? pill("none", "gate_admin") : ""}</div>` +
      `<div class="id-self-sub"><span class="id-mono">${e(me.spn)}</span>` +
      (me.mail[0] ? `<span>· ${e(me.mail[0])}</span>` : "") +
      `<span>· ${me.passkey_count} ${me.passkey_count === 1 ? "passkey" : "passkeys"}</span>` +
      `<span>· ${me.sessions.length} active ${me.sessions.length === 1 ? "session" : "sessions"}</span></div>` +
      `</div></div>` +
      `<div class="id-actions">` +
      (safeHttpUrl(snap.domain.public_origin)
        ? `<a class="id-btn" href="${e(safeHttpUrl(snap.domain.public_origin).replace(/\/$/, ""))}/ui/profile" target="_blank" rel="noreferrer noopener">${ico("key")}<span>Manage passkeys</span></a>`
        : "") +
      (ctx.isAdmin ? `<a class="id-btn primary" href="/people/${encodeURIComponent(me.name)}">${ico("user")}<span>Account details</span></a>` : "") +
      `</div></div>`
    : "";

  const apps = snap.oauth2_clients
    .map((c) => ({ client: c, role: userRoleForApp(me, c) }))
    .filter((item) => ctx.isAdmin || item.role !== null);

  const cards = apps.length
    ? `<div class="id-app-grid">` +
      apps
        .map(({ client, role }) => {
          const badge = role === "admin" ? pill("ok", "admin") : role === "member" ? pill("none", "member") : pill("none", "client");
          const safeLanding = safeHttpUrl(client.origin_landing);
          const inner =
            `<div class="id-app-top">` +
            `<span class="id-app-name"><span class="id-app-ico">${e(client.display_name.slice(0, 2))}</span><span>${e(client.display_name)}</span></span>` +
            badge +
            `</div>` +
            `<div class="id-app-host">${e(hostOf(safeLanding || client.origin_landing))}</div>` +
            `<div class="id-app-foot"><span>${client.pkce_enabled ? "PKCE" : "Legacy OIDC"}</span>${ico("external")}</div>`;
          return safeLanding
            ? `<a class="id-app-card" href="${e(safeLanding)}" target="_blank" rel="noreferrer noopener">${inner}</a>`
            : `<div class="id-app-card">${inner}</div>`;
        })
        .join("") +
      `</div>`
    : `<div class="id-box"><div class="id-empty">No applications assigned to your account yet.</div></div>`;

  const kpis = ctx.isAdmin
    ? `<div class="id-kpis">` +
      `<div class="id-kpi"><span class="id-kpi-label">People</span><span class="id-kpi-val">${snap.persons.length}</span><span class="id-kpi-sub">${snap.persons.filter((p) => p.credential_type === "passkey" || p.credential_type === "attested_passkey").length} with passkeys</span></div>` +
      `<div class="id-kpi"><span class="id-kpi-label">Groups</span><span class="id-kpi-val">${snap.groups.length}</span><span class="id-kpi-sub">${snap.groups.filter((g) => g.account_policy_enabled).length} policy groups</span></div>` +
      `<div class="id-kpi"><span class="id-kpi-label">OAuth2 Apps</span><span class="id-kpi-val">${snap.oauth2_clients.length}</span><span class="id-kpi-sub">${e(snap.domain.domain)}</span></div>` +
      `<div class="id-kpi"><span class="id-kpi-label">Service Accounts</span><span class="id-kpi-val">${snap.service_accounts.length}</span><span class="id-kpi-sub">${snap.recycle_bin.length} in recycle bin</span></div>` +
      `</div>`
    : "";

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("apps")}<span>Applications</span></div>` +
    (ctx.isAdmin ? `<div class="id-actions"><a class="id-btn" href="/clients">${ico("shield")}<span>Configure OAuth2</span></a></div>` : "") +
    `</div>`;

  return layout(ctx, "apps", "apps", `${myCard}${kpis}${head}${cards}`);
}

/* People directory (/people). */
export function renderPeoplePage(ctx: ViewContext, snap: IdSnapshot, q = ""): string {
  const e = escapeHtml;
  const low = q.trim().toLowerCase();
  const shown = snap.persons.filter(
    (p) => !low || `${p.name} ${p.display_name} ${p.mail.join(" ")} ${p.groups.join(" ")}`.toLowerCase().includes(low),
  );

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("user")}<span>People (${snap.persons.length})</span></div>` +
    `<div class="id-actions"><button type="button" class="id-btn primary" data-open-drawer="id-drawer-person">${ico("plus")}<span>New person</span></button></div>` +
    `</div>`;

  const drawer =
    `<div id="id-drawer-person" class="id-drawer" hidden>` +
    `<div class="id-drawer-head"><span>Create person account</span><button type="button" class="id-btn ghost" data-close-drawer="id-drawer-person">${ico("x")}</button></div>` +
    `<form class="id-form" method="post" action="/people/create">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Account ID (username)</label><input name="name" required pattern="[A-Za-z0-9._-]{1,64}" placeholder="alice"></div>` +
    `<div class="id-field"><label>Display name</label><input name="display_name" required placeholder="Alice Example"></div>` +
    `<div class="id-field span2"><label>Email (optional)</label><input name="mail" type="email" placeholder="alice@bresilla.com"></div>` +
    `</div>` +
    `<div class="id-actions"><button class="id-btn primary" type="submit">Create person</button></div>` +
    `</form></div>`;

  const search =
    `<form class="id-search" method="get" action="/people">` +
    `<input name="q" value="${e(q)}" placeholder="Filter people by username, email, or group…">` +
    `<button type="submit" aria-label="Search">${ico("search")}</button></form>`;

  const rows = shown.length
    ? shown
        .map(
          (p) =>
            `<div class="id-row">` +
            `<div class="id-row-main">` +
            `<span class="id-avatar sm">${e((p.display_name || p.name).slice(0, 1).toUpperCase())}</span>` +
            `<div class="id-row-info">` +
            `<div class="id-row-title"><a href="/people/${encodeURIComponent(p.name)}">${e(p.display_name)}</a><span class="id-mono mute">@${e(p.name)}</span>${credPill(p.credential_type)}${p.locked ? pill("fail", "Locked") : ""}</div>` +
            `<div class="id-row-sub"><span>${e(p.mail[0] || p.spn)}</span><span>· ${p.groups.length} groups</span><span>· ${p.ssh_keys.length} SSH keys</span><span>· ${p.sessions.length} sessions</span></div>` +
            `</div></div>` +
            `<div class="id-row-side"><a class="id-btn ghost" href="/people/${encodeURIComponent(p.name)}">Manage</a></div>` +
            `</div>`,
        )
        .join("")
    : `<div class="id-empty">No matching people.</div>`;

  return layout(ctx, "people", "people", `${head}${drawer}${search}<div class="id-box">${rows}</div>`);
}

/* Person detail (/people/:name) with one-click passkey enrollment link, SSH keys, and sessions. */
export function renderPersonDetailPage(
  ctx: ViewContext,
  snap: IdSnapshot,
  person: IdPerson,
  resetLink: IssuedResetLink | null = null,
): string {
  const e = escapeHtml;
  const enc = encodeURIComponent(person.name);

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("user")}<a href="/people">People</a><span class="id-sep">/</span><span>${e(person.name)}</span>${credPill(person.credential_type)}${person.locked ? pill("fail", "Locked") : pill("ok", "Active")}</div>` +
    `<div class="id-actions">` +
    `<form class="id-inline" method="post" action="/people/${enc}/reset-token">${csrfInput(ctx.csrfToken)}<input type="hidden" name="ttl" value="86400"><button class="id-btn primary" type="submit">${ico("key")}<span>Create 24h enroll link</span></button></form>` +
    `<form class="id-inline" method="post" action="/people/${enc}/expiry">${csrfInput(ctx.csrfToken)}<input type="hidden" name="expiry" value="${person.locked ? "never" : "now"}"><button class="id-btn" type="submit">${ico(person.locked ? "unlock" : "lock")}<span>${person.locked ? "Unlock" : "Lock"}</span></button></form>` +
    `<form class="id-inline" method="post" action="/people/${enc}/softlock-reset">${csrfInput(ctx.csrfToken)}<button class="id-btn ghost" type="submit">Reset softlock</button></form>` +
    `</div></div>`;

  const resetBanner = resetLink
    ? `<div class="id-secret-banner">` +
      `<div>${dot("ok")} <b>One-time passkey enrollment / reset link for ${e(resetLink.account)}</b> (valid ${Math.round(resetLink.ttl_seconds / 3600)}h):</div>` +
      `<div class="id-secret-line"><code>${e(resetLink.url)}</code><button type="button" class="id-btn primary" data-copy-text="${e(resetLink.url)}">${ico("copy")}<span>Copy link</span></button></div>` +
      `</div>`
    : "";

  const profileBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("user")} Profile &amp; Attributes</span><span class="id-mono mute">${e(person.uuid)}</span></div>` +
    `<div class="id-box-body">` +
    `<form class="id-form" method="post" action="/people/${enc}/update">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Display name</label><input name="display_name" value="${e(person.display_name)}" required></div>` +
    `<div class="id-field"><label>Legal name (optional)</label><input name="legal_name" value="${e(person.legal_name ?? "")}"></div>` +
    `<div class="id-field span2"><label>Email addresses (comma-separated, first is primary)</label><input name="mail" value="${e(person.mail.join(", "))}"></div>` +
    `</div>` +
    `<div class="id-actions"><button class="id-btn primary" type="submit">Save attributes</button></div>` +
    `</form></div></div>`;

  const availGroups = snap.groups.filter((g) => !person.groups.includes(g.name));
  const groupsBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("users")} Group Memberships (${person.groups.length})</span></div>` +
    `<div class="id-box-body">` +
    `<div class="id-chips">${person.groups
      .map(
        (g) =>
          `<span class="id-chip"><a href="/groups/${encodeURIComponent(g)}" style="color:inherit;text-decoration:none">${e(g)}</a>` +
          `<form class="id-inline" method="post" action="/groups/${encodeURIComponent(g)}/members/remove">${csrfInput(ctx.csrfToken)}<input type="hidden" name="member" value="${e(person.name)}"><input type="hidden" name="back" value="/people/${enc}"><button type="submit" style="border:0;background:transparent;color:var(--mute);cursor:pointer;padding:0;line-height:1" title="Remove">×</button></form></span>`,
      )
      .join("") || '<span class="mute">No groups</span>'}</div>` +
    (availGroups.length
      ? `<form class="id-inline" method="post" action="/people/${enc}/group-add">${csrfInput(ctx.csrfToken)}` +
        `<select name="group" style="height:30px;padding:0 8px;border:1px solid var(--line);border-radius:var(--id-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-small)">` +
        availGroups.map((g) => `<option value="${e(g.name)}">${e(g.name)}</option>`).join("") +
        `</select><button class="id-btn" type="submit">${ico("plus")}<span>Add to group</span></button></form>`
      : "") +
    `</div></div>`;

  const sshBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("key")} SSH Public Keys (${person.ssh_keys.length})</span></div>` +
    `<div class="id-box-body">` +
    (person.ssh_keys.length
      ? `<table class="id-table"><thead><tr><th>Tag</th><th>Public key</th><th></th></tr></thead><tbody>` +
        person.ssh_keys
          .map(
            (k) =>
              `<tr><td><b>${e(k.tag)}</b></td><td class="id-mono mute">${e(k.key.slice(0, 56))}${k.key.length > 56 ? "…" : ""}</td><td style="text-align:right">` +
              `<form class="id-inline" method="post" action="/people/${enc}/ssh/delete">${csrfInput(ctx.csrfToken)}<input type="hidden" name="tag" value="${e(k.tag)}"><button class="id-btn danger" type="submit">${ico("trash")}</button></form></td></tr>`,
          )
          .join("") +
        `</tbody></table>`
      : `<div class="mute" style="font-size:var(--site-font-small)">No SSH public keys registered.</div>`) +
    `<form class="id-form" method="post" action="/people/${enc}/ssh/add">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Tag</label><input name="tag" required placeholder="yubikey-5c"></div>` +
    `<div class="id-field"><label>SSH public key</label><input name="pubkey" required placeholder="ssh-ed25519 AAAA..."></div>` +
    `</div><div class="id-actions"><button class="id-btn" type="submit">${ico("plus")}<span>Add SSH key</span></button></div></form>` +
    `</div></div>`;

  const sessionsBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("shield")} Active Sessions (${person.sessions.length})</span></div>` +
    (person.sessions.length
      ? `<table class="id-table"><thead><tr><th>Label</th><th>Scope</th><th>Issued</th><th>Expires</th><th></th></tr></thead><tbody>` +
        person.sessions
          .map(
            (s) =>
              `<tr><td><b>${e(s.label)}</b><div class="id-mono mute" style="font-size:11px">${e(s.id)}</div></td>` +
              `<td>${pill("none", s.scope)}</td><td class="mute">${e(s.issued_at.slice(0, 16))}</td><td class="mute">${e(s.expiry?.slice(0, 16) ?? "—")}</td>` +
              `<td style="text-align:right"><form class="id-inline" method="post" action="/people/${enc}/sessions/destroy">${csrfInput(ctx.csrfToken)}<input type="hidden" name="session_id" value="${e(s.id)}"><button class="id-btn danger" type="submit">Revoke</button></form></td></tr>`,
          )
          .join("") +
        `</tbody></table>`
      : `<div class="id-empty">No active sessions.</div>`) +
    `</div>`;

  const dangerBox =
    `<div class="id-box danger">` +
    `<div class="id-box-head"><span>${ico("trash")} Danger Zone</span></div>` +
    `<div class="id-box-body" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">` +
    `<span class="mute" style="font-size:var(--site-font-small)">Delete <code>${e(person.name)}</code> (recoverable from Recycle Bin until purged).</span>` +
    `<form class="id-inline" method="post" action="/people/${enc}/delete">${csrfInput(ctx.csrfToken)}<button class="id-btn danger" type="submit">${ico("trash")}<span>Delete person</span></button></form>` +
    `</div></div>`;

  return layout(ctx, person.name, "people", `${head}${resetBanner}<div class="id-grid-2">${profileBox}${groupsBox}</div>${sshBox}${sessionsBox}${dangerBox}`);
}

/* Groups & Account Policies (/groups). */
export function renderGroupsPage(ctx: ViewContext, snap: IdSnapshot, cat = "all", q = ""): string {
  const e = escapeHtml;
  const counts = {
    all: snap.groups.length,
    site: snap.groups.filter((g) => groupCategory(g.name) === "site").length,
    system: snap.groups.filter((g) => groupCategory(g.name) === "system").length,
    custom: snap.groups.filter((g) => groupCategory(g.name) === "custom").length,
  };
  const low = q.trim().toLowerCase();
  const shown = snap.groups.filter((g) => {
    if (cat !== "all" && groupCategory(g.name) !== cat) return false;
    if (!low) return true;
    return `${g.name} ${g.description} ${g.members.join(" ")}`.toLowerCase().includes(low);
  });

  const side =
    `<aside class="id-side-nav" aria-label="Group categories">` +
    `<div class="id-side-head">Categories</div>` +
    (
      [
        ["all", "All groups", counts.all],
        ["site", "Site access", counts.site],
        ["system", "System policies", counts.system],
        ["custom", "Custom", counts.custom],
      ] as const
    )
      .map(
        ([k, label, n]) =>
          `<a class="id-side-link${cat === k ? " on" : ""}" href="/groups${k === "all" ? "" : `?cat=${k}`}"><span>${label}</span><span class="id-cnt">${n}</span></a>`,
      )
      .join("") +
    `</aside>`;

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("users")}<span>Groups &amp; Policies</span></div>` +
    `<div class="id-actions"><button type="button" class="id-btn primary" data-open-drawer="id-drawer-group">${ico("plus")}<span>New group</span></button></div>` +
    `</div>`;

  const drawer =
    `<div id="id-drawer-group" class="id-drawer" hidden>` +
    `<div class="id-drawer-head"><span>Create group</span><button type="button" class="id-btn ghost" data-close-drawer="id-drawer-group">${ico("x")}</button></div>` +
    `<form class="id-form" method="post" action="/groups/create">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Group slug</label><input name="name" required pattern="[A-Za-z0-9._-]{1,64}" placeholder="labs_users"></div>` +
    `<div class="id-field"><label>Description</label><input name="description" placeholder="Access to experimental services"></div>` +
    `</div><div class="id-actions"><button class="id-btn primary" type="submit">Create group</button></div></form></div>`;

  const search =
    `<form class="id-search" method="get" action="/groups">` +
    (cat !== "all" ? `<input type="hidden" name="cat" value="${e(cat)}">` : "") +
    `<input name="q" value="${e(q)}" placeholder="Filter groups or members…">` +
    `<button type="submit" aria-label="Search">${ico("search")}</button></form>`;

  const rows = shown.length
    ? shown
        .map(
          (g) =>
            `<div class="id-row">` +
            `<div class="id-row-info">` +
            `<div class="id-row-title"><a href="/groups/${encodeURIComponent(g.name)}">${e(g.name)}</a>` +
            (g.credential_type_minimum ? pill("ok", `min: ${g.credential_type_minimum}`) : "") +
            `</div>` +
            `<div class="id-row-sub"><span>${e(g.description || g.spn)}</span><span>· ${g.members.length} ${g.members.length === 1 ? "member" : "members"}</span></div>` +
            `</div>` +
            `<div class="id-row-side"><a class="id-btn ghost" href="/groups/${encodeURIComponent(g.name)}">Manage</a></div>` +
            `</div>`,
        )
        .join("")
    : `<div class="id-empty">No matching groups.</div>`;

  return layout(ctx, "groups", "groups", `<div class="id-grid">${side}<div>${head}${drawer}${search}<div class="id-box">${rows}</div></div></div>`);
}

/* Group detail (/groups/:name). */
export function renderGroupDetailPage(ctx: ViewContext, snap: IdSnapshot, group: IdGroup): string {
  const e = escapeHtml;
  const enc = encodeURIComponent(group.name);
  const candidates = [
    ...snap.persons.map((p) => p.name),
    ...snap.service_accounts.map((s) => s.name),
  ].filter((n) => !group.members.includes(n));

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("users")}<a href="/groups">Groups</a><span class="id-sep">/</span><span>${e(group.name)}</span>` +
    (group.credential_type_minimum ? pill("ok", `min: ${group.credential_type_minimum}`) : "") +
    `</div></div>`;

  const membersBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("users")} Members (${group.members.length})</span></div>` +
    `<div class="id-box-body">` +
    `<div class="id-chips">${group.members
      .map(
        (m) =>
          `<span class="id-chip"><a href="/people/${encodeURIComponent(m)}" style="color:inherit;text-decoration:none">${e(m)}</a>` +
          `<form class="id-inline" method="post" action="/groups/${enc}/members/remove">${csrfInput(ctx.csrfToken)}<input type="hidden" name="member" value="${e(m)}"><button type="submit" style="border:0;background:transparent;color:var(--mute);cursor:pointer;padding:0;line-height:1" title="Remove">×</button></form></span>`,
      )
      .join("") || '<span class="mute">No members yet.</span>'}</div>` +
    `<form class="id-inline" method="post" action="/groups/${enc}/members/add">${csrfInput(ctx.csrfToken)}` +
    `<input name="member" list="id-member-list" required placeholder="username or service account" style="height:30px;padding:0 9px;border:1px solid var(--line);border-radius:var(--id-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-small)">` +
    `<datalist id="id-member-list">${candidates.map((c) => `<option value="${e(c)}"></option>`).join("")}</datalist>` +
    `<button class="id-btn primary" type="submit">${ico("plus")}<span>Add member</span></button></form>` +
    `</div></div>`;

  const policyOpts: CredentialMinimum[] = ["any", "mfa", "passkey", "attested_passkey"];
  const policyBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("shield")} Account Policy &amp; Description</span></div>` +
    `<div class="id-box-body">` +
    `<form class="id-form" method="post" action="/groups/${enc}/policy">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-field"><label>Minimum credential class for members</label>` +
    `<select name="credential_type_minimum">${policyOpts
      .map((v) => `<option value="${v}"${group.credential_type_minimum === v ? " selected" : ""}>${v}</option>`)
      .join("")}</select></div>` +
    `<div class="id-actions"><button class="id-btn primary" type="submit">Apply credential policy</button></div></form>` +
    `<form class="id-form" method="post" action="/groups/${enc}/description">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-field"><label>Group description</label><input name="description" value="${e(group.description)}"></div>` +
    `<div class="id-actions"><button class="id-btn" type="submit">Update description</button></div></form>` +
    `</div></div>`;

  const dangerBox =
    `<div class="id-box danger">` +
    `<div class="id-box-head"><span>${ico("trash")} Danger Zone</span></div>` +
    `<div class="id-box-body" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">` +
    `<span class="mute" style="font-size:var(--site-font-small)">Delete group <code>${e(group.name)}</code>.</span>` +
    `<form class="id-inline" method="post" action="/groups/${enc}/delete">${csrfInput(ctx.csrfToken)}<button class="id-btn danger" type="submit">${ico("trash")}<span>Delete group</span></button></form>` +
    `</div></div>`;

  return layout(ctx, group.name, "groups", `${head}<div class="id-grid-2">${membersBox}${policyBox}</div>${dangerBox}`);
}

/* OAuth2 / OIDC clients list (/clients). */
export function renderOAuth2ListPage(ctx: ViewContext, snap: IdSnapshot): string {
  const e = escapeHtml;
  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("shield")}<span>OAuth2 / OIDC Clients (${snap.oauth2_clients.length})</span></div>` +
    `<div class="id-actions"><button type="button" class="id-btn primary" data-open-drawer="id-drawer-oauth2">${ico("plus")}<span>New OAuth2 client</span></button></div>` +
    `</div>`;

  const drawer =
    `<div id="id-drawer-oauth2" class="id-drawer" hidden>` +
    `<div class="id-drawer-head"><span>Register OAuth2 / OIDC client</span><button type="button" class="id-btn ghost" data-close-drawer="id-drawer-oauth2">${ico("x")}</button></div>` +
    `<form class="id-form" method="post" action="/clients/create">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Client slug</label><input name="name" required pattern="[A-Za-z0-9._-]{1,64}" placeholder="docs"></div>` +
    `<div class="id-field"><label>Display name</label><input name="display_name" required placeholder="docs"></div>` +
    `<div class="id-field span2"><label>Origin URL</label><input name="origin" required placeholder="https://docs.bresilla.com"></div>` +
    `</div><div class="id-actions"><button class="id-btn primary" type="submit">Create client</button></div></form></div>`;

  const rows = snap.oauth2_clients.length
    ? snap.oauth2_clients
        .map(
          (c) =>
            `<div class="id-row">` +
            `<div class="id-row-info">` +
            `<div class="id-row-title"><a href="/clients/${encodeURIComponent(c.name)}">${e(c.display_name)}</a><span class="id-mono mute">${e(c.name)}</span>` +
            `${c.pkce_enabled ? pill("ok", "PKCE") : pill("warn", "No PKCE")}` +
            `${c.legacy_crypto ? pill("warn", "RS256") : pill("none", "ES256")}` +
            `${c.prefer_short_username ? pill("none", "short-user") : ""}` +
            `</div>` +
            `<div class="id-row-sub"><span class="id-mono">${e(c.origin_landing)}</span><span>· ${Object.keys(c.scope_maps).length} scope maps</span><span>· ${Object.keys(c.claim_maps).length} claim maps</span></div>` +
            `</div>` +
            `<div class="id-row-side"><a class="id-btn ghost" href="/clients/${encodeURIComponent(c.name)}">Configure</a></div>` +
            `</div>`,
        )
        .join("")
    : `<div class="id-empty">No OAuth2 clients registered.</div>`;

  return layout(ctx, "oauth2", "clients", `${head}${drawer}<div class="id-box">${rows}</div>`);
}

/* OAuth2 client detail (/clients/:name). */
export function renderOAuth2DetailPage(
  ctx: ViewContext,
  snap: IdSnapshot,
  client: OAuth2Client,
  issuedSecret: IssuedClientSecret | null = null,
): string {
  const e = escapeHtml;
  const enc = encodeURIComponent(client.name);

  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("shield")}<a href="/clients">OAuth2</a><span class="id-sep">/</span><span>${e(client.name)}</span>${client.pkce_enabled ? pill("ok", "PKCE") : pill("warn", "No PKCE")}</div>` +
    `<div class="id-actions">` +
    `<form class="id-inline" method="post" action="/clients/${enc}/reset-secret">${csrfInput(ctx.csrfToken)}<button class="id-btn" type="submit">${ico("key")}<span>Reset client secret</span></button></form>` +
    `<form class="id-inline" method="post" action="/clients/${enc}/rotate-keys">${csrfInput(ctx.csrfToken)}<button class="id-btn" type="submit">${ico("refresh")}<span>Rotate signing keys</span></button></form>` +
    `</div></div>`;

  const secretBanner = issuedSecret
    ? `<div class="id-secret-banner">` +
      `<div>${dot("ok")} <b>New OAuth2 basic client secret for ${e(issuedSecret.client)}</b> — store this now:</div>` +
      `<div class="id-secret-line"><code>${e(issuedSecret.secret)}</code><button type="button" class="id-btn primary" data-copy-text="${e(issuedSecret.secret)}">${ico("copy")}<span>Copy secret</span></button></div>` +
      `</div>`
    : "";

  const safeLanding = safeHttpUrl(client.origin_landing);
  const metaBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("globe")} Endpoints &amp; Security</span></div>` +
    `<div class="id-box-body">` +
    `<dl class="id-kv">` +
    `<dt>Client ID</dt><dd class="id-mono">${e(client.name)}</dd>` +
    `<dt>Landing URL</dt><dd class="id-mono">${safeLanding ? `<a href="${e(safeLanding)}" target="_blank" rel="noreferrer noopener">${e(safeLanding)}</a>` : e(client.origin_landing)}</dd>` +
    `<dt>Callback URL</dt><dd class="id-mono">${e(client.origin_url)}</dd>` +
    `<dt>Discovery URL</dt><dd class="id-mono">${e(snap.domain.public_origin)}/oauth2/openid/${e(client.name)}/.well-known/openid-configuration</dd>` +
    `</dl>` +
    `<div class="id-actions">` +
    `<form class="id-inline" method="post" action="/clients/${enc}/pkce">${csrfInput(ctx.csrfToken)}<input type="hidden" name="enabled" value="${client.pkce_enabled ? "0" : "1"}"><button class="id-btn" type="submit">${client.pkce_enabled ? "Disable PKCE" : "Enable PKCE"}</button></form>` +
    `<form class="id-inline" method="post" action="/clients/${enc}/short-username">${csrfInput(ctx.csrfToken)}<input type="hidden" name="prefer" value="${client.prefer_short_username ? "0" : "1"}"><button class="id-btn" type="submit">${client.prefer_short_username ? "Use SPN username" : "Prefer short username"}</button></form>` +
    `</div></div></div>`;

  const scopeRows = Object.entries(client.scope_maps);
  const scopeBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("users")} Scope Maps (${scopeRows.length})</span></div>` +
    `<div class="id-box-body">` +
    (scopeRows.length
      ? `<table class="id-table"><thead><tr><th>Group</th><th>Scopes</th><th></th></tr></thead><tbody>` +
        scopeRows
          .map(
            ([grp, scopes]) =>
              `<tr><td><a href="/groups/${encodeURIComponent(grp)}">${e(grp)}</a></td><td class="id-mono">${e(scopes.join(", "))}</td><td style="text-align:right">` +
              `<form class="id-inline" method="post" action="/clients/${enc}/scope-map/delete">${csrfInput(ctx.csrfToken)}<input type="hidden" name="group" value="${e(grp)}"><button class="id-btn danger" type="submit">${ico("trash")}</button></form></td></tr>`,
          )
          .join("") +
        `</tbody></table>`
      : `<div class="mute" style="font-size:var(--site-font-small)">No scope maps configured.</div>`) +
    `<form class="id-form" method="post" action="/clients/${enc}/scope-map">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Group</label><input name="group" required placeholder="${e(client.name)}_users"></div>` +
    `<div class="id-field"><label>Scopes (space or comma separated)</label><input name="scopes" required value="openid email profile"></div>` +
    `</div><div class="id-actions"><button class="id-btn" type="submit">${ico("plus")}<span>Set scope map</span></button></div></form>` +
    `</div></div>`;

  const claimFlat = Object.entries(client.claim_maps).flatMap(([claim, grpMap]) =>
    Object.entries(grpMap).map(([grp, vals]) => ({ claim, grp, vals })),
  );
  const claimBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("key")} Custom Claim Maps (${claimFlat.length})</span></div>` +
    `<div class="id-box-body">` +
    (claimFlat.length
      ? `<table class="id-table"><thead><tr><th>Claim</th><th>Group</th><th>Values</th><th></th></tr></thead><tbody>` +
        claimFlat
          .map(
            ({ claim, grp, vals }) =>
              `<tr><td class="id-mono"><b>${e(claim)}</b></td><td><a href="/groups/${encodeURIComponent(grp)}">${e(grp)}</a></td><td class="id-mono">${e(vals.join(", "))}</td><td style="text-align:right">` +
              `<form class="id-inline" method="post" action="/clients/${enc}/claim-map/delete">${csrfInput(ctx.csrfToken)}<input type="hidden" name="claim" value="${e(claim)}"><input type="hidden" name="group" value="${e(grp)}"><button class="id-btn danger" type="submit">${ico("trash")}</button></form></td></tr>`,
          )
          .join("") +
        `</tbody></table>`
      : `<div class="mute" style="font-size:var(--site-font-small)">No custom claim maps configured.</div>`) +
    `<form class="id-form" method="post" action="/clients/${enc}/claim-map">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Claim name</label><input name="claim" required placeholder="${e(client.name)}_role"></div>` +
    `<div class="id-field"><label>Group</label><input name="group" required placeholder="${e(client.name)}_admins"></div>` +
    `<div class="id-field span2"><label>Claim values</label><input name="values" required value="admin"></div>` +
    `</div><div class="id-actions"><button class="id-btn" type="submit">${ico("plus")}<span>Set claim map</span></button></div></form>` +
    `</div></div>`;

  const dangerBox =
    `<div class="id-box danger">` +
    `<div class="id-box-head"><span>${ico("trash")} Danger Zone</span></div>` +
    `<div class="id-box-body" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">` +
    `<span class="mute" style="font-size:var(--site-font-small)">Delete OAuth2 client <code>${e(client.name)}</code>.</span>` +
    `<form class="id-inline" method="post" action="/clients/${enc}/delete">${csrfInput(ctx.csrfToken)}<button class="id-btn danger" type="submit">${ico("trash")}<span>Delete client</span></button></form>` +
    `</div></div>`;

  return layout(ctx, client.name, "clients", `${head}${secretBanner}${metaBox}<div class="id-grid-2">${scopeBox}${claimBox}</div>${dangerBox}`);
}

/* Service Accounts & API Tokens (/service-accounts). */
export function renderServiceAccountsPage(
  ctx: ViewContext,
  snap: IdSnapshot,
  issuedToken: IssuedApiToken | null = null,
): string {
  const e = escapeHtml;
  const head =
    `<div class="id-head">` +
    `<div class="id-title">${ico("bot")}<span>Service Accounts (${snap.service_accounts.length})</span></div>` +
    `<div class="id-actions"><button type="button" class="id-btn primary" data-open-drawer="id-drawer-sa">${ico("plus")}<span>New service account</span></button></div>` +
    `</div>`;

  const tokenBanner = issuedToken
    ? `<div class="id-secret-banner">` +
      `<div>${dot("ok")} <b>Issued ${issuedToken.read_write ? "read-write" : "read-only"} API token "${e(issuedToken.label)}" for ${e(issuedToken.account)}</b> (shown once):</div>` +
      `<div class="id-secret-line"><code>${e(issuedToken.token)}</code><button type="button" class="id-btn primary" data-copy-text="${e(issuedToken.token)}">${ico("copy")}<span>Copy token</span></button></div>` +
      `</div>`
    : "";

  const drawer =
    `<div id="id-drawer-sa" class="id-drawer" hidden>` +
    `<div class="id-drawer-head"><span>Create service account</span><button type="button" class="id-btn ghost" data-close-drawer="id-drawer-sa">${ico("x")}</button></div>` +
    `<form class="id-form" method="post" action="/service-accounts/create">${csrfInput(ctx.csrfToken)}` +
    `<div class="id-form-grid">` +
    `<div class="id-field"><label>Account ID</label><input name="name" required pattern="[A-Za-z0-9._-]{1,64}" placeholder="ci-provisioner"></div>` +
    `<div class="id-field"><label>Display name</label><input name="display_name" required placeholder="CI Provisioner"></div>` +
    `<div class="id-field span2"><label>Managed by group</label><input name="managed_by" value="idm_admins" required></div>` +
    `</div><div class="id-actions"><button class="id-btn primary" type="submit">Create service account</button></div></form></div>`;

  const cards = snap.service_accounts.length
    ? snap.service_accounts
        .map((sa) => {
          const enc = encodeURIComponent(sa.name);
          const tokRows = sa.tokens.length
            ? `<table class="id-table"><thead><tr><th>Label</th><th>Access</th><th>Issued</th><th>Expires</th><th></th></tr></thead><tbody>` +
              sa.tokens
                .map(
                  (t) =>
                    `<tr><td><b>${e(t.label)}</b><div class="id-mono mute" style="font-size:11px">${e(t.id)}</div></td>` +
                    `<td>${t.read_write ? pill("warn", "read-write") : pill("none", "read-only")}</td>` +
                    `<td class="mute">${e(t.issued_at.slice(0, 10))}</td><td class="mute">${e(t.expiry?.slice(0, 10) ?? "never")}</td>` +
                    `<td style="text-align:right"><form class="id-inline" method="post" action="/service-accounts/${enc}/tokens/destroy">${csrfInput(ctx.csrfToken)}<input type="hidden" name="token_id" value="${e(t.id)}"><button class="id-btn danger" type="submit">Revoke</button></form></td></tr>`,
                )
                .join("") +
              `</tbody></table>`
            : `<div class="mute" style="font-size:var(--site-font-small)">No active API tokens.</div>`;

          return (
            `<div class="id-box">` +
            `<div class="id-box-head">` +
            `<span>${ico("bot")} ${e(sa.display_name)} <span class="id-mono mute">@${e(sa.name)}</span></span>` +
            `<form class="id-inline" method="post" action="/service-accounts/${enc}/delete">${csrfInput(ctx.csrfToken)}<button class="id-btn danger" type="submit">${ico("trash")}<span>Delete</span></button></form>` +
            `</div>` +
            `<div class="id-box-body">` +
            `<div class="mute" style="font-size:var(--site-font-tiny)">SPN: <code>${e(sa.spn)}</code> · Managed by <code>${e(sa.managed_by)}</code></div>` +
            tokRows +
            `<form class="id-inline" style="flex-wrap:wrap" method="post" action="/service-accounts/${enc}/tokens/generate">${csrfInput(ctx.csrfToken)}` +
            `<input name="label" required placeholder="token label" style="height:30px;padding:0 9px;border:1px solid var(--line);border-radius:var(--id-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-small)">` +
            `<label style="display:inline-flex;align-items:center;gap:5px;font-size:var(--site-font-tiny)"><input type="checkbox" name="read_write" value="1"> read-write</label>` +
            `<button class="id-btn primary" type="submit">${ico("key")}<span>Generate API token</span></button>` +
            `</form></div></div>`
          );
        })
        .join("")
    : `<div class="id-box"><div class="id-empty">No service accounts configured.</div></div>`;

  return layout(ctx, "service accounts", "service-accounts", `${head}${tokenBanner}${drawer}${cards}`);
}

/* System domain settings & Recycle Bin (/system). */
export function renderSystemPage(ctx: ViewContext, snap: IdSnapshot): string {
  const e = escapeHtml;
  const head = `<div class="id-head"><div class="id-title">${ico("globe")}<span>Domain &amp; Recycle Bin</span></div></div>`;

  const domainBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("globe")} Identity Domain</span></div>` +
    `<div class="id-box-body">` +
    `<dl class="id-kv">` +
    `<dt>Domain</dt><dd class="id-mono">${e(snap.domain.domain)}</dd>` +
    `<dt>Public origin</dt><dd class="id-mono">${e(snap.domain.public_origin)}</dd>` +
    `<dt>Directory URL</dt><dd class="id-mono">${e(snap.domain.kanidm_url)}</dd>` +
    `<dt>Domain UUID</dt><dd class="id-mono">${e(snap.domain.uuid || "—")}</dd>` +
    `<dt>Domain level</dt><dd>${snap.domain.level}</dd>` +
    `<dt>Online backup</dt><dd>${e(snap.domain.backup_schedule)}</dd>` +
    `</dl>` +
    `<form class="id-inline" method="post" action="/system/domain/displayname">${csrfInput(ctx.csrfToken)}` +
    `<input name="display_name" required value="${e(snap.domain.display_name)}" style="height:30px;padding:0 10px;border:1px solid var(--line);border-radius:var(--id-radius-sm);background:var(--panel);color:var(--fg);font-size:var(--site-font-small)">` +
    `<button class="id-btn primary" type="submit">Update display name</button></form>` +
    `</div></div>`;

  const caddyBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("shield")} Protocol Split (Caddy ↔ gate)</span></div>` +
    `<div class="id-box-body">` +
    `<dl class="id-kv">` +
    `<dt>gate (:8443)</dt><dd class="id-mono">/oauth2/*, /.well-known/*, /v1/*, /scim/*, /ui/*, /pkg/*, /status</dd>` +
    `<dt>oauth2-proxy (:4180)</dt><dd class="id-mono">/_/auth/*</dd>` +
    `<dt>gate-ui (:4181)</dt><dd class="id-mono">/, /people/*, /groups/*, /clients/*, /service-accounts/*, /system/*</dd>` +
    `<dt>Auth policy</dt><dd>Passkeys required for <code>idm_all_persons</code></dd>` +
    `</dl>` +
    `</div></div>`;

  const recycleBox =
    `<div class="id-box">` +
    `<div class="id-box-head"><span>${ico("refresh")} Recycle Bin (${snap.recycle_bin.length})</span></div>` +
    (snap.recycle_bin.length
      ? `<table class="id-table"><thead><tr><th>Name</th><th>Classes</th><th>UUID</th><th></th></tr></thead><tbody>` +
        snap.recycle_bin
          .map(
            (r) =>
              `<tr><td><b>${e(r.name)}</b></td><td>${r.classes.map((c) => pill("none", c)).join(" ")}</td><td class="id-mono mute">${e(r.uuid)}</td>` +
              `<td style="text-align:right"><form class="id-inline" method="post" action="/system/recycle-bin/revive">${csrfInput(ctx.csrfToken)}<input type="hidden" name="name" value="${e(r.name)}"><button class="id-btn primary" type="submit">Revive</button></form></td></tr>`,
          )
          .join("") +
        `</tbody></table>`
      : `<div class="id-empty">Recycle bin is empty.</div>`) +
    `</div>`;

  return layout(ctx, "system", "system", `${head}<div class="id-grid-2">${domainBox}${caddyBox}</div>${recycleBox}`);
}

export function renderMessagePage(ctx: ViewContext, title: string, message: string): string {
  return layout(
    ctx,
    title,
    "",
    `<div class="id-box"><div class="id-box-head"><span>${ico("shield")} ${escapeHtml(title)}</span></div><div class="id-box-body"><p style="margin:0">${escapeHtml(message)}</p></div></div>`,
  );
}
