import { readFileSync } from "node:fs";

const ZERO = "0".repeat(40);
const gitBin = process.env.GIT_BIN || "/run/current-system/sw/bin/git";

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

const metaRes = Bun.spawnSync([gitBin, "cat-file", "-p", "refs/forge/meta"]);
if (metaRes.exitCode !== 0) process.exit(0);

let rules: Array<{ branch_pattern: string; block_force_push: boolean; require_approvals: number }> = [];
try {
  const parsed = JSON.parse(metaRes.stdout.toString("utf8"));
  rules = Array.isArray(parsed.branch_protections) ? parsed.branch_protections : [];
} catch {
  process.exit(0);
}
if (!rules.length) process.exit(0);

const stdin = readFileSync(0, "utf8");
for (const line of stdin.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  const [oldOid, newOid, refName] = trimmed.split(/\s+/);
  if (!refName || !refName.startsWith("refs/heads/")) continue;
  const branch = refName.slice("refs/heads/".length);
  for (const rule of rules) {
    if (!globToRegExp(rule.branch_pattern).test(branch)) continue;
    if (rule.block_force_push && newOid === ZERO) {
      console.error(`protected branch '${branch}': deletion blocked`);
      process.exit(1);
    }
    if (rule.block_force_push && oldOid !== ZERO) {
      const ff = Bun.spawnSync([gitBin, "merge-base", "--is-ancestor", oldOid!, newOid!]);
      if (ff.exitCode !== 0) {
        console.error(`protected branch '${branch}': force-push blocked`);
        process.exit(1);
      }
    }
    if (rule.require_approvals > 0) {
      console.error(`protected branch '${branch}': requires ${rule.require_approvals} approval(s) via patch merge`);
      process.exit(1);
    }
  }
}
