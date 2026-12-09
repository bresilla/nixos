import { describe, expect, test } from "bun:test";
import { checkSameOrigin, createCsrfManager, hasRole, isAdmin, resolveIdentity } from "../lib/auth";

describe("lib/auth", () => {
  test("reads identity and roles from forwarded headers", () => {
    const req = new Request("https://build.bresilla.com/", {
      headers: {
        "x-forwarded-preferred-username": "bresilla",
        "x-forwarded-groups": "admin, viewer",
      },
    });
    const id = resolveIdentity(req, { mode: "live", devUser: null, devRoles: [] });
    expect(id.user).toBe("bresilla");
    expect(isAdmin(id)).toBe(true);
    expect(hasRole(id, "custom")).toBe(true);
  });

  test("ignores dev fallback in live mode and uses it in fixture mode", () => {
    const liveId = resolveIdentity(new Request("https://build.bresilla.com/"), {
      mode: "live",
      devUser: "bresilla",
      devRoles: ["admin"],
    });
    expect(liveId.user).toBeNull();
    expect(isAdmin(liveId)).toBe(false);

    const fixtureId = resolveIdentity(new Request("https://build.bresilla.com/"), {
      mode: "fixture",
      devUser: "bresilla",
      devRoles: ["admin"],
    });
    expect(fixtureId.user).toBe("bresilla");
    expect(isAdmin(fixtureId)).toBe(true);
  });

  test("enforces same-origin including scheme on mutating requests", () => {
    const same = new Request("https://build.bresilla.com/action", {
      method: "POST",
      headers: { origin: "https://build.bresilla.com" },
    });
    const downgraded = new Request("https://build.bresilla.com/action", {
      method: "POST",
      headers: { origin: "http://build.bresilla.com" },
    });
    const cross = new Request("https://build.bresilla.com/action", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(checkSameOrigin(same, "build.bresilla.com")).toBe(true);
    expect(checkSameOrigin(same, "https://build.bresilla.com")).toBe(true);
    expect(checkSameOrigin(downgraded, "https://build.bresilla.com")).toBe(false);
    expect(checkSameOrigin(cross, "build.bresilla.com")).toBe(false);
  });

  test("requires __Host- CSRF cookie in secure mode and uses first duplicate cookie", () => {
    const csrf = createCsrfManager("test-csrf");
    const req = new Request("https://vault.bresilla.com/");
    const state = csrf.forRequest(req, "bresilla", true);
    expect(state.setCookie).toContain("__Host-test-csrf=");
    expect(state.setCookie).toContain("Secure");
    const cookieVal = state.setCookie!.split(";")[0]!.split("=")[1]!;

    const insecureFallback = new Request("https://vault.bresilla.com/action", {
      method: "POST",
      headers: { cookie: `test-csrf=${cookieVal}` },
    });
    expect(csrf.verify(insecureFallback, "bresilla", state.token, true)).toBe(false);

    const validSecure = new Request("https://vault.bresilla.com/action", {
      method: "POST",
      headers: { cookie: `__Host-test-csrf=${cookieVal}; __Host-test-csrf=${"0".repeat(64)}` },
    });
    expect(csrf.verify(validSecure, "bresilla", state.token, true)).toBe(true);
  });
});
