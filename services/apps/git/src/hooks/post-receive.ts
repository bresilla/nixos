import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const gitBin = process.env.GIT_BIN || "/run/current-system/sw/bin/git";
const stdin = readFileSync(0, "utf8").trim();
if (!stdin) process.exit(0);

const updates = stdin
  .split(/\r?\n/)
  .map((l) => l.trim().split(/\s+/))
  .filter((p) => p.length >= 3)
  .map(([oldOid, newOid, ref]) => ({ oldOid, newOid, ref }));

const actor = process.env.FORGE_ACTOR || process.env.REMOTE_USER || "unknown";
const owner = process.env.FORGE_REPO_OWNER || "";
const repoName = process.env.FORGE_REPO_NAME || "";

if (process.env.FORGE_PUSH_LOG) {
  const event = { ts: new Date().toISOString(), actor, repo: `${owner}/${repoName}`, updates };
  appendFileSync(process.env.FORGE_PUSH_LOG, `${JSON.stringify(event)}\n`, "utf8");
}

const metaRes = Bun.spawnSync([gitBin, "cat-file", "-p", "refs/forge/meta"]);
let meta: { id?: number; uuid?: string; webhooks?: Array<{ url: string; events: string[]; active: boolean }> } = {};
if (metaRes.exitCode === 0) {
  try {
    meta = JSON.parse(metaRes.stdout.toString("utf8"));
  } catch {}
}

const mirrorConfig = process.env.MIRROR_CONFIG;
if (mirrorConfig && (meta.uuid || meta.id) && existsSync(join(mirrorConfig, "spool/sync"))) {
  const key = meta.uuid || String(meta.id);
  try {
    mkdirSync(join(mirrorConfig, "spool/sync"), { recursive: true });
    writeFileSync(join(mirrorConfig, "spool/sync", key), `${Date.now()}\n`, "utf8");
  } catch {}
}

if (Array.isArray(meta.webhooks) && meta.webhooks.length) {
  const payload = JSON.stringify({
    event: "push",
    repository: { owner, name: repoName, full_name: `${owner}/${repoName}` },
    pusher: actor,
    updates,
  });
  await Promise.allSettled(
    meta.webhooks
      .filter((w) => w.active && (!w.events.length || w.events.includes("push")))
      .map((w) =>
        fetch(w.url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forge-event": "push" },
          body: payload,
          signal: AbortSignal.timeout(5_000),
        }),
      ),
  );
}
