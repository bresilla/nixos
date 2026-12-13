import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface SiteSpec {
  id: string;
  name: string;
  landing: string;
  callbacks: string[];
  group: string;
  container?: string | null;
  claimMaps?: Record<string, Record<string, string[]>>;
}

interface BootstrapConfig {
  gateUrl: string;
  domain: string;
  displayName: string;
  secretsDir: string;
  oidcOutDir: string;
  gateBin: string;
  gateConfig: string;
  admin: { name: string; displayName: string; mail: string };
  sites: SiteSpec[];
}

function writeAtomic(path: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function readTrimmed(path: string): string | null {
  try {
    const v = readFileSync(path, "utf8").trim();
    return v || null;
  } catch {
    return null;
  }
}

async function waitForReady(baseUrl: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/status`);
      if (res.ok) return;
    } catch {
      // Retry until embedded Kanidm finishes booting.
    }
    await Bun.sleep(250);
  }
  throw new Error(`gate did not become ready at ${baseUrl}/status within ${timeoutMs}ms`);
}

function recoverAccount(cfg: BootstrapConfig, account: string): string {
  const res = Bun.spawnSync([cfg.gateBin, "-f", cfg.gateConfig, "admin", "kanidm", "recover-account", account, "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`gate admin kanidm recover-account ${account} failed: ${res.stderr.toString().trim()}`);
  }
  const parsed = JSON.parse(res.stdout.toString()) as { password?: string };
  if (!parsed.password) throw new Error(`recover-account ${account} returned no password`);
  return parsed.password;
}

async function loginPassword(baseUrl: string, username: string, password: string): Promise<string | null> {
  const step = async (body: unknown, sessionId?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (sessionId) headers["x-kanidm-auth-session-id"] = sessionId;
    const res = await fetch(`${baseUrl}/v1/auth`, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) return null;
    const data = (await res.json()) as { sessionid?: string; state?: Record<string, unknown> };
    return { sessionid: res.headers.get("x-kanidm-auth-session-id") || data.sessionid || sessionId || "", state: data.state ?? {} };
  };

  const s1 = await step({ step: { init2: { username, issue: "token", privileged: true } } });
  if (!s1 || !s1.sessionid) return null;
  const s2 = await step({ step: { begin: "password" } }, s1.sessionid);
  if (!s2) return null;
  const s3 = await step({ step: { cred: { password } } }, s1.sessionid);
  if (!s3) return null;
  const token = s3.state.success;
  return typeof token === "string" && token.length > 0 ? token : null;
}

async function ensureLogin(cfg: BootstrapConfig, account: "admin" | "idm_admin"): Promise<string> {
  const secretPath = join(cfg.secretsDir, account);
  const existing = readTrimmed(secretPath);
  if (existing) {
    const tok = await loginPassword(cfg.gateUrl, account, existing);
    if (tok) return tok;
  }
  const password = recoverAccount(cfg, account);
  writeAtomic(secretPath, `${password}\n`, 0o600);
  const tok = await loginPassword(cfg.gateUrl, account, password);
  if (!tok) throw new Error(`failed to log into embedded Kanidm as ${account} after recovery`);
  return tok;
}

async function api(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  okStatuses: number[] = [200, 201, 204],
): Promise<{ status: number; data: unknown }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!okStatuses.includes(res.status)) {
    throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  return { status: res.status, data };
}

async function main(): Promise<void> {
  const configPath = process.env.GATE_BOOTSTRAP_CONFIG;
  if (!configPath) throw new Error("GATE_BOOTSTRAP_CONFIG is required");
  const cfg = JSON.parse(readFileSync(configPath, "utf8")) as BootstrapConfig;

  await waitForReady(cfg.gateUrl);

  const adminToken = await ensureLogin(cfg, "admin");
  await api(cfg.gateUrl, adminToken, "PUT", "/v1/domain/_attr/domain_display_name", [cfg.displayName]);

  const idmToken = await ensureLogin(cfg, "idm_admin");

  const existingPerson = await api(cfg.gateUrl, idmToken, "GET", `/v1/person/${encodeURIComponent(cfg.admin.name)}`, undefined, [200, 404]);
  if (existingPerson.status === 404 || existingPerson.data === null) {
    await api(cfg.gateUrl, idmToken, "POST", "/v1/person", {
      attrs: { name: [cfg.admin.name], displayname: [cfg.admin.displayName] },
    });
  }
  await api(cfg.gateUrl, idmToken, "PATCH", `/v1/person/${encodeURIComponent(cfg.admin.name)}`, {
    attrs: { displayname: [cfg.admin.displayName], mail: [cfg.admin.mail] },
  });

  await api(cfg.gateUrl, idmToken, "PUT", "/v1/group/idm_all_persons/_attr/credential_type_minimum", ["passkey"]);

  const groupNames = new Set<string>();
  for (const s of cfg.sites) {
    groupNames.add(`${s.group}_users`);
    groupNames.add(`${s.group}_admins`);
  }

  for (const g of groupNames) {
    const existing = await api(cfg.gateUrl, idmToken, "GET", `/v1/group/${encodeURIComponent(g)}`, undefined, [200, 404]);
    if (existing.status === 404 || existing.data === null) {
      await api(cfg.gateUrl, idmToken, "POST", "/v1/group", { attrs: { name: [g] } });
    }
    await api(cfg.gateUrl, idmToken, "POST", `/v1/group/${encodeURIComponent(g)}/_attr/member`, [cfg.admin.name], [200, 400, 409]);
  }

  mkdirSync(join(cfg.oidcOutDir, "containers"), { recursive: true });

  for (const site of cfg.sites) {
    const existing = await api(cfg.gateUrl, idmToken, "GET", `/v1/oauth2/${encodeURIComponent(site.id)}`, undefined, [200, 404]);
    if (existing.status === 404 || existing.data === null) {
      await api(cfg.gateUrl, idmToken, "POST", "/v1/oauth2/_basic", {
        attrs: {
          name: [site.id],
          displayname: [site.name],
          oauth2_rs_origin_landing: [site.landing],
          oauth2_strict_redirect_uri: ["true"],
        },
      });
    }

    await api(cfg.gateUrl, idmToken, "PATCH", `/v1/oauth2/${encodeURIComponent(site.id)}`, {
      attrs: {
        displayname: [site.name],
        oauth2_rs_origin_landing: [site.landing],
        oauth2_strict_redirect_uri: ["true"],
        oauth2_prefer_short_username: ["true"],
      },
    });

    for (const cb of site.callbacks) {
      await api(
        cfg.gateUrl,
        idmToken,
        "POST",
        `/v1/oauth2/${encodeURIComponent(site.id)}/_attr/oauth2_rs_origin`,
        [cb],
        [200, 400, 409],
      );
    }

    await api(
      cfg.gateUrl,
      idmToken,
      "POST",
      `/v1/oauth2/${encodeURIComponent(site.id)}/_scopemap/${encodeURIComponent(`${site.group}_users`)}`,
      ["openid", "email", "profile"],
    );

    const claimMaps: Record<string, Record<string, string[]>> = {
      [`${site.group}_role`]: { [`${site.group}_admins`]: ["admin"] },
      ...(site.claimMaps ?? {}),
    };
    for (const [claim, byGroup] of Object.entries(claimMaps)) {
      for (const [grp, vals] of Object.entries(byGroup)) {
        await api(
          cfg.gateUrl,
          idmToken,
          "POST",
          `/v1/oauth2/${encodeURIComponent(site.id)}/_claimmap/${encodeURIComponent(claim)}/${encodeURIComponent(grp)}`,
          vals,
        );
      }
    }

    const secretRes = await api(cfg.gateUrl, idmToken, "GET", `/v1/oauth2/${encodeURIComponent(site.id)}/_basic_secret`);
    const clientSecret = typeof secretRes.data === "string" ? secretRes.data.trim() : "";
    if (!clientSecret) throw new Error(`missing basic secret for oauth2 client ${site.id}`);

    if (site.container) {
      const cookiePath = join(cfg.oidcOutDir, `${site.id}-cookie`);
      let cookieSecret = readTrimmed(cookiePath);
      if (!cookieSecret) {
        cookieSecret = randomBytes(16).toString("hex");
        writeAtomic(cookiePath, `${cookieSecret}\n`, 0o600);
      }
      const containerDir = join(cfg.oidcOutDir, "containers", site.container);
      mkdirSync(containerDir, { recursive: true, mode: 0o750 });
      writeAtomic(
        join(containerDir, "proxy.env"),
        `OAUTH2_PROXY_CLIENT_SECRET=${clientSecret}\nOAUTH2_PROXY_COOKIE_SECRET=${cookieSecret}\n`,
        0o640,
      );
    }
  }

  const wantedSiteIds = new Set(cfg.sites.map((s) => s.id));
  const wantedContainers = new Set(cfg.sites.map((s) => s.container).filter((c): c is string => Boolean(c)));
  const retiredNames = new Set([
    "id", "cache", "ci", "build", "gitea", "git", "s3", "storage",
    "search", "status", "vault", "work", "skill", "wing", "tunnet", "innernet", "ca",
  ]);
  const prunedClients: string[] = [];
  const prunedGroups: string[] = [];

  try {
    const allClients = await api(cfg.gateUrl, idmToken, "GET", "/v1/oauth2", undefined, [200, 403, 404]);
    if (allClients.status === 200 && Array.isArray(allClients.data)) {
      for (const entry of allClients.data as Array<{ attrs?: Record<string, unknown> }>) {
        const nameAttr = entry?.attrs?.name;
        const name = Array.isArray(nameAttr) && typeof nameAttr[0] === "string" ? nameAttr[0] : null;
        if (!name || wantedSiteIds.has(name)) continue;
        const landing = Array.isArray(entry?.attrs?.oauth2_rs_origin_landing) ? entry.attrs.oauth2_rs_origin_landing : [];
        const origin = Array.isArray(entry?.attrs?.oauth2_rs_origin) ? entry.attrs.oauth2_rs_origin : [];
        const isManagedDomain = [...landing, ...origin].some((u) => typeof u === "string" && u.includes(".bresilla.com"));
        if (isManagedDomain || retiredNames.has(name)) {
          const res = await api(
            cfg.gateUrl,
            idmToken,
            "DELETE",
            `/v1/oauth2/${encodeURIComponent(name)}`,
            undefined,
            [200, 204, 400, 403, 404],
          );
          if (res.status === 200 || res.status === 204) prunedClients.push(name);
        }
      }
    }
  } catch (err) {
    console.error("gate-bootstrap: oauth2 prune warning:", err instanceof Error ? err.message : String(err));
  }

  try {
    const allGroups = await api(cfg.gateUrl, idmToken, "GET", "/v1/group", undefined, [200, 403, 404]);
    if (allGroups.status === 200 && Array.isArray(allGroups.data)) {
      for (const entry of allGroups.data as Array<{ attrs?: Record<string, unknown> }>) {
        const nameAttr = entry?.attrs?.name;
        const name = Array.isArray(nameAttr) && typeof nameAttr[0] === "string" ? nameAttr[0] : null;
        if (!name || groupNames.has(name)) continue;
        if (name.startsWith("idm_") || name.startsWith("system_")) continue;
        if (name.endsWith("_users") || name.endsWith("_admins")) {
          const res = await api(
            cfg.gateUrl,
            idmToken,
            "DELETE",
            `/v1/group/${encodeURIComponent(name)}`,
            undefined,
            [200, 204, 400, 403, 404],
          );
          if (res.status === 200 || res.status === 204) prunedGroups.push(name);
        }
      }
    }
  } catch (err) {
    console.error("gate-bootstrap: group prune warning:", err instanceof Error ? err.message : String(err));
  }

  try {
    const wantedOutEntries = new Set<string>(["containers"]);
    for (const s of cfg.sites) {
      if (s.container) wantedOutEntries.add(`${s.id}-cookie`);
    }
    for (const entry of readdirSync(cfg.oidcOutDir)) {
      if (!wantedOutEntries.has(entry) && !entry.endsWith(".tmp")) {
        try {
          rmSync(join(cfg.oidcOutDir, entry), { recursive: true, force: true });
        } catch {
          // Ignore busy or read-only entries.
        }
      }
    }
    const containersOut = join(cfg.oidcOutDir, "containers");
    if (existsSync(containersOut)) {
      for (const entry of readdirSync(containersOut)) {
        if (!wantedContainers.has(entry)) {
          try {
            rmSync(join(containersOut, entry), { recursive: true, force: true });
          } catch {
            // Ignore busy mountpoints.
          }
        }
      }
    }
  } catch (err) {
    console.error("gate-bootstrap: oidc-out prune warning:", err instanceof Error ? err.message : String(err));
  }

  // Provision long-lived Gate PQ token and Kanidm service-account API token for halo.
  const gateTokenPath = join(cfg.secretsDir, "gate-token");
  if (!readTrimmed(gateTokenPath)) {
    const res = Bun.spawnSync(
      [cfg.gateBin, "-f", cfg.gateConfig, "admin", "token", "create", "--sub", "halo-ui", "--admin", "--aud", "gate", "--ttl", "3650d", "--name", "halo-ui"],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (res.exitCode !== 0) {
      throw new Error(`gate admin token create failed: ${res.stderr.toString().trim()}`);
    }
    const tok = res.stdout.toString().trim();
    if (!tok) throw new Error("gate admin token create returned empty token");
    writeAtomic(gateTokenPath, `${tok}\n`, 0o600);
  }

  const kanidmTokenPath = join(cfg.secretsDir, "kanidm-token");
  if (!readTrimmed(kanidmTokenPath)) {
    await api(
      cfg.gateUrl,
      idmToken,
      "POST",
      "/v1/service_account",
      { attrs: { name: ["halo_ui"], displayname: ["Halo UI"], entry_managed_by: ["idm_admins"] } },
      [200, 201, 400, 409],
    );
    await api(
      cfg.gateUrl,
      adminToken,
      "PUT",
      "/v1/service_account/halo_ui/_attr/entry_managed_by",
      ["idm_admins"],
      [200, 201, 204, 403],
    );
    await api(
      cfg.gateUrl,
      idmToken,
      "PUT",
      "/v1/service_account/halo_ui/_attr/entry_managed_by",
      ["idm_admins"],
      [200, 201, 204, 403],
    );
    await api(
      cfg.gateUrl,
      idmToken,
      "POST",
      "/v1/group/idm_admins/_attr/member",
      ["halo_ui"],
      [200, 201, 204, 400, 409],
    );
    const tokRes = await api(
      cfg.gateUrl,
      idmToken,
      "POST",
      "/v1/service_account/halo_ui/_api_token",
      { label: "halo-ui", expiry: null, read_write: true },
      [200, 201],
    );
    const kanidmTok = typeof tokRes.data === "string" ? tokRes.data.trim() : "";
    if (!kanidmTok) throw new Error("failed to mint Kanidm service account API token for halo_ui");
    writeAtomic(kanidmTokenPath, `${kanidmTok}\n`, 0o600);
  }

  console.log(
    `gate-bootstrap: provisioned ${cfg.sites.length} OAuth2 clients on ${cfg.domain}` +
      (prunedClients.length ? ` (pruned clients: ${prunedClients.join(", ")})` : "") +
      (prunedGroups.length ? ` (pruned groups: ${prunedGroups.join(", ")})` : ""),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
