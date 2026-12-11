import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface Identity {
  user: string | null;
  roles: Set<string>;
}

export interface CsrfState {
  token: string;
  setCookie: string | null;
}

export interface CsrfManager {
  forRequest(req: Request, user: string | null, secure: boolean): CsrfState;
  verify(req: Request, user: string | null, submittedToken: string, secure?: boolean): boolean;
  injectForms(html: string, token: string): string;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && !(key in out)) out[key] = val;
  }
  return out;
}

/* Issues and verifies per-session HMAC CSRF tokens bound to user + cookie nonce. */
export function createCsrfManager(cookieBaseName: string, secretKey: Buffer = randomBytes(32)): CsrfManager {
  const sign = (user: string, nonce: string): string =>
    createHmac("sha256", secretKey).update(`${user}\0${nonce}`).digest("hex");

  const cookieNameFor = (secure: boolean) => (secure ? `__Host-${cookieBaseName}` : cookieBaseName);

  return {
    forRequest(req, user, secure) {
      if (!user) return { token: "", setCookie: null };
      const name = cookieNameFor(secure);
      const cookies = parseCookies(req.headers.get("cookie"));
      let nonce = cookies[name] || "";
      let setCookie: string | null = null;
      if (!/^[a-f0-9]{64}$/.test(nonce)) {
        nonce = randomBytes(32).toString("hex");
        setCookie = `${name}=${nonce}; Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
      }
      return { token: sign(user, nonce), setCookie };
    },
    verify(req, user, submittedToken, secure = false) {
      if (!user || !submittedToken) return false;
      const cookies = parseCookies(req.headers.get("cookie"));
      const nonce = secure
        ? cookies[`__Host-${cookieBaseName}`] || ""
        : cookies[`__Host-${cookieBaseName}`] || cookies[cookieBaseName] || "";
      if (!/^[a-f0-9]{64}$/.test(nonce)) return false;
      const expected = Buffer.from(sign(user, nonce), "utf8");
      const actual = Buffer.from(submittedToken, "utf8");
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },
    injectForms(html, token) {
      if (!token) return html;
      const hidden = `<input type=hidden name=csrf value="${token}">`;
      return html.replace(/<form\b[^>]*>/gi, (tag) => (/method\s*=\s*["']?post/i.test(tag) ? tag + hidden : tag));
    },
  };
}

export interface AuthConfig {
  mode: "live" | "fixture";
  devUser: string | null;
  devRoles: string[];
}

/* Extracts caller identity from trusted proxy headers or fixture-mode dev env. */
export function resolveIdentity(req: Request, cfg: AuthConfig): Identity {
  const headerUser = req.headers.get("x-forwarded-preferred-username")?.trim() || null;
  const headerGroups = req.headers.get("x-forwarded-groups") || "";

  if (headerUser) {
    const roles = new Set(
      headerGroups
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean),
    );
    return { user: headerUser, roles };
  }

  if (cfg.mode === "fixture" && cfg.devUser) {
    return { user: cfg.devUser, roles: new Set(cfg.devRoles) };
  }

  return { user: null, roles: new Set() };
}

export function hasRole(identity: Identity, role: string): boolean {
  if (!identity.user) return false;
  return identity.roles.has("admin") || identity.roles.has(role);
}

export function isAdmin(identity: Identity, role = "admin"): boolean {
  return hasRole(identity, role);
}

/* Enforces same-origin on mutating requests to guard cookie-authenticated writes. */
export function checkSameOrigin(req: Request, expectedHostOrOrigin: string): boolean {
  const hasScheme = /^https?:\/\//i.test(expectedHostOrOrigin);
  const expectedOrigin = hasScheme ? expectedHostOrOrigin.replace(/\/+$/, "").toLowerCase() : "";
  const matches = (raw: string): boolean => {
    try {
      const parsed = new URL(raw);
      return hasScheme ? parsed.origin.toLowerCase() === expectedOrigin : parsed.host === expectedHostOrOrigin;
    } catch {
      return false;
    }
  };
  const origin = req.headers.get("origin");
  if (origin) return matches(origin);
  const referer = req.headers.get("referer");
  if (referer) return matches(referer);
  return req.headers.get("sec-fetch-site") === "same-origin";
}
