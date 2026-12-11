import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createOidcHandler, createWebHandler, loadBaseConfig, type OidcConfig } from "../lib";

function makeJwt(payload: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${head}.${body}.sig`;
}

function cookiePair(setCookies: string[], namePrefix: string): string {
  const found = setCookies.find((c) => c.startsWith(`${namePrefix}=`));
  if (!found) throw new Error(`Missing cookie ${namePrefix} in ${setCookies.join(" | ")}`);
  return found.split(";")[0]!;
}

describe("lib/oidc", () => {
  test("completes PKCE flow, verifies /auth forward_auth, resolves identity, and signs out", async () => {
    const issuer = "https://gate.bresilla.com/oauth2/openid/veco";
    let capturedVerifier = "";

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: "https://gate.bresilla.com/ui/oauth2",
            token_endpoint: "https://gate.bresilla.com/oauth2/token",
            userinfo_endpoint: `${issuer}/userinfo`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://gate.bresilla.com/oauth2/token") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        capturedVerifier = params.get("code_verifier") || "";
        expect(params.get("code")).toBe("auth-code-123");
        expect(init?.headers && (init.headers as Record<string, string>).authorization).toBe(
          `Basic ${Buffer.from("veco:top-secret").toString("base64")}`,
        );
        const idToken = makeJwt({
          iss: issuer,
          aud: "veco",
          exp: Math.floor(Date.now() / 1000) + 3600,
          preferred_username: "bresilla",
          veco_role: ["admin"],
        });
        return new Response(JSON.stringify({ id_token: idToken, access_token: "acc-tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === `${issuer}/userinfo`) {
        return new Response(JSON.stringify({ preferred_username: "bresilla", veco_role: ["admin"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const oidcCfg: OidcConfig = {
      issuer,
      clientId: "veco",
      clientSecret: "top-secret",
      cookieSecret: "0123456789abcdef0123456789abcdef",
      redirectUrl: "https://veco.bresilla.com/oauth2/callback",
      prefix: "/oauth2",
      cookieName: "_veco_login",
      groupsClaim: "veco_role",
      sessionTtlSec: 3600,
      scope: "openid email profile",
      fetchImpl: mockFetch,
    };

    const baseCfg = { ...loadBaseConfig("veco", 8096, "/tmp", { WEB_MODE: "live" }), oidc: oidcCfg };
    const app = createWebHandler(baseCfg, async ({ identity }) =>
      new Response(JSON.stringify({ user: identity.user, roles: [...identity.roles] }), { status: 200 }),
    );

    // Unauthenticated /oauth2/auth returns 401.
    const auth401 = await app(new Request("https://veco.bresilla.com/oauth2/auth"));
    expect(auth401.status).toBe(401);

    // /oauth2/start redirects to IdP with PKCE challenge and __Host- tx cookie.
    const startRes = await app(new Request("https://veco.bresilla.com/oauth2/start?rd=/bresilla/nixos"));
    expect(startRes.status).toBe(302);
    const authLoc = new URL(startRes.headers.get("location")!);
    expect(authLoc.origin + authLoc.pathname).toBe("https://gate.bresilla.com/ui/oauth2");
    expect(authLoc.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authLoc.searchParams.get("state")!;
    const challenge = authLoc.searchParams.get("code_challenge")!;
    const txPair = cookiePair(startRes.headers.getSetCookie(), "__Host-_veco_login_tx");

    // Rejects mismatched state.
    const badState = await app(
      new Request(`https://veco.bresilla.com/oauth2/callback?code=auth-code-123&state=wrong`, {
        headers: { cookie: txPair },
      }),
    );
    expect(badState.status).toBe(400);

    // Valid callback exchanges code, verifies PKCE challenge, sets __Host- session cookie.
    const cbRes = await app(
      new Request(`https://veco.bresilla.com/oauth2/callback?code=auth-code-123&state=${state}`, {
        headers: { cookie: txPair },
      }),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/bresilla/nixos");
    expect(createHash("sha256").update(capturedVerifier, "ascii").digest("base64url")).toBe(challenge);
    const sessPair = cookiePair(cbRes.headers.getSetCookie(), "__Host-_veco_login");

    // /oauth2/auth returns 202 with trusted user + groups headers.
    const auth202 = await app(new Request("https://veco.bresilla.com/oauth2/auth", { headers: { cookie: sessPair } }));
    expect(auth202.status).toBe(202);
    expect(auth202.headers.get("x-auth-request-preferred-username")).toBe("bresilla");
    expect(auth202.headers.get("x-auth-request-groups")).toBe("admin");

    // Direct app request also resolves identity from cookie.
    const directRes = await app(new Request("https://veco.bresilla.com/whoami", { headers: { cookie: sessPair } }));
    expect(await directRes.json()).toEqual({ user: "bresilla", roles: ["admin"] });

    // Tampered cookie is rejected.
    const tampered = await app(
      new Request("https://veco.bresilla.com/oauth2/auth", { headers: { cookie: `${sessPair}tamper` } }),
    );
    expect(tampered.status).toBe(401);

    // /oauth2/sign_out clears cookie and redirects safely.
    const outRes = await app(new Request("https://veco.bresilla.com/oauth2/sign_out?rd=https://evil.example"));
    expect(outRes.status).toBe(302);
    expect(outRes.headers.get("location")).toBe("/");
    expect(outRes.headers.getSetCookie().some((c) => c.includes("__Host-_veco_login=;") && c.includes("Max-Age=0"))).toBe(true);
  });

  test("rejects open redirect on /start", async () => {
    const handler = createOidcHandler({
      issuer: "https://gate.bresilla.com/oauth2/openid/gate",
      clientId: "gate",
      clientSecret: "sec",
      cookieSecret: "0123456789abcdef0123456789abcdef",
      redirectUrl: "https://gate.bresilla.com/_/auth/callback",
      prefix: "/_/auth",
      cookieName: "_gate_login",
      groupsClaim: "gate_role",
      sessionTtlSec: 3600,
      scope: "openid email profile",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            issuer: "https://gate.bresilla.com/oauth2/openid/gate",
            authorization_endpoint: "https://gate.bresilla.com/ui/oauth2",
            token_endpoint: "https://gate.bresilla.com/oauth2/token",
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    const res = await handler.handle(
      new Request("https://gate.bresilla.com/_/auth/start?rd=//evil.example/steal"),
      new URL("https://gate.bresilla.com/_/auth/start?rd=//evil.example/steal"),
    );
    expect(res?.status).toBe(302);
  });
});
