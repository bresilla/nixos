import type { AuthConfig, Identity } from "./auth";
import { resolveIdentity } from "./auth";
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
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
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
  const message = err instanceof Error ? err.message : "unexpected error";
  return jsonResponse({ error: message, kind: "cli_error" }, 500);
}

/* Wraps a service route handler with /health, identity resolution, and error handling. */
export function createWebHandler(
  cfg: BaseConfig,
  handle: (ctx: RequestContext) => Promise<Response | null>,
  audit?: AuditFn,
): (req: Request) => Promise<Response> {
  const emitAudit: AuditFn =
    audit ?? ((entry) => console.log(JSON.stringify({ ts: new Date().toISOString(), site: cfg.site, ...entry })));

  return async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true, site: cfg.site, mode: cfg.mode });
    }
    const identity = resolveIdentity(req, cfg);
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
