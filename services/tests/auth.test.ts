import { describe, expect, test } from "bun:test";
import { checkSameOrigin, hasRole, isAdmin, resolveIdentity } from "../lib/auth";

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

  test("enforces same-origin on mutating requests", () => {
    const same = new Request("https://build.bresilla.com/action", {
      method: "POST",
      headers: { origin: "https://build.bresilla.com" },
    });
    const cross = new Request("https://build.bresilla.com/action", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(checkSameOrigin(same, "build.bresilla.com")).toBe(true);
    expect(checkSameOrigin(cross, "build.bresilla.com")).toBe(false);
  });
});
