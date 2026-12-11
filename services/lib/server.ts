import { randomBytes } from "node:crypto";
import type { AuthConfig, Identity } from "./auth";
import { resolveIdentity } from "./auth";
import { createOidcHandler, loadOidcConfigFromEnv, type OidcConfig } from "./oidc";
import { CliError } from "./runner";

export type WebMode = "live" | "fixture";

export const DEFAULT_PORT = 4180;

export interface BaseConfig extends AuthConfig {
  site: string;
  listen: string;
  hostname: string;
  port: number;
  siteUiDir: string;
  fixturesDir: string;
  oidc?: OidcConfig | null;
}

export type AuditFn = (entry: Record<string, unknown>) => void;

export interface RequestContext {
  req: Request;
  url: URL;
  identity: Identity;
  audit: AuditFn;
}

function parseListen(listen: string, defaultPort: number): { hostname: string; port: number } {
  const idx = listen.lastIndexOf(":");
  if (idx === -1) return { hostname: "127.0.0.1", port: Number(listen) || defaultPort };
  const hostname = listen.slice(0, idx) || "127.0.0.1";
  const port = Number(listen.slice(idx + 1)) || defaultPort;
  return { hostname, port };
}

export function loadBaseConfig(
  site: string,
  defaultPort: number,
  defaultFixturesDir: string,
  env: Record<string, string | undefined> = process.env,
): BaseConfig {
  const listen = env.WEB_LISTEN || `127.0.0.1:${defaultPort}`;
  const { hostname, port } = parseListen(listen, defaultPort);
  const mode: WebMode = env.WEB_MODE === "live" ? "live" : "fixture";
  const devRoles = (env.DEV_ROLES || "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);

  return {
    site,
    listen,
    hostname,
    port,
    mode,
    siteUiDir: env.SITE_UI || "",
    fixturesDir: env.FIXTURES_DIR || defaultFixturesDir,
    devUser: env.DEV_USER || null,
    devRoles,
    oidc: mode === "live" ? loadOidcConfigFromEnv(site, env) : null,
  };
}

export function jsonResponse(body: unknown, status = 200, cacheControl = "no-store"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": cacheControl,
    },
  });
}

export function generateCspNonce(): string {
  return randomBytes(16).toString("base64url");
}

export function buildCspHeader(nonce: string, extraDirectives = ""): string {
  const base =
    `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; ` +
    `img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; ` +
    `object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  return extraDirectives ? `${base}; ${extraDirectives}` : base;
}

export function secureHtmlResponse(
  html: string,
  status = 200,
  setCookie: string | null = null,
  extraHeaders: Record<string, string> = {},
): Response {
  const nonce = generateCspNonce();
  const body = html.replaceAll("<script data-site-csp>", `<script nonce="${nonce}">`);
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": buildCspHeader(nonce),
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    ...extraHeaders,
  };
  if (setCookie) headers["set-cookie"] = setCookie;
  return new Response(body, { status, headers });
}

export function htmlResponse(html: string, status = 200): Response {
  return secureHtmlResponse(html, status);
}

/* Validates a same-origin relative redirect target, rejecting protocol-relative and backslash tricks. */
export function safeRedirectPath(raw: string | undefined | null, fallback = "/"): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (/[\r\n\t\0\\]/.test(raw)) return fallback;
  try {
    const parsed = new URL(raw, "https://local.invalid");
    if (parsed.origin !== "https://local.invalid") return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new CliError("Invalid URL encoding", 400, "invalid_input");
  }
}

export function sanitizeDispositionFilename(raw: string, fallback = "download"): string {
  const base = raw.replace(/^.*[/\\]/, "").replace(/["\r\n\0\\]/g, "_").trim();
  return base || fallback;
}

export async function readBoundedText(req: Request, maxBytes = 65_536): Promise<string> {
  const len = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(len) && len > maxBytes) {
    throw new CliError("Request body too large", 413, "invalid_input");
  }
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new CliError("Request body too large", 413, "invalid_input");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function textStreamResponse(stream: ReadableStream<Uint8Array>, status = 200): Response {
  return new Response(stream, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof CliError) {
    return jsonResponse({ error: err.message, kind: err.kind }, err.statusCode);
  }
  console.error(err);
  return jsonResponse({ error: "internal server error", kind: "cli_error" }, 500);
}

/* Wraps a service route handler with /health, identity resolution, and error handling. */
export function createWebHandler(
  cfg: BaseConfig,
  handle: (ctx: RequestContext) => Promise<Response | null>,
  audit?: AuditFn,
): (req: Request) => Promise<Response> {
  const emitAudit: AuditFn =
    audit ?? ((entry) => console.log(JSON.stringify({ ts: new Date().toISOString(), site: cfg.site, ...entry })));
  const oidc = cfg.oidc ? createOidcHandler(cfg.oidc) : null;

  return async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health") {
      if (req.method === "GET") return jsonResponse({ ok: true, site: cfg.site, mode: cfg.mode });
      if (req.method === "HEAD") return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
      return jsonResponse({ error: "method not allowed" }, 405);
    }
    if (oidc && url.pathname.startsWith(`${oidc.prefix}/`)) {
      try {
        const oidcRes = await oidc.handle(req, url);
        if (oidcRes) return oidcRes;
      } catch (err) {
        return errorResponse(err);
      }
    }
    let identity = resolveIdentity(req, cfg);
    if (!identity.user && oidc) {
      identity = oidc.readSession(req) ?? identity;
    }
    try {
      const res = await handle({ req, url, identity, audit: emitAudit });
      return res ?? jsonResponse({ error: "not found" }, 404);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export function serveWebApp(cfg: BaseConfig, fetch: (req: Request) => Promise<Response>) {
  const server = Bun.serve({
    hostname: cfg.hostname,
    port: cfg.port,
    fetch,
  });
  console.log(`${cfg.site} web listening at http://${server.hostname}:${server.port} (mode=${cfg.mode})`);
  return server;
}
