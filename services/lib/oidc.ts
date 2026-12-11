import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseCookies, type Identity } from "./auth";
import { safeRedirectPath } from "./server";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  cookieSecret: string;
  redirectUrl: string;
  prefix: string;
  cookieName: string;
  groupsClaim: string;
  sessionTtlSec: number;
  scope: string;
  fetchImpl?: typeof fetch;
}

interface DiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
}

interface TxPayload {
  state: string;
  verifier: string;
  rd: string;
  exp: number;
}

interface SessionPayload {
  user: string;
  roles: string[];
  exp: number;
}

export interface OidcHandler {
  readonly prefix: string;
  handle(req: Request, url: URL): Promise<Response | null>;
  readSession(req: Request): Identity | null;
}

function parseEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  const text = readFileSync(path, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/* Loads OIDC configuration from environment variables and optional systemd credential env file. */
export function loadOidcConfigFromEnv(
  site: string,
  env: Record<string, string | undefined> = process.env,
): OidcConfig | null {
  const issuer = env.OIDC_ISSUER?.trim();
  const clientId = env.OIDC_CLIENT_ID?.trim();
  const redirectUrl = env.OIDC_REDIRECT_URL?.trim();
  if (!issuer || !clientId || !redirectUrl) return null;

  let fileVars: Record<string, string> = {};
  const envFile = env.OIDC_ENV_FILE?.trim();
  if (envFile) fileVars = parseEnvFile(envFile);

  const clientSecret = (env.OIDC_CLIENT_SECRET || fileVars.OAUTH2_PROXY_CLIENT_SECRET || fileVars.OIDC_CLIENT_SECRET || "").trim();
  const cookieSecret = (env.OIDC_COOKIE_SECRET || fileVars.OAUTH2_PROXY_COOKIE_SECRET || fileVars.OIDC_COOKIE_SECRET || "").trim();
  if (!clientSecret || !cookieSecret) {
    throw new Error("OIDC_ISSUER is set but client or cookie secret is missing");
  }

  const rawPrefix = (env.OIDC_PREFIX || "/oauth2").trim().replace(/\/+$/, "");
  const prefix = rawPrefix.startsWith("/") ? rawPrefix : `/${rawPrefix}`;
  const ttl = Number(env.OIDC_SESSION_TTL_SEC || 86_400);

  return {
    issuer: issuer.replace(/\/+$/, ""),
    clientId,
    clientSecret,
    cookieSecret,
    redirectUrl,
    prefix,
    cookieName: (env.OIDC_COOKIE_NAME || `_${site}_login`).trim(),
    groupsClaim: (env.OIDC_GROUPS_CLAIM || `${site}_role`).trim(),
    sessionTtlSec: Number.isFinite(ttl) && ttl >= 60 ? Math.floor(ttl) : 86_400,
    scope: (env.OIDC_SCOPE || "openid email profile").trim(),
  };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1]!, "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractRoles(claims: Record<string, unknown>, groupsClaim: string): string[] {
  const roles = new Set<string>();
  const add = (val: unknown) => {
    if (typeof val === "string") {
      for (const part of val.split(",")) {
        const clean = part.trim();
        if (clean) roles.add(clean);
      }
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) roles.add(item.trim());
      }
    }
  };
  add(claims[groupsClaim]);
  return [...roles];
}

function extractUsername(claims: Record<string, unknown>): string | null {
  for (const key of ["preferred_username", "name", "sub"]) {
    const raw = claims[key];
    if (typeof raw === "string" && raw.trim()) {
      const clean = raw.trim();
      const at = clean.indexOf("@");
      return at > 0 ? clean.slice(0, at) : clean;
    }
  }
  return null;
}

/* Creates an AES-256-GCM cookie-backed OIDC RP handler with PKCE and forward_auth support. */
export function createOidcHandler(cfg: OidcConfig): OidcHandler {
  const key = createHash("sha256").update(cfg.cookieSecret, "utf8").digest();
  const secure = cfg.redirectUrl.startsWith("https:");
  const sessionCookie = secure ? `__Host-${cfg.cookieName}` : cfg.cookieName;
  const txCookie = secure ? `__Host-${cfg.cookieName}_tx` : `${cfg.cookieName}_tx`;
  const fetchFn = cfg.fetchImpl ?? fetch;

  let cachedDiscovery: { doc: DiscoveryDoc; expiresAt: number } | null = null;

  const seal = (payload: unknown): string => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, data]).toString("base64url");
  };

  const unseal = <T>(raw: string | undefined): T | null => {
    if (!raw) return null;
    try {
      const buf = Buffer.from(raw, "base64url");
      if (buf.byteLength < 29) return null;
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const enc = buf.subarray(28);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
      return JSON.parse(plain) as T;
    } catch {
      return null;
    }
  };

  const cookieHeader = (name: string, value: string, maxAge: number): string =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  const getDiscovery = async (signal?: AbortSignal): Promise<DiscoveryDoc> => {
    const now = Date.now();
    if (cachedDiscovery && cachedDiscovery.expiresAt > now) return cachedDiscovery.doc;
    const res = await fetchFn(`${cfg.issuer}/.well-known/openid-configuration`, { signal });
    if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
    const doc = (await res.json()) as DiscoveryDoc;
    if (!doc.authorization_endpoint || !doc.token_endpoint) {
      throw new Error("OIDC discovery missing required endpoints");
    }
    cachedDiscovery = { doc, expiresAt: now + 3_600_000 };
    return doc;
  };

  const readRawSession = (req: Request): SessionPayload | null => {
    const cookies = parseCookies(req.headers.get("cookie"));
    const payload = unseal<SessionPayload>(cookies[sessionCookie]);
    if (!payload || typeof payload.user !== "string" || !payload.user) return null;
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    const roles = Array.isArray(payload.roles) ? payload.roles.filter((r): r is string => typeof r === "string") : [];
    return { user: payload.user, roles, exp: payload.exp };
  };

  const redirectWithCookies = (location: string, cookies: string[]): Response => {
    const headers = new Headers({
      location,
      "cache-control": "no-store",
      "x-frame-options": "DENY",
    });
    for (const c of cookies) headers.append("set-cookie", c);
    return new Response(null, { status: 302, headers });
  };

  return {
    prefix: cfg.prefix,

    readSession(req: Request): Identity | null {
      const sess = readRawSession(req);
      if (!sess) return null;
      return { user: sess.user, roles: new Set(sess.roles) };
    },

    async handle(req: Request, url: URL): Promise<Response | null> {
      const sub = url.pathname.slice(cfg.prefix.length);

      if (sub === "/auth" && (req.method === "GET" || req.method === "HEAD")) {
        const sess = readRawSession(req);
        if (!sess) {
          return new Response(null, { status: 401, headers: { "cache-control": "no-store" } });
        }
        return new Response(null, {
          status: 202,
          headers: {
            "cache-control": "no-store",
            "x-auth-request-user": sess.user,
            "x-auth-request-preferred-username": sess.user,
            "x-auth-request-groups": sess.roles.join(","),
          },
        });
      }

      if (sub === "/start" && req.method === "GET") {
        const doc = await getDiscovery(req.signal);
        const state = randomBytes(24).toString("hex");
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
        const rd = safeRedirectPath(url.searchParams.get("rd"), "/");
        const tx: TxPayload = { state, verifier, rd, exp: Math.floor(Date.now() / 1000) + 600 };

        const authUrl = new URL(doc.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", cfg.clientId);
        authUrl.searchParams.set("redirect_uri", cfg.redirectUrl);
        authUrl.searchParams.set("scope", cfg.scope);
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("code_challenge", challenge);
        authUrl.searchParams.set("code_challenge_method", "S256");

        return redirectWithCookies(authUrl.toString(), [cookieHeader(txCookie, seal(tx), 600)]);
      }

      if (sub === "/callback" && req.method === "GET") {
        const errParam = url.searchParams.get("error");
        if (errParam) {
          return new Response(`OIDC error: ${errParam}`, { status: 403, headers: { "cache-control": "no-store" } });
        }
        const code = url.searchParams.get("code") || "";
        const state = url.searchParams.get("state") || "";
        const cookies = parseCookies(req.headers.get("cookie"));
        const tx = unseal<TxPayload>(cookies[txCookie]);
        if (!code || !state || !tx || tx.exp <= Math.floor(Date.now() / 1000)) {
          return new Response("Invalid or expired OIDC login state", { status: 400, headers: { "cache-control": "no-store" } });
        }
        const expected = Buffer.from(tx.state, "utf8");
        const actual = Buffer.from(state, "utf8");
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
          return new Response("OIDC state mismatch", { status: 400, headers: { "cache-control": "no-store" } });
        }

        const doc = await getDiscovery(req.signal);
        const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`, "utf8").toString("base64");
        const tokenRes = await fetchFn(doc.token_endpoint, {
          method: "POST",
          headers: {
            authorization: `Basic ${basic}`,
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: cfg.redirectUrl,
            code_verifier: tx.verifier,
          }).toString(),
          signal: req.signal,
        });
        if (!tokenRes.ok) {
          const detail = (await tokenRes.text()).slice(0, 200);
          return new Response(`OIDC token exchange failed (${tokenRes.status}): ${detail}`, {
            status: 502,
            headers: { "cache-control": "no-store" },
          });
        }
        const tokenJson = (await tokenRes.json()) as { id_token?: string; access_token?: string };
        const idClaims = tokenJson.id_token ? decodeJwtPayload(tokenJson.id_token) : null;
        const nowSec = Math.floor(Date.now() / 1000);
        if (idClaims) {
          if (typeof idClaims.iss === "string" && idClaims.iss.replace(/\/+$/, "") !== cfg.issuer) {
            return new Response("OIDC issuer mismatch", { status: 403, headers: { "cache-control": "no-store" } });
          }
          const aud = idClaims.aud;
          const audOk = aud === cfg.clientId || (Array.isArray(aud) && aud.includes(cfg.clientId));
          if (!audOk) {
            return new Response("OIDC audience mismatch", { status: 403, headers: { "cache-control": "no-store" } });
          }
          if (typeof idClaims.exp === "number" && idClaims.exp < nowSec - 60) {
            return new Response("OIDC token expired", { status: 403, headers: { "cache-control": "no-store" } });
          }
        }

        let mergedClaims: Record<string, unknown> = { ...(idClaims ?? {}) };
        if (tokenJson.access_token && doc.userinfo_endpoint) {
          try {
            const uiRes = await fetchFn(doc.userinfo_endpoint, {
              headers: { authorization: `Bearer ${tokenJson.access_token}`, accept: "application/json" },
              signal: req.signal,
            });
            if (uiRes.ok) {
              const uiJson = (await uiRes.json()) as Record<string, unknown>;
              mergedClaims = { ...mergedClaims, ...uiJson };
            }
          } catch {
            // Fall back to id_token claims if userinfo is unreachable.
          }
        }

        const user = extractUsername(mergedClaims);
        if (!user) {
          return new Response("OIDC response missing username claim", { status: 403, headers: { "cache-control": "no-store" } });
        }
        const roles = extractRoles(mergedClaims, cfg.groupsClaim);
        const session: SessionPayload = { user, roles, exp: nowSec + cfg.sessionTtlSec };

        return redirectWithCookies(safeRedirectPath(tx.rd, "/"), [
          cookieHeader(sessionCookie, seal(session), cfg.sessionTtlSec),
          cookieHeader(txCookie, "", 0),
        ]);
      }

      if (sub === "/sign_out" && (req.method === "GET" || req.method === "POST")) {
        const rd = safeRedirectPath(url.searchParams.get("rd"), "/");
        return redirectWithCookies(rd, [
          cookieHeader(sessionCookie, "", 0),
          cookieHeader(txCookie, "", 0),
        ]);
      }

      return null;
    },
  };
}
